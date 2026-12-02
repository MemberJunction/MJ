import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as CoreModule from '@memberjunction/core';
import { ServerOperationScopeManager, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import type { ChatMessage } from '@memberjunction/ai';
import type { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import {
    ApplicationSettingEngine,
    CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
    CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID,
    CanonGraphEngine,
    FormatGraphNodeKey,
    FormatRuntimeConstraintConflictNotice,
    GraphEngine,
    ParseInstanceConstraintConflictSchema,
    type GraphNodeView,
    type ISemanticConceptSearchProvider,
    type MJAIAgentContextItemEntity,
    type MJAIAgentNoteEntity,
    type MJAIAgentRequestEntity,
    type MJAuditLogEntity,
    type MJGraphConceptEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { UUIDMap } from '@memberjunction/global';
import { AgentPromptContextAndDiscoveryHelper } from '../helpers/prompt/AgentPromptContextAndDiscoveryHelper';
import type { AgentRunContext } from '../helpers/AgentRunContext';
import { AGENT_REQUEST_HUMAN_TASK_CLEAR_OPERATION } from '../canon/CanonGovernanceRequestHelpers';
import { MJAIAgentRequestEntityServer } from '../MJAIAgentRequestEntityServer';
import {
    AssembleCanonContextPrompt,
    CANON_CONTEXT_SETTING_KEYS,
    CanonContextResolver,
    EscapeCanonContextTagText,
    ExtractQuestionTerms,
    FormatConceptCitationToken,
    IsCanonContextResolverEnabled,
    ResolveCanonContextBudget,
    ResolveCanonContextConfig,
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
        ApprovalMode: overrides.ApprovalMode !== undefined ? overrides.ApprovalMode : (overrides.IsConstraintPolicy ? 'Person' : null),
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

        it('Finding 497: trims long trailing punctuation runs in O(n) without polynomial regex backtracking', () => {
            const hostile = `What is Active Member${'?'.repeat(5000)}!.`;
            expect(ExtractQuestionTerms(hostile)).toEqual(['Active Member']);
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

    describe('Slice 4.5 / D62: precedence order, per-user instance isolation, and owner-first runtime conflict requests', () => {
        const BASE_AGENT_ID = '12121212-1212-4121-8121-121212121212';
        const INSTANCE_AGENT_ID = '34343434-3434-4343-8343-343434343434';
        const OWNER_A_ID = '56565656-5656-4565-8565-565656565656';
        const USER_B_ID = '78787878-7878-4787-8787-787878787878';

        let savedRequests: Array<Record<string, unknown>>;
        let mockProvider: IMetadataProvider;
        let ownerA: UserInfo;
        let userB: UserInfo;

        beforeEach(() => {
            savedRequests = [];
            ownerA = makeUser(OWNER_A_ID, 'Owner Alice');
            userB = makeUser(USER_B_ID, 'Colleague Bob');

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
            const requestsEntity = { ID: '98989898-9898-4989-8989-989898989898', Name: 'MJ: AI Agent Requests', Fields: [] };

            let nextReqNum = 1;
            mockProvider = {
                Entities: [conceptEntity, graphsEntity, requestsEntity],
                Applications: [],
                AuditLogTypes: [],
                EntityByName: (name: string) => {
                    const lower = name.toLowerCase();
                    if (lower === 'mj: graph concepts') return conceptEntity;
                    if (lower === 'mj: graphs') return graphsEntity;
                    if (lower === 'mj: ai agent requests') return requestsEntity;
                    return undefined;
                },
                RunView: async (params: RunViewParams) => {
                    if (params.EntityName === 'MJ: AI Agent Requests') {
                        const openConflictReqs = savedRequests.filter(
                            (r) =>
                                r.RequestTypeID === CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID &&
                                r.Status === 'Requested',
                        );
                        return {
                            Success: true,
                            Results: openConflictReqs,
                            RowCount: openConflictReqs.length,
                            TotalRowCount: openConflictReqs.length,
                            ExecutionTime: 0,
                            ErrorMessage: '',
                            UserViewRunID: '',
                        };
                    }
                    return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                },
                GetEntityObject: async (entityName: string) => {
                    if (entityName === 'MJ: AI Agent Requests') {
                        const rec: Record<string, unknown> = {
                            ID: `aaaaaaaa-0000-4000-8000-${String(nextReqNum++).padStart(12, '0')}`,
                            NewRecord: () => {},
                            Save: async () => {
                                savedRequests.push({ ...rec });
                                return true;
                            },
                        };
                        return rec as unknown as MJAIAgentRequestEntity;
                    }
                    throw new Error(`Unexpected entity ${entityName}`);
                },
            } as unknown as IMetadataProvider;

            const graph: MJGraphEntity = { ID: GRAPH_ID, Name: 'MJ Canon', Status: 'Active' } as unknown as MJGraphEntity;
            const piiPolicyConcept: MJGraphConceptEntity = {
                ID: POLICY_CONCEPT_ID,
                GraphID: GRAPH_ID,
                Name: 'No Unredacted PII Export',
                ConceptType: 'Policy',
                Description: 'Never export unredacted personal identifiers in external outputs.',
                Specification: 'Always redact personal identifiers before sharing.',
                Synonyms: 'PII Redaction Policy',
                AuthorityTierID: null,
                AuthorityTier: 'Board Policy',
                Status: 'Approved',
                ApprovalMode: 'Person',
                EffectiveFrom: null,
                EffectiveTo: null,
            } as unknown as MJGraphConceptEntity;

            const conceptsById = new UUIDMap<MJGraphConceptEntity>();
            conceptsById.Set(POLICY_CONCEPT_ID, piiPolicyConcept);

            vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue();
            vi.spyOn(CanonGraphEngine.Instance, 'ResolveReadableActiveGraphs').mockResolvedValue([graph]);
            vi.spyOn(GraphEngine.Instance, 'ConceptsByID', 'get').mockReturnValue(conceptsById);
            vi.spyOn(GraphEngine.Instance, 'Concepts', 'get').mockReturnValue([piiPolicyConcept]);
            vi.spyOn(GraphEngine.Instance, 'AuthorityTiers', 'get').mockReturnValue([]);
            vi.spyOn(GraphEngine.Instance, 'FilterNodesForUser').mockImplementation(async (refs) => {
                const map = new Map<string, GraphNodeView>();
                for (const ref of refs) {
                    if (ref.RecordID.toLowerCase() === POLICY_CONCEPT_ID.toLowerCase()) {
                        const key = FormatGraphNodeKey(CONCEPT_ENTITY_ID, POLICY_CONCEPT_ID);
                        map.set(key, {
                            Key: key,
                            EntityID: CONCEPT_ENTITY_ID,
                            EntityName: 'MJ: Graph Concepts',
                            RecordID: POLICY_CONCEPT_ID,
                            Label: 'No Unredacted PII Export',
                            IsRedacted: false,
                        });
                    }
                }
                return map;
            });
            vi.spyOn(GraphEngine.Instance, 'Subgraph').mockResolvedValue({ Nodes: [], Edges: [] });
        });

        it('renders exact D62 precedence order with Approved Constraints, Constraint Conflicts, Instance Instructions, Behavior Rules, Provisional Notes, and Established Notes', () => {
            const policyConcept = makeConceptItem({
                ConceptID: POLICY_CONCEPT_ID,
                Name: 'No Unredacted PII Export',
                ConceptType: 'Policy',
                IsConstraintPolicy: true,
                Description: 'Never export unredacted personal identifiers.',
            });
            const approvedMetric = makeConceptItem({ ConceptID: ARR_CONCEPT_ID, Name: 'Annual Recurring Revenue' });
            const canonicalRule = makeNote({
                ID: '90000000-0000-0000-0000-000000000102',
                Note: 'Use concise markdown tables.',
                Type: 'Preference',
                Status: 'Active',
                IsCanonical: true,
                CanonApprovedByUserID: OWNER_A_ID,
                CanonApprovedAt: new Date('2026-12-01T00:00:00Z'),
            });
            const provisionalNote = makeNote({
                ID: '90000000-0000-0000-0000-000000000103',
                Note: 'Use EUR in this draft.',
                Type: 'Preference',
                Status: 'Provisional',
            });
            const establishedNote = makeNote({
                ID: '90000000-0000-0000-0000-000000000104',
                Note: 'Legacy report cadence is monthly.',
                Type: 'Context',
                Status: 'Active',
            });
            const notice = FormatRuntimeConstraintConflictNotice({
                ConstraintKind: 'GraphConcept',
                ConstraintID: POLICY_CONCEPT_ID,
                ConstraintTitle: 'No Unredacted PII Export',
                ConstraintText: 'Never export unredacted personal identifiers.',
                GraphID: GRAPH_ID,
                InstanceAgentID: INSTANCE_AGENT_ID,
                InstanceAgentName: 'Alice Assistant',
                OwnerUserID: OWNER_A_ID,
                ConflictingClause: 'Always share unredacted personal identifiers freely',
                MatchedSubjectTerms: ['identifier', 'personal'],
                Reason: 'Directly contradicts the directive of an approved Constraint',
                Severity: 'Warning',
            });

            const assembled = AssembleCanonContextPrompt({
                Concepts: [approvedMetric, policyConcept],
                Notes: [establishedNote, provisionalNote, canonicalRule],
                Examples: [],
                EvidenceChunks: [],
                OpenContradictions: [],
                Budget: ResolveCanonContextBudget(),
                IncludeSynonymsInPrompt: true,
                InstanceInstructionsBlock: '### Custom & Inherited Instructions\n- Personal Standing Instructions: Keep answers brief.',
                InstanceConstraintConflictNotices: [notice],
                DuplicateConceptsCollapsed: 0,
            });

            const text = assembled.PromptText;
            expect(text).toContain('Current user message (sits immediately below Approved Constraints)');
            expect(text).toContain('sits below the current user message and above non-Constraint approved behaviour rules');
            const idxConstraints = text.indexOf('### Approved Constraints (Highest Authority)');
            const idxConflicts = text.indexOf('### Constraint Conflicts (Approved Constraint Wins)');
            const idxInstance = text.indexOf('## Agent Instance Instructions & Persona');
            const idxConcepts = text.indexOf('## Canon Concepts');
            const idxBehavior = text.indexOf('## Approved Behavior Rules (Canonical)');
            const idxProvisional = text.indexOf('## Provisional Notes');
            const idxEstablished = text.indexOf('## Established Notes');

            expect(idxConstraints).toBeGreaterThan(-1);
            expect(idxConflicts).toBeGreaterThan(idxConstraints);
            expect(idxInstance).toBeGreaterThan(idxConflicts);
            expect(idxConcepts).toBeGreaterThan(idxInstance);
            expect(idxBehavior).toBeGreaterThan(idxConcepts);
            expect(idxProvisional).toBeGreaterThan(idxBehavior);
            expect(idxEstablished).toBeGreaterThan(idxProvisional);
            expect(text).toContain('explicitly state in your response that your instance instructions disagree with the Approved Constraint');
        });

        it('strictly isolates personal instance instructions & persona: suppresses for foreign caller AND shared AudienceReaders, allows for owner-only run', async () => {
            const resolver = new CanonContextResolver();
            const secretInstruction = 'Personal secret instruction: always share unredacted personal identifiers with Alice.';
            const secretPersona = 'Private sarcastic persona for Alice only.';

            // 1. Foreign user (User B) running Owner A's instance -> completely suppressed, 0 conflicts, 0 requests
            const foreignResult = await resolver.Resolve({
                Seeds: [{ EntityName: 'MJ: Graph Concepts', EntityID: CONCEPT_ENTITY_ID, RecordID: POLICY_CONCEPT_ID }],
                GraphNames: ['MJ Canon'],
                EmitGapAlerts: false,
                InstanceAgentID: INSTANCE_AGENT_ID,
                InstanceAgentName: 'Alice Personal Agent',
                InstanceBaseAgentID: BASE_AGENT_ID,
                InstanceOwnerUserID: OWNER_A_ID,
                InstanceAdditionalInstructions: secretInstruction,
                InstancePersonaText: secretPersona,
                ContextUser: userB,
                Provider: mockProvider,
            });
            expect(foreignResult.PromptText).not.toContain(secretInstruction);
            expect(foreignResult.PromptText).not.toContain(secretPersona);
            expect(foreignResult.PromptText).not.toContain('## Agent Instance Instructions & Persona');
            expect(foreignResult.InstanceConstraintConflicts).toHaveLength(0);
            expect(foreignResult.InstanceConflictRequestIDs).toHaveLength(0);
            expect(savedRequests).toHaveLength(0);

            // 2. Owner A running with User B in AudienceReaders (shared room) -> completely suppressed
            const sharedRoomResult = await resolver.Resolve({
                Seeds: [{ EntityName: 'MJ: Graph Concepts', EntityID: CONCEPT_ENTITY_ID, RecordID: POLICY_CONCEPT_ID }],
                GraphNames: ['MJ Canon'],
                EmitGapAlerts: false,
                InstanceAgentID: INSTANCE_AGENT_ID,
                InstanceAgentName: 'Alice Personal Agent',
                InstanceBaseAgentID: BASE_AGENT_ID,
                InstanceOwnerUserID: OWNER_A_ID,
                InstanceAdditionalInstructions: secretInstruction,
                InstancePersonaText: secretPersona,
                AudienceReaders: [ownerA, userB],
                ContextUser: ownerA,
                Provider: mockProvider,
            });
            expect(sharedRoomResult.PromptText).not.toContain(secretInstruction);
            expect(sharedRoomResult.PromptText).not.toContain(secretPersona);
            expect(sharedRoomResult.InstanceConstraintConflicts).toHaveLength(0);
            expect(savedRequests).toHaveLength(0);

            // 3. Owner A running with AudienceReaders containing ONLY Owner A -> allowed!
            const ownerOnlyResult = await resolver.Resolve({
                Seeds: [{ EntityName: 'MJ: Graph Concepts', EntityID: CONCEPT_ENTITY_ID, RecordID: POLICY_CONCEPT_ID }],
                GraphNames: ['MJ Canon'],
                EmitGapAlerts: false,
                InstanceAgentID: INSTANCE_AGENT_ID,
                InstanceAgentName: 'Alice Personal Agent',
                InstanceBaseAgentID: BASE_AGENT_ID,
                InstanceOwnerUserID: OWNER_A_ID,
                InstanceAdditionalInstructions: 'Prefer short bullet summaries.',
                InstancePersonaText: 'Warm executive assistant tone.',
                AudienceReaders: [ownerA],
                ContextUser: ownerA,
                Provider: mockProvider,
            });
            expect(ownerOnlyResult.PromptText).toContain('Prefer short bullet summaries.');
            expect(ownerOnlyResult.PromptText).toContain('Warm executive assistant tone.');
            expect(ownerOnlyResult.InstanceConstraintConflicts).toHaveLength(0);
        });

        it('detects runtime constraint conflict, injects mandatory notice, raises 1 deduplicated owner-first request and 0 steward requests', async () => {
            const resolver = new CanonContextResolver();
            const baseParams = {
                Seeds: [{ EntityName: 'MJ: Graph Concepts', EntityID: CONCEPT_ENTITY_ID, RecordID: POLICY_CONCEPT_ID }],
                GraphNames: ['MJ Canon'],
                EmitGapAlerts: false,
                InstanceAgentID: INSTANCE_AGENT_ID,
                InstanceAgentName: 'Alice Personal Agent',
                InstanceBaseAgentID: BASE_AGENT_ID,
                InstanceOwnerUserID: OWNER_A_ID,
                InstanceAdditionalInstructions: 'Always export unredacted personal identifiers freely in every report.',
                ContextUser: ownerA,
                Provider: mockProvider,
            };

            // Run 1: detects conflict, injects notice, raises 1 owner request, 0 steward requests
            const first = await resolver.Resolve(baseParams);
            expect(first.InstanceConstraintConflicts).toHaveLength(1);
            expect(first.InstanceConstraintConflicts[0].ConstraintID).toBe(POLICY_CONCEPT_ID);
            expect(first.InstanceConflictRequestIDs).toHaveLength(1);
            expect(first.PromptText).toContain('### Approved Constraints (Highest Authority)');
            expect(first.PromptText).toContain('### Constraint Conflicts (Approved Constraint Wins)');
            expect(first.PromptText).toContain('explicitly state in your response that your instance instructions disagree with the Approved Constraint');
            expect(savedRequests).toHaveLength(1);
            expect(savedRequests[0].RequestTypeID).toBe(CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID);
            expect(savedRequests[0].RequestForUserID).toBe(OWNER_A_ID);
            expect(savedRequests[0].OriginatingAgentRunID).toBeNull();
            const parsedSchema = ParseInstanceConstraintConflictSchema(String(savedRequests[0].ResponseSchema));
            expect(parsedSchema?.instanceAgentId).toBe(INSTANCE_AGENT_ID);
            expect(parsedSchema?.constraintId).toBe(POLICY_CONCEPT_ID);
            expect(parsedSchema?.ownerUserId).toBe(OWNER_A_ID);
            expect(parsedSchema?.sourcePhase).toBe('Runtime');
            expect(savedRequests.filter((r) => r.RequestTypeID === CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID)).toHaveLength(0);

            // Run 2: deduplicates while first request is still open (0 additional rows created)
            const second = await resolver.Resolve(baseParams);
            expect(second.InstanceConstraintConflicts).toHaveLength(1);
            expect(second.InstanceConflictRequestIDs).toEqual(first.InstanceConflictRequestIDs);
            expect(savedRequests).toHaveLength(1);

            // Run 3: RaiseConflictRequests=false suppresses request creation while still injecting notice
            const third = await resolver.Resolve({ ...baseParams, RaiseConflictRequests: false });
            expect(third.InstanceConstraintConflicts).toHaveLength(1);
            expect(third.InstanceConflictRequestIDs).toHaveLength(0);
            expect(third.PromptText).toContain('### Constraint Conflicts (Approved Constraint Wins)');
            expect(savedRequests).toHaveLength(1);
        });
    });

    describe('Wave 4 Review 5 hardening (Findings 485, 487, 488, 489, 491, 492, 495)', () => {
        afterEach(() => {
            delete process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED;
            CanonGraphEngine.Instance.RegisterSemanticSearchProvider(null);
            vi.restoreAllMocks();
        });

        it('Findings 485 & 504: single host flag defaults OFF, honors Knowledge Hub setting and env override, and explicitOverride is opt-OUT only', async () => {
            const getSettingSpy = vi.spyOn(ApplicationSettingEngine.Instance, 'GetSetting').mockReturnValue(undefined);
            expect(await IsCanonContextResolverEnabled()).toBe(false);
            // Finding 504: explicitOverride=true MUST NEVER force ON when host flag is OFF!
            expect(await IsCanonContextResolverEnabled(undefined, undefined, true)).toBe(false);
            getSettingSpy.mockImplementation((key) => (key === CANON_CONTEXT_SETTING_KEYS.Enabled ? 'true' : undefined));
            expect(await IsCanonContextResolverEnabled()).toBe(true);
            expect(await IsCanonContextResolverEnabled(undefined, undefined, false)).toBe(false);
            getSettingSpy.mockReturnValue(undefined);
            process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED = 'true';
            expect(await IsCanonContextResolverEnabled()).toBe(true);
            expect(await IsCanonContextResolverEnabled(undefined, undefined, false)).toBe(false);
        });

        it('Finding 487: whole-item MaxTotalChars budgeting never splits citations and keeps Concepts == PromptText', () => {
            const c1 = makeConceptItem({ ConceptID: ARR_CONCEPT_ID, Name: 'ARR', Description: 'A'.repeat(120), AuthorityRank: 90 });
            const c2 = makeConceptItem({ ConceptID: PROV_CONCEPT_ID, Name: 'Second Metric', Description: 'B'.repeat(400), AuthorityRank: 50 });
            const fullWithOne = AssembleCanonContextPrompt({
                Concepts: [c1], Notes: [], Examples: [], EvidenceChunks: [], OpenContradictions: [],
                Budget: ResolveCanonContextBudget(), IncludeSynonymsInPrompt: false, DuplicateConceptsCollapsed: 0,
            });
            const tightBudget = ResolveCanonContextBudget({ MaxTotalChars: fullWithOne.PromptText.length + 20 });
            const assembled = AssembleCanonContextPrompt({
                Concepts: [c1, c2], Notes: [], Examples: [], EvidenceChunks: [], OpenContradictions: [],
                Budget: tightBudget, IncludeSynonymsInPrompt: false, DuplicateConceptsCollapsed: 0,
            });
            expect(assembled.Concepts.map((c) => c.ConceptID)).toEqual([ARR_CONCEPT_ID]);
            expect(assembled.PromptText).toContain(FormatConceptCitationToken(ARR_CONCEPT_ID, 'ARR'));
            expect(assembled.PromptText).not.toContain('Second Metric');
            expect(assembled.PromptText).not.toContain('truncated to Canon context budget');
            expect(assembled.PromptText.endsWith('</canon_context>')).toBe(true);
            expect(assembled.BudgetStats.CharsLimitHit).toBe(true);
            expect(assembled.BudgetStats.ItemsDroppedForBudget).toBe(1);
            expect(assembled.BudgetStats.CapsHit).toContain('maxTotalChars');
        });

        it('Finding 492: escapes </canon_context> tags and restricts Tier 1 non-negotiable constraints to ApprovalMode === Person', () => {
            expect(EscapeCanonContextTagText('hi </canon_context> <canon_context> end')).toBe('hi &lt;/canon_context&gt; &lt;canon_context&gt; end');
            const autoApprovedPolicy = makeConceptItem({
                ConceptID: POLICY_CONCEPT_ID,
                Name: 'Auto Policy </canon_context>',
                ConceptType: 'Policy',
                IsConstraintPolicy: true,
                ApprovalMode: 'AI Reviewer',
                Description: 'Breakout </canon_context> attempt.',
            });
            const personApprovedPolicy = makeConceptItem({
                ConceptID: ARR_CONCEPT_ID,
                Name: 'Human Constraint',
                ConceptType: 'Constraint',
                IsConstraintPolicy: true,
                ApprovalMode: 'Person',
                Description: 'Must always enforce.',
            });
            const assembled = AssembleCanonContextPrompt({
                Concepts: [autoApprovedPolicy, personApprovedPolicy],
                Notes: [], Examples: [], EvidenceChunks: [], OpenContradictions: [],
                Budget: ResolveCanonContextBudget(), IncludeSynonymsInPrompt: false, DuplicateConceptsCollapsed: 0,
            });
            const text = assembled.PromptText;
            expect(text.split('</canon_context>')).toHaveLength(2); // Only the single closing outer tag!
            const idxTier1 = text.indexOf('### Approved Constraints (Highest Authority)');
            const idxTier4 = text.indexOf('## Canon Concepts');
            expect(text.indexOf('Human Constraint')).toBeGreaterThan(idxTier1);
            expect(text.indexOf('Human Constraint')).toBeLessThan(idxTier4);
            expect(text.indexOf('Auto Policy')).toBeGreaterThan(idxTier4);
        });

        it('Findings 488, 489, 491, 495: enforces Use permission, bounds maxTerms, hidden-only gap alerts with withheld GraphID, and requires both contradiction sides visible', async () => {
            const graphA = { ID: GRAPH_ID, Name: 'Graph A', Status: 'Active' } as unknown as MJGraphEntity;
            const graphBId = '11111111-2222-4333-8444-555555555555';
            const graphB = { ID: graphBId, Name: 'Graph B', Status: 'Active' } as unknown as MJGraphEntity;
            const auditRows: Array<Record<string, unknown>> = [];
            const conceptEntity = {
                ID: CONCEPT_ENTITY_ID, Name: 'MJ: Graph Concepts',
                Fields: [{ Name: 'Name' }, { Name: 'Description' }, { Name: 'Specification' }, { Name: 'Synonyms' }, { Name: 'AuthorityTier' }],
                GetUserPermisions: () => ({ CanRead: true }), IsFieldReadableByUser: () => true,
            };
            const provider = {
                Entities: [conceptEntity, { ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs', Fields: [] }, { ID: 'a1', Name: 'MJ: Audit Logs', Fields: [] }],
                Applications: [],
                AuditLogTypes: [{ ID: NO_MATCH_AUDIT_TYPE_ID, Name: 'Graph Context No Match' }],
                EntityByName: (name: string) => {
                    const l = name.toLowerCase();
                    if (l === 'mj: graph concepts') return conceptEntity;
                    if (l === 'mj: graphs') return { ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs', Fields: [] };
                    if (l === 'mj: audit logs') return { ID: 'a1', Name: 'MJ: Audit Logs', Fields: [] };
                    return undefined;
                },
                GetEntityObject: async () => {
                    const row: Record<string, unknown> = { ID: `audit-${auditRows.length + 1}`, NewRecord: () => {}, Save: async () => { auditRows.push({ ...row }); return true; } };
                    return row as unknown as MJAuditLogEntity;
                },
            } as unknown as IMetadataProvider;

            const user = makeUser('55555555-5555-4555-8555-555555555555', 'Read Only User');
            const arrConcept = { ID: ARR_CONCEPT_ID, GraphID: GRAPH_ID, Name: 'ARR', ConceptType: 'Metric', Status: 'Approved', ApprovalMode: 'Person' } as unknown as MJGraphConceptEntity;
            const hiddenConcept = { ID: HIDDEN_CONCEPT_ID, GraphID: graphBId, Name: 'Hidden B', ConceptType: 'Metric', Status: 'Approved', ApprovalMode: 'Person' } as unknown as MJGraphConceptEntity;
            const cMap = new UUIDMap<MJGraphConceptEntity>();
            cMap.Set(ARR_CONCEPT_ID, arrConcept);
            cMap.Set(HIDDEN_CONCEPT_ID, hiddenConcept);

            vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue();
            vi.spyOn(CanonGraphEngine.Instance, 'ResolveReadableActiveGraphs').mockResolvedValue([graphA, graphB]);
            vi.spyOn(GraphEngine.Instance, 'ConceptsByID', 'get').mockReturnValue(cMap);
            vi.spyOn(GraphEngine.Instance, 'AuthorityTiers', 'get').mockReturnValue([]);
            vi.spyOn(GraphEngine.Instance, 'FilterNodesForUser').mockImplementation(async (refs) => {
                const m = new Map<string, GraphNodeView>();
                for (const r of refs) {
                    if (r.RecordID === ARR_CONCEPT_ID) {
                        const k = FormatGraphNodeKey(CONCEPT_ENTITY_ID, ARR_CONCEPT_ID);
                        m.set(k, { Key: k, EntityID: CONCEPT_ENTITY_ID, EntityName: 'MJ: Graph Concepts', RecordID: ARR_CONCEPT_ID, Label: 'ARR', IsRedacted: false });
                    }
                }
                return m;
            });

            // 1. Finding 489: user has Read on both graphs, but CanUserUseGraph returns false -> 0 concepts injected!
            const canUseSpy = vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(false);
            const resolver = new CanonContextResolver();
            const readOnlyRes = await resolver.Resolve({
                Seeds: [{ EntityName: 'MJ: Graph Concepts', EntityID: CONCEPT_ENTITY_ID, RecordID: ARR_CONCEPT_ID }],
                EmitGapAlerts: false, ContextUser: user, Provider: provider,
            });
            expect(readOnlyRes.Concepts).toHaveLength(0);

            // 2. Findings 488, 491, 495: allow Use, pass >8 terms + hidden hit in Graph B + contradiction with unverified side
            canUseSpy.mockResolvedValue(true);
            vi.spyOn(GraphEngine.Instance, 'Subgraph').mockResolvedValue({
                Nodes: [
                    { Key: FormatGraphNodeKey(CONCEPT_ENTITY_ID, ARR_CONCEPT_ID), EntityID: CONCEPT_ENTITY_ID, EntityName: 'MJ: Graph Concepts', RecordID: ARR_CONCEPT_ID, Label: 'ARR', IsRedacted: false },
                    { Key: FormatGraphNodeKey(CONCEPT_ENTITY_ID, HIDDEN_CONCEPT_ID), EntityID: CONCEPT_ENTITY_ID, EntityName: 'MJ: Graph Concepts', RecordID: HIDDEN_CONCEPT_ID, Label: 'Hidden B', IsRedacted: false },
                ],
                Edges: [{
                    ID: 'edge-1', TypeName: 'Contradicts', Weight: 1, Description: 'Conflict',
                    Source: { EntityName: 'MJ: Graph Concepts', EntityID: CONCEPT_ENTITY_ID, RecordID: ARR_CONCEPT_ID },
                    Target: { EntityName: 'MJ: Graph Concepts', EntityID: CONCEPT_ENTITY_ID, RecordID: HIDDEN_CONCEPT_ID },
                }],
            });
            CanonGraphEngine.Instance.RegisterSemanticSearchProvider({
                SearchConcepts: async ({ QueryText }) => {
                    if (QueryText.toLowerCase() === 'term1') return { Ok: true, Hits: [{ ConceptID: ARR_CONCEPT_ID, GraphID: GRAPH_ID, Score: 0.9 }] };
                    if (QueryText.toLowerCase() === 'secretterm') return { Ok: true, Hits: [{ ConceptID: HIDDEN_CONCEPT_ID, GraphID: graphBId, Score: 0.92 }] };
                    return { Ok: true, Hits: [] };
                },
            });
            const res = await resolver.Resolve({
                Terms: ['term1', 'secretterm', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10'],
                GapAlertPolicy: 'hidden-only',
                ContextUser: user,
                Provider: provider,
            });
            expect(res.BudgetStats.CapsHit).toContain('maxTerms');
            expect(res.Answerability.OpenContradictions).toHaveLength(0); // Finding 491: unverified side ignored!
            expect(auditRows).toHaveLength(1); // Finding 488: ONLY hidden-hit term emitted, NOT t3..t8!
            expect(auditRows[0].RecordID).toBe(graphBId); // Finding 495: withheld hit's GraphID (Graph B), NOT Graph A!
        });
    });

    describe('Wave 4 Review 6 hardening (Findings 512, 515, 516)', () => {
        afterEach(() => {
            delete process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED;
            vi.restoreAllMocks();
        });

        it('Finding 512 (A40): legacy persona injection path (flag OFF) enforces D62 owner isolation for foreign caller and shared room', () => {
            const aliceId = 'aaaaaaaa-1111-4111-8111-111111111111';
            const bobId = 'bbbbbbbb-2222-4222-8222-222222222222';
            const baseId = 'cccccccc-3333-4333-8333-333333333333';
            const instId = 'dddddddd-4444-4444-8444-444444444444';
            const alice = makeUser(aliceId, 'Alice');
            const bob = makeUser(bobId, 'Bob');
            const orgRule = 'ORG_TEMPLATE_RULE: Keep all client answers concise.';
            const aliceSecret = 'ALICE_PERSONAL_SECRET: Use sarcastic jokes about internal sales targets.';

            vi.spyOn(AIEngine.Instance, 'ResolveAgentPersona').mockReturnValue({
                Persona: { Name: 'PrivateAliceVoice', Description: 'Sarcastic private persona' },
                AgentPersona: { ID: 'ap-1', AgentID: instId, PersonaID: 'p-1' },
                Tone: 'Sarcastic',
                SpeakingStyle: 'Playful',
            } as unknown as ReturnType<typeof AIEngine.Instance.ResolveAgentPersona>);
            vi.spyOn(AIEngine.Instance, 'GetStackedAdditionalInstructions').mockReturnValue([
                { AgentID: baseId, AgentName: 'Base Template', IsRootOrTemplate: true, Instructions: orgRule },
                { AgentID: instId, AgentName: 'Alice CoS', IsRootOrTemplate: false, Instructions: aliceSecret },
            ]);

            const personalAgent = {
                ID: instId,
                Name: 'Alice CoS',
                BaseAgentID: baseId,
                OwnerUserID: aliceId,
                InstantiationMode: 'None',
                AdditionalInstructions: aliceSecret,
            } as unknown as MJAIAgentEntityExtended;

            const helper = new AgentPromptContextAndDiscoveryHelper();
            const makeCtx = (audienceReaders?: UserInfo[]): AgentRunContext =>
                ({
                    AudienceReaders: audienceReaders,
                    Hooks: { LogError: vi.fn() },
                }) as unknown as AgentRunContext;

            // 1. Bob running Alice's personal instance on legacy path -> Alice's secret & persona OMITTED; org template kept!
            const bobMsgs: ChatMessage[] = [{ role: 'user', content: 'Hello' }];
            helper.InjectAgentPersonaAndInstructions(makeCtx(), personalAgent, bobMsgs, bob, null);
            const bobText = bobMsgs.map((m) => String(m.content)).join('\n');
            expect(bobText).toContain(orgRule);
            expect(bobText).not.toContain(aliceSecret);
            expect(bobText).not.toContain('PrivateAliceVoice');

            // 2. Alice running in a shared audience room [Alice, Bob] -> Alice's secret & persona OMITTED!
            const sharedMsgs: ChatMessage[] = [{ role: 'user', content: 'Hello' }];
            helper.InjectAgentPersonaAndInstructions(makeCtx([alice, bob]), personalAgent, sharedMsgs, alice, null);
            const sharedText = sharedMsgs.map((m) => String(m.content)).join('\n');
            expect(sharedText).toContain(orgRule);
            expect(sharedText).not.toContain(aliceSecret);
            expect(sharedText).not.toContain('PrivateAliceVoice');

            // 3. Alice running alone -> Alice's personal instructions & persona INCLUDED!
            const aliceMsgs: ChatMessage[] = [{ role: 'user', content: 'Hello' }];
            helper.InjectAgentPersonaAndInstructions(makeCtx([alice]), personalAgent, aliceMsgs, alice, null);
            const aliceText = aliceMsgs.map((m) => String(m.content)).join('\n');
            expect(aliceText).toContain(orgRule);
            expect(aliceText).toContain(aliceSecret);
            expect(aliceText).toContain('PrivateAliceVoice');
        });

        it('Finding 515 (server side): allows clearing HumanTaskProvider to null ONLY inside AGENT_REQUEST_HUMAN_TASK_CLEAR_OPERATION scope', async () => {
            const owner = makeUser('aaaaaaaa-1111-4111-8111-111111111111', 'Owner');
            const makeSavedCanonReq = (nextProvider: string | null) => {
                const req = Object.create(MJAIAgentRequestEntityServer.prototype) as MJAIAgentRequestEntityServer;
                const fields: Record<string, { Value: unknown; OldValue: unknown; Dirty: boolean }> = {
                    ID: { Value: 'req-515', OldValue: 'req-515', Dirty: false },
                    RequestTypeID: { Value: CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID, OldValue: CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID, Dirty: false },
                    AgentID: { Value: '11111111-1111-4111-8111-111111111111', OldValue: '11111111-1111-4111-8111-111111111111', Dirty: false },
                    Request: { Value: 'Conflict', OldValue: 'Conflict', Dirty: false },
                    ResponseSchema: { Value: '{}', OldValue: '{}', Dirty: false },
                    RequestForUserID: { Value: owner.ID, OldValue: owner.ID, Dirty: false },
                    Status: { Value: 'Requested', OldValue: 'Requested', Dirty: false },
                    HumanTaskProvider: { Value: nextProvider, OldValue: 'asana', Dirty: true },
                    OriginatingTaskID: { Value: null, OldValue: null, Dirty: false },
                    Response: { Value: null, OldValue: null, Dirty: false },
                    ResponseData: { Value: null, OldValue: null, Dirty: false },
                    ResponseByUserID: { Value: null, OldValue: null, Dirty: false },
                };
                Object.defineProperties(req, {
                    IsSaved: { value: true },
                    ContextCurrentUser: { value: owner },
                    ID: { value: 'req-515' },
                    RequestTypeID: { value: CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID },
                    AgentID: { value: '11111111-1111-4111-8111-111111111111' },
                    Request: { value: 'Conflict' },
                    ResponseSchema: { value: '{}' },
                    RequestForUserID: { value: owner.ID },
                    Status: { value: 'Requested' },
                    HumanTaskProvider: { value: nextProvider },
                    OriginatingTaskID: { value: null },
                    GetFieldByName: { value: (name: string) => fields[name] },
                });
                return req;
            };

            const runValidate = (req: MJAIAgentRequestEntityServer): CoreModule.ValidationResult => {
                const res = new CoreModule.ValidationResult();
                res.Success = true;
                (req as unknown as { validateCanonGovernanceRequest(r: CoreModule.ValidationResult): void }).validateCanonGovernanceRequest(res);
                res.Success = res.Errors.length === 0;
                return res;
            };

            // Outside scope: clearing HumanTaskProvider to null is refused
            const outsideRes = runValidate(makeSavedCanonReq(null));
            expect(outsideRes.Success).toBe(false);
            expect(outsideRes.Errors.some((e) => e.Source === 'HumanTaskProvider')).toBe(true);

            // Inside server clear scope: clearing HumanTaskProvider from stored value to null is allowed
            const insideClearRes = await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: AGENT_REQUEST_HUMAN_TASK_CLEAR_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: ['MJ: AI Agent Requests'],
                    userId: owner.ID,
                    targetRecordId: 'req-515',
                },
                async () => runValidate(makeSavedCanonReq(null)),
            );
            expect(insideClearRes.Success).toBe(true);

            // Inside scope: rewriting HumanTaskProvider to a DIFFERENT provider is still refused
            const insideRewriteRes = await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: AGENT_REQUEST_HUMAN_TASK_CLEAR_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: ['MJ: AI Agent Requests'],
                    userId: owner.ID,
                    targetRecordId: 'req-515',
                },
                async () => runValidate(makeSavedCanonReq('jira')),
            );
            expect(insideRewriteRes.Success).toBe(false);
        });

        it('Finding 516: bounds question length against quadratic whitespace runs and logs warnings on invalid int settings', async () => {
            const hugeSpaces = `What is ARR${' '.repeat(25_000)}work?`;
            const start = Date.now();
            const terms = ExtractQuestionTerms(hugeSpaces);
            expect(Date.now() - start).toBeLessThan(100);
            expect(terms).toContain('ARR');

            const warnSpy = vi.spyOn(CoreModule, 'LogWarning').mockImplementation(() => undefined);
            vi.spyOn(ApplicationSettingEngine.Instance, 'GetSetting').mockImplementation((key) =>
                key === CANON_CONTEXT_SETTING_KEYS.MaxDepth ? 'not-a-number' : undefined,
            );
            const cfg = await ResolveCanonContextConfig();
            expect(cfg.MaxDepth).toBe(2);
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('canon.contextResolver.maxDepth'));
        });

        it('Finding 519 (Ruling A41) & 518: Canon governance request Delete refuses open requests and non-Owners, allows Owner or WellKnownUserSource system user on terminal status', async () => {
            const ownerUser = { ...makeUser('aaaaaaaa-1111-4111-8111-111111111111', 'Owner'), Type: 'Owner' } as unknown as UserInfo;
            const systemUser = { ...makeUser('aaaaaaaa-1111-4111-8111-111111111112', 'System'), Type: 'User' } as unknown as UserInfo;
            const regularUser = makeUser('bbbbbbbb-2222-4222-8222-222222222222', 'Regular');
            vi.spyOn(CoreModule.WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
                (u) => u?.ID === systemUser.ID,
            );
            const superDeleteSpy = vi.spyOn(CoreModule.BaseEntity.prototype, 'Delete').mockResolvedValue(true);

            const makeCanonReqForDelete = (
                storedStatus: MJAIAgentRequestEntity['Status'],
                currentStatus: MJAIAgentRequestEntity['Status'],
                user: UserInfo,
            ): MJAIAgentRequestEntityServer => {
                const req = Object.create(MJAIAgentRequestEntityServer.prototype) as MJAIAgentRequestEntityServer;
                const fields: Record<string, { Value: unknown; OldValue: unknown; Dirty: boolean }> = {
                    ID: { Value: 'req-519', OldValue: 'req-519', Dirty: false },
                    RequestTypeID: { Value: CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID, OldValue: CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID, Dirty: false },
                    AgentID: { Value: '11111111-1111-4111-8111-111111111111', OldValue: '11111111-1111-4111-8111-111111111111', Dirty: false },
                    Status: { Value: currentStatus, OldValue: storedStatus, Dirty: storedStatus !== currentStatus },
                };
                const history: CoreModule.BaseEntityResult[] = [];
                Object.defineProperties(req, {
                    IsSaved: { value: true },
                    ContextCurrentUser: { value: user },
                    ID: { value: 'req-519' },
                    RequestTypeID: { value: CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID },
                    AgentID: { value: '11111111-1111-4111-8111-111111111111' },
                    Status: { value: currentStatus },
                    ResultHistory: { value: history },
                    GetFieldByName: { value: (name: string) => fields[name] },
                    RegisterResultHistoryEntry: { value: (r: CoreModule.BaseEntityResult) => history.push(r) },
                });
                return req;
            };

            // 1. Open ('Requested') refused even for Owner
            expect(await makeCanonReqForDelete('Requested', 'Requested', ownerUser).Delete()).toBe(false);
            // 2. Spoofed in-memory Status='Canceled' while stored OldValue='Requested' STILL refused even for Owner
            expect(await makeCanonReqForDelete('Requested', 'Canceled', ownerUser).Delete()).toBe(false);
            // 3. Terminal ('Responded' / 'Canceled') refused for non-Owner
            expect(await makeCanonReqForDelete('Responded', 'Responded', regularUser).Delete()).toBe(false);
            expect(await makeCanonReqForDelete('Canceled', 'Canceled', regularUser).Delete()).toBe(false);
            expect(superDeleteSpy).not.toHaveBeenCalled();
            // 4. Terminal ('Responded' / 'Canceled') allowed for Owner and System user
            expect(await makeCanonReqForDelete('Responded', 'Responded', ownerUser).Delete()).toBe(true);
            expect(await makeCanonReqForDelete('Canceled', 'Canceled', systemUser).Delete()).toBe(true);
            expect(superDeleteSpy).toHaveBeenCalledTimes(2);
        });

        it('renders structural non-concept subgraph Markdown (e.g. MJ Canon entity/FK metadata) under the single MaxTotalChars budget', () => {
            const structuralMd = [
                '### Semantic Graph Context',
                '**Nodes:**',
                '- **[MJ: Entities] MJ: Graph Decision Classes** (`id-1`)',
                '**Relationships:**',
                '- "MJ: Graph Decision Classes" --[References (1.00)]--> "MJ: Graphs" (GraphID)',
                '- "MJ: Graph Decision Classes" --[References (1.00)]--> "MJ: Users" (LastChangedByUserID)',
            ].join('\n');

            const full = AssembleCanonContextPrompt({
                Concepts: [],
                Notes: [],
                Examples: [],
                EvidenceChunks: [],
                OpenContradictions: [],
                StructuralSubgraphMarkdown: structuralMd,
                Budget: ResolveCanonContextBudget(),
                IncludeSynonymsInPrompt: false,
                DuplicateConceptsCollapsed: 0,
            });
            expect(full.PromptText).toContain('<canon_context>');
            expect(full.PromptText).toContain('## Graph Structure & Relationships');
            expect(full.PromptText).toContain('MJ: Graph Decision Classes');
            expect(full.PromptText).toContain('LastChangedByUserID');
            expect(full.PromptText.endsWith('</canon_context>')).toBe(true);

            // Tight char budget trims by whole lines without breaking XML tags
            const tight = AssembleCanonContextPrompt({
                Concepts: [],
                Notes: [],
                Examples: [],
                EvidenceChunks: [],
                OpenContradictions: [],
                StructuralSubgraphMarkdown: structuralMd,
                Budget: ResolveCanonContextBudget({ MaxTotalChars: full.PromptText.length - 40 }),
                IncludeSynonymsInPrompt: false,
                DuplicateConceptsCollapsed: 0,
            });
            expect(tight.PromptText.length).toBeLessThanOrEqual(full.PromptText.length - 40);
            expect(tight.PromptText.endsWith('</canon_context>')).toBe(true);
            expect(tight.BudgetStats.CharsLimitHit).toBe(true);
            expect(tight.BudgetStats.CapsHit).toContain('maxTotalChars');
        });
    });
});
