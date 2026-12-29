/**
 * @fileoverview Unit tests for Wave 7 D47 Synonyms Comparison (Slice 7.1) and
 * D36 Retrospective Proposals (Slice 7.2).
 */

import { describe, expect, it, vi } from 'vitest';
import { WellKnownUserSource, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import { ApplicationSettingEngine, GraphEngine } from '@memberjunction/core-entities';
import * as coreEntities from '@memberjunction/core-entities';
import { RunCanonSynonymsComparison, type SynonymsComparisonQuestion } from '../canon/CanonSynonymsComparison';
import { RunCanonRetrospectiveProposals } from '../canon/CanonRetrospectiveProposer';
import type { CanonContextResolver } from '../canon/CanonContextResolver';
import type { CanonContextResult } from '../canon/canon-context-resolver.types';

describe('Wave 7 Slice 7.1 D47 Synonyms Comparison', () => {
    it('measures prompt token delta and answer accuracy with vs without synonyms in prompt text', async () => {
        const fakeResolver = {
            Resolve: async (params: { IncludeSynonymsInPrompt?: boolean }): Promise<CanonContextResult> => {
                const withSyns = params.IncludeSynonymsInPrompt !== false;
                const promptText = withSyns
                    ? 'Concept: Annual Recurring Revenue\n  Synonyms: ARR, Yearly Recurring Revenue, Annualized Run Rate\n  Definition: Contracted recurring revenue.'
                    : 'Concept: Annual Recurring Revenue\n  Definition: Contracted recurring revenue.';
                return {
                    PromptText: promptText,
                    Concepts: [{ ConceptID: 'c1', Name: 'Annual Recurring Revenue' }],
                } as unknown as CanonContextResult;
            },
        } as unknown as CanonContextResolver;

        const questions: SynonymsComparisonQuestion[] = Array.from({ length: 30 }, (_, i) => ({
            QuestionID: `q-${i + 1}`,
            GraphName: 'MJ Canon',
            QuestionGroup: i < 15 ? 'general-knowledge' : 'document-only',
            QuestionText: `What is ARR definition #${i + 1}?`,
            CanonicalAnswer: 'Contracted recurring revenue',
            ExpectedKeywords: ['Contracted', 'recurring', 'revenue'],
        }));

        const report = await RunCanonSynonymsComparison({
            GraphName: 'MJ Canon',
            Questions: questions,
            ContextUser: { ID: 'u-1' } as unknown as UserInfo,
            Provider: {} as unknown as IMetadataProvider,
            Resolver: fakeResolver,
        });

        expect(report.QuestionCount).toBe(30);
        expect(report.MeetsD51MinimumSize).toBe(true);
        expect(report.WithSynonyms.TotalPromptTokens).toBeGreaterThan(report.WithoutSynonyms.TotalPromptTokens);
        expect(report.TotalTokenDelta).toBeGreaterThan(0);
        expect(report.TokenSavingsPercentWithoutSynonyms).toBeGreaterThan(0);
        expect(report.WithSynonyms.MeanAccuracy).toBe(1);
        expect(report.WithoutSynonyms.MeanAccuracy).toBe(1);
        expect(report.WithSynonyms.GeneralKnowledgeAccuracy).toBe(1);
        expect(report.WithSynonyms.DocumentOnlyAccuracy).toBe(1);
    });
});

describe('Wave 7 Slice 7.2 D36 Retrospective Proposals', () => {
    it('ships switched OFF by default and writes zero rows when canon.retrospective.enabled is false', async () => {
        const getSettingSpy = vi.spyOn(ApplicationSettingEngine.Instance, 'GetSetting').mockReturnValue(undefined);
        const provider = {
            Applications: [],
            EntityByName: () => undefined,
        } as unknown as IMetadataProvider;

        try {
            const res = await RunCanonRetrospectiveProposals({
                GraphID: 'g-1',
                ContextUser: { ID: 'u-1' } as unknown as UserInfo,
                Provider: provider,
            });
            expect(res.Enabled).toBe(false);
            expect(res.ProposedCount).toBe(0);
            expect(res.Outcomes).toEqual([]);
            expect(res.SkippedReason).toContain('canon.retrospective.enabled');
        } finally {
            getSettingSpy.mockRestore();
        }
    });

    it('produces ONE proposal with brief for each of the 3 D36 cases when enabled (no raw private chat text per A65)', async () => {
        const GRAPH_ID = '11111111-1111-4111-8111-111111111111';
        const C_UNUSED = '22222222-2222-4222-8222-222222222222';
        const C_CORRECTED = '33333333-3333-4333-8333-333333333333';

        const getSettingSpy = vi
            .spyOn(ApplicationSettingEngine.Instance, 'GetSetting')
            .mockImplementation((key: string) => (key === 'canon.retrospective.enabled' ? 'true' : undefined));
        const loadedSpy = vi.spyOn(ApplicationSettingEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
        const providerEngineSpy = vi
            .spyOn(ApplicationSettingEngine, 'GetProviderInstance')
            .mockReturnValue(ApplicationSettingEngine.Instance);
        const appSettingsCfgSpy = vi.spyOn(ApplicationSettingEngine.Instance, 'Config').mockResolvedValue(true);
        const cfgSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue();
        const sysUserSpy = vi
            .spyOn(WellKnownUserSource.Instance, 'GetSystemUser')
            .mockResolvedValue({ ID: 'u-system', Name: 'System', Email: 'system@test.local' } as unknown as UserInfo);
        const graphSpy = vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue({
            ID: GRAPH_ID,
            Name: 'Test Canon',
        } as unknown as coreEntities.MJGraphEntity);

        const provider = {
            Applications: [],
            EntityByName: (name: string) => ({ ID: `ent-${name}`, Name: name }),
            RunView: async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return {
                        Success: true,
                        Results: [
                            { ID: C_UNUSED, Name: 'Unused Policy', Status: 'Approved', Description: 'Verbose' },
                            { ID: C_CORRECTED, Name: 'Outdated Metric', Status: 'Approved', Description: 'Old formula' },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: AI Agent Context Items') {
                    return {
                        Success: true,
                        Results: [
                            { ID: 'ci-1', AgentRunID: 'run-1', GraphConceptID: C_UNUSED, EventType: 'Injected' },
                            { ID: 'ci-2', AgentRunID: 'run-2', GraphConceptID: C_UNUSED, EventType: 'Injected' },
                            { ID: 'ci-3', AgentRunID: 'run-3', GraphConceptID: C_UNUSED, EventType: 'Retrieved' },
                            { ID: 'ci-4', AgentRunID: 'run-4', GraphConceptID: C_CORRECTED, EventType: 'Cited' },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Audit Log Types') {
                    return { Success: true, Results: [{ ID: 'alt-1', Name: 'Graph Context No Match' }] };
                }
                if (params.EntityName === 'MJ: Audit Logs') {
                    return {
                        Success: true,
                        Results: [
                            { ID: 'al-1', Description: 'Canon gap alert (NO_MATCH) for term "net dollar retention"', Details: JSON.stringify({ term: 'Net Dollar Retention' }) },
                            { ID: 'al-2', Description: 'Canon gap alert (NO_MATCH) for term "net dollar retention"', Details: JSON.stringify({ term: 'net dollar retention' }) },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                    return { Success: true, Results: [], TotalRowCount: 0 };
                }
                return { Success: true, Results: [], TotalRowCount: 0 };
            },
        } as unknown as IMetadataProvider;

        try {
            const res = await RunCanonRetrospectiveProposals({
                GraphID: GRAPH_ID,
                DryRun: true,
                CorrectionSignals: [
                    {
                        ConceptID: C_CORRECTED,
                        AgentRunID: 'run-4',
                        ContextItemID: 'ci-4',
                        CorrectionCategory: 'Outdated threshold',
                    },
                ],
                ContextUser: { ID: 'u-steward' } as unknown as UserInfo,
                Provider: provider,
            });

            expect(res.Enabled).toBe(true);
            expect(res.Outcomes).toHaveLength(3);
            const kinds = res.Outcomes.map((o) => o.CaseKind).sort();
            expect(kinds).toEqual(['CitedThenCorrected', 'RetrievedNeverCited', 'UnansweredGapCluster']);
            for (const o of res.Outcomes) {
                expect(o.ReviewBriefSummary.length).toBeGreaterThan(40);
                expect(o.ReviewBriefSummary).toContain('Case for:');
                expect(o.ReviewBriefSummary).toContain('Case against:');
            }
        } finally {
            getSettingSpy.mockRestore();
            loadedSpy.mockRestore();
            providerEngineSpy.mockRestore();
            appSettingsCfgSpy.mockRestore();
            sysUserSpy.mockRestore();
            cfgSpy.mockRestore();
            graphSpy.mockRestore();
        }
    });
});
