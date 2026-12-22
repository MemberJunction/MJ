import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BenchmarkDefinition, BenchmarkRunArtifact } from '@memberjunction/testing-engine-base';
import {
    BuildBenchmarkConfigSlug,
    BuildBenchmarkRunRelativePath,
    CompareBenchmarkRuns,
    ComputeBenchmarkIndices,
    ComputeParetoFrontier,
    ExportBenchmarkRun,
    FindBaselineInLeaderboard,
    MJBenchEngine,
    RegenerateLeaderboards,
} from '../mj-bench';
import { BuildBenchmarkContextExtras } from '../engine/TestEngine';

function makeDefinition(): BenchmarkDefinition {
    return {
        benchmarkVersion: '1.0.0',
        name: 'Test Definition',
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
                weight: 0.6,
                tier: 1,
                targets: [
                    { id: 'agent-sage', name: 'Sage', kind: 'agent', weight: 0.5, critical: true },
                    { id: 'agent-research', name: 'Research Agent', kind: 'agent', weight: 0.5, critical: false },
                ],
            },
            {
                id: 'prompts',
                name: 'Prompts',
                weight: 0.4,
                tier: 2,
                targets: [
                    { id: 'prompt-sql', name: 'SQL Query Writer', kind: 'prompt', weight: 1 },
                ],
            },
        ],
    };
}

function makeArtifact(overrides?: Partial<BenchmarkRunArtifact>): BenchmarkRunArtifact {
    const def = makeDefinition();
    const computed = ComputeBenchmarkIndices(def, [
        {
            targetId: 'agent-sage',
            score: 90,
            passK: 85,
            latencyP50Ms: 1200,
            latencyP95Ms: 2400,
            totalCostUsd: 0.4,
            trialsExecuted: 3,
            trialsPassed: 3,
        },
        {
            targetId: 'agent-research',
            score: 80,
            passK: 75,
            latencyP50Ms: 2000,
            latencyP95Ms: 4000,
            totalCostUsd: 0.6,
            trialsExecuted: 3,
            trialsPassed: 2,
        },
        {
            targetId: 'prompt-sql',
            score: 70,
            passK: 60,
            latencyP50Ms: 400,
            latencyP95Ms: 800,
            totalCostUsd: 0.1,
            trialsExecuted: 3,
            trialsPassed: 2,
        },
    ]);

    return {
        schemaVersion: '1.0.0',
        benchmarkRunId: 'run-1',
        benchmarkVersion: '1.0.0',
        mjVersion: '6.2.0',
        gitSha: 'abcdef1234567890',
        runDate: '2026-12-22T12:00:00Z',
        configSlug: 'standard',
        aiConfigurationId: 'A76B1550-A6D8-4491-9EF6-A38A8F660FBC',
        aiConfigurationName: 'Standard',
        judgeConfigName: 'MJ Bench Judge',
        kTrials: 3,
        indices: computed.indices,
        pillarScores: computed.pillarScores,
        targetScores: computed.targetScores,
        ...overrides,
    };
}

describe('MJBenchEngine', () => {
    const tempDirs: string[] = [];

    afterEach(() => {
        for (const dir of tempDirs.splice(0)) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    function createTempRepo(): string {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-bench-test-'));
        tempDirs.push(dir);
        return dir;
    }

    it('computes weighted composite indices, pillar rollups, and value score', () => {
        const def = makeDefinition();
        const result = ComputeBenchmarkIndices(def, [
            { targetId: 'agent-sage', score: 90, passK: 80, latencyP50Ms: 1000, latencyP95Ms: 2000, totalCostUsd: 0.5, trialsExecuted: 3, trialsPassed: 3 },
            { targetId: 'agent-research', score: 70, passK: 60, latencyP50Ms: 2000, latencyP95Ms: 4000, totalCostUsd: 0.5, trialsExecuted: 3, trialsPassed: 2 },
            { targetId: 'prompt-sql', score: 50, passK: 40, latencyP50Ms: 500, latencyP95Ms: 1000, totalCostUsd: 0.1, trialsExecuted: 3, trialsPassed: 1 },
        ]);

        // Flagship = (90+70)/2 = 80 (w=0.6), Prompts = 50 (w=0.4) => 48 + 20 = 68
        expect(result.indices.intelligenceIndex).toBe(68);
        // PassK = 70*0.6 + 40*0.4 = 58
        expect(result.indices.reliabilityPassK).toBe(58);
        expect(result.indices.totalCostUsd).toBe(1.1);
        expect(result.indices.valueScore).toBeGreaterThan(0);
        expect(result.pillarScores).toHaveLength(2);
        expect(result.pillarScores[0].intelligenceIndex).toBe(80);
        expect(result.pillarScores[1].intelligenceIndex).toBe(50);
    });

    it('normalizes config slugs and builds canonical relative paths', () => {
        expect(BuildBenchmarkConfigSlug('MJ Bench: Gemini Frontier')).toBe('gemini-frontier');
        expect(BuildBenchmarkConfigSlug('High Power')).toBe('high-power');
        expect(
            BuildBenchmarkRunRelativePath({
                mjVersion: '6.2.0',
                runDate: '2026-12-22T18:30:00Z',
                configSlug: 'MJ Bench: Claude Frontier',
                gitSha: '1234567890abcdef',
            }),
        ).toBe('mj-bench/runs/6.2.0/2026-12-22_claude-frontier_1234567.json');
    });

    it('computes multi-layer Pareto frontier ranks correctly', () => {
        const ranked = ComputeParetoFrontier([
            { name: 'cheap-low', intelligenceIndex: 60, totalCostUsd: 0.2 },
            { name: 'mid-best', intelligenceIndex: 80, totalCostUsd: 0.5 },
            { name: 'dominated', intelligenceIndex: 75, totalCostUsd: 0.8 },
            { name: 'frontier-high', intelligenceIndex: 92, totalCostUsd: 2.0 },
        ]);

        const byName = new Map(ranked.map((r) => [r.name, r]));
        expect(byName.get('cheap-low')?.paretoOptimal).toBe(true);
        expect(byName.get('cheap-low')?.paretoRank).toBe(1);
        expect(byName.get('mid-best')?.paretoOptimal).toBe(true);
        expect(byName.get('frontier-high')?.paretoOptimal).toBe(true);
        expect(byName.get('dominated')?.paretoOptimal).toBe(false);
        expect(byName.get('dominated')?.paretoRank).toBe(2);
    });

    it('exports artifacts atomically and regenerates latest & history leaderboards', () => {
        const repoRoot = createTempRepo();
        const engine = new MJBenchEngine();

        const run1 = makeArtifact({
            benchmarkRunId: 'run-v61-fast',
            mjVersion: '6.1.0',
            runDate: '2026-12-10T10:00:00Z',
            configSlug: 'fast',
            aiConfigurationName: 'Fast',
            gitSha: '1111111aaaa',
            indices: { intelligenceIndex: 70, reliabilityPassK: 65, latencyP50Ms: 500, latencyP95Ms: 900, totalCostUsd: 0.2, valueScore: 146 },
        });
        const run2 = makeArtifact({
            benchmarkRunId: 'run-v62-fast',
            mjVersion: '6.2.0',
            runDate: '2026-12-22T10:00:00Z',
            configSlug: 'fast',
            aiConfigurationName: 'Fast',
            gitSha: '2222222bbbb',
            indices: { intelligenceIndex: 74, reliabilityPassK: 70, latencyP50Ms: 480, latencyP95Ms: 880, totalCostUsd: 0.25, valueScore: 136 },
        });
        const run3 = makeArtifact({
            benchmarkRunId: 'run-v62-frontier',
            mjVersion: '6.2.0',
            runDate: '2026-12-22T11:00:00Z',
            configSlug: 'gemini-frontier',
            aiConfigurationName: 'MJ Bench: Gemini Frontier',
            gitSha: '2222222bbbb',
            indices: { intelligenceIndex: 91, reliabilityPassK: 88, latencyP50Ms: 1400, latencyP95Ms: 2600, totalCostUsd: 1.5, valueScore: 75 },
        });

        const exp1 = engine.ExportBenchmarkRun(repoRoot, run1);
        engine.ExportBenchmarkRun(repoRoot, run2);
        engine.ExportBenchmarkRun(repoRoot, run3);

        expect(fs.existsSync(exp1.absolutePath)).toBe(true);
        const regen = engine.RegenerateLeaderboards(repoRoot, '2026-12-22T12:00:00Z');
        expect(regen.runCount).toBe(3);
        expect(regen.latest.latestMjVersion).toBe('6.2.0');
        expect(regen.latest.entries).toHaveLength(2);
        expect(regen.latest.entries[0].configSlug).toBe('gemini-frontier');
        expect(regen.latest.entries[0].rank).toBe(1);
        expect(regen.latest.entries[0].paretoOptimal).toBe(true);
        expect(regen.history.entries).toHaveLength(3);
        expect(FindBaselineInLeaderboard(regen.latest, 'fast')?.benchmarkRunId).toBe('run-v62-fast');
    });

    it('enforces maxHeadlineDropPoints and failOnTier1Critical thresholds', () => {
        const baseline = makeArtifact();
        const headlineDrop = makeArtifact({
            indices: { ...baseline.indices, intelligenceIndex: baseline.indices.intelligenceIndex - 4.5 },
        });
        const criticalRegress = makeArtifact({
            targetScores: baseline.targetScores.map((t) =>
                t.targetId === 'agent-sage' ? { ...t, score: t.score - 2 } : t,
            ),
        });
        const minorPass = makeArtifact({
            indices: { ...baseline.indices, intelligenceIndex: baseline.indices.intelligenceIndex - 1.0 },
        });

        const dropResult = CompareBenchmarkRuns(baseline, headlineDrop, {
            maxHeadlineDropPoints: 3,
            failOnTier1Critical: true,
        });
        expect(dropResult.passed).toBe(false);
        expect(dropResult.headlineDeltaPoints).toBe(-4.5);

        const critResult = CompareBenchmarkRuns(baseline, criticalRegress, {
            maxHeadlineDropPoints: 3,
            failOnTier1Critical: true,
        });
        expect(critResult.passed).toBe(false);
        expect(critResult.tier1CriticalRegressions).toHaveLength(1);
        expect(critResult.tier1CriticalRegressions[0].targetId).toBe('agent-sage');

        const passResult = CompareBenchmarkRuns(baseline, minorPass, {
            maxHeadlineDropPoints: 3,
            failOnTier1Critical: true,
        });
        expect(passResult.passed).toBe(true);
    });

    it('stamps AI configuration provenance into RunContextExtras without mutation', () => {
        const baseExtras = { MachineProfileKey: 'mac-arm64' };
        const merged = BuildBenchmarkContextExtras({
            RunContextExtras: baseExtras,
            aiConfigurationId: 'cfg-123',
            aiConfigurationName: 'Standard',
            mjVersion: '6.2.0',
            gitSha: 'abc1234',
            benchmarkRunId: 'bench-1',
        });

        expect(merged).toEqual({
            MachineProfileKey: 'mac-arm64',
            aiConfigurationId: 'cfg-123',
            aiConfigurationName: 'Standard',
            mjVersion: '6.2.0',
            gitSha: 'abc1234',
            benchmarkRunId: 'bench-1',
        });
        expect(baseExtras).toEqual({ MachineProfileKey: 'mac-arm64' });
        expect(BuildBenchmarkContextExtras({})).toBeUndefined();
    });
});
