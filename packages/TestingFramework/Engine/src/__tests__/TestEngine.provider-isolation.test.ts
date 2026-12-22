/**
 * Proves that concurrent repeated trials (`maxConcurrency > 1`) mint and release
 * an independent provider instance per trial so `EntityTransactionScope`s never
 * interleave on a shared database provider.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJTestEntity, MJTestRunEntity, MJTestTypeEntity } from '@memberjunction/core-entities';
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
    _provider: IMetadataProvider | undefined;
    _driverCache: Map<string, unknown>;
    _variableResolver: { resolveVariables: (...a: unknown[]) => ResolvedTestVariables };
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

function fakeTest(): MJTestEntity {
    return {
        ID: TEST_ID,
        Name: 'Concurrent Provider Test',
        TypeID: TYPE_ID,
        Variables: null,
        RepeatCount: 2,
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

function wireEngine(baseProvider: IMetadataProvider | undefined): {
    engine: TestEngine;
    createTestRunProviders: Array<IMetadataProvider | undefined>;
    updateTestRunProviders: Array<IMetadataProvider | undefined>;
} {
    const engine = TestEngine.Instance;
    const priv = engine as unknown as EnginePrivates;
    priv._driverCache.clear();
    priv._provider = baseProvider;

    const createTestRunProviders: Array<IMetadataProvider | undefined> = [];
    const updateTestRunProviders: Array<IMetadataProvider | undefined> = [];

    vi.spyOn(engine, 'GetTestByID').mockReturnValue(fakeTest());
    vi.spyOn(engine, 'GetTestTypeByID').mockReturnValue(fakeType());
    vi.spyOn(priv._variableResolver, 'resolveVariables').mockReturnValue({
        values: {},
        sources: {},
    } as unknown as ResolvedTestVariables);
    vi.spyOn(priv, 'createTestRun').mockImplementation(async (_t, _u, _s, seq, _tags, provider) => {
        createTestRunProviders.push(provider);
        return {
            ID: `run-${seq}`,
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
    const priv = TestEngine.Instance as unknown as EnginePrivates;
    priv._provider = undefined;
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

        const { engine, createTestRunProviders, updateTestRunProviders } = wireEngine(sharedProvider);

        const results = await engine.RunTest(
            TEST_ID,
            { verbose: false, repeatCountOverride: 2, maxConcurrency: 2 },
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

        const { engine } = wireEngine(sharedProvider);

        const results = await engine.RunTest(
            TEST_ID,
            { verbose: false, repeatCountOverride: 2, maxConcurrency: 2 },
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

        const { engine } = wireEngine(sharedProvider);

        const results = await engine.RunTest(
            TEST_ID,
            { verbose: false, repeatCountOverride: 2, maxConcurrency: 1 },
            USER
        );

        expect(Array.isArray(results)).toBe(true);
        expect((sharedProvider as unknown as { CreateIndependentInstance: ReturnType<typeof vi.fn> }).CreateIndependentInstance).not.toHaveBeenCalled();
    });

    it('falls back safely when the provider does not implement CreateIndependentInstance', async () => {
        const plainProvider = {
            Entities: [],
        } as unknown as IMetadataProvider;

        const { engine, createTestRunProviders } = wireEngine(plainProvider);

        const results = await engine.RunTest(
            TEST_ID,
            { verbose: false, repeatCountOverride: 2, maxConcurrency: 2 },
            USER
        ) as Array<{ status: string }>;

        expect(results).toHaveLength(2);
        expect(results.every((r) => r.status === 'Passed')).toBe(true);
        expect(createTestRunProviders).toEqual([plainProvider, plainProvider]);
    });
});
