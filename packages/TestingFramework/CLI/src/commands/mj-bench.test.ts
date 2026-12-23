import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BenchmarkDefinition, BenchmarkRunArtifact } from '@memberjunction/testing-engine-base';
import {
    BuildBenchmarkRunRelativePath,
    ComputeBenchmarkIndices,
    ExportBenchmarkRun,
    RegenerateLeaderboards,
} from '@memberjunction/testing-engine';
import * as mjProvider from '../lib/mj-provider';
import { RunView } from '@memberjunction/core';
import {
    BuildTargetScoresFromSuiteResults,
    DeriveKTrialCount,
    FormatComparisonReport,
    FormatLeaderboardTable,
    LoadComparableRun,
    MatchBenchmarkTarget,
    MatchBenchmarkTargetWithSource,
    MJBenchCommand,
    ParseBenchConfigList,
    ResolveBenchRepoRoot,
} from './mj-bench';

function makeDefinition(): BenchmarkDefinition {
    return {
        benchmarkVersion: '1.0.0',
        name: 'MJ Bench Test',
        description: 'Unit test definition',
        judgeConfigName: 'MJ Bench Judge',
        thresholds: {
            maxHeadlineDropPoints: 3,
            failOnTier1Critical: true,
        },
        pillars: [
            {
                id: 'flagship',
                name: 'Flagship',
                weight: 1,
                tier: 1,
                targets: [
                    { id: 'agent-sage', name: 'Sage', kind: 'agent', weight: 1, critical: true },
                ],
            },
        ],
    };
}

function makeArtifact(score: number, slug = 'standard', mjVersion = '6.2.0'): BenchmarkRunArtifact {
    const def = makeDefinition();
    const computed = ComputeBenchmarkIndices(def, [
        {
            targetId: 'agent-sage',
            score,
            passK: score >= 80 ? 100 : 0,
            latencyP50Ms: 900,
            latencyP95Ms: 1800,
            totalCostUsd: 0.4,
            trialsExecuted: 3,
            trialsPassed: score >= 80 ? 3 : 1,
        },
    ]);
    return {
        schemaVersion: '1.0.0',
        benchmarkRunId: `run-${slug}-${score}`,
        benchmarkVersion: '1.0.0',
        mjVersion,
        gitSha: 'abc1234deadbeef',
        runDate: '2026-12-22T12:00:00Z',
        configSlug: slug,
        aiConfigurationName: slug === 'standard' ? 'Standard' : 'Fast',
        judgeConfigName: 'MJ Bench Judge',
        kTrials: 3,
        indices: computed.indices,
        pillarScores: computed.pillarScores,
        targetScores: computed.targetScores,
    };
}

describe('MJBenchCommand & helpers', () => {
    const tempDirs: string[] = [];

    afterEach(() => {
        vi.restoreAllMocks();
        for (const dir of tempDirs.splice(0)) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    function createTempRepo(): string {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-bench-cli-'));
        tempDirs.push(dir);
        fs.mkdirSync(path.join(dir, 'mj-bench', 'definitions'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'mj-bench', 'runs'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'mj-bench', 'leaderboard'), { recursive: true });
        fs.writeFileSync(
            path.join(dir, 'mj-bench', 'definitions', 'mj-bench-v1.0.json'),
            JSON.stringify(makeDefinition(), null, 2),
        );
        return dir;
    }

    it('parses and deduplicates config lists cleanly', () => {
        expect(ParseBenchConfigList(' Fast, Standard , fast, High Power, ')).toEqual([
            'Fast',
            'Standard',
            'High Power',
        ]);
    });

    it('resolves repo root whether given root or mj-bench directory', () => {
        expect(ResolveBenchRepoRoot('/tmp/repo/mj-bench')).toBe(path.resolve('/tmp/repo'));
        expect(ResolveBenchRepoRoot('/tmp/repo')).toBe(path.resolve('/tmp/repo'));
    });

    it('aggregates suite results into target scores', () => {
        const def = makeDefinition();
        const scores = BuildTargetScoresFromSuiteResults(def, [
            {
                suiteRunId: 'sr-1',
                suiteId: 's-1',
                suiteName: 'MJ Bench Flagship',
                status: 'Completed',
                passedTests: 2,
                failedTests: 0,
                totalTests: 2,
                averageScore: 0.9,
                durationMs: 2000,
                totalCost: 0.3,
                startedAt: new Date(),
                completedAt: new Date(),
                testResults: [
                    {
                        testRunId: 'tr-1',
                        testId: 't-1',
                        testName: 'Sage — Greeting',
                        status: 'Passed',
                        score: 0.8,
                        passedChecks: 1,
                        failedChecks: 0,
                        totalChecks: 1,
                        oracleResults: [],
                        targetType: 'Agent',
                        targetLogId: 'ar-1',
                        durationMs: 1000,
                        totalCost: 0.1,
                        startedAt: new Date(),
                        completedAt: new Date(),
                    },
                    {
                        testRunId: 'tr-2',
                        testId: 't-2',
                        testName: 'Sage — Tool Use',
                        status: 'Passed',
                        score: 1.0,
                        passedChecks: 1,
                        failedChecks: 0,
                        totalChecks: 1,
                        oracleResults: [],
                        targetType: 'Agent',
                        targetLogId: 'ar-2',
                        durationMs: 2000,
                        totalCost: 0.2,
                        startedAt: new Date(),
                        completedAt: new Date(),
                    },
                ],
            },
        ]);

        expect(scores.targetScores).toHaveLength(1);
        expect(scores.targetScores[0].targetId).toBe('agent-sage');
        expect(scores.targetScores[0].score).toBe(90);
        expect(scores.targetScores[0].passK).toBe(100);
        expect(scores.targetScores[0].totalCostUsd).toBeCloseTo(0.3);
        expect(scores.unmatchedTests).toEqual([]);
        expect(scores.incompleteTargets).toEqual([]);
    });

    it('matches targets by longest word-boundary match and reports unmatched tests', () => {
        const targets = [
            { id: 'agent-research', name: 'Research Agent', kind: 'agent' as const, weight: 0.25 },
            { id: 'agent-file-research', name: 'File Research Agent', kind: 'agent' as const, weight: 0.25 },
            { id: 'agent-sage', name: 'Sage', kind: 'agent' as const, weight: 0.25 },
            { id: 'prompt-check-sage-intent', name: 'Check Sage Intent', kind: 'prompt' as const, weight: 0.25 },
        ];

        expect(MatchBenchmarkTarget('File Research Agent — PDF synthesis', '', targets)?.id).toBe('agent-file-research');
        expect(MatchBenchmarkTarget('Research Agent — citations', '', targets)?.id).toBe('agent-research');
        expect(MatchBenchmarkTarget('Check Sage Intent', '', targets)?.id).toBe('prompt-check-sage-intent');
        expect(MatchBenchmarkTarget('Check Sage Intent — route billing', '', targets)?.id).toBe('prompt-check-sage-intent');
        expect(MatchBenchmarkTarget('Sage — Greeting', '', targets)?.id).toBe('agent-sage');
        expect(MatchBenchmarkTarget('Message Handling Test', '', targets)).toBeUndefined();
    });

    it('computes pass^k per test, excludes skipped trials, marks incomplete targets, and derives k', () => {
        const def = makeDefinition();
        const suiteResults = [
            {
                suiteRunId: 'sr-k',
                suiteId: 's-1',
                suiteName: 'MJ Bench Flagship',
                status: 'Completed' as const,
                passedTests: 3,
                failedTests: 1,
                totalTests: 5,
                averageScore: 0.75,
                durationMs: 4000,
                totalCost: 0.4,
                startedAt: new Date(),
                completedAt: new Date(),
                testResults: [
                    // Test 1: 2/2 passed (pass^2 = 100%)
                    { testRunId: 'r1', testId: 't-1', testName: 'Sage — T1', status: 'Passed' as const, score: 1, passedChecks: 1, failedChecks: 0, totalChecks: 1, oracleResults: [], targetType: 'Agent', targetLogId: 'a1', durationMs: 1000, totalCost: 0.1, startedAt: new Date(), completedAt: new Date() },
                    { testRunId: 'r2', testId: 't-1', testName: 'Sage — T1', status: 'Passed' as const, score: 1, passedChecks: 1, failedChecks: 0, totalChecks: 1, oracleResults: [], targetType: 'Agent', targetLogId: 'a2', durationMs: 1000, totalCost: 0.1, startedAt: new Date(), completedAt: new Date() },
                    // Test 2: 1/2 passed (pass^2 = 0%)
                    { testRunId: 'r3', testId: 't-2', testName: 'Sage — T2', status: 'Passed' as const, score: 1, passedChecks: 1, failedChecks: 0, totalChecks: 1, oracleResults: [], targetType: 'Agent', targetLogId: 'a3', durationMs: 1000, totalCost: 0.1, startedAt: new Date(), completedAt: new Date() },
                    { testRunId: 'r4', testId: 't-2', testName: 'Sage — T2', status: 'Failed' as const, score: 0, passedChecks: 0, failedChecks: 1, totalChecks: 1, oracleResults: [], targetType: 'Agent', targetLogId: 'a4', durationMs: 1000, totalCost: 0.1, startedAt: new Date(), completedAt: new Date() },
                    // Skipped trial must be excluded from pass^k and k derivation
                    { testRunId: 'r5', testId: 't-2', testName: 'Sage — T2', status: 'Skipped' as const, score: 0, passedChecks: 0, failedChecks: 0, totalChecks: 0, oracleResults: [], targetType: 'Agent', targetLogId: '', durationMs: 0, totalCost: 0, startedAt: new Date(), completedAt: new Date() },
                    // Unmatched test must be recorded
                    { testRunId: 'r6', testId: 't-u', testName: 'Unrelated Helper Check', status: 'Passed' as const, score: 1, passedChecks: 1, failedChecks: 0, totalChecks: 1, oracleResults: [], targetType: 'Agent', targetLogId: 'a6', durationMs: 500, totalCost: 0.05, startedAt: new Date(), completedAt: new Date() },
                ],
            },
        ];

        expect(DeriveKTrialCount(suiteResults)).toBe(2);

        const complete = BuildTargetScoresFromSuiteResults(def, suiteResults, 2);
        expect(complete.targetScores).toHaveLength(1);
        expect(complete.targetScores[0].passK).toBe(50); // avg(100, 0)
        expect(complete.targetScores[0].incomplete).toBeUndefined();
        expect(complete.unmatchedTests).toEqual(['Unrelated Helper Check']);

        const incomplete = BuildTargetScoresFromSuiteResults(def, suiteResults, 3);
        expect(incomplete.targetScores[0].incomplete).toBe(true);
        expect(incomplete.incompleteTargets).toEqual(['agent-sage']);
        expect(incomplete.nameFallbackWarnings.length).toBeGreaterThan(0);
    });

    it('marks a target incomplete when all of its trials are skipped and favors explicit target IDs', () => {
        const def = makeDefinition();
        const result = BuildTargetScoresFromSuiteResults(
            def,
            [
                {
                    suiteRunId: 'sr-skip',
                    suiteId: 's-skip',
                    suiteName: 'Custom Suite',
                    status: 'Completed',
                    passedTests: 0,
                    failedTests: 0,
                    skippedTests: 1,
                    totalTests: 1,
                    averageScore: 0,
                    durationMs: 0,
                    totalCost: 0,
                    startedAt: new Date(),
                    completedAt: new Date(),
                    testResults: [
                        {
                            testRunId: 'tr-skip',
                            testId: 't-skip',
                            testName: 'Opaque Test Title',
                            mjBenchTargetId: 'agent-sage',
                            status: 'Skipped',
                            score: 0,
                            passedChecks: 0,
                            failedChecks: 0,
                            totalChecks: 0,
                            oracleResults: [],
                            targetType: 'Agent',
                            targetLogId: '',
                            durationMs: 0,
                            totalCost: 0,
                            startedAt: new Date(),
                            completedAt: new Date(),
                        },
                    ],
                },
            ],
            1,
        );

        expect(result.incompleteTargets).toEqual(['agent-sage']);
        expect(result.targetScores).toHaveLength(1);
        expect(result.targetScores[0].trialsExecuted).toBe(0);
        expect(result.targetScores[0].incomplete).toBe(true);
        expect(result.nameFallbackWarnings).toEqual([]);

        const explicitMatch = MatchBenchmarkTargetWithSource(
            'Opaque Title',
            '',
            [{ id: 'agent-sage', name: 'Sage', kind: 'agent', weight: 1 }],
            'agent-sage',
        );
        expect(explicitMatch?.source).toBe('explicit-id');
    });

    it('prints dry-run plan without hitting the database', async () => {
        const repo = createTempRepo();
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const cmd = new MJBenchCommand();
        await cmd.Run({
            Configs: 'Fast,Standard',
            K: 3,
            OutputDir: repo,
            DryRun: true,
            MjVersion: '6.2.0',
            GitSha: 'abcdef1234',
        });

        expect(logSpy).toHaveBeenCalledTimes(1);
        expect(logSpy.mock.calls[0][0]).toContain('MJ Bench Dry Run');
        expect(logSpy.mock.calls[0][0]).toContain('Fast, Standard');
    });

    it('regenerates leaderboard table and compares baseline vs candidate', () => {
        const repo = createTempRepo();
        const base = makeArtifact(90, 'standard');
        const bad = makeArtifact(82, 'standard');
        const baseFile = ExportBenchmarkRun(repo, base).absolutePath;
        const badPath = path.join(repo, 'candidate-bad.json');
        fs.writeFileSync(badPath, JSON.stringify(bad, null, 2));

        RegenerateLeaderboards(repo);
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const cmd = new MJBenchCommand();

        const lb = cmd.Leaderboard({ OutputDir: repo, Format: 'table' });
        expect(lb.entries).toHaveLength(1);
        expect(FormatLeaderboardTable(lb)).toContain('Standard');

        const loadedFromLb = LoadComparableRun(path.join(repo, 'mj-bench', 'leaderboard', 'latest.json'), 'standard');
        expect(loadedFromLb.configSlug).toBe('standard');
        expect(() =>
            LoadComparableRun(path.join(repo, 'mj-bench', 'leaderboard', 'latest.json'), 'missing-slug'),
        ).toThrow(/No baseline found for config 'missing-slug'/);

        const code = cmd.Compare({
            Baseline: baseFile,
            Candidate: badPath,
            Definition: path.join(repo, 'mj-bench', 'definitions', 'mj-bench-v1.0.json'),
            Format: 'text',
        });
        expect(code).toBe(1);
        expect(logSpy.mock.calls.some((call) => String(call[0]).includes('FAIL'))).toBe(true);
        expect(
            FormatComparisonReport({
                baselineLabel: 'base',
                candidateLabel: 'cand',
                baselineIntelligenceIndex: 90,
                candidateIntelligenceIndex: 90,
                headlineDeltaPoints: 0,
                maxHeadlineDropPoints: 3,
                failOnTier1Critical: true,
                tier1CriticalRegressions: [],
                perTargetDeltas: [],
                failureReasons: [],
                passed: true,
            }),
        ).toContain('PASS');
    });

    it('preserves truncated, requestedK, SkippedTests=partial, decision models, and --force on Export', async () => {
        const repo = createTempRepo();
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        vi.spyOn(mjProvider, 'InitializeMJProvider').mockResolvedValue(undefined);
        vi.spyOn(mjProvider, 'CloseMJProvider').mockResolvedValue(undefined);
        vi.spyOn(mjProvider, 'GetContextUser').mockResolvedValue({ ID: 'u-1', Name: 'Test' } as never);
        vi.spyOn(mjProvider, 'GetMJProvider').mockReturnValue({} as never);

        const fakeRunView = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Test Suite Runs') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'sr-1',
                                SuiteID: 's-1',
                                Suite: 'MJ Bench',
                                StartedAt: '2026-12-22T12:00:00Z',
                                Status: 'Completed',
                                SkippedTests: 1,
                                RunContextDetails: JSON.stringify({
                                    aiConfigurationId: 'cfg-1',
                                    aiConfigurationName: 'Standard',
                                    mjVersion: '6.2.0',
                                    gitSha: 'abc1234',
                                    benchmarkRunId: 'mjb-export-1',
                                    truncated: true,
                                    truncationReason: 'budget',
                                    requestedK: 3,
                                    resolvedModels: ['Claude Opus 5.5'],
                                    resolvedDecisionModels: ['LLM Decision'],
                                }),
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Test Runs') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'tr-1',
                                TestID: 't-1',
                                TestSuiteRunID: 'sr-1',
                                Test: 'Sage',
                                Status: 'Passed',
                                Score: 0.9,
                                DurationSeconds: 1,
                                CostUSD: 0.1,
                                TargetType: 'Agent',
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Tests') {
                    return {
                        Success: true,
                        Results: [{ ID: 't-1', Configuration: '{"mjBenchTargetId":"agent-sage"}', Tags: null }],
                    };
                }
                if (params.EntityName === 'MJ: AI Configuration Params') {
                    return {
                        Success: true,
                        Results: [{ ConfigurationID: 'cfg-1', Name: 'MJBench.PrimaryModels', Value: '["Claude Opus 5.5"]' }],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as never);

        const cmd = new MJBenchCommand();
        const count = await cmd.Export({ OutputDir: repo, SkipLeaderboard: true });
        expect(count).toBe(1);

        const expectedRel = BuildBenchmarkRunRelativePath({
            mjVersion: '6.2.0',
            runDate: '2026-12-22T12:00:00Z',
            configSlug: 'standard',
            gitSha: 'abc1234',
            benchmarkRunId: 'mjb-export-1-standard',
        });
        const written = JSON.parse(fs.readFileSync(path.join(repo, expectedRel), 'utf8')) as BenchmarkRunArtifact;
        expect(written.status).toBe('partial');
        expect(written.kTrials).toBe(3);
        expect(written.incompleteTargets).toEqual(['agent-sage']);
        expect(written.configMatchVerified).toBe(true);
        expect(written.resolvedDecisionModels).toEqual(['LLM Decision']);

        // Refuses overwrite without Force: true
        await expect(cmd.Export({ OutputDir: repo, SkipLeaderboard: true })).rejects.toThrow(/--force/);
        // Succeeds with Force: true
        await expect(cmd.Export({ OutputDir: repo, SkipLeaderboard: true, Force: true })).resolves.toBe(1);
        expect(logSpy).toHaveBeenCalled();
        fakeRunView.mockRestore();
    });

    it('throws when declared-models query fails and warns on rubric pinnedModelOverride', async () => {
        vi.spyOn(mjProvider, 'GetMJProvider').mockReturnValue({} as never);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: AI Configuration Params') {
                    return { Success: false, ErrorMessage: 'db down' };
                }
                if (params.EntityName === 'MJ: AI Prompt Runs') {
                    return { Success: true, Results: [{ Model: 'Judge Model X' }] };
                }
                return { Success: true, Results: [] };
            }),
        } as never);

        const cmd = new MJBenchCommand();
        await expect(
            (
                cmd as unknown as {
                    loadDeclaredModelsByConfig: (ids: string[], user: unknown) => Promise<unknown>;
                }
            ).loadDeclaredModelsByConfig(['cfg-1'], {}),
        ).rejects.toThrow(/db down/);

        const telemetry = await (
            cmd as unknown as {
                collectJudgeTelemetry: (suites: unknown[], user: unknown) => Promise<{
                    resolvedJudgeModels: string[];
                    judgeModelWarnings: string[];
                }>;
            }
        ).collectJudgeTelemetry(
            [
                {
                    testResults: [
                        {
                            testName: 'Rubric Test',
                            oracleResults: [
                                {
                                    oracleType: 'rubric',
                                    details: {
                                        llmPromptRunIds: ['pr-rubric-1'],
                                        pinnedModelOverride: true,
                                        pinnedModelId: 'hardcoded-model-id',
                                    },
                                },
                            ],
                        },
                    ],
                },
            ],
            {},
        );

        expect(telemetry.resolvedJudgeModels).toEqual(['Judge Model X']);
        expect(telemetry.judgeModelWarnings).toHaveLength(1);
        expect(telemetry.judgeModelWarnings[0]).toContain('hardcoded-model-id');
    });
});
