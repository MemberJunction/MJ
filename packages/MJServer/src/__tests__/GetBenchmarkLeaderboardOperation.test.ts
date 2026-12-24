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

const MAGIC_LINK_USER = {
    ID: '22222222-2222-2222-2222-222222222222',
    Name: 'Magic Link Caller',
    IsMagicLinkAnonymous: true,
} as unknown as UserInfo;

const tempDirs: string[] = [];
const originalBenchDir = process.env.MJ_BENCH_DIR;

async function createTempBenchFixture(folderName = 'custom-bench-root'): Promise<string> {
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-bench-op-test-'));
    tempDirs.push(parent);
    const benchDir = path.join(parent, folderName);
    await fs.mkdir(path.join(benchDir, 'definitions'), { recursive: true });
    await fs.mkdir(path.join(benchDir, 'leaderboard'), { recursive: true });
    await fs.mkdir(path.join(benchDir, 'runs'), { recursive: true });

    await fs.writeFile(
        path.join(benchDir, 'definitions', 'mj-bench-v1.json'),
        JSON.stringify({
            name: 'MJ Bench v1.0',
            benchmarkVersion: '1.0.0',
            description: 'Shipped MJ Bench definition',
            leaderboardPath: 'leaderboard/latest.json',
            historyPath: 'leaderboard/history.json',
            pillars: [{ id: 'p1', name: 'Agents', weight: 1, tier: 1, targets: [{ id: 't1', name: 'Sage', kind: 'agent' }] }],
        }),
    );

    await fs.writeFile(
        path.join(benchDir, 'definitions', 'mj-bench-custom.json'),
        JSON.stringify({
            name: 'Custom Bench',
            benchmarkVersion: '2.0.0',
            description: 'Custom definition with no artifact yet (even with mj-bench prefix)',
            pillars: [{ id: 'p1', name: 'Custom', weight: 1, tier: 1, targets: [{ id: 'c1', name: 'Custom Agent', kind: 'agent' }] }],
        }),
    );

    await fs.writeFile(
        path.join(benchDir, 'runs', 'std-run.json'),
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
        path.join(benchDir, 'leaderboard', 'latest.json'),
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
                    runPath: 'runs/std-run.json',
                    pillarScores: [],
                    targetScores: [],
                },
            ],
        }),
    );

    return benchDir;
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
    it('loads definition from arbitrary MJ_BENCH_DIR folder name via explicit leaderboardPath and hydrates targetScores', async () => {
        const benchDir = await createTempBenchFixture('arbitrary-bench-folder');
        process.env.MJ_BENCH_DIR = benchDir;

        const op = new TestingGetBenchmarkLeaderboardOperation();
        const env = await op.ExecuteServer(
            { BenchmarkId: 'mj-bench-v1' },
            { provider: makeProvider([]), user: TEST_USER, emitProgress: () => undefined },
        );
        expect(env.Success).toBe(true);
        const result = env.Output!;
        expect(result.Source).toBe('artifact');
        expect(result.ActiveBenchmarkId).toBe('mj-bench-v1');
        expect(result.Leaderboard?.entries[0].targetScores[0].targetName).toBe('Sage');
    });

    it('returns Source=none with Warning for a custom definition with no artifact (even if id starts with mj-bench)', async () => {
        const benchDir = await createTempBenchFixture();
        process.env.MJ_BENCH_DIR = benchDir;

        const op = new TestingGetBenchmarkLeaderboardOperation();
        const env = await op.ExecuteServer(
            { BenchmarkId: 'mj-bench-custom' },
            { provider: makeProvider([]), user: TEST_USER, emitProgress: () => undefined },
        );
        expect(env.Success).toBe(true);
        const result = env.Output!;
        expect(result.Source).toBe('none');
        expect(result.ActiveBenchmarkId).toBe('mj-bench-custom');
        expect(result.Leaderboard).toBeNull();
        expect(result.Warning).toContain('Custom Bench');
    });

    it('scores live-suite-runs strictly on common suites and builds multi-version history', async () => {
        const benchDir = await createTempBenchFixture();
        process.env.MJ_BENCH_DIR = benchDir;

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
        expect(fastEntry?.intelligenceIndex).toBe(50);
        const stdHistoryVersions = (result.History?.entries ?? [])
            .filter((e) => e.configSlug === 'standard')
            .map((e) => e.mjVersion);
        expect(stdHistoryVersions).toEqual(['6.3.0', '6.3.1']);
    });

    it('leaves entries unranked (rank=0, paretoOptimal=false) with Warning when configs ran disjoint suites', async () => {
        const benchDir = await createTempBenchFixture();
        process.env.MJ_BENCH_DIR = benchDir;

        const op = new TestingGetBenchmarkLeaderboardOperation();
        const env = await op.ExecuteServer(
            { BenchmarkId: 'live-suite-runs' },
            {
                provider: makeProvider([
                    {
                        ID: 'sr-a',
                        SuiteID: 'AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA',
                        Suite: 'Suite A',
                        Status: 'Completed',
                        StartedAt: '2026-12-23T02:00:00.000Z',
                        PassedTests: 5,
                        FailedTests: 5,
                        TotalTests: 10,
                        TotalCostUSD: 0.2,
                        TotalDurationSeconds: 10,
                        AgentVersion: '6.3.1',
                        Tags: '["config:zeta"]',
                    },
                    {
                        ID: 'sr-b',
                        SuiteID: 'BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB',
                        Suite: 'Suite B',
                        Status: 'Completed',
                        StartedAt: '2026-12-23T03:00:00.000Z',
                        PassedTests: 10,
                        FailedTests: 0,
                        TotalTests: 10,
                        TotalCostUSD: 0.1,
                        TotalDurationSeconds: 5,
                        AgentVersion: '6.3.1',
                        Tags: '["config:alpha"]',
                    },
                ]),
                user: TEST_USER,
                emitProgress: () => undefined,
            },
        );
        expect(env.Success).toBe(true);
        const result = env.Output!;
        expect(result.ComparableSuiteCount).toBe(0);
        expect(result.Warning).toMatch(/disjoint test suites/i);
        expect(result.Leaderboard?.entries.map((e) => e.configSlug)).toEqual(['alpha', 'zeta']);
        expect(result.Leaderboard?.entries.every((e) => e.rank === 0 && !e.paretoOptimal)).toBe(true);
    });

    it('rejects magic-link callers and fails closed when entity metadata is missing or unreadable', async () => {
        const op = new TestingGetBenchmarkLeaderboardOperation();

        const magicRes = await op.ExecuteServer(
            {},
            { provider: makeProvider([]), user: MAGIC_LINK_USER, emitProgress: () => undefined },
        );
        expect(magicRes.Success).toBe(false);
        expect(magicRes.ResultCode).toBe('FORBIDDEN');
        expect(magicRes.ErrorMessage).toMatch(/magic-link/i);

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

    it('hydrates configKind, vendor, modelFamily, modelsUsed, and inconclusive verdict from verified run artifacts and defaults legacy entries to blended-config', async () => {
        const benchDir = await createTempBenchFixture('v11-artifact-bench');
        await fs.mkdir(path.join(benchDir, 'leaderboard', 'v11'), { recursive: true });
        await fs.mkdir(path.join(benchDir, 'runs', '6.3.0'), { recursive: true });

        await fs.writeFile(
            path.join(benchDir, 'definitions', 'v11.json'),
            JSON.stringify({
                benchmarkVersion: '1.0.0',
                name: 'MJ Bench v1.1 Test',
                description: 'v1.1 test',
                judgeConfigName: 'MJ Bench Judge',
                thresholds: { maxHeadlineDropPoints: 3, failOnTier1Critical: true },
                pillars: [{ id: 'p1', name: 'P1', weight: 1, tier: 1, targets: [{ id: 't1', name: 'T1', kind: 'agent', weight: 1 }] }],
            }),
            'utf8',
        );

        await fs.writeFile(
            path.join(benchDir, 'runs', '6.3.0', 'gemini.json'),
            JSON.stringify({
                schemaVersion: '1.0.0',
                benchmarkRunId: 'run-gemini',
                benchmarkVersion: '1.0.0',
                mjVersion: '6.3.0',
                gitSha: 'abcdef1',
                runDate: '2026-12-23T00:00:00Z',
                configSlug: 'model-gemini-2-5-pro',
                aiConfigurationName: 'Gemini 2.5 Pro',
                configKind: 'single-model',
                vendor: 'Google',
                modelFamily: 'Gemini',
                modelsUsed: ['gemini-2.5-pro'],
                verdict: 'inconclusive',
                inconclusiveReason: 'provider-rate-limit-429',
                inconclusiveDetail: 'HTTP 429',
                judgeConfigName: 'MJ Bench Judge',
                kTrials: 3,
                indices: { intelligenceIndex: 88, reliabilityPassK: 80, latencyP50Ms: 900, latencyP95Ms: 1400, totalCostUsd: 0.2, valueScore: 80 },
                pillarScores: [],
                targetScores: [{ targetId: 't1', targetName: 'T1', pillarId: 'p1', kind: 'agent', score: 88, passK: 80, latencyP50Ms: 900, latencyP95Ms: 1400, totalCostUsd: 0.2, trialsExecuted: 3, trialsPassed: 3 }],
            }),
            'utf8',
        );

        await fs.writeFile(
            path.join(benchDir, 'leaderboard', 'v11', 'latest.json'),
            JSON.stringify({
                version: '1.0.0',
                generatedAt: '2026-12-23T00:00:00Z',
                latestMjVersion: '6.3.0',
                entries: [
                    {
                        rank: 1,
                        benchmarkRunId: 'run-gemini',
                        configSlug: 'model-gemini-2-5-pro',
                        aiConfigurationName: 'Gemini 2.5 Pro',
                        mjVersion: '6.3.0',
                        gitSha: 'abcdef1',
                        runDate: '2026-12-23T00:00:00Z',
                        runPath: 'runs/6.3.0/gemini.json',
                        intelligenceIndex: 88,
                        reliabilityPassK: 80,
                        latencyP50Ms: 900,
                        latencyP95Ms: 1400,
                        totalCostUsd: 0.2,
                        valueScore: 80,
                        paretoOptimal: true,
                        paretoRank: 1,
                        pillarScores: [],
                        targetScores: [],
                    },
                    {
                        rank: 2,
                        benchmarkRunId: 'run-legacy',
                        configSlug: 'standard',
                        aiConfigurationName: 'Standard',
                        mjVersion: '6.3.0',
                        gitSha: 'abcdef1',
                        runDate: '2026-12-23T00:00:00Z',
                        intelligenceIndex: 80,
                        reliabilityPassK: 75,
                        latencyP50Ms: 1200,
                        latencyP95Ms: 2000,
                        totalCostUsd: 0.4,
                        valueScore: 70,
                        paretoOptimal: false,
                        paretoRank: 2,
                        pillarScores: [],
                        targetScores: [],
                    },
                ],
            }),
            'utf8',
        );

        process.env.MJ_BENCH_DIR = benchDir;
        const op = new TestingGetBenchmarkLeaderboardOperation();
        const res = await op.ExecuteServer(
            { BenchmarkId: 'v11' },
            { provider: makeProvider([]), user: TEST_USER, emitProgress: () => undefined },
        );
        expect(res.Success).toBe(true);
        const entries = res.Output?.Leaderboard?.entries ?? [];
        expect(entries.length).toBe(2);
        expect(entries[0]).toMatchObject({
            configKind: 'single-model',
            vendor: 'Google',
            modelFamily: 'Gemini',
            modelsUsed: ['gemini-2.5-pro'],
            verdict: 'inconclusive',
            inconclusiveReason: 'provider-rate-limit-429',
        });
        expect(entries[1]).toMatchObject({
            configKind: 'blended-config',
            vendor: 'Multi-Vendor',
        });
    });

    it('infers configKind, vendor, modelFamily, and modelsUsed for live DB runs from RunContextDetails and AI Prompt Runs', async () => {
        process.env.MJ_BENCH_DIR = path.join(os.tmpdir(), 'nonexistent-mj-bench-dir-v11');
        const cfgId = 'AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA';
        const suiteId = 'BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB';
        const runView = vi.fn(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: Test Suite Runs') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: '11111111-1111-1111-1111-111111111111',
                            SuiteID: suiteId,
                            Suite: 'MJ Bench — Sage',
                            Status: 'Completed',
                            StartedAt: '2026-12-23T01:00:00Z',
                            PassedTests: 9,
                            FailedTests: 1,
                            TotalTests: 10,
                            TotalCostUSD: 0.25,
                            TotalDurationSeconds: 12,
                            GitCommit: 'abc1234',
                            AgentVersion: '6.3.0',
                            Tags: null,
                            RunContextDetails: JSON.stringify({
                                modelOverrideId: '33333333-3333-3333-3333-333333333333',
                                modelOverrideName: 'Gemini 2.5 Pro',
                                configKind: 'single-model',
                                vendor: 'Google',
                                modelFamily: 'Gemini',
                                resolvedModels: ['Gemini 2.5 Pro'],
                            }),
                        },
                        {
                            ID: '22222222-2222-2222-2222-222222222222',
                            SuiteID: suiteId,
                            Suite: 'MJ Bench — Sage',
                            Status: 'Completed',
                            StartedAt: '2026-12-23T02:00:00Z',
                            PassedTests: 8,
                            FailedTests: 2,
                            TotalTests: 10,
                            TotalCostUSD: 0.35,
                            TotalDurationSeconds: 15,
                            GitCommit: 'abc1234',
                            AgentVersion: '6.3.0',
                            Tags: null,
                            RunContextDetails: JSON.stringify({
                                aiConfigurationId: cfgId,
                                aiConfigurationName: 'Family: Anthropic Claude',
                            }),
                        },
                    ],
                };
            }
            if (params.EntityName === 'MJ: AI Configuration Params') {
                return {
                    Success: true,
                    Results: [
                        { ConfigurationID: cfgId, Name: 'MJBench.ConfigKind', Value: 'model-family' },
                        { ConfigurationID: cfgId, Name: 'MJBench.Vendor', Value: 'Anthropic' },
                        { ConfigurationID: cfgId, Name: 'MJBench.ModelFamily', Value: 'Claude' },
                        { ConfigurationID: cfgId, Name: 'MJBench.PrimaryModels', Value: JSON.stringify(['Claude Opus 4.6', 'Claude Sonnet 4.6']) },
                    ],
                };
            }
            if (params.EntityName === 'MJ: AI Prompt Runs') {
                return {
                    Success: true,
                    Results: [
                        { ConfigurationID: cfgId, Model: 'Claude Opus 4.6' },
                        { ConfigurationID: cfgId, Model: 'Claude Sonnet 4.6' },
                    ],
                };
            }
            return { Success: true, Results: [] };
        });

        const provider = {
            Entities: [
                { Name: 'MJ: Test Suite Runs', GetUserPermisions: () => ({ CanRead: true }) },
                { Name: 'MJ: AI Configuration Params', GetUserPermisions: () => ({ CanRead: true }) },
                { Name: 'MJ: AI Prompt Runs', GetUserPermisions: () => ({ CanRead: true }) },
            ],
            RunView: runView,
        } as unknown as IMetadataProvider;

        const op = new TestingGetBenchmarkLeaderboardOperation();
        const res = await op.ExecuteServer(
            { BenchmarkId: 'live-suite-runs' },
            { provider, user: TEST_USER, emitProgress: () => undefined },
        );

        expect(res.Success).toBe(true);
        const entries = res.Output?.Leaderboard?.entries ?? [];
        const gemini = entries.find((e) => e.configSlug === 'model-gemini-2-5-pro');
        const claude = entries.find((e) => e.configSlug === 'family-anthropic-claude');
        expect(gemini).toMatchObject({
            configKind: 'single-model',
            vendor: 'Google',
            modelFamily: 'Gemini',
            modelsUsed: ['Gemini 2.5 Pro'],
        });
        expect(claude).toMatchObject({
            configKind: 'model-family',
            vendor: 'Anthropic',
            modelFamily: 'Claude',
            modelsUsed: ['Claude Opus 4.6', 'Claude Sonnet 4.6'],
        });
    });
});
