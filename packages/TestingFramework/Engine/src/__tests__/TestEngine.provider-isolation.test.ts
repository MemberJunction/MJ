/**
 * Proves that concurrent repeated trials (`maxConcurrency > 1`) mint and release
 * an independent provider instance per trial so `EntityTransactionScope`s never
 * interleave on a shared database provider.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJTestEntity, MJTestRunEntity, MJTestSuiteEntity, MJTestSuiteRunEntity, MJTestSuiteTestEntity, MJTestTypeEntity } from '@memberjunction/core-entities';
import { TestEngine } from '../engine/TestEngine';
import { BaseTestDriver } from '../drivers/BaseTestDriver';
import type { DriverExecutionContext, DriverExecutionResult, ResolvedTestVariables } from '../types';

const TYPE_ID = 'tt-provider-iso';
const TEST_ID = 'test-provider-iso';

interface RecordedExecution {
    provider: IMetadataProvider | undefined;
    startedAt: number;
}

let executions: RecordedExecution[] = [];
let shouldThrowOnIndex: number | null = null;
let callCounter = 0;

@RegisterClass(BaseTestDriver, 'ProviderIsolationProbeDriver')
export class ProviderIsolationProbeDriver extends BaseTestDriver {
    public override supportsCancellation(): boolean {
        return true;
    }

    public async Execute(context: DriverExecutionContext): Promise<DriverExecutionResult> {
        const myCall = ++callCounter;
        executions.push({ provider: context.provider, startedAt: Date.now() });
        // Yield so concurrent trials overlap in flight.
        await new Promise((resolve) => setTimeout(resolve, 25));
        if (shouldThrowOnIndex === myCall) {
            throw new Error('trial boom');
        }
        return {
            targetType: 'Probe',
            targetLogId: context.testRun.ID,
            status: 'Passed',
            score: 1,
            oracleResults: [{ oracleType: 'probe', passed: true, score: 1, message: 'ok' }],
            passedChecks: 1,
            failedChecks: 0,
            totalChecks: 1,
        };
    }
}

interface EnginePrivates {
    _driverCache: Map<string, unknown>;
    _variableResolver: { resolveVariables: (...a: unknown[]) => ResolvedTestVariables };
    Base: { Config: (...a: unknown[]) => Promise<void> };
    registerBuiltInOracles: () => Promise<void>;
    _oraclesRegistered: boolean;
    createSuiteRun: (
        suite: MJTestSuiteEntity,
        user: UserInfo,
        options?: unknown,
        provider?: IMetadataProvider
    ) => Promise<MJTestSuiteRunEntity>;
    updateSuiteRun: (...a: unknown[]) => Promise<void>;
    createTestRun: (
        test: MJTestEntity,
        user: UserInfo,
        suiteRunId?: string | null,
        sequence?: number | null,
        tags?: string | null,
        provider?: IMetadataProvider
    ) => Promise<MJTestRunEntity>;
    updateTestRun: (
        testRun: MJTestRunEntity,
        result: DriverExecutionResult,
        startTime: number,
        user: UserInfo,
        logs?: unknown[],
        provider?: IMetadataProvider
    ) => Promise<void>;
}

const SUITE_ID = 'suite-provider-iso';

function fakeTest(id = TEST_ID, repeatCount = 2): MJTestEntity {
    return {
        ID: id,
        Name: `Concurrent Provider Test ${id}`,
        TypeID: TYPE_ID,
        Variables: null,
        RepeatCount: repeatCount,
        Configuration: null,
        MaxExecutionTimeMS: null,
    } as unknown as MJTestEntity;
}

function fakeType(): MJTestTypeEntity {
    return {
        ID: TYPE_ID,
        Name: 'Probe Type',
        DriverClass: 'ProviderIsolationProbeDriver',
        VariablesSchema: null,
    } as unknown as MJTestTypeEntity;
}

const USER = { ID: 'u-1', Name: 'Tester', Email: 't@x' } as unknown as UserInfo;

function wireEngine(tests: MJTestEntity[] = [fakeTest()]): {
    engine: TestEngine;
    createTestRunProviders: Array<IMetadataProvider | undefined>;
    updateTestRunProviders: Array<IMetadataProvider | undefined>;
} {
    const engine = TestEngine.Instance;
    const priv = engine as unknown as EnginePrivates;
    priv._driverCache.clear();
    priv._oraclesRegistered = true;

    const createTestRunProviders: Array<IMetadataProvider | undefined> = [];
    const updateTestRunProviders: Array<IMetadataProvider | undefined> = [];
    const testMap = new Map(tests.map((t) => [t.ID, t]));

    vi.spyOn(engine, 'GetTestByID').mockImplementation((id: string) => testMap.get(id));
    vi.spyOn(engine, 'GetTestTypeByID').mockReturnValue(fakeType());
    vi.spyOn(engine, 'GetTestSuiteByID').mockReturnValue({
        ID: SUITE_ID,
        Name: 'Provider Iso Suite',
        Variables: null,
        Configuration: null,
    } as unknown as MJTestSuiteEntity);
    vi.spyOn(engine, 'GetTestsForSuite').mockReturnValue(tests);
    vi.spyOn(engine, 'TestSuiteTests', 'get').mockReturnValue(
        tests.map((t, i) => ({
            SuiteID: SUITE_ID,
            TestID: t.ID,
            Sequence: i + 1,
            Status: 'Active',
        }) as unknown as MJTestSuiteTestEntity)
    );
    vi.spyOn(priv._variableResolver, 'resolveVariables').mockReturnValue({
        values: {},
        sources: {},
    } as unknown as ResolvedTestVariables);
    vi.spyOn(priv, 'createSuiteRun').mockImplementation(async () => ({
        ID: 'suite-run-1',
        StartedAt: new Date(),
        CompletedAt: new Date(),
        Status: 'Running',
        Save: vi.fn().mockResolvedValue(true),
    } as unknown as MJTestSuiteRunEntity));
    vi.spyOn(priv, 'updateSuiteRun').mockResolvedValue(undefined);
    vi.spyOn(priv, 'createTestRun').mockImplementation(async (t, _u, _s, seq, _tags, provider) => {
        createTestRunProviders.push(provider);
        return {
            ID: `run-${t.ID}-${seq}`,
            StartedAt: new Date(),
            CompletedAt: new Date(),
            Status: 'Running',
            Save: vi.fn().mockResolvedValue(true),
        } as unknown as MJTestRunEntity;
    });
    vi.spyOn(priv, 'updateTestRun').mockImplementation(async (_tr, _res, _st, _u, _logs, provider) => {
        updateTestRunProviders.push(provider);
    });

    return { engine, createTestRunProviders, updateTestRunProviders };
}

beforeEach(() => {
    executions = [];
    shouldThrowOnIndex = null;
    callCounter = 0;
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('TestEngine concurrent trial provider isolation', () => {
    it('mints and releases a distinct independent provider for each concurrent trial', async () => {
        const released: string[] = [];
        const minted: IMetadataProvider[] = [];
        let idSeq = 0;

        const sharedProvider = {
            Entities: [],
            CreateIndependentInstance: vi.fn(async () => {
                const label = `ind-${++idSeq}`;
                const child = {
                    Entities: [],
                    __label: label,
                    ReleaseIndependentInstance: vi.fn(async () => {
                        released.push(label);
                    }),
                } as unknown as IMetadataProvider;
                minted.push(child);
                return child;
            }),
        } as unknown as IMetadataProvider;

        const { engine, createTestRunProviders, updateTestRunProviders } = wireEngine();

        const results = await engine.RunTest(
            TEST_ID,
            { verbose: false, repeatCountOverride: 2, maxConcurrency: 2, provider: sharedProvider },
            USER
        );

        expect(Array.isArray(results)).toBe(true);
        expect((sharedProvider as unknown as { CreateIndependentInstance: ReturnType<typeof vi.fn> }).CreateIndependentInstance).toHaveBeenCalledTimes(2);
        expect(minted).toHaveLength(2);
        expect(minted[0]).not.toBe(minted[1]);
        expect(minted[0]).not.toBe(sharedProvider);
        expect(minted[1]).not.toBe(sharedProvider);

        expect(createTestRunProviders).toEqual(expect.arrayContaining(minted));
        expect(updateTestRunProviders).toEqual(expect.arrayContaining(minted));
        expect(executions.map((e) => e.provider)).toEqual(expect.arrayContaining(minted));
        expect(new Set(executions.map((e) => e.provider)).size).toBe(2);
        expect(released.sort()).toEqual(['ind-1', 'ind-2']);
    });

    it('still releases the independent provider when a trial throws', async () => {
        const released: string[] = [];
        let idSeq = 0;
        shouldThrowOnIndex = 1;

        const sharedProvider = {
            Entities: [],
            CreateIndependentInstance: vi.fn(async () => {
                const label = `ind-${++idSeq}`;
                return {
                    Entities: [],
                    ReleaseIndependentInstance: vi.fn(async () => {
                        released.push(label);
                    }),
                } as unknown as IMetadataProvider;
            }),
        } as unknown as IMetadataProvider;

        const { engine } = wireEngine();

        const results = await engine.RunTest(
            TEST_ID,
            { verbose: false, repeatCountOverride: 2, maxConcurrency: 2, provider: sharedProvider },
            USER
        ) as Array<{ status: string }>;

        expect(results).toHaveLength(2);
        expect(results.some((r) => r.status === 'Error')).toBe(true);
        expect(released.sort()).toEqual(['ind-1', 'ind-2']);
    });

    it('does not call CreateIndependentInstance when maxConcurrency is 1', async () => {
        const sharedProvider = {
            Entities: [],
            CreateIndependentInstance: vi.fn(async () => {
                throw new Error('should not be called for sequential trials');
            }),
        } as unknown as IMetadataProvider;

        const { engine, createTestRunProviders } = wireEngine();

        const results = await engine.RunTest(
            TEST_ID,
            { verbose: false, repeatCountOverride: 2, maxConcurrency: 1, provider: sharedProvider },
            USER
        );

        expect(Array.isArray(results)).toBe(true);
        expect((sharedProvider as unknown as { CreateIndependentInstance: ReturnType<typeof vi.fn> }).CreateIndependentInstance).not.toHaveBeenCalled();
        expect(createTestRunProviders).toEqual([sharedProvider, sharedProvider]);
    });

    it('falls back safely when the provider does not implement CreateIndependentInstance', async () => {
        const plainProvider = {
            Entities: [],
        } as unknown as IMetadataProvider;

        const { engine, createTestRunProviders } = wireEngine();

        const results = await engine.RunTest(
            TEST_ID,
            { verbose: false, repeatCountOverride: 2, maxConcurrency: 2, provider: plainProvider },
            USER
        ) as Array<{ status: string }>;

        expect(results).toHaveLength(2);
        expect(results.every((r) => r.status === 'Passed')).toBe(true);
        expect(createTestRunProviders).toEqual([plainProvider, plainProvider]);
    });

    it('does not leak a provider from an earlier Config() call into later RunTest() calls', async () => {
        const leakedProvider = {
            Entities: [],
            CreateIndependentInstance: vi.fn(async () => {
                throw new Error('stale providerA must never be used');
            }),
        } as unknown as IMetadataProvider;
        const fallbackProvider = {
            Entities: [],
        } as unknown as IMetadataProvider;

        const { engine, createTestRunProviders, updateTestRunProviders } = wireEngine();
        const priv = engine as unknown as EnginePrivates;
        vi.spyOn(priv.Base, 'Config').mockResolvedValue(undefined);

        await engine.Config(false, USER, leakedProvider);
        await engine.Config(false, USER);

        // Single-run path without options.provider
        await engine.RunTest(TEST_ID, { verbose: false, repeatCountOverride: 1 }, USER);
        // Repeated-run path without options.provider
        await engine.RunTest(TEST_ID, { verbose: false, repeatCountOverride: 2, maxConcurrency: 2 }, USER);

        expect(leakedProvider.CreateIndependentInstance).not.toHaveBeenCalled();
        expect(createTestRunProviders.every((p) => p !== leakedProvider)).toBe(true);
        expect(updateTestRunProviders.every((p) => p !== leakedProvider)).toBe(true);
        expect(executions.every((e) => e.provider !== leakedProvider)).toBe(true);

        // Explicit per-call options.provider still works cleanly for single-run
        await engine.RunTest(TEST_ID, { verbose: false, repeatCountOverride: 1, provider: fallbackProvider }, USER);
        expect(executions.at(-1)?.provider).toBe(fallbackProvider);
    });

    it('mints and releases an independent provider per worker in RunSuite({ parallel: true }) for single-run tests and sequential repeats', async () => {
        vi.useFakeTimers();
        const released: string[] = [];
        const minted: IMetadataProvider[] = [];
        let idSeq = 0;

        const sharedProvider = {
            Entities: [],
            CreateIndependentInstance: vi.fn(async () => {
                const label = `worker-${++idSeq}`;
                const child = {
                    Entities: [],
                    __label: label,
                    ReleaseIndependentInstance: vi.fn(async () => {
                        released.push(label);
                    }),
                } as unknown as IMetadataProvider;
                minted.push(child);
                return child;
            }),
        } as unknown as IMetadataProvider;

        const testA = fakeTest('test-a', 1);
        const testB = fakeTest('test-b', 2);
        const { engine, createTestRunProviders, updateTestRunProviders } = wireEngine([testA, testB]);

        const suitePromise = engine.RunSuite(
            SUITE_ID,
            { verbose: false, parallel: true, maxParallel: 2, maxConcurrency: 1, provider: sharedProvider },
            USER
        );
        await vi.runAllTimersAsync();
        const suiteResult = await suitePromise;

        expect(suiteResult.totalTests).toBe(3);
        expect(suiteResult.passedTests).toBe(3);
        expect((sharedProvider as unknown as { CreateIndependentInstance: ReturnType<typeof vi.fn> }).CreateIndependentInstance).toHaveBeenCalledTimes(2);
        expect(minted).toHaveLength(2);
        expect(minted[0]).not.toBe(minted[1]);
        expect(new Set(executions.map((e) => e.provider)).size).toBe(2);
        expect(executions.every((e) => e.provider !== sharedProvider)).toBe(true);
        expect(createTestRunProviders.every((p) => p !== sharedProvider && p !== undefined)).toBe(true);
        expect(updateTestRunProviders.every((p) => p !== sharedProvider && p !== undefined)).toBe(true);
        expect(released.sort()).toEqual(['worker-1', 'worker-2']);
    });

    it('preserves completed trial results when ReleaseIndependentInstance throws', async () => {
        const sharedProvider = {
            Entities: [],
            CreateIndependentInstance: vi.fn(async () => ({
                Entities: [],
                ReleaseIndependentInstance: vi.fn(async () => {
                    throw new Error('connection already closed');
                }),
            } as unknown as IMetadataProvider)),
        } as unknown as IMetadataProvider;

        const { engine } = wireEngine();

        const results = await engine.RunTest(
            TEST_ID,
            { verbose: false, repeatCountOverride: 2, maxConcurrency: 2, provider: sharedProvider },
            USER
        ) as Array<{ status: string }>;

        expect(results).toHaveLength(2);
        expect(results.every((r) => r.status === 'Passed')).toBe(true);
    });

    it('records Error results for each test in a parallel worker group when minting an independent provider fails', async () => {
        vi.useFakeTimers();
        const sharedProvider = {
            Entities: [],
            CreateIndependentInstance: vi.fn(async () => {
                throw new Error('pool exhausted');
            }),
        } as unknown as IMetadataProvider;

        const testA = fakeTest('test-mint-a', 1);
        const testB = fakeTest('test-mint-b', 1);
        const { engine } = wireEngine([testA, testB]);

        const suitePromise = engine.RunSuite(
            SUITE_ID,
            { verbose: false, parallel: true, maxParallel: 1, maxConcurrency: 1, provider: sharedProvider },
            USER
        );
        await vi.runAllTimersAsync();
        const suiteResult = await suitePromise;

        expect(suiteResult.totalTests).toBe(2);
        expect(suiteResult.testResults).toHaveLength(2);
        expect(suiteResult.testResults.every((r) => r.status === 'Error')).toBe(true);
        expect(suiteResult.testResults.every((r) => (r.errorMessage ?? '').includes('pool exhausted'))).toBe(true);
    });
});
