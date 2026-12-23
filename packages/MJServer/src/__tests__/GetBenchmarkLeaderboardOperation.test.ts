import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { TestingGetBenchmarkLeaderboardOperation } from '../operations/GetBenchmarkLeaderboardOperation.js';

function makeProvider(
    suiteRuns: Array<Record<string, unknown>>,
    opts: { canRead?: boolean; includeEntity?: boolean; querySuccess?: boolean } = {},
): IMetadataProvider {
    const canRead = opts.canRead ?? true;
    const includeEntity = opts.includeEntity ?? true;
    const querySuccess = opts.querySuccess ?? true;
    return {
        Entities: includeEntity
            ? [
                  {
                      Name: 'MJ: Test Suite Runs',
                      GetUserPermisions: () => ({ CanRead: canRead }),
                  },
              ]
            : [],
        RunView: vi.fn(async () => ({
            Success: querySuccess,
            ErrorMessage: querySuccess ? '' : 'Simulated SQL error',
            Results: querySuccess ? suiteRuns : [],
        })),
    } as unknown as IMetadataProvider;
}

const TEST_USER = {
    ID: '11111111-1111-1111-1111-111111111111',
    Name: 'Test Reviewer',
} as unknown as UserInfo;

const tempDirs: string[] = [];
const originalBenchDir = process.env.MJ_BENCH_DIR;

async function createTempBenchFixture(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-bench-op-test-'));
    tempDirs.push(dir);
    await fs.mkdir(path.join(dir, 'mj-bench', 'definitions'), { recursive: true });
    await fs.mkdir(path.join(dir, 'mj-bench', 'leaderboard'), { recursive: true });
    await fs.mkdir(path.join(dir, 'mj-bench', 'runs'), { recursive: true });

    await fs.writeFile(
        path.join(dir, 'mj-bench', 'definitions', 'mj-bench-v1.json'),
        JSON.stringify({
            name: 'MJ Bench v1.0',
            benchmarkVersion: '1.0.0',
            description: 'Shipped MJ Bench definition',
            pillars: [{ id: 'p1', name: 'Agents', weight: 1, tier: 1, targets: [{ id: 't1', name: 'Sage', kind: 'agent' }] }],
        }),
    );

    await fs.writeFile(
        path.join(dir, 'mj-bench', 'definitions', 'custom-bench.json'),
        JSON.stringify({
            name: 'Custom Bench',
            benchmarkVersion: '2.0.0',
            description: 'Custom definition with no artifact yet',
            pillars: [{ id: 'p1', name: 'Custom', weight: 1, tier: 1, targets: [{ id: 'c1', name: 'Custom Agent', kind: 'agent' }] }],
        }),
    );

    await fs.writeFile(
        path.join(dir, 'mj-bench', 'runs', 'std-run.json'),
        JSON.stringify({
            targetScores: [
                {
                    targetId: 't1',
                    targetName: 'Sage',
                    pillarId: 'p1',
                    kind: 'agent',
                    score: 91.5,
                    passK: 90,
                    latencyP50Ms: 1200,
                    latencyP95Ms: 1800,
                    totalCostUsd: 0.05,
                    trialsExecuted: 3,
                    trialsPassed: 3,
                },
            ],
            pillarScores: [],
        }),
    );

    await fs.writeFile(
        path.join(dir, 'mj-bench', 'leaderboard', 'latest.json'),
        JSON.stringify({
            version: '1.0.0',
            generatedAt: '2026-12-23T00:00:00.000Z',
            latestMjVersion: '6.3.0',
            entries: [
                {
                    rank: 1,
                    benchmarkRunId: 'run-1',
                    configSlug: 'standard',
                    aiConfigurationName: 'Standard',
                    mjVersion: '6.3.0',
                    gitSha: 'abc123',
                    runDate: '2026-12-23T00:00:00.000Z',
                    status: 'complete',
                    coverageRatio: 1,
                    intelligenceIndex: 82.4,
                    reliabilityPassK: 75.0,
                    latencyP50Ms: 1200,
                    latencyP95Ms: 1800,
                    totalCostUsd: 0.12,
                    valueScore: 79.0,
                    paretoOptimal: true,
                    paretoRank: 1,
                    runPath: 'mj-bench/runs/std-run.json',
                    pillarScores: [],
                    targetScores: [],
                },
            ],
        }),
    );

    return dir;
}

afterEach(async () => {
    if (originalBenchDir === undefined) {
        delete process.env.MJ_BENCH_DIR;
    } else {
        process.env.MJ_BENCH_DIR = originalBenchDir;
    }
    while (tempDirs.length > 0) {
        const d = tempDirs.pop();
        if (d) {
            await fs.rm(d, { recursive: true, force: true });
        }
    }
});

describe('TestingGetBenchmarkLeaderboardOperation', () => {
    it('loads default mj-bench-v1 definition and hydrates targetScores from runPath', async () => {
        const fixtureDir = await createTempBenchFixture();
        process.env.MJ_BENCH_DIR = fixtureDir;

        const op = new TestingGetBenchmarkLeaderboardOperation();
        const env = await op.ExecuteServer(
            { BenchmarkId: 'mj-bench-v1' },
            { provider: makeProvider([]), user: TEST_USER, emitProgress: () => undefined },
        );
        expect(env.Success).toBe(true);
        const result = env.Output!;
        expect(result.Source).toBe('artifact');
        expect(result.ActiveBenchmarkId).toBe('mj-bench-v1');
        expect(result.Definitions.map((d) => d.Id)).toContain('custom-bench');
        expect(result.Leaderboard?.entries.length).toBe(1);
        expect(result.Leaderboard?.entries[0].targetScores.length).toBe(1);
        expect(result.Leaderboard?.entries[0].targetScores[0].targetName).toBe('Sage');
    });

    it('returns Source=none with Warning (never silent fallback) when a custom definition has no artifact', async () => {
        const fixtureDir = await createTempBenchFixture();
        process.env.MJ_BENCH_DIR = fixtureDir;

        const op = new TestingGetBenchmarkLeaderboardOperation();
        const env = await op.ExecuteServer(
            { BenchmarkId: 'custom-bench' },
            {
                provider: makeProvider([
                    {
                        ID: 'sr-1',
                        SuiteID: 'AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA',
                        Suite: 'Some Suite',
                        Status: 'Completed',
                        StartedAt: '2026-12-23T00:00:00.000Z',
                        PassedTests: 4,
                        FailedTests: 0,
                        TotalTests: 4,
                        TotalCostUSD: 0.01,
                        TotalDurationSeconds: 5,
                        AgentVersion: '1.0.0',
                        Tags: '["config:standard"]',
                    },
                ]),
                user: TEST_USER,
                emitProgress: () => undefined,
            },
        );

        expect(env.Success).toBe(true);
        const result = env.Output!;
        expect(result.Source).toBe('none');
        expect(result.ActiveBenchmarkId).toBe('custom-bench');
        expect(result.Leaderboard).toBeNull();
        expect(result.Warning).toContain('Custom Bench');
    });

    it('scores live-suite-runs strictly on common suites and builds multi-version history', async () => {
        const fixtureDir = await createTempBenchFixture();
        process.env.MJ_BENCH_DIR = fixtureDir;

        const suiteShared = 'AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA';
        const suiteOnlyFast = 'BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB';

        const op = new TestingGetBenchmarkLeaderboardOperation();
        const env = await op.ExecuteServer(
            { BenchmarkId: 'live-suite-runs' },
            {
                provider: makeProvider([
                    {
                        ID: 'sr-1',
                        SuiteID: suiteShared,
                        Suite: 'Shared Suite',
                        Status: 'Completed',
                        StartedAt: '2026-12-23T02:00:00.000Z',
                        PassedTests: 8,
                        FailedTests: 2,
                        TotalTests: 10,
                        TotalCostUSD: 0.2,
                        TotalDurationSeconds: 10,
                        AgentVersion: '6.3.1',
                        Tags: '["config:standard"]',
                    },
                    {
                        ID: 'sr-2',
                        SuiteID: suiteShared,
                        Suite: 'Shared Suite',
                        Status: 'Completed',
                        StartedAt: '2026-12-22T02:00:00.000Z',
                        PassedTests: 6,
                        FailedTests: 4,
                        TotalTests: 10,
                        TotalCostUSD: 0.2,
                        TotalDurationSeconds: 11,
                        AgentVersion: '6.3.0',
                        Tags: '["config:standard"]',
                    },
                    {
                        ID: 'sr-3',
                        SuiteID: suiteShared.toLowerCase(),
                        Suite: 'Shared Suite',
                        Status: 'Completed',
                        StartedAt: '2026-12-23T03:00:00.000Z',
                        PassedTests: 5,
                        FailedTests: 5,
                        TotalTests: 10,
                        TotalCostUSD: 0.1,
                        TotalDurationSeconds: 6,
                        AgentVersion: '6.3.1',
                        Tags: '["config:fast"]',
                    },
                    {
                        ID: 'sr-4',
                        SuiteID: suiteOnlyFast,
                        Suite: 'Easy Suite Only Fast Ran',
                        Status: 'Completed',
                        StartedAt: '2026-12-23T04:00:00.000Z',
                        PassedTests: 100,
                        FailedTests: 0,
                        TotalTests: 100,
                        TotalCostUSD: 0.01,
                        TotalDurationSeconds: 1,
                        AgentVersion: '6.3.1',
                        Tags: '["config:fast"]',
                    },
                ]),
                user: TEST_USER,
                emitProgress: () => undefined,
            },
        );

        expect(env.Success).toBe(true);
        const result = env.Output!;
        expect(result.Source).toBe('live-db');
        expect(result.ComparableSuiteCount).toBe(1);
        const fastEntry = result.Leaderboard?.entries.find((e) => e.configSlug === 'fast');
        // Fast scored 50% on Shared Suite — Easy Suite Only Fast Ran must NOT inflate its headline score!
        expect(fastEntry?.intelligenceIndex).toBe(50);
        // History separates (standard, 6.3.0) and (standard, 6.3.1) into distinct trend points
        const stdHistoryVersions = (result.History?.entries ?? [])
            .filter((e) => e.configSlug === 'standard')
            .map((e) => e.mjVersion);
        expect(stdHistoryVersions).toEqual(['6.3.0', '6.3.1']);
    });

    it('fails closed when MJ: Test Suite Runs metadata is missing or unreadable', async () => {
        const op = new TestingGetBenchmarkLeaderboardOperation();
        const missingEntityRes = await op.ExecuteServer(
            {},
            { provider: makeProvider([], { includeEntity: false }), user: TEST_USER, emitProgress: () => undefined },
        );
        expect(missingEntityRes.Success).toBe(false);
        expect(missingEntityRes.ResultCode).toBe('FORBIDDEN');
        expect(missingEntityRes.ErrorMessage).toMatch(/unavailable/i);

        const noReadRes = await op.ExecuteServer(
            {},
            { provider: makeProvider([], { canRead: false }), user: TEST_USER, emitProgress: () => undefined },
        );
        expect(noReadRes.Success).toBe(false);
        expect(noReadRes.ResultCode).toBe('FORBIDDEN');
        expect(noReadRes.ErrorMessage).toMatch(/read permission/i);
    });
});
