import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    CanonGraphEngine,
    FormatGraphNodeKey,
    GraphEngine,
    type GraphNodeView,
    type ISemanticConceptSearchProvider,
    type MJAIAgentContextItemEntity,
    type MJAIAgentNoteEntity,
    type MJAuditLogEntity,
    type MJGraphConceptEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { UUIDMap } from '@memberjunction/global';
import {
    AssembleCanonContextPrompt,
    CanonContextResolver,
    ExtractQuestionTerms,
    FormatConceptCitationToken,
    ResolveCanonContextBudget,
    SortCanonConceptsByPrecedence,
    type CanonResolvedConceptItem,
} from '../index';

const GRAPH_ID = '11111111-1111-1111-1111-111111111111';
const CONCEPT_ENTITY_ID = '22222222-2222-2222-2222-222222222222';
const GRAPHS_ENTITY_ID = '33333333-3333-3333-3333-333333333333';
const ARR_CONCEPT_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const PROV_CONCEPT_ID = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const HIDDEN_CONCEPT_ID = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const POLICY_CONCEPT_ID = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
const AGENT_RUN_ID = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
const NO_MATCH_AUDIT_TYPE_ID = 'f2e5ee87-3e3d-457c-a2eb-c9a6f1159fae';
const AMBIGUOUS_AUDIT_TYPE_ID = '92ecf642-462d-4795-b38e-73645c92f77e';

function makeUser(id: string, name: string): UserInfo {
    return {
        ID: id,
        Name: name,
        Email: `${name.toLowerCase().replace(/\s+/g, '.')}@test.local`,
        Type: 'User',
        UserRoles: [],
    } as unknown as UserInfo;
}

function makeConceptItem(overrides: Partial<CanonResolvedConceptItem> = {}): CanonResolvedConceptItem {
    const id = overrides.ConceptID ?? ARR_CONCEPT_ID;
    const name = overrides.Name ?? 'Annual Recurring Revenue';
    return {
        ConceptID: id,
        Name: name,
        ConceptType: overrides.ConceptType ?? 'Metric',
        Description: overrides.Description ?? 'Annualized subscription revenue across active contracts.',
        Specification: overrides.Specification ?? null,
        Synonyms: overrides.Synonyms ?? ['ARR', 'Yearly Subscription Value'],
        Status: overrides.Status ?? 'Approved',
        AuthorityTier: overrides.AuthorityTier ?? 'Board Policy',
        AuthorityRank: overrides.AuthorityRank ?? 80,
        GraphID: overrides.GraphID ?? GRAPH_ID,
        GraphName: overrides.GraphName ?? 'MJ Canon',
        Score: overrides.Score ?? 0.91,
        CitationToken: overrides.CitationToken ?? FormatConceptCitationToken(id, name),
        VisibilityOutcome: 'Allowed',
        OriginRoute: overrides.OriginRoute ?? 'Semantic',
        EffectiveFrom: null,
        EffectiveTo: null,
        IsConstraintPolicy: overrides.IsConstraintPolicy ?? false,
    };
}

function makeNote(fields: {
    ID: string;
    Note: string;
    Type: string;
    Status: MJAIAgentNoteEntity['Status'];
    IsCanonical?: boolean;
    CanonApprovedByUserID?: string | null;
    CanonApprovedAt?: Date | null;
    AuthorType?: MJAIAgentNoteEntity['AuthorType'];
}): MJAIAgentNoteEntity {
    return {
        ID: fields.ID,
        Note: fields.Note,
        Type: fields.Type,
        Status: fields.Status,
        IsCanonical: fields.IsCanonical ?? false,
        CanonApprovedByUserID: fields.CanonApprovedByUserID ?? null,
        CanonApprovedAt: fields.CanonApprovedAt ?? null,
        AuthorType: fields.AuthorType ?? 'User',
        AgentID: null,
        UserID: null,
        CompanyID: null,
        PrimaryScopeEntityID: null,
        PrimaryScopeRecordID: null,
        SecondaryScopes: null,
        __mj_CreatedAt: new Date('2026-12-01T00:00:00Z'),
    } as unknown as MJAIAgentNoteEntity;
}

describe('CanonContextResolver (Slice 4.3 / U5)', () => {
    afterEach(() => {
        CanonGraphEngine.Instance.RegisterSemanticSearchProvider(null);
        vi.restoreAllMocks();
    });

    describe('ExtractQuestionTerms', () => {
        it('splits conjunction-separated known and unknown terms cleanly', () => {
            expect(ExtractQuestionTerms('What is Active Member and Frobnitz Quotient?')).toEqual([
                'Active Member',
                'Frobnitz Quotient',
            ]);
        });

        it('preserves quoted phrases and strips framing prefixes', () => {
            expect(ExtractQuestionTerms('Compare "Annual Recurring Revenue" vs "Net Retention Rate"')).toEqual([
                'Annual Recurring Revenue',
                'Net Retention Rate',
            ]);
        });

        it('keeps single-clause paraphrases intact for semantic-by-meaning lookup', () => {
            expect(ExtractQuestionTerms('How do we measure yearly subscription earnings?')).toEqual([
                'yearly subscription earnings',
            ]);
        });
    });

    describe('AssembleCanonContextPrompt (precedence, budget, dedup, D11 citations, D47 synonyms)', () => {
        it('enforces D9/D62 precedence, renders each concept strictly once, and includes D11 wiki citations', () => {
            const policyConcept = makeConceptItem({
                ConceptID: POLICY_CONCEPT_ID,
                Name: 'No Unredacted PII Export',
                ConceptType: 'Policy',
                IsConstraintPolicy: true,
                AuthorityRank: 100,
                Description: 'Never export unredacted personal identifiers.',
            });
            const approvedMetric = makeConceptItem({
                ConceptID: ARR_CONCEPT_ID,
                Name: 'Annual Recurring Revenue',
                AuthorityRank: 80,
                Synonyms: ['ARR'],
            });
            const provisionalMetric = makeConceptItem({
                ConceptID: PROV_CONCEPT_ID,
                Name: 'Draft Churn Index',
                Status: 'Provisional',
                AuthorityRank: 40,
                Score: 0.99,
            });
            const constraintNote = makeNote({
                ID: '90000000-0000-0000-0000-000000000001',
                Note: 'Always cite official definitions.',
                Type: 'Constraint',
                Status: 'Active',
                IsCanonical: true,
                CanonApprovedByUserID: '10000000-0000-0000-0000-000000000001',
                CanonApprovedAt: new Date('2026-12-01T00:00:00Z'),
            });
            const canonicalRule = makeNote({
                ID: '90000000-0000-0000-0000-000000000002',
                Note: 'Prefer concise tables for financial summaries.',
                Type: 'Preference',
                Status: 'Active',
                IsCanonical: true,
                CanonApprovedByUserID: '10000000-0000-0000-0000-000000000001',
                CanonApprovedAt: new Date('2026-12-01T00:00:00Z'),
            });
            const provisionalNote = makeNote({
                ID: '90000000-0000-0000-0000-000000000003',
                Note: 'User prefers USD formatting in this session.',
                Type: 'Preference',
                Status: 'Provisional',
            });

            // Pass duplicate ARR concept intentionally to verify strict single-occurrence guarantee
            const assembled = AssembleCanonContextPrompt({
                Concepts: [provisionalMetric, approvedMetric, approvedMetric, policyConcept],
                Notes: [provisionalNote, canonicalRule, constraintNote],
                Examples: [],
                EvidenceChunks: [],
                OpenContradictions: [],
                Budget: ResolveCanonContextBudget(),
                IncludeSynonymsInPrompt: true,
                InstanceInstructionsBlock: '### Custom & Inherited Instructions\n- Personal Standing Instructions: Keep answers brief.',
                DuplicateConceptsCollapsed: 1,
            });

            const text = assembled.PromptText;
            // Precedence order checks: Constraints -> Instance Instructions -> Canon Concepts -> Behavior Rules -> Provisional Notes
            const idxConstraints = text.indexOf('## Approved Constraints');
            const idxInstance = text.indexOf('## Agent Instance Instructions & Persona');
            const idxConcepts = text.indexOf('## Canon Concepts');
            const idxBehavior = text.indexOf('## Approved Behavior Rules');
            const idxProvisional = text.indexOf('## Provisional Notes');
            expect(idxConstraints).toBeGreaterThan(-1);
            expect(idxInstance).toBeGreaterThan(idxConstraints);
            expect(idxConcepts).toBeGreaterThan(idxInstance);
            expect(idxBehavior).toBeGreaterThan(idxConcepts);
            expect(idxProvisional).toBeGreaterThan(idxBehavior);

            // Approved ARR appears before Provisional Draft Churn Index, and each appears strictly once
            const arrToken = FormatConceptCitationToken(ARR_CONCEPT_ID, 'Annual Recurring Revenue');
            const policyToken = FormatConceptCitationToken(POLICY_CONCEPT_ID, 'No Unredacted PII Export');
            expect(text.split(arrToken).length - 1).toBe(1);
            expect(text.split(policyToken).length - 1).toBe(1);
            expect(text.indexOf(arrToken)).toBeLessThan(text.indexOf('Draft Churn Index'));
            expect(text).toContain('(provisional)');
            expect(text).toContain('Synonyms: ARR');
        });

        it('honors D47 IncludeSynonymsInPrompt=false by omitting Synonyms from prompt text', () => {
            const assembled = AssembleCanonContextPrompt({
                Concepts: [makeConceptItem({ Synonyms: ['ARR', 'Recurring Top-Line'] })],
                Notes: [],
                Examples: [],
                EvidenceChunks: [],
                OpenContradictions: [],
                Budget: ResolveCanonContextBudget(),
                IncludeSynonymsInPrompt: false,
                DuplicateConceptsCollapsed: 0,
            });

            expect(assembled.PromptText).toContain('Annual Recurring Revenue');
            expect(assembled.PromptText).not.toContain('Synonyms:');
            expect(assembled.PromptText).not.toContain('Recurring Top-Line');
        });

        it('enforces single run-level budget in precedence order (higher-precedence items win)', () => {
            const concepts = [
                makeConceptItem({ ConceptID: POLICY_CONCEPT_ID, Name: 'Policy Alpha', ConceptType: 'Policy', IsConstraintPolicy: true, AuthorityRank: 100 }),
                makeConceptItem({ ConceptID: ARR_CONCEPT_ID, Name: 'ARR', AuthorityRank: 80 }),
                makeConceptItem({ ConceptID: PROV_CONCEPT_ID, Name: 'Provisional Tail', Status: 'Provisional', AuthorityRank: 20 }),
            ];
            const assembled = AssembleCanonContextPrompt({
                Concepts: concepts,
                Notes: [
                    makeNote({ ID: '90000000-0000-0000-0000-000000000010', Note: 'Low priority note', Type: 'Preference', Status: 'Active' }),
                ],
                Examples: [],
                EvidenceChunks: [
                    { ID: 'c1', RecordID: 'r1', EntityName: 'Docs', Title: 'Doc Chunk', Snippet: 'Low priority chunk', Score: 0.8, SourceType: 'Vector', ProviderId: 'p1', ProviderLabel: 'p1' },
                ],
                OpenContradictions: [],
                Budget: ResolveCanonContextBudget({ MaxTotalItems: 2, MaxConcepts: 2 }),
                IncludeSynonymsInPrompt: true,
                DuplicateConceptsCollapsed: 0,
            });

            expect(assembled.Concepts.map((c) => c.ConceptID)).toEqual([POLICY_CONCEPT_ID, ARR_CONCEPT_ID]);
            expect(assembled.EstablishedNotes).toHaveLength(0);
            expect(assembled.EvidenceChunks).toHaveLength(0);
            expect(assembled.BudgetStats.TotalItems).toBe(2);
            expect(assembled.BudgetStats.DroppedConcepts).toBe(1);
            expect(assembled.BudgetStats.DroppedNotes).toBe(1);
            expect(assembled.BudgetStats.DroppedChunks).toBe(1);
        });

        it('orders concepts by Status > Policy > AuthorityRank > Score', () => {
            const lowAuth = makeConceptItem({ ConceptID: '10000000-0000-0000-0000-000000000001', Name: 'LowAuth', AuthorityRank: 20, Score: 0.99 });
            const highAuth = makeConceptItem({ ConceptID: '10000000-0000-0000-0000-000000000002', Name: 'HighAuth', AuthorityRank: 100, Score: 0.65 });
            const sorted = SortCanonConceptsByPrecedence([lowAuth, highAuth]);
            expect(sorted.map((c) => c.Name)).toEqual(['HighAuth', 'LowAuth']);
        });
    });

    describe('CanonContextResolver.Resolve & RecordCitedContextItems (D11, D13, D44, D63, D64, Frozen Test #7)', () => {
        let savedContextItems: Array<Record<string, unknown>>;
        let savedAuditLogs: Array<Record<string, unknown>>;
        let mockProvider: IMetadataProvider;
        let testUser: UserInfo;

        beforeEach(() => {
            savedContextItems = [];
            savedAuditLogs = [];
            testUser = makeUser('55555555-5555-5555-5555-555555555555', 'Restricted Reader');

            const conceptEntity = {
                ID: CONCEPT_ENTITY_ID,
                Name: 'MJ: Graph Concepts',
                Fields: [
                    { Name: 'Name', AllowUpdateAPI: true, EntityFieldPermissions: [] },
                    { Name: 'Description', AllowUpdateAPI: true, EntityFieldPermissions: [] },
                    { Name: 'Specification', AllowUpdateAPI: true, EntityFieldPermissions: [] },
                    { Name: 'Synonyms', AllowUpdateAPI: true, EntityFieldPermissions: [] },
                    { Name: 'AuthorityTier', AllowUpdateAPI: true, EntityFieldPermissions: [] },
                ],
                GetUserPermisions: () => ({ CanRead: true }),
                IsFieldReadableByUser: () => true,
            };
            const graphsEntity = { ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs', Fields: [] };
            const contextItemsEntity = { ID: '44444444-4444-4444-4444-444444444444', Name: 'MJ: AI Agent Context Items', Fields: [] };
            const auditLogsEntity = { ID: '66666666-6666-6666-6666-666666666666', Name: 'MJ: Audit Logs', Fields: [] };

            let nextId = 1;
            mockProvider = {
                Entities: [conceptEntity, graphsEntity, contextItemsEntity, auditLogsEntity],
                Applications: [],
                AuditLogTypes: [
                    { ID: NO_MATCH_AUDIT_TYPE_ID, Name: 'Graph Context No Match' },
                    { ID: AMBIGUOUS_AUDIT_TYPE_ID, Name: 'Graph Context Ambiguous Concept' },
                ],
                EntityByName: (name: string) => {
                    const lower = name.toLowerCase();
                    if (lower === 'mj: graph concepts') return conceptEntity;
                    if (lower === 'mj: graphs') return graphsEntity;
                    if (lower === 'mj: ai agent context items') return contextItemsEntity;
                    if (lower === 'mj: audit logs') return auditLogsEntity;
                    return undefined;
                },
                GetEntityObject: async (entityName: string) => {
                    const rec: Record<string, unknown> = { ID: `00000000-0000-0000-0000-${String(nextId++).padStart(12, '0')}` };
                    rec.NewRecord = () => {};
                    rec.Save = async () => {
                        if (entityName === 'MJ: AI Agent Context Items') {
                            savedContextItems.push({ ...rec });
                        } else if (entityName === 'MJ: Audit Logs') {
                            savedAuditLogs.push({ ...rec });
                        }
                        return true;
                    };
                    return rec as unknown as MJAIAgentContextItemEntity | MJAuditLogEntity;
                },
            } as unknown as IMetadataProvider;

            const graph: MJGraphEntity = {
                ID: GRAPH_ID,
                Name: 'MJ Canon',
                Status: 'Active',
            } as unknown as MJGraphEntity;

            const arrConcept: MJGraphConceptEntity = {
                ID: ARR_CONCEPT_ID,
                GraphID: GRAPH_ID,
                Name: 'Annual Recurring Revenue',
                ConceptType: 'Metric',
                Description: 'Annualized recurring subscription revenue.',
                Specification: 'SUM(ActiveSubscriptions.AnnualizedAmount)',
                Synonyms: 'ARR, Yearly Subscriptions',
                AuthorityTierID: '77777777-7777-7777-7777-777777777777',
                AuthorityTier: 'Board Policy',
                Status: 'Approved',
                EffectiveFrom: null,
                EffectiveTo: null,
            } as unknown as MJGraphConceptEntity;

            const hiddenConcept: MJGraphConceptEntity = {
                ID: HIDDEN_CONCEPT_ID,
                GraphID: GRAPH_ID,
                Name: 'Secret Acquisition Target',
                ConceptType: 'Policy',
                Description: 'Confidential M&A term sheet.',
                Specification: 'Top secret valuation formula.',
                Synonyms: 'Project Titan',
                AuthorityTierID: null,
                AuthorityTier: null,
                Status: 'Approved',
                EffectiveFrom: null,
                EffectiveTo: null,
            } as unknown as MJGraphConceptEntity;

            const conceptsById = new UUIDMap<MJGraphConceptEntity>();
            conceptsById.Set(ARR_CONCEPT_ID, arrConcept);
            conceptsById.Set(HIDDEN_CONCEPT_ID, hiddenConcept);

            vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue();
            vi.spyOn(CanonGraphEngine.Instance, 'ResolveReadableActiveGraphs').mockResolvedValue([graph]);
            vi.spyOn(GraphEngine.Instance, 'ConceptsByID', 'get').mockReturnValue(conceptsById);
            vi.spyOn(GraphEngine.Instance, 'Concepts', 'get').mockReturnValue([arrConcept, hiddenConcept]);
            vi.spyOn(GraphEngine.Instance, 'AuthorityTiers', 'get').mockReturnValue([
                { ID: '77777777-7777-7777-7777-777777777777', Name: 'Board Policy', Rank: 90 } as never,
            ]);
            vi.spyOn(GraphEngine.Instance, 'FilterNodesForUser').mockImplementation(async (refs) => {
                const map = new Map<string, GraphNodeView>();
                for (const ref of refs) {
                    // Hidden concept is NEVER admitted for testUser!
                    if (ref.RecordID.toLowerCase() === ARR_CONCEPT_ID.toLowerCase()) {
                        const nodeKey = FormatGraphNodeKey(CONCEPT_ENTITY_ID, ARR_CONCEPT_ID);
                        map.set(nodeKey, {
                            Key: nodeKey,
                            EntityID: CONCEPT_ENTITY_ID,
                            EntityName: 'MJ: Graph Concepts',
                            RecordID: ARR_CONCEPT_ID,
                            Label: 'Annual Recurring Revenue',
                            IsRedacted: false,
                        });
                    }
                }
                return map;
            });
            vi.spyOn(GraphEngine.Instance, 'Subgraph').mockResolvedValue({ Nodes: [], Edges: [] });
        });

        it('resolves paraphrased questions by meaning (D63), names unknown & hidden-only terms as unknown (D44), writes Withheld + Injected + Cited rows (D13 / Frozen Test #7), and writes 1 gap alert per unknown term', async () => {
            // Semantic provider returns ARR for a paraphrase using NONE of its name/synonym words,
            // returns HIDDEN_CONCEPT_ID for "Project Titan", and returns empty for "Frobnitz Quotient".
            const semanticProvider: ISemanticConceptSearchProvider = {
                SearchConcepts: async ({ QueryText }) => {
                    const q = QueryText.toLowerCase();
                    if (q.includes('yearly contract billing')) {
                        return { Ok: true, Hits: [{ ConceptID: ARR_CONCEPT_ID, GraphID: GRAPH_ID, Score: 0.89 }] };
                    }
                    if (q.includes('project titan')) {
                        return { Ok: true, Hits: [{ ConceptID: HIDDEN_CONCEPT_ID, GraphID: GRAPH_ID, Score: 0.94 }] };
                    }
                    return { Ok: true, Hits: [] };
                },
            };
            CanonGraphEngine.Instance.RegisterSemanticSearchProvider(semanticProvider);

            const resolver = new CanonContextResolver();
            const result = await resolver.Resolve({
                Question: 'Explain yearly contract billing, Frobnitz Quotient, and Project Titan',
                GraphNames: ['MJ Canon'],
                AgentRunID: AGENT_RUN_ID,
                ContextUser: testUser,
                Provider: mockProvider,
            });

            // 1. Paraphrase resolved by meaning (D63)
            expect(result.Answerability.ResolvedTerms).toHaveLength(1);
            expect(result.Answerability.ResolvedTerms[0].ConceptID).toBe(ARR_CONCEPT_ID);
            expect(result.Concepts).toHaveLength(1);
            expect(result.PromptText).toContain(`[[MJ: Graph Concepts|${ARR_CONCEPT_ID}|Annual Recurring Revenue]]`);

            // 2. Both unknown term AND hidden-only term reported as UnknownTerms (D44 zero-leak)
            expect(result.Answerability.UnknownTerms).toEqual(['Frobnitz Quotient', 'Project Titan']);

            // 3. Frozen Test #7: zero hidden concept text in prompt, and 'Withheld' row records VisibilityOutcome='Hidden'
            expect(result.PromptText).not.toContain('Secret Acquisition Target');
            expect(result.PromptText).not.toContain('Confidential M&A');
            expect(result.PromptText).not.toContain('Top secret valuation');

            const injectedRow = savedContextItems.find((r) => r.EventType === 'Injected');
            expect(injectedRow).toBeDefined();
            expect(injectedRow?.GraphConceptID).toBe(ARR_CONCEPT_ID);
            const injectedDetails = JSON.parse(String(injectedRow?.Details)) as { VisibilityOutcome: string };
            expect(injectedDetails.VisibilityOutcome).toBe('Allowed');

            const withheldRow = savedContextItems.find((r) => r.EventType === 'Withheld');
            expect(withheldRow).toBeDefined();
            expect(withheldRow?.GraphConceptID).toBe(HIDDEN_CONCEPT_ID);
            expect(String(withheldRow?.Details)).not.toContain('Secret Acquisition Target');
            const withheldDetails = JSON.parse(String(withheldRow?.Details)) as { VisibilityOutcome: string };
            expect(withheldDetails.VisibilityOutcome).toBe('Hidden');

            // 4. Exactly 1 gap alert per unknown term (2 total: Frobnitz Quotient + Project Titan)
            expect(savedAuditLogs).toHaveLength(2);
            expect(savedAuditLogs.every((a) => a.AuditLogTypeID === NO_MATCH_AUDIT_TYPE_ID)).toBe(true);

            // 5. D11 / D13 citation recording via shipped ParseDocRecordLinks
            const citeResult = await resolver.RecordCitedContextItems({
                ResponseText: `Per [[MJ: Graph Concepts|${ARR_CONCEPT_ID}|Annual Recurring Revenue]], ARR is annualized subscription billing.`,
                InjectedConcepts: result.Concepts,
                AgentRunID: AGENT_RUN_ID,
                ContextUser: testUser,
                Provider: mockProvider,
            });
            expect(citeResult.CitedConceptIDs).toEqual([ARR_CONCEPT_ID]);
            expect(citeResult.UncitedInjectedConceptIDs).toEqual([]);
            const citedRow = savedContextItems.find((r) => r.EventType === 'Cited');
            expect(citedRow).toBeDefined();
            expect(citedRow?.GraphConceptID).toBe(ARR_CONCEPT_ID);
            const citedDetails = JSON.parse(String(citedRow?.Details)) as { CitationSource: string };
            expect(citedDetails.CitationSource).toBe('Agent Response');
        });

        it('fails closed without lexical fallback when no semantic search provider is registered (D64)', async () => {
            CanonGraphEngine.Instance.RegisterSemanticSearchProvider(null);
            const resolver = new CanonContextResolver();
            const result = await resolver.Resolve({
                Question: 'What is Annual Recurring Revenue?',
                GraphNames: ['MJ Canon'],
                EmitGapAlerts: false,
                ContextUser: testUser,
                Provider: mockProvider,
            });

            // Even though the exact concept name is in the question, D64 forbids lexical fallback
            expect(result.Concepts).toHaveLength(0);
            expect(result.Answerability.ResolvedTerms).toHaveLength(0);
            expect(result.Answerability.CoverageScore).toBe(0);
            expect(result.Answerability.UnavailableReason).toBeTruthy();
        });
    });
});
