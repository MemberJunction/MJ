import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BenchmarkDefinition, BenchmarkRunArtifact, Leaderboard } from '@memberjunction/testing-engine-base';
import { ExportBenchmarkRun, RegenerateLeaderboards } from '@memberjunction/testing-engine';
import {
    FormatCalibrationReport,
    FormatComparisonReport,
    FormatLeaderboardTable,
    MJBenchCommand,
    ParseBenchTargetList,
} from '../commands/mj-bench';

const tempDirs: string[] = [];

afterEach(() => {
    vi.restoreAllMocks();
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir && fs.existsSync(dir)) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
});

function makeTempBenchRepo(): { root: string; defPath: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-bench-cli-v1-1-'));
    tempDirs.push(root);
    const defDir = path.join(root, 'mj-bench', 'definitions');
    fs.mkdirSync(defDir, { recursive: true });
    const def: BenchmarkDefinition = {
        benchmarkVersion: '1.0.0',
        name: 'MJ Bench Test v1.1',
        description: 'CLI v1.1 unit test definition',
        judgeConfigName: 'MJ Bench Judge',
        thresholds: {
            maxHeadlineDropPoints: 3,
            maxCriticalDropPoints: 2,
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
    const defPath = path.join(defDir, 'mj-bench-v1.0.json');
    fs.writeFileSync(defPath, JSON.stringify(def, null, 2), 'utf8');
    return { root, defPath };
}

function makeArtifact(overrides: Partial<BenchmarkRunArtifact> = {}): BenchmarkRunArtifact {
    return {
        schemaVersion: '1.0.0',
        benchmarkRunId: 'run-1',
        benchmarkVersion: '1.0.0',
        mjVersion: '6.3.0',
        gitSha: 'abcdef1234567',
        runDate: '2026-12-23T00:00:00.000Z',
        configSlug: 'model-gemini-2-5-pro',
        aiConfigurationName: 'Gemini 2.5 Pro',
        configKind: 'single-model',
        vendor: 'Google',
        modelFamily: 'Gemini',
        modelsUsed: ['Gemini 2.5 Pro'],
        judgeConfigName: 'MJ Bench Judge',
        status: 'complete',
        verdict: 'pass',
        coverageRatio: 1,
        kTrials: 3,
        indices: {
            intelligenceIndex: 86.0,
            reliabilityPassK: 80.0,
            latencyP50Ms: 900,
            latencyP95Ms: 1600,
            totalCostUsd: 0.25,
            valueScore: 76.0,
        },
        pillarScores: [
            {
                pillarId: 'flagship',
                pillarName: 'Flagship',
                weight: 1,
                tier: 1,
                intelligenceIndex: 86.0,
                reliabilityPassK: 80.0,
                latencyP50Ms: 900,
                latencyP95Ms: 1600,
                totalCostUsd: 0.25,
                targetCount: 1,
                evaluatedCount: 1,
            },
        ],
        targetScores: [
            {
                targetId: 'agent-sage',
                targetName: 'Sage',
                pillarId: 'flagship',
                kind: 'agent',
                critical: true,
                score: 86.0,
                passK: 80.0,
                latencyP50Ms: 900,
                latencyP95Ms: 1600,
                totalCostUsd: 0.25,
                trialsExecuted: 3,
                trialsPassed: 3,
            },
        ],
        ...overrides,
    };
}

describe('MJBenchCommand v1.1 (--model, --family, calibrate, inconclusive exit 2, --advisory)', () => {
    it('merges and deduplicates comma-separated and repeatable targets via ParseBenchTargetList', () => {
        expect(ParseBenchTargetList('Gemini 2.5 Pro, GPT 5.4', ['gpt 5.4', 'Claude Opus 4.6'])).toEqual([
            'Gemini 2.5 Pro',
            'GPT 5.4',
            'Claude Opus 4.6',
        ]);
    });

    it('prints dry-run plan for --models, --family, --calibrate, and --advisory without touching DB', async () => {
        const { root, defPath } = makeTempBenchRepo();
        const logs: string[] = [];
        vi.spyOn(console, 'log').mockImplementation((msg: unknown) => logs.push(String(msg)));

        const cmd = new MJBenchCommand();
        await cmd.Run({
            Configs: 'Standard',
            Families: 'Google Gemini',
            Models: 'Gemini 2.5 Pro,GPT 5.4',
            K: 3,
            CalibrateRuns: 8,
            Advisory: true,
            Definition: defPath,
            OutputDir: root,
            DryRun: true,
        });

        const output = logs.join('\n');
        expect(output).toContain('Models (2):   Gemini 2.5 Pro, GPT 5.4');
        expect(output).toContain('Family: Google Gemini');
        expect(output).toContain('Calibrate:     8 repeated runs per target');
        expect(output).toContain('Advisory Mode: enabled');
    });

    it('returns exit 0 (pass, advisory, & AllowMissingBaseline NEW), 1 (confirmed regression), and 2 (inconclusive) from Compare()', () => {
        const { root, defPath } = makeTempBenchRepo();
        const logs: string[] = [];
        vi.spyOn(console, 'log').mockImplementation((msg: unknown) => logs.push(String(msg)));

        const baseFile = ExportBenchmarkRun(root, makeArtifact({ benchmarkRunId: 'run-base' })).absolutePath;
        const board = RegenerateLeaderboards(root);
        const regFile = ExportBenchmarkRun(
            root,
            makeArtifact({
                benchmarkRunId: 'run-reg',
                indices: {
                    intelligenceIndex: 74.0,
                    reliabilityPassK: 60.0,
                    latencyP50Ms: 900,
                    latencyP95Ms: 1600,
                    totalCostUsd: 0.25,
                    valueScore: 65.0,
                },
                targetScores: [{ ...makeArtifact().targetScores[0], score: 74.0 }],
            }),
        ).absolutePath;
        const incFile = ExportBenchmarkRun(
            root,
            makeArtifact({
                benchmarkRunId: 'run-inc',
                verdict: 'inconclusive',
                inconclusiveReason: 'provider-rate-limit-429',
                inconclusiveDetail: 'HTTP 429 Too Many Requests',
                indices: {
                    intelligenceIndex: 0,
                    reliabilityPassK: 0,
                    latencyP50Ms: 0,
                    latencyP95Ms: 0,
                    totalCostUsd: 0,
                    valueScore: 0,
                },
                targetScores: [{ ...makeArtifact().targetScores[0], score: 0 }],
            }),
        ).absolutePath;
        const newModelFile = ExportBenchmarkRun(
            root,
            makeArtifact({
                benchmarkRunId: 'run-new-model',
                configSlug: 'model-gpt-5-4',
                aiConfigurationName: 'GPT 5.4',
            }),
        ).absolutePath;

        const cmd = new MJBenchCommand();
        expect(cmd.Compare({ Baseline: baseFile, Candidate: regFile, Definition: defPath })).toBe(1);
        expect(cmd.Compare({ Baseline: baseFile, Candidate: regFile, Definition: defPath, Advisory: true })).toBe(0);
        expect(logs.join('\n')).toContain('ADVISORY REGRESSION');

        logs.length = 0;
        expect(cmd.Compare({ Baseline: baseFile, Candidate: incFile, Definition: defPath, Advisory: true })).toBe(2);
        expect(logs.join('\n')).toContain('INCONCLUSIVE (provider-rate-limit-429)');

        // M3: first-time model with no baseline passes cleanly when AllowMissingBaseline is enabled
        logs.length = 0;
        expect(
            cmd.Compare({
                Baseline: board.latestPath,
                Candidate: newModelFile,
                Definition: defPath,
                AllowMissingBaseline: true,
            }),
        ).toBe(0);
        expect(logs.join('\n')).toContain('NEW (no baseline)');
    });

    it('calibrates empirical variance over 8 offline identical-commit artifacts, excluding inconclusive runs, and rejects mixed commits/configs (H4)', async () => {
        const { root, defPath } = makeTempBenchRepo();
        vi.spyOn(console, 'log').mockImplementation(() => undefined);

        const scores = [85.0, 85.4, 84.8, 85.2, 85.1, 85.3, 84.9, 85.2];
        for (let i = 0; i < scores.length; i++) {
            ExportBenchmarkRun(
                root,
                makeArtifact({
                    benchmarkRunId: `cal-run-${i}`,
                    indices: { ...makeArtifact().indices, intelligenceIndex: scores[i] },
                    targetScores: [{ ...makeArtifact().targetScores[0], score: scores[i] }],
                }),
            );
        }
        ExportBenchmarkRun(
            root,
            makeArtifact({
                benchmarkRunId: 'cal-run-inc',
                verdict: 'inconclusive',
                inconclusiveReason: 'provider-auth-401',
                indices: { ...makeArtifact().indices, intelligenceIndex: 0 },
            }),
        );

        const cmd = new MJBenchCommand();
        const report = await cmd.Calibrate({
            FromDir: path.join(root, 'mj-bench', 'runs'),
            ConfigSlug: 'model-gemini-2-5-pro',
            Definition: defPath,
            OutputDir: root,
        });

        expect(report.calibration.SampleCount).toBe(8);
        expect(report.calibration.ExcludedInconclusiveRuns).toBe(1);
        expect(report.calibration.ThresholdValidated).toBe(true);
        expect(report.calibration.HeadlineFalsePositiveRate).toBe(0);
        expect(report.calibration.CriticalFalsePositiveRate).toBe(0);
        expect(FormatCalibrationReport(report)).toContain('VALIDATED');

        const calDir = path.join(root, 'mj-bench', 'calibration');
        const files = fs.readdirSync(calDir).filter((f) => f.endsWith('.json'));
        expect(files.length).toBe(1);

        // H4: adding an artifact with a different gitSha must cause offline calibration to reject mixed commits
        ExportBenchmarkRun(
            root,
            makeArtifact({
                benchmarkRunId: 'cal-run-other-sha',
                gitSha: '9999999999999',
            }),
        );
        await expect(
            cmd.Calibrate({
                FromDir: path.join(root, 'mj-bench', 'runs'),
                ConfigSlug: 'model-gemini-2-5-pro',
                Definition: defPath,
                OutputDir: root,
            }),
        ).rejects.toThrow(/multiple git commits/i);
    });

    it('renders Kind, Vendor, and [INCONCLUSIVE] columns in FormatLeaderboardTable and FormatComparisonReport', () => {
        const { root } = makeTempBenchRepo();
        ExportBenchmarkRun(root, makeArtifact({ benchmarkRunId: 'run-a' }));
        ExportBenchmarkRun(
            root,
            makeArtifact({
                benchmarkRunId: 'run-b',
                configSlug: 'family-anthropic-claude',
                aiConfigurationName: 'Family: Anthropic Claude',
                configKind: 'model-family',
                vendor: 'Anthropic',
                verdict: 'inconclusive',
                inconclusiveReason: 'judge-error',
            }),
        );
        const board: Leaderboard = RegenerateLeaderboards(root, undefined, { includeInconclusive: true }).latest;
        const table = FormatLeaderboardTable(board);
        expect(table).toContain('Single');
        expect(table).toContain('Google');
        expect(table).toContain('Family');
        expect(table).toContain('Anthropic');
        expect(table).toContain('[INCONCLUSIVE]');

        const cmpText = FormatComparisonReport({
            baselineLabel: 'base',
            candidateLabel: 'cand',
            baselineIntelligenceIndex: 86,
            candidateIntelligenceIndex: 0,
            headlineDeltaPoints: -86,
            maxHeadlineDropPoints: 3,
            maxCriticalDropPoints: 2,
            failOnTier1Critical: true,
            tier1CriticalRegressions: [],
            perTargetDeltas: [],
            failureReasons: ['Inconclusive'],
            passed: false,
            verdict: 'inconclusive',
            exitCode: 2,
            inconclusiveReason: 'provider-server-5xx',
            recommendedAction: 'retry-or-alert-ops',
        });
        expect(cmpText).toContain('INCONCLUSIVE (provider-server-5xx)');
        expect(cmpText).toContain('retry-or-alert-ops');
    });
});
