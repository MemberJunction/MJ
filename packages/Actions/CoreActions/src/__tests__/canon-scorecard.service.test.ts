/**
 * @fileoverview Unit tests for Canon Wave 7 Slice 7.1 U6 Scorecard, Fleet Summary, and Workflow Health.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, WellKnownUserSource, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import { CANON_NEAR_DUPLICATE_SETTING_KEYS } from '@memberjunction/clustering-engine';
import { GraphEngine, type MJGraphEntity } from '@memberjunction/core-entities';
import { RunCanonScorecardForGraph } from '../custom/data/canon-scorecard.service';
import {
    LoadGraphContextItemMetrics,
    LoadLatestFrozenVisibilityTestResult,
} from '../custom/data/canon-scorecard.sources';
import {
    ComputeCanonFleetScorecardSummary,
    RunCanonWorkflowHealthCheck,
} from '../custom/data/canon-workflow-health.service';

const GRAPH_ID = '11111111-1111-4111-8111-111111111111';

describe('CanonScorecardService & WorkflowHealth (Wave 7 Slice 7.1)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('computes all D50 measures, near-duplicate candidates (0 merged), extraction comparison, and D69 unverified precision guard', async () => {
        const cfgSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue();
        const graphSpy = vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue({
            ID: GRAPH_ID,
            Name: 'MJ Canon',
            Status: 'Active',
        } as unknown as MJGraphEntity);
        const filterSpy = vi.spyOn(GraphEngine.Instance, 'FilterNodesForUser').mockResolvedValue(
            new Map() as unknown as Awaited<ReturnType<typeof GraphEngine.Instance.FilterNodesForUser>>,
        );

        const contextItemFilters: string[] = [];
        const provider = {
            Applications: [],
            EntityByName: (name: string) => ({ ID: `ent-${name}`, Name: name }),
            RunView: async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return {
                        Success: true,
                        Results: [
                            { ID: 'c1', Name: 'Annual Recurring Revenue', ConceptType: 'Metric', Status: 'Approved', ApprovalMode: 'Person', Synonyms: '["ARR"]', Description: null },
                            { ID: 'c2', Name: 'Annual Recurring Revenues', ConceptType: 'Metric', Status: 'Approved', ApprovalMode: 'Person', Synonyms: '["ARR"]', Description: null },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: AI Agent Context Items') {
                    contextItemFilters.push(params.ExtraFilter ?? '');
                    return {
                        Success: true,
                        Results: [{ GraphConceptID: 'c1', EventType: 'Cited' }],
                    };
                }
                if (params.EntityName === 'MJ: Tests') {
                    return {
                        Success: true,
                        Results: [{ ID: 'test-it211', Name: 'IT211 - Canon Wave 3: Unified Visibility, Per-Graph Permissions, and Concept Read Security' }],
                    };
                }
                if (params.EntityName === 'MJ: Test Runs') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'tr-it211-1',
                                TestID: 'test-it211',
                                Test: 'IT211 - Canon Wave 3: Unified Visibility, Per-Graph Permissions, and Concept Read Security',
                                Status: 'Passed',
                                PassedChecks: 4,
                                FailedChecks: 0,
                                TotalChecks: 4,
                                CompletedAt: new Date().toISOString(),
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Graph Extraction Evaluation Runs') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'eval-2',
                                GraphID: GRAPH_ID,
                                Tier: 'Strong',
                                PromptHash: 'hash-v2',
                                ConceptRecall: 0.72,
                                EdgeRecall: 0.55,
                                JudgedPrecision: 0.85,
                                JudgedHumanVerified: false, // D69: unverified MUST NOT report TargetMet=true!
                                TotalCostUSD: 3.25,
                                CostUnknown: false,
                                CompletedAt: new Date().toISOString(),
                            },
                            {
                                ID: 'eval-1',
                                GraphID: GRAPH_ID,
                                Tier: 'Strong',
                                PromptHash: 'hash-v1',
                                ConceptRecall: 0.54,
                                EdgeRecall: 0.46,
                                JudgedPrecision: 0.81,
                                JudgedHumanVerified: false,
                                TotalCostUSD: 4.1,
                                CostUnknown: false,
                                CompletedAt: new Date(Date.now() - 86400_000).toISOString(),
                            },
                        ],
                    };
                }
                return { Success: true, Results: [], TotalRowCount: 0 };
            },
        } as unknown as IMetadataProvider;

        try {
            const result = await RunCanonScorecardForGraph(
                {
                    GraphID: GRAPH_ID,
                    PersistRun: false,
                    ExternalMeasurements: {
                        AnswerEval: {
                            QuestionCount: 30,
                            CanonOnAccuracy: 0.9,
                            CanonOffAccuracy: 0.35,
                            CanonOnWinRate: 0.83,
                            CanonOnLossRate: 0.03,
                        },
                        VisibilityLeakCount: 0,
                        LoadTest: {
                            ConceptCount: 250_000,
                            EdgeCount: 2_000_000,
                            FirstLoadMs: 4200,
                            ContextP95Ms: 45,
                            PathSearchP95Ms: 60,
                        },
                    },
                },
                { ID: 'u-1' } as unknown as UserInfo,
                provider,
            );

            expect(result.GraphID).toBe(GRAPH_ID);
            expect(result.UnusedMemberCount).toBe(1); // c2 unused, c1 cited
            expect(result.NearDuplicateReport.MergedCount).toBe(0);
            expect(result.NearDuplicateGroupCount).toBe(1);
            expect(result.ExtractionComparison.LatestRunID).toBe('eval-2');
            expect(result.ExtractionComparison.PriorRunID).toBe('eval-1');
            expect(result.ExtractionComparison.ConceptRecallDelta).toBe(0.18);
            expect(result.ExtractionComparison.PromptHashChanged).toBe(true);

            const byName = new Map(result.Measures.map((m) => [m.MeasureName, m]));
            expect(byName.get('Answer Accuracy (Canon On)')?.TargetMet).toBe(true);
            expect(byName.get('Extraction Concept Recall')?.TargetMet).toBe(true);
            expect(byName.get('Extraction Edge Recall')?.TargetMet).toBe(true);
            // D69 guard: unverified judged precision must NEVER be marked TargetMet=true
            expect(byName.get('Extraction Judged Precision')?.TargetMet).toBeNull();
            expect(byName.get('Policy Approval Reversals')?.TargetMet).toBe(true);
            expect(byName.get('Visibility Leaks')?.TargetMet).toBe(true);
            expect(byName.get('D38 Graph First Load Time')?.TargetMet).toBe(true);
            expect(byName.get('D38 Context Request P95 Latency')?.TargetMet).toBe(true);
            expect(result.OverallHealth).toBe('Yellow'); // 1 near-duplicate group triggers Yellow
            expect(result.SummaryMarkdown).not.toContain('Not measured');

            // Slice 3: Context-items query filters strictly by this graph's approved concept IDs
            expect(contextItemFilters.length).toBeGreaterThanOrEqual(1);
            expect(contextItemFilters[0]).toContain("[GraphConceptID] IN ('c1', 'c2')");

            // Scheduled-style run with no ExternalMeasurements:
            // - Visibility Leaks reads directly from MJ: Test Runs (IT211) -> MeasuredValue=0, TargetMet=true
            // - Answer Quality & D38 Load measures are explicitly marked 'Not owned by the scorecard' and removed from the health rule
            const scheduled = await RunCanonScorecardForGraph(
                { GraphID: GRAPH_ID, PersistRun: false },
                { ID: 'u-1' } as unknown as UserInfo,
                provider,
            );
            const scheduledByName = new Map(scheduled.Measures.map((m) => [m.MeasureName, m]));
            expect(scheduledByName.get('Visibility Leaks')?.MeasuredValue).toBe(0);
            expect(scheduledByName.get('Visibility Leaks')?.TargetMet).toBe(true);
            expect(scheduledByName.get('Visibility Leaks')?.Details['source']).toBe('MJ: Test Runs');
            expect(scheduledByName.get('Answer Accuracy (Canon On)')?.HoldsMerge).toBe(false);
            expect(scheduledByName.get('Answer Accuracy (Canon On)')?.Details['ownership']).toBe('not-owned-by-scorecard');
            expect(scheduledByName.get('D38 Graph First Load Time')?.HoldsMerge).toBe(false);
            expect(scheduledByName.get('D38 Graph First Load Time')?.Details['ownership']).toBe('not-owned-by-scorecard');
            expect(scheduled.SummaryMarkdown).toContain('Not owned by the scorecard:');
            expect(scheduled.SummaryMarkdown).not.toContain('Not measured (hold the merge):');
            expect(scheduled.SummaryMarkdown).toContain('vectors: lexical-hashed-ngrams');
        } finally {
            cfgSpy.mockRestore();
            graphSpy.mockRestore();
            filterSpy.mockRestore();
        }
    });

    it('computes read-time fleet summary and workflow health cleanly', async () => {
        const provider = {
            Applications: [],
            EntityByName: (name: string) => ({ ID: `ent-${name}`, Name: name }),
            RunView: async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Graph Scorecard Runs') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'sc-1',
                                GraphID: GRAPH_ID,
                                CompletedAt: new Date().toISOString(),
                                OverallHealth: 'Green',
                                StaleApprovalCount: 0,
                                UnusedMemberCount: 2,
                                RejectedProposalCount: 1,
                                OpenContradictionCount: 0,
                                GapAlertCount: 3,
                                NearDuplicateGroupCount: 0,
                                PolicyReversalCount: 0,
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Scheduled Jobs') {
                    return { Success: true, Results: [{ ID: 'sj-1', Name: 'Canon Scorecard', Status: 'Disabled' }] };
                }
                return { Success: true, Results: [], TotalRowCount: 0 };
            },
        } as unknown as IMetadataProvider;

        const fleet = await ComputeCanonFleetScorecardSummary({ ID: 'u-1' } as unknown as UserInfo, provider);
        expect(fleet.GraphCount).toBe(1);
        expect(fleet.HealthCounts.Green).toBe(1);
        expect(fleet.Totals.GapAlertCount).toBe(3);

        const health = await RunCanonWorkflowHealthCheck({}, { ID: 'u-1' } as unknown as UserInfo, provider);
        expect(health.OverallHealth).toBe('Green');
        expect(health.Checks.length).toBeGreaterThanOrEqual(4);
    });

    it('redacts SkippedHighFrequencyTokens and concept labels when evaluationUser !== contextUser across both returned and persisted payloads (Finding 1264)', async () => {
        const callerUser = { ID: 'user-steward', Name: 'Steward', Type: 'User' } as unknown as UserInfo;
        const systemUser = { ID: 'user-system', Name: 'System', Type: 'Owner' } as unknown as UserInfo;

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue();
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue({
            ID: GRAPH_ID,
            Name: 'MJ Canon',
            Status: 'Active',
        } as unknown as MJGraphEntity);
        vi.spyOn(GraphEngine.Instance, 'IsGraphAdminUser').mockReturnValue(false);
        vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
        vi.spyOn(GraphEngine.Instance, 'FilterNodesForUser').mockResolvedValue(
            new Map() as unknown as Awaited<ReturnType<typeof GraphEngine.Instance.FilterNodesForUser>>,
        );

        // Build > 50 concepts so the 50-concept shared-token skip floor is exceeded and 'secrettokenalpha' is skipped.
        const conceptRows = [
            { ID: 'c1', Name: 'SecretTokenAlpha Revenue Metric', ConceptType: 'Metric', Status: 'Approved', ApprovalMode: 'Person', Synonyms: '["SecretSyn"]', Description: null },
            { ID: 'c2', Name: 'SecretTokenAlpha Revenue Metrics', ConceptType: 'Metric', Status: 'Approved', ApprovalMode: 'Person', Synonyms: '["SecretSyn"]', Description: null },
            ...Array.from({ length: 52 }, (_v, idx) => ({
                ID: `c-${idx + 3}`,
                Name: `SecretTokenAlpha Unrelated Term${idx + 3} UniqueTag${idx + 3}`,
                ConceptType: 'Term',
                Status: 'Approved',
                ApprovalMode: 'Person',
                Synonyms: '[]',
                Description: null,
            })),
        ];

        const savedRuns: Array<{ ReportJSON: string }> = [];
        const savedMeasures: Array<{ Details: string }> = [];

        const provider = {
            Applications: [],
            EntityByName: (name: string) => ({ ID: `ent-${name}`, Name: name }),
            GetEntityObject: async (entityName: string) => {
                if (entityName === 'MJ: Graph Scorecard Runs') {
                    const run = {
                        ID: 'scorecard-run-1',
                        ReportJSON: '',
                        NewRecord: vi.fn(),
                        Save: vi.fn(async () => {
                            savedRuns.push({ ReportJSON: run.ReportJSON });
                            return true;
                        }),
                    };
                    return run;
                }
                const measure = {
                    ID: `measure-${savedMeasures.length + 1}`,
                    ScorecardRunID: '',
                    MeasureName: '',
                    Details: '',
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        savedMeasures.push({ Details: measure.Details });
                        return true;
                    }),
                };
                return measure;
            },
        } as unknown as IMetadataProvider;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Applications') {
                    return { Success: true, Results: [{ ID: 'app-kh' }] };
                }
                if (params.EntityName === 'MJ: Application Settings') {
                    return {
                        Success: true,
                        Results: [
                            { Name: CANON_NEAR_DUPLICATE_SETTING_KEYS.MaxDirectDbscanConcepts, Value: '4' },
                            { Name: CANON_NEAR_DUPLICATE_SETTING_KEYS.MaxSharedTokenFrequencyRatio, Value: '0.05' },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return { Success: true, Results: conceptRows };
                }
                return { Success: true, Results: [], TotalRowCount: 0 };
            }),
        } as unknown as RunView);

        const result = await RunCanonScorecardForGraph(
            { GraphID: GRAPH_ID, PersistRun: true },
            callerUser,
            provider,
        );

        // Returned report redacts both skipped token strings and concept labels/synonyms
        expect(result.ScorecardRunID).toBe('scorecard-run-1');
        expect(result.NearDuplicateReport.SkippedHighFrequencyTokenCount).toBeGreaterThanOrEqual(1);
        expect(result.NearDuplicateReport.SkippedHighFrequencyTokens).toEqual([]);
        expect(result.NearDuplicateReport.Groups.length).toBeGreaterThanOrEqual(1);
        for (const group of result.NearDuplicateReport.Groups) {
            expect(group.SuggestedReviewNote).not.toContain('SecretTokenAlpha');
            for (const c of group.Concepts) {
                expect(c.Name).toBe('');
                expect(c.Synonyms).toEqual([]);
            }
        }

        // Persisted payload stores the count only and never persists SkippedHighFrequencyTokens or concept labels
        expect(savedRuns).toHaveLength(1);
        const persisted = JSON.parse(savedRuns[0].ReportJSON) as {
            nearDuplicateSummary: Record<string, unknown>;
        };
        expect(persisted.nearDuplicateSummary.SkippedHighFrequencyTokenCount).toBeGreaterThanOrEqual(1);
        expect(persisted.nearDuplicateSummary.SkippedHighFrequencyTokens).toBeUndefined();
        expect(savedRuns[0].ReportJSON).not.toContain('secrettokenalpha');
        expect(savedRuns[0].ReportJSON).not.toContain('SecretTokenAlpha');
        expect(savedMeasures.some((m) => m.Details.includes('SecretTokenAlpha') || m.Details.includes('secrettokenalpha'))).toBe(false);
    });

    it('LoadLatestFrozenVisibilityTestResult revokes stale Passed trust when a newer IT211 run ends in Error or Timeout', async () => {
        const user = { ID: 'u-1', Name: 'Admin', Type: 'Owner' } as unknown as UserInfo;
        const provider = {
            EntityByName: (name: string) => ({ ID: `ent-${name}`, Name: name }),
        } as unknown as IMetadataProvider;
        let capturedRunFilter = '';

        for (const terminalFailureStatus of ['Error', 'Timeout'] as const) {
            vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
                    if (params.EntityName === 'MJ: Tests') {
                        return {
                            Success: true,
                            Results: [{ ID: 'test-it211', Name: 'IT211 - Canon Wave 3 Access Control' }],
                        };
                    }
                    if (params.EntityName === 'MJ: Test Runs') {
                        capturedRunFilter = params.ExtraFilter ?? '';
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: `run-${terminalFailureStatus.toLowerCase()}`,
                                    TestID: 'test-it211',
                                    Test: 'IT211 - Canon Wave 3 Access Control',
                                    Status: terminalFailureStatus,
                                    PassedChecks: 0,
                                    FailedChecks: 1,
                                    TotalChecks: 5,
                                    CompletedAt: '2026-12-08T02:00:00Z',
                                },
                            ],
                        };
                    }
                    return { Success: true, Results: [] };
                }),
            } as unknown as RunView);

            const result = await LoadLatestFrozenVisibilityTestResult(user, provider);
            expect(capturedRunFilter).toContain("'Error'");
            expect(capturedRunFilter).toContain("'Timeout'");
            expect(result).toBeNull();
        }
    });

    it('LoadGraphContextItemMetrics deduplicates and batches > 200 concept IDs via a single RunViews call', async () => {
        const user = { ID: 'u-batch', Name: 'Scorecard Runner', Type: 'User' } as unknown as UserInfo;
        const provider = {
            EntityByName: (name: string) => ({ ID: `ent-${name}`, Name: name }),
        } as unknown as IMetadataProvider;

        // 205 unique concept IDs plus mixed-case duplicates and blank/whitespace entries.
        const uniqueIds = Array.from({ length: 205 }, (_v, idx) =>
            `00000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
        );
        const inputIds = [
            uniqueIds[0],
            uniqueIds[0].toUpperCase(),
            '   ',
            '',
            ...uniqueIds.slice(1),
            uniqueIds[204].toUpperCase(),
        ];

        const runViewSpy = vi.fn();
        const runViewsSpy = vi.fn().mockImplementation(async (paramsList: RunViewParams[]) => {
            expect(paramsList).toHaveLength(2);
            // First batch has 200 unique IDs, second batch has the remaining 5 unique IDs.
            const firstMatches = paramsList[0].ExtraFilter?.match(/'00000000-0000-4000-8000-[0-9]{12}'/g) ?? [];
            const secondMatches = paramsList[1].ExtraFilter?.match(/'00000000-0000-4000-8000-[0-9]{12}'/g) ?? [];
            expect(firstMatches).toHaveLength(200);
            expect(secondMatches).toHaveLength(5);

            return [
                {
                    Success: true,
                    Results: [
                        { GraphConceptID: uniqueIds[0], EventType: 'Injected' },
                        { GraphConceptID: uniqueIds[0], EventType: 'Cited' },
                        { GraphConceptID: uniqueIds[199], EventType: 'Injected' },
                    ],
                },
                {
                    Success: true,
                    Results: [
                        { GraphConceptID: uniqueIds[204].toUpperCase(), EventType: 'Injected' },
                        { GraphConceptID: uniqueIds[204], EventType: 'Cited' },
                    ],
                },
            ];
        });

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: runViewSpy,
            RunViews: runViewsSpy,
        } as unknown as RunView);

        const metrics = await LoadGraphContextItemMetrics(inputIds, '2026-11-18T00:00:00.000Z', user, provider);
        expect(runViewSpy).not.toHaveBeenCalled();
        expect(runViewsSpy).toHaveBeenCalledTimes(1);
        // 3 distinct concepts used (uniqueIds[0], uniqueIds[199], uniqueIds[204]) out of 205 unique approved concepts.
        expect(metrics.UnusedMemberCount).toBe(202);
        // 3 Injected + 2 Cited => sample size 5 (injected + cited), citation share 2 / 5 = 0.4.
        expect(metrics.CitationSampleSize).toBe(5);
        expect(metrics.CitationShare).toBeCloseTo(2 / 5, 5);

        // Fails loudly if any batch in RunViews fails.
        runViewsSpy.mockResolvedValueOnce([
            { Success: true, Results: [] },
            { Success: false, ErrorMessage: 'simulated batch failure', Results: [] },
        ]);
        await expect(
            LoadGraphContextItemMetrics(inputIds, '2026-11-18T00:00:00.000Z', user, provider),
        ).rejects.toThrow('simulated batch failure');
    });
});
