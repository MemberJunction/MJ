import { afterEach, describe, expect, it, vi } from 'vitest';
import * as mjCore from '@memberjunction/core';
import { IMetadataProvider, RunView, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { CanonGraphEngine, GraphEngine, type MJGraphEntity } from '@memberjunction/core-entities';
import { CanonContextResolver } from '../canon/CanonContextResolver';
import { RecordCitedCanonConcepts } from '../canon/CanonContextTelemetry';
import { RunCanonRetrospectiveProposals } from '../canon/CanonRetrospectiveProposer';
import * as CanonSettings from '../canon/CanonContextConfig';

const GRAPH_ID = 'B3E31F20-2304-4FEC-A502-2C1AD9B59421';
const CONCEPT_A_ID = 'D61B109F-AEC4-4FF0-9F4E-245641D72600';
const CONCEPT_B_ID = '6616EBC5-FEA3-45FE-8379-2385F67E6A2C';
const UNINJECTED_CONCEPT_ID = 'CC4E1CBE-8606-4C21-99F3-AB4696EB5A9F';
const RUN_ID = '460BC58D-06D7-47B7-987D-8B85BAA134D7';
const USER_ID = '3EE0E98C-6498-4C30-9C45-F3475E67750D';

function makeUser(): UserInfo {
    return {
        ID: USER_ID,
        Name: 'Staff User',
        Email: 'staff@example.org',
        Type: 'User',
        IsActive: true,
        UserRoles: [],
    } as unknown as UserInfo;
}

describe('Canon multi-tenant seams: ExplicitCitedConceptIDs and scoped retrospective SQL', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('RecordCitedCanonConcepts records ExplicitCitedConceptIDs strictly intersected with InjectedConcepts', async () => {
        const savedRows: Array<Record<string, unknown>> = [];
        const mockProvider = {
            EntityByName: (name: string) => (name === 'MJ: AI Agent Context Items' ? { ID: 'ctx-ent', Name: name } : undefined),
            GetEntityObject: async () => {
                const row: Record<string, unknown> = { ID: `row-${savedRows.length + 1}` };
                row.NewRecord = () => {};
                row.Save = async () => {
                    savedRows.push({ ...row });
                    return true;
                };
                return row;
            },
        } as unknown as IMetadataProvider;

        const res = await RecordCitedCanonConcepts({
            ResponseText: 'Per [Membership Bylaws](https://example.org/bylaws), dues are due Jan 31.',
            ExplicitCitedConceptIDs: [CONCEPT_A_ID, UNINJECTED_CONCEPT_ID],
            InjectedConcepts: [
                {
                    ConceptID: CONCEPT_A_ID,
                    GraphID: GRAPH_ID,
                    GraphName: 'Member Canon',
                    Name: 'Renewal Grace Period',
                    ConceptType: 'Policy',
                    Description: '30-day grace period.',
                    Specification: null,
                    Synonyms: [],
                    AuthorityTier: 'Bylaws',
                    Status: 'Approved',
                    Score: 0.92,
                    OriginRoute: 'Semantic',
                    IsProvisional: false,
                },
                {
                    ConceptID: CONCEPT_B_ID,
                    GraphID: GRAPH_ID,
                    GraphName: 'Member Canon',
                    Name: 'Dues Schedule',
                    ConceptType: 'Policy',
                    Description: 'Annual dues.',
                    Specification: null,
                    Synonyms: [],
                    AuthorityTier: 'Bylaws',
                    Status: 'Approved',
                    Score: 0.85,
                    OriginRoute: 'Semantic',
                    IsProvisional: false,
                },
            ],
            AgentRunID: RUN_ID,
            ContextUser: makeUser(),
            Provider: mockProvider,
        });

        expect(res.CitedConceptIDs).toEqual([CONCEPT_A_ID]);
        expect(res.UncitedInjectedConceptIDs).toEqual([CONCEPT_B_ID]);
        expect(res.UnapprovedOrUnknownCitations).toEqual([
            { RecordID: UNINJECTED_CONCEPT_ID, DisplayName: UNINJECTED_CONCEPT_ID },
        ]);
        expect(savedRows).toHaveLength(1);
        expect(savedRows[0].EventType).toBe('Cited');
        expect(savedRows[0].GraphConceptID).toBe(CONCEPT_A_ID);
    });

    it('RunCanonRetrospectiveProposals filters MJ: AI Agent Context Items by GraphConceptID IN (...) in SQL', async () => {
        const capturedFilters: Array<{ EntityName: string; ExtraFilter?: string }> = [];
        vi.spyOn(CanonSettings, 'ResolveCanonContextConfig').mockResolvedValue({
            Enabled: true,
            RetrospectiveProposalsEnabled: true,
        } as unknown as Awaited<ReturnType<typeof CanonSettings.ResolveCanonContextConfig>>);
        vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue(true);
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue({
            ID: GRAPH_ID,
            Name: 'Org Canon',
            Status: 'Active',
        } as unknown as MJGraphEntity);

        const fakeRunView = {
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                capturedFilters.push({ EntityName: params.EntityName, ExtraFilter: params.ExtraFilter });
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return {
                        Success: true,
                        Results: [
                            { ID: CONCEPT_A_ID, Name: 'Concept A', Status: 'Approved', Description: 'A' },
                            { ID: CONCEPT_B_ID, Name: 'Concept B', Status: 'Approved', Description: 'B' },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
            RunViews: vi.fn(async () => []),
        };
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(fakeRunView as unknown as RunView);

        const mockProvider = {
            EntityByName: (name: string) => ({ ID: name, Name: name }),
        } as unknown as IMetadataProvider;

        await RunCanonRetrospectiveProposals({
            GraphID: GRAPH_ID,
            DryRun: true,
            ContextUser: makeUser(),
            Provider: mockProvider,
        });

        const ctxCall = capturedFilters.find((c) => c.EntityName === 'MJ: AI Agent Context Items');
        expect(ctxCall).toBeDefined();
        expect(ctxCall?.ExtraFilter).toContain('[GraphConceptID] IN (');
        expect(ctxCall?.ExtraFilter).toContain(CONCEPT_A_ID);
        expect(ctxCall?.ExtraFilter).toContain(CONCEPT_B_ID);
        expect(ctxCall?.ExtraFilter).not.toContain('[GraphConceptID] IS NOT NULL');
    });

    it('RecordCitedCanonConcepts handles case-insensitive UUID matching, inline wikilink deduplication, forged-only zero persistence, and non-array runtime inputs', async () => {
        const savedRows: Array<Record<string, unknown>> = [];
        let getEntityCalls = 0;
        const mockProvider = {
            EntityByName: (name: string) => (name === 'MJ: AI Agent Context Items' ? { ID: 'ctx-ent', Name: name } : undefined),
            GetEntityObject: async () => {
                getEntityCalls++;
                const row: Record<string, unknown> = { ID: `row-${savedRows.length + 1}` };
                row.NewRecord = () => {};
                row.Save = async () => {
                    savedRows.push({ ...row });
                    return true;
                };
                return row;
            },
        } as unknown as IMetadataProvider;

        const injected = [
            {
                ConceptID: CONCEPT_A_ID,
                GraphID: GRAPH_ID,
                GraphName: 'Member Canon',
                Name: 'Renewal Grace Period',
                ConceptType: 'Policy',
                Description: '30-day grace period.',
                Specification: null,
                Synonyms: [],
                AuthorityTier: 'Bylaws',
                Status: 'Approved' as const,
                Score: 0.92,
                OriginRoute: 'Semantic' as const,
                IsProvisional: false,
            },
        ];

        // 1. Lowercase explicit ID + matching inline wikilink deduplicates to 1 cited concept and 1 saved row
        const deduped = await RecordCitedCanonConcepts({
            ResponseText: `Per [[MJ: Graph Concepts|${CONCEPT_A_ID}|Renewal Grace Period]], grace applies.`,
            ExplicitCitedConceptIDs: [CONCEPT_A_ID.toLowerCase()],
            InjectedConcepts: injected,
            AgentRunID: RUN_ID,
            ContextUser: makeUser(),
            Provider: mockProvider,
        });
        expect(deduped.CitedConceptIDs).toEqual([CONCEPT_A_ID]);
        expect(deduped.UncitedInjectedConceptIDs).toEqual([]);
        expect(deduped.UnapprovedOrUnknownCitations).toEqual([]);
        expect(savedRows).toHaveLength(1);

        // 2. Forged/uninjected ExplicitCitedConceptIDs only -> zero DB GetEntityObject/Save calls
        savedRows.length = 0;
        getEntityCalls = 0;
        const forgedOnly = await RecordCitedCanonConcepts({
            ResponseText: 'Plain answer with no citations.',
            ExplicitCitedConceptIDs: [UNINJECTED_CONCEPT_ID],
            InjectedConcepts: injected,
            AgentRunID: RUN_ID,
            ContextUser: makeUser(),
            Provider: mockProvider,
        });
        expect(forgedOnly.CitedConceptIDs).toEqual([]);
        expect(forgedOnly.UncitedInjectedConceptIDs).toEqual([CONCEPT_A_ID]);
        expect(forgedOnly.UnapprovedOrUnknownCitations).toHaveLength(1);
        expect(getEntityCalls).toBe(0);
        expect(savedRows).toHaveLength(0);

        // 3. Runtime non-array ExplicitCitedConceptIDs (bare string) is safely ignored (never splits chars)
        const nonArray = await RecordCitedCanonConcepts({
            ResponseText: 'Plain answer.',
            ExplicitCitedConceptIDs: UNINJECTED_CONCEPT_ID as unknown as readonly string[],
            InjectedConcepts: injected,
            AgentRunID: RUN_ID,
            ContextUser: makeUser(),
            Provider: mockProvider,
        });
        expect(nonArray.CitedConceptIDs).toEqual([]);
        expect(nonArray.UnapprovedOrUnknownCitations).toEqual([]);
        expect(getEntityCalls).toBe(0);
    });

    it('RunCanonRetrospectiveProposals chunks >200 unique non-empty concept IDs through RunViews, logs failed batch warnings, and aggregates across chunks', async () => {
        const conceptCount = 205;
        const generatedConcepts = Array.from({ length: conceptCount }, (_, i) => ({
            ID: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
            Name: `Concept ${i + 1}`,
            Status: 'Approved',
            Description: `Description ${i + 1}`,
        }));
        const firstConceptId = generatedConcepts[0].ID;
        const tailConceptId = generatedConcepts[conceptCount - 1].ID;

        vi.spyOn(CanonSettings, 'ResolveCanonContextConfig').mockResolvedValue({
            Enabled: true,
            RetrospectiveProposalsEnabled: true,
        } as unknown as Awaited<ReturnType<typeof CanonSettings.ResolveCanonContextConfig>>);
        vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue(true);
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue({
            ID: GRAPH_ID,
            Name: 'Org Canon',
            Status: 'Active',
        } as unknown as MJGraphEntity);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue({
            ID: 'u-system-test',
            Name: 'System',
            Email: 'system@example.org',
            Type: 'Owner',
        } as unknown as UserInfo);
        const warnSpy = vi.spyOn(mjCore, 'LogWarning').mockImplementation(() => {});

        const capturedBatches: Array<Array<{ EntityName: string; ExtraFilter?: string }>> = [];
        const fakeRunView = {
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Graph Concepts') {
                    // Include a duplicate ID and an empty ID to prove deduplication/filtering before chunking.
                    return {
                        Success: true,
                        Results: [
                            ...generatedConcepts,
                            { ID: firstConceptId.toLowerCase(), Name: 'Dup', Status: 'Approved', Description: 'Dup' },
                            { ID: '', Name: 'Empty', Status: 'Approved', Description: 'Empty' },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
            RunViews: vi.fn(async (batch: Array<{ EntityName: string; ExtraFilter?: string }>) => {
                capturedBatches.push(batch);
                return [
                    {
                        Success: true,
                        Results: [
                            { ID: 'ci-1', AgentRunID: RUN_ID, GraphConceptID: firstConceptId, EventType: 'Retrieved' },
                            { ID: 'ci-2', AgentRunID: RUN_ID, GraphConceptID: firstConceptId, EventType: 'Retrieved' },
                            { ID: 'ci-3', AgentRunID: RUN_ID, GraphConceptID: firstConceptId, EventType: 'Retrieved' },
                        ],
                    },
                    {
                        Success: false,
                        ErrorMessage: 'simulated second chunk timeout',
                        Results: [],
                    },
                ];
            }),
        };
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(fakeRunView as unknown as RunView);

        const mockProvider = {
            EntityByName: (name: string) => ({ ID: name, Name: name }),
        } as unknown as IMetadataProvider;

        const firstResult = await RunCanonRetrospectiveProposals({
            GraphID: GRAPH_ID,
            DryRun: true,
            MinRetrievedWithoutCitation: 3,
            ContextUser: makeUser(),
            Provider: mockProvider,
        });

        expect(capturedBatches).toHaveLength(1);
        expect(capturedBatches[0]).toHaveLength(2);
        expect(capturedBatches[0][0].ExtraFilter).toContain(firstConceptId);
        expect(capturedBatches[0][0].ExtraFilter).not.toContain(`''`);
        expect(capturedBatches[0][1].ExtraFilter).toContain(tailConceptId);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(firstResult.SkippedContextItemBatchCount).toBe(1);
        expect(firstResult.Outcomes.some((o) => o.TargetConceptID === firstConceptId)).toBe(true);

        // Now succeed on both batches and verify tail concept in chunk 2 produces a candidate too
        warnSpy.mockClear();
        fakeRunView.RunViews.mockResolvedValueOnce([
            {
                Success: true,
                Results: [
                    { ID: 'ci-1', AgentRunID: RUN_ID, GraphConceptID: firstConceptId, EventType: 'Retrieved' },
                    { ID: 'ci-2', AgentRunID: RUN_ID, GraphConceptID: firstConceptId, EventType: 'Retrieved' },
                    { ID: 'ci-3', AgentRunID: RUN_ID, GraphConceptID: firstConceptId, EventType: 'Retrieved' },
                ],
            },
            {
                Success: true,
                Results: [
                    { ID: 'ci-4', AgentRunID: RUN_ID, GraphConceptID: tailConceptId, EventType: 'Retrieved' },
                    { ID: 'ci-5', AgentRunID: RUN_ID, GraphConceptID: tailConceptId, EventType: 'Retrieved' },
                    { ID: 'ci-6', AgentRunID: RUN_ID, GraphConceptID: tailConceptId, EventType: 'Retrieved' },
                ],
            },
        ]);

        const bothResult = await RunCanonRetrospectiveProposals({
            GraphID: GRAPH_ID,
            DryRun: true,
            MinRetrievedWithoutCitation: 3,
            ContextUser: makeUser(),
            Provider: mockProvider,
        });
        expect(warnSpy).not.toHaveBeenCalled();
        expect(bothResult.SkippedContextItemBatchCount).toBe(0);
        expect(bothResult.Outcomes.some((o) => o.TargetConceptID === firstConceptId)).toBe(true);
        expect(bothResult.Outcomes.some((o) => o.TargetConceptID === tailConceptId)).toBe(true);
    });

    it('CanonContextResolver passes graph IDs (not non-unique graph names) to ResolveConceptsSemantic when two active graphs share the same name', async () => {
        const GRAPH_A_ID = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
        const GRAPH_B_ID = 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB';
        const sharedName = 'Org Canon';
        const graphB = { ID: GRAPH_B_ID, Name: sharedName, Status: 'Active' } as unknown as MJGraphEntity;
        const graphA = { ID: GRAPH_A_ID, Name: sharedName, Status: 'Active' } as unknown as MJGraphEntity;

        vi.spyOn(CanonSettings, 'ResolveCanonContextConfig').mockResolvedValue({
            Enabled: true,
            MaxTerms: 5,
            MaxDepth: 2,
            MaxNodes: 25,
            MaxConceptsInPrompt: 10,
            MaxPromptChars: 8000,
            IncludePrecedenceRules: false,
            IncludeDefinitions: true,
            IncludeGroundTruthQueries: false,
            IncludeProvenance: false,
            IncludeNotes: false,
            IncludeExamples: false,
            MaxNotes: 0,
            MaxExamples: 0,
            MaxConversationMessages: 10,
            RetrospectiveProposalsEnabled: false,
        } as unknown as Awaited<ReturnType<typeof CanonSettings.ResolveCanonContextConfig>>);

        vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue(true);
        vi.spyOn(GraphEngine.Instance, 'Graphs', 'get').mockReturnValue([graphA, graphB]);
        vi.spyOn(GraphEngine.Instance, 'EdgeProviders', 'get').mockReturnValue([]);
        vi.spyOn(GraphEngine.Instance, 'EnsureGraphsConceptsLoaded').mockResolvedValue();
        vi.spyOn(GraphEngine.Instance, 'CheckGraphPermission').mockImplementation(
            async (_u, graphId) => graphId.toLowerCase() === GRAPH_B_ID.toLowerCase(),
        );
        vi.spyOn(CanonGraphEngine.Instance, 'ResolveReadableActiveGraphs').mockResolvedValue([graphB]);

        const capturedGraphRefs: Array<readonly string[] | undefined> = [];
        vi.spyOn(CanonGraphEngine.Instance, 'ResolveConceptsSemantic').mockImplementation(
            async (_term, _user, _provider, options) => {
                capturedGraphRefs.push(options?.GraphNames);
                return {
                    Status: 'NoMatch',
                    Matches: [],
                    CoverageScore: 0,
                };
            },
        );

        const mockProvider = {
            EntityByName: () => undefined,
        } as unknown as IMetadataProvider;

        await new CanonContextResolver().Resolve({
            Question: 'What is active membership?',
            Terms: ['active membership'],
            GraphNames: [GRAPH_B_ID],
            IncludePreExecutionRAG: false,
            IncludeScopedPromptParts: false,
            IncludeNotesAndExamples: false,
            ContextUser: makeUser(),
            Provider: mockProvider,
        });

        expect(capturedGraphRefs).toHaveLength(1);
        expect(capturedGraphRefs[0]).toEqual([GRAPH_B_ID]);
        expect(capturedGraphRefs[0]).not.toContain(sharedName);
    });
});
