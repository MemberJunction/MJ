import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BenchmarkDefinition, BenchmarkRunArtifact } from '@memberjunction/testing-engine-base';
import { vi } from 'vitest';
import {
    BuildBenchmarkConfigSlug,
    BuildBenchmarkRunRelativePath,
    CompareBenchmarkRuns,
    ComputeBenchmarkIndices,
    ComputeParetoFrontier,
    DEFAULT_MAX_CRITICAL_DROP_POINTS,
    ExportBenchmarkRun,
    ExtractMJBenchTargetId,
    FindBaselineInLeaderboard,
    MJBenchEngine,
    RegenerateLeaderboards,
    VerifyBenchmarkConfigMatch,
} from '../mj-bench';
import { BuildBenchmarkContextExtras } from '../engine/TestEngine';
import { BaseTestDriver } from '../drivers/BaseTestDriver';
import { AgentEvalDriver } from '../drivers/AgentEvalDriver';
import { BuildDecisionEvalParams, BuildDiscoveryDecisionParams } from '../drivers/DecisionEvalDriver';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import type { MJTestEntity } from '@memberjunction/core-entities';
import type { UserInfo } from '@memberjunction/core';
import type { DriverExecutionContext, DriverExecutionResult } from '../types';

class TimeoutProbeDriver extends BaseTestDriver {
    public async Execute(_context: DriverExecutionContext): Promise<DriverExecutionResult> {
        throw new Error('not used');
    }
    public ResolveTimeout(
        test: MJTestEntity,
        config?: { maxExecutionTime?: number },
        override?: Record<string, unknown>,
    ): number {
        return this.getEffectiveTimeout(test, config, override);
    }
}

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

    it('normalizes config slugs, disambiguates run filenames with runId8, and refuses mismatched overwrites', () => {
        expect(BuildBenchmarkConfigSlug('MJ Bench: Gemini Frontier')).toBe('gemini-frontier');
        expect(BuildBenchmarkConfigSlug('High Power')).toBe('high-power');
        const pathA = BuildBenchmarkRunRelativePath({
            mjVersion: '6.2.0',
            runDate: '2026-12-22T18:30:00Z',
            configSlug: 'MJ Bench: Claude Frontier',
            gitSha: '1234567890abcdef',
            benchmarkRunId: 'mjb-run-alpha',
        });
        const pathB = BuildBenchmarkRunRelativePath({
            mjVersion: '6.2.0',
            runDate: '2026-12-22T18:30:00Z',
            configSlug: 'MJ Bench: Claude Frontier',
            gitSha: '1234567890abcdef',
            benchmarkRunId: 'mjb-run-beta',
        });
        expect(pathA).toMatch(/^mj-bench\/runs\/6\.2\.0\/2026-12-22_claude-frontier_1234567_[a-f0-9]{8}\.json$/);
        expect(pathB).toMatch(/^mj-bench\/runs\/6\.2\.0\/2026-12-22_claude-frontier_1234567_[a-f0-9]{8}\.json$/);
        expect(pathA).not.toBe(pathB);

        const repoRoot = createTempRepo();
        const artA = makeArtifact({ benchmarkRunId: 'mjb-run-alpha' });
        const exported = ExportBenchmarkRun(repoRoot, artA);
        // Re-exporting the same benchmarkRunId is idempotent
        expect(() => ExportBenchmarkRun(repoRoot, artA)).not.toThrow();
        // Tampering existing file with a different benchmarkRunId must fail
        fs.writeFileSync(
            exported.absolutePath,
            JSON.stringify({ ...artA, benchmarkRunId: 'different-run-id' }, null, 2),
        );
        expect(() => ExportBenchmarkRun(repoRoot, artA)).toThrow(/Refusing to overwrite/i);
        // Corrupt/missing benchmarkRunId also refuses overwrite unless force is true
        fs.writeFileSync(exported.absolutePath, '{ not valid json', 'utf8');
        expect(() => ExportBenchmarkRun(repoRoot, artA)).toThrow(/Refusing to overwrite/i);
        expect(() => ExportBenchmarkRun(repoRoot, artA, { force: true })).not.toThrow();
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
        expect(FindBaselineInLeaderboard(regen.latest, 'nonexistent-config')).toBeNull();
    });

    it('scores missing targets as 0, records coverageRatio/status, and excludes partial runs from latest.json', () => {
        const repoRoot = createTempRepo();
        const def = makeDefinition();

        // Only evaluate agent-sage (weight 0.5 of flagship 0.6 => 0.30 of total)
        const partial = ComputeBenchmarkIndices(def, [
            { targetId: 'agent-sage', score: 100, passK: 100, latencyP50Ms: 500, latencyP95Ms: 800, totalCostUsd: 0.2, trialsExecuted: 3, trialsPassed: 3 },
        ]);
        expect(partial.status).toBe('partial');
        expect(partial.coverageRatio).toBe(0.3);
        // Must NOT renormalize to 100! 100 * 0.5 * 0.6 = 30
        expect(partial.indices.intelligenceIndex).toBe(30);
        expect(partial.indices.reliabilityPassK).toBe(30);

        const partialArtifact = makeArtifact({
            benchmarkRunId: 'run-partial',
            configSlug: 'partial-cfg',
            aiConfigurationName: 'Partial',
            status: partial.status,
            coverageRatio: partial.coverageRatio,
            indices: partial.indices,
            pillarScores: partial.pillarScores,
            targetScores: partial.targetScores,
        });
        const completeArtifact = makeArtifact({
            benchmarkRunId: 'run-complete',
            configSlug: 'complete-cfg',
            aiConfigurationName: 'Complete',
            status: 'complete',
            coverageRatio: 1,
        });
        ExportBenchmarkRun(repoRoot, partialArtifact);
        ExportBenchmarkRun(repoRoot, completeArtifact);

        const defaultRegen = RegenerateLeaderboards(repoRoot);
        expect(defaultRegen.latest.entries.map((e) => e.configSlug)).toEqual(['complete-cfg']);
        expect(defaultRegen.history.entries).toHaveLength(2);

        const withPartial = RegenerateLeaderboards(repoRoot, undefined, { includePartial: true });
        expect(withPartial.latest.entries).toHaveLength(2);
    });

    it('throws when comparing a run against itself and fails when baseline or critical targets are missing', () => {
        const baseline = makeArtifact({ benchmarkRunId: 'run-base' });
        expect(() =>
            CompareBenchmarkRuns(baseline, makeArtifact({ benchmarkRunId: 'run-base' }), {
                maxHeadlineDropPoints: 3,
                failOnTier1Critical: true,
            }),
        ).toThrow(/against itself/i);

        const missingCandidate = makeArtifact({
            benchmarkRunId: 'run-cand-missing',
            targetScores: baseline.targetScores.filter((t) => t.targetId !== 'agent-sage'),
        });
        const missingResult = CompareBenchmarkRuns(baseline, missingCandidate, {
            maxHeadlineDropPoints: 3,
            failOnTier1Critical: true,
        });
        expect(missingResult.passed).toBe(false);
        expect(missingResult.missingTargets).toContain('agent-sage');
        expect(missingResult.failureReasons.some((r) => r.includes('missing required'))).toBe(true);
    });

    it('verifies resolved models against declared MJ Bench config models and leaves unconfigured undefined', () => {
        expect(
            VerifyBenchmarkConfigMatch({
                aiConfigurationName: 'Empty Config',
                primaryModels: [],
                fallbackModels: [],
                resolvedModels: [],
            }),
        ).toEqual({ verified: undefined, warnings: [] });

        expect(
            VerifyBenchmarkConfigMatch({
                aiConfigurationName: 'MJ Bench: Claude Frontier',
                primaryModels: ['Claude Opus 5.5', 'Claude Fable 5.2'],
                resolvedModels: ['Claude Opus 5.5'],
            }),
        ).toEqual({ verified: true, warnings: [] });

        const mismatch = VerifyBenchmarkConfigMatch({
            aiConfigurationName: 'MJ Bench: Claude Frontier',
            primaryModels: ['Claude Opus 5.5', 'Claude Fable 5.2'],
            resolvedModels: ['Gemini 4 Carbon'],
        });
        expect(mismatch.verified).toBe(false);
        expect(mismatch.warnings[0]).toContain('Gemini 4 Carbon');

        const missing = VerifyBenchmarkConfigMatch({
            aiConfigurationName: 'MJ Bench: Claude Frontier',
            primaryModels: ['Claude Opus 5.5'],
            resolvedModels: [],
        });
        expect(missing.verified).toBe(false);

        // Decision-type models must never mismatch chat PrimaryModels when DecisionModels is undeclared
        expect(
            VerifyBenchmarkConfigMatch({
                aiConfigurationName: 'MJ Bench: Claude Frontier',
                primaryModels: ['Claude Opus 5.5'],
                resolvedModels: [],
                resolvedDecisionModels: ['LLM Decision'],
            }),
        ).toEqual({ verified: undefined, warnings: [] });

        expect(
            VerifyBenchmarkConfigMatch({
                aiConfigurationName: 'MJ Bench: Claude Frontier',
                primaryModels: ['Claude Opus 5.5'],
                resolvedModels: ['Claude Opus 5.5'],
                resolvedDecisionModels: ['Jev'],
            }),
        ).toEqual({ verified: true, warnings: [] });

        const decisionMismatch = VerifyBenchmarkConfigMatch({
            aiConfigurationName: 'MJ Bench: Claude Frontier',
            primaryModels: ['Claude Opus 5.5'],
            decisionModels: ['LLM Decision'],
            resolvedModels: ['Claude Opus 5.5'],
            resolvedDecisionModels: ['Gemini Decision 2'],
        });
        expect(decisionMismatch.verified).toBe(false);
        expect(decisionMismatch.warnings[0]).toContain('Gemini Decision 2');
    });

    it('enforces configMatchVerified === false, status partial, and incomplete targets in compare and leaderboard', () => {
        const repoRoot = createTempRepo();
        const baseline = makeArtifact({ benchmarkRunId: 'run-base-ok', configMatchVerified: true, status: 'complete' });
        const unverifiedMismatch = makeArtifact({
            benchmarkRunId: 'run-mismatch',
            configSlug: 'mismatch-cfg',
            configMatchVerified: false,
            status: 'complete',
        });
        const unconfigured = makeArtifact({
            benchmarkRunId: 'run-unconfigured',
            configSlug: 'unconfigured-cfg',
            status: 'complete',
        });
        const partialCand = makeArtifact({
            benchmarkRunId: 'run-partial-cand',
            status: 'partial',
            targetScores: baseline.targetScores.map((t, i) => (i === 0 ? { ...t, incomplete: true } : t)),
            incompleteTargets: [baseline.targetScores[0].targetId],
        });

        const mismatchCompare = CompareBenchmarkRuns(baseline, unverifiedMismatch, {
            maxHeadlineDropPoints: 3,
            failOnTier1Critical: true,
        });
        expect(mismatchCompare.passed).toBe(false);
        expect(mismatchCompare.failureReasons.some((r) => r.includes('configMatchVerified is false'))).toBe(true);

        const partialCompare = CompareBenchmarkRuns(baseline, partialCand, {
            maxHeadlineDropPoints: 3,
            failOnTier1Critical: true,
        });
        expect(partialCompare.passed).toBe(false);
        expect(partialCompare.failureReasons.some((r) => r.includes("status 'partial'"))).toBe(true);
        expect(partialCompare.failureReasons.some((r) => r.includes('incomplete target'))).toBe(true);

        ExportBenchmarkRun(repoRoot, baseline);
        ExportBenchmarkRun(repoRoot, unverifiedMismatch);
        ExportBenchmarkRun(repoRoot, unconfigured);
        const defaultBoard = RegenerateLeaderboards(repoRoot);
        expect(defaultBoard.latest.entries.map((e) => e.configSlug).sort()).toEqual(['standard', 'unconfigured-cfg']);
        const withUnverified = RegenerateLeaderboards(repoRoot, undefined, { includeUnverified: true });
        expect(withUnverified.latest.entries).toHaveLength(3);
    });

    it('extracts explicit MJ Bench target IDs from Configuration JSON and Tags', () => {
        expect(ExtractMJBenchTargetId(JSON.stringify({ mjBenchTargetId: 'agent-sage' }), null)).toBe('agent-sage');
        expect(ExtractMJBenchTargetId(null, JSON.stringify(['smoke', 'mj-bench:prompt-repair-json']))).toBe(
            'prompt-repair-json',
        );
        expect(ExtractMJBenchTargetId(null, 'smoke, mj-bench:agent-research')).toBe('agent-research');
        expect(ExtractMJBenchTargetId('{}', '["unrelated"]')).toBeUndefined();
    });

    it('threads aiConfigurationId into DecisionEvalDriver param builders', () => {
        const prompt = { ID: 'p-1', Name: 'Default Decision' } as unknown as MJAIPromptEntityExtended;
        const user = { ID: 'u-1', Name: 'Eval User' } as unknown as UserInfo;
        const routingParams = BuildDecisionEvalParams(
            { decision: 'routing', stateLayout: 'prose', oracles: [{ type: 'exact-match', weight: 1 }] },
            {
                Message: 'hello',
                ContinuityAgentId: 'a-1',
                Participants: [
                    { Agent: { ID: 'a-1', Name: 'Agent A', Description: 'A' }, LastReply: 'Hi from A' },
                    { Agent: { ID: 'a-2', Name: 'Agent B', Description: 'B' }, LastReply: 'Hi from B' },
                ],
                ConversationManager: null,
                RecentTurns: ['User: hi'],
                ArtifactVersions: [],
                AllowedAgentIDs: null,
            },
            prompt,
            { contextUser: user, options: { aiConfigurationId: 'cfg-dec-1' } },
            15_000,
        );
        expect(routingParams.configurationId).toBe('cfg-dec-1');
        expect(routingParams.timeoutMS).toBe(15_000);

        const discoveryParams = BuildDiscoveryDecisionParams(
            { decision: 'agent-discovery', baseline: false, oracles: [{ type: 'exact-match', weight: 1 }] },
            'Find me a dashboard',
            [
                { ID: 'a-1', Name: 'Dashboards Expert', Description: 'Builds dashboards' },
                { ID: 'a-2', Name: 'Sage', Description: 'General assistant' },
            ],
            prompt,
            { contextUser: user, options: { aiConfigurationId: 'cfg-disc-2' } },
            20_000,
        );
        expect(discoveryParams.configurationId).toBe('cfg-disc-2');
        expect(discoveryParams.timeoutMS).toBe(20_000);
    });

    it('recursively walks Sub-Agent steps with cycle guard and excludes Compaction in AgentEvalDriver', async () => {
        const driver = new AgentEvalDriver();
        const user = { ID: 'u-1', Name: 'Eval' } as unknown as UserInfo;
        const queries: string[] = [];
        const mockProvider = {
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                queries.push(`${params.EntityName}:${params.ExtraFilter ?? ''}`);
                if (params.EntityName === 'MJ: AI Agent Run Steps') {
                    if (params.ExtraFilter?.includes("'run-root'")) {
                        return {
                            Success: true,
                            Results: [
                                { StepType: 'Prompt', TargetLogID: 'pr-root' },
                                { StepType: 'Sub-Agent', TargetLogID: 'run-child' },
                            ],
                        };
                    }
                    if (params.ExtraFilter?.includes("'run-child'")) {
                        return {
                            Success: true,
                            Results: [
                                { StepType: 'Prompt', TargetLogID: 'pr-child' },
                                { StepType: 'Sub-Agent', TargetLogID: 'run-root' }, // cycle!
                            ],
                        };
                    }
                    return { Success: true, Results: [] };
                }
                if (params.EntityName === 'MJ: AI Prompt Runs') {
                    return {
                        Success: true,
                        Results: [{ Model: 'Claude Opus 5.5' }, { Model: 'Claude Fable 5.2' }],
                    };
                }
                return { Success: true, Results: [] };
            }),
        };

        const models = await (
            driver as unknown as {
                collectResolvedModelsFromAgentRuns: (
                    ids: readonly string[],
                    contextUser: UserInfo,
                    provider: unknown,
                ) => Promise<string[]>;
            }
        ).collectResolvedModelsFromAgentRuns(['run-root'], user, mockProvider);

        expect(models).toEqual(['Claude Opus 5.5', 'Claude Fable 5.2']);
        expect(queries.some((q) => q.includes('Compaction'))).toBe(false);
        expect(queries.filter((q) => q.startsWith('MJ: AI Agent Run Steps:'))).toHaveLength(2);
    });

    it('warns and returns empty resolvedModels when a recursive Sub-Agent step query fails', async () => {
        const driver = new AgentEvalDriver();
        const user = { ID: 'user-1', Name: 'Test' } as UserInfo;
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const failingProvider = {
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: AI Agent Run Steps') {
                    if (params.ExtraFilter?.includes("'run-root'")) {
                        return {
                            Success: true,
                            Results: [
                                { StepType: 'Prompt', TargetLogID: 'pr-root' },
                                { StepType: 'Sub-Agent', TargetLogID: 'run-child' },
                            ],
                        };
                    }
                    return { Success: false, ErrorMessage: 'simulated DB error' };
                }
                return { Success: true, Results: [{ Model: 'Claude Opus 5.5' }] };
            }),
        };

        const models = await (
            driver as unknown as {
                collectResolvedModelsFromAgentRuns: (
                    ids: readonly string[],
                    contextUser: UserInfo,
                    provider: unknown,
                ) => Promise<string[]>;
            }
        ).collectResolvedModelsFromAgentRuns(['run-root'], user, failingProvider);

        expect(models).toEqual([]);
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Model verification incomplete'));
        warnSpy.mockRestore();
    });

    it('prioritizes runtime configOverride.maxExecutionTimeMs in BaseTestDriver.getEffectiveTimeout', () => {
        const driver = new TimeoutProbeDriver();
        const test = { MaxExecutionTimeMS: 15_000 } as unknown as MJTestEntity;
        expect(driver.ResolveTimeout(test, { maxExecutionTime: 25_000 }, { maxExecutionTimeMs: 42_000 })).toBe(42_000);
        expect(driver.ResolveTimeout(test, { maxExecutionTime: 25_000 }, undefined)).toBe(25_000);
        expect(driver.ResolveTimeout(test, undefined, undefined)).toBe(15_000);
    });

    it('enforces maxHeadlineDropPoints, maxCriticalDropPoints, and failOnTier1Critical thresholds', () => {
        expect(DEFAULT_MAX_CRITICAL_DROP_POINTS).toBe(2.0);
        const baseline = makeArtifact({ benchmarkRunId: 'run-baseline' });
        const headlineDrop = makeArtifact({
            benchmarkRunId: 'run-headline-drop',
            indices: { ...baseline.indices, intelligenceIndex: baseline.indices.intelligenceIndex - 4.5 },
        });
        const criticalNoise = makeArtifact({
            benchmarkRunId: 'run-crit-noise',
            targetScores: baseline.targetScores.map((t) =>
                t.targetId === 'agent-sage' ? { ...t, score: t.score - 1.5 } : t,
            ),
        });
        const criticalRegress = makeArtifact({
            benchmarkRunId: 'run-crit-regress',
            targetScores: baseline.targetScores.map((t) =>
                t.targetId === 'agent-sage' ? { ...t, score: t.score - 2.5 } : t,
            ),
        });
        const minorPass = makeArtifact({
            benchmarkRunId: 'run-minor-pass',
            indices: { ...baseline.indices, intelligenceIndex: baseline.indices.intelligenceIndex - 1.0 },
        });

        const dropResult = CompareBenchmarkRuns(baseline, headlineDrop, {
            maxHeadlineDropPoints: 3,
            failOnTier1Critical: true,
        });
        expect(dropResult.passed).toBe(false);
        expect(dropResult.headlineDeltaPoints).toBe(-4.5);

        const noiseResult = CompareBenchmarkRuns(baseline, criticalNoise, {
            maxHeadlineDropPoints: 3,
            maxCriticalDropPoints: 2,
            failOnTier1Critical: true,
        });
        expect(noiseResult.passed).toBe(true);
        expect(noiseResult.tier1CriticalRegressions).toHaveLength(0);

        const critResult = CompareBenchmarkRuns(baseline, criticalRegress, {
            maxHeadlineDropPoints: 3,
            failOnTier1Critical: true,
        });
        expect(critResult.passed).toBe(false);
        expect(critResult.maxCriticalDropPoints).toBe(2.0);
        expect(critResult.tier1CriticalRegressions).toHaveLength(1);
        expect(critResult.tier1CriticalRegressions[0].targetId).toBe('agent-sage');

        const strictZero = CompareBenchmarkRuns(baseline, criticalNoise, {
            maxHeadlineDropPoints: 3,
            maxCriticalDropPoints: 0,
            failOnTier1Critical: true,
        });
        expect(strictZero.passed).toBe(false);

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
            judgeConfigurationId: 'judge-456',
            judgeConfigurationName: 'MJ Bench Judge',
            mjVersion: '6.2.0',
            gitSha: 'abc1234',
            benchmarkRunId: 'bench-1',
            repeatCountOverride: 3,
        });

        expect(merged).toEqual({
            MachineProfileKey: 'mac-arm64',
            aiConfigurationId: 'cfg-123',
            aiConfigurationName: 'Standard',
            judgeConfigurationId: 'judge-456',
            judgeConfigurationName: 'MJ Bench Judge',
            mjVersion: '6.2.0',
            gitSha: 'abc1234',
            benchmarkRunId: 'bench-1',
            requestedK: 3,
        });
        expect(baseExtras).toEqual({ MachineProfileKey: 'mac-arm64' });
        expect(BuildBenchmarkContextExtras({})).toBeUndefined();
    });
});
