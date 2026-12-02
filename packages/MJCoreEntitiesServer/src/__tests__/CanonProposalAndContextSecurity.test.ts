/**
 * Security unit tests for:
 * - Findings 417, 429 & 431: Read hooks on MJ: AI Agent Learning Cycle Proposals,
 *   MJ: AI Agent Learning Cycle Proposal Sources, and MJ: AI Agent Context Items
 *   (batched ResolveVisibility, blanking joined concept names, paged TotalRowCount).
 * - Finding 421: MJAIAgentLearningCycleProposalEntityServer enforcing Frozen Test #8
 *   at the entity layer (Draft/Awaiting Approval create gate, frozen payload/targets
 *   while Awaiting Approval, settlement-only Applied/Rejected scoped to proposal.ID).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    EntityInfo,
    IMetadataProvider,
    RunViewParams,
    RunViewResult,
    ServerOperationScopeManager,
    UserInfo,
} from '@memberjunction/core';
import {
    GRAPH_PROPOSAL_BIND_APPROVAL_REQUEST_OPERATION,
    GRAPH_PROPOSAL_DETACH_TARGET_OPERATION,
    GRAPH_PROPOSAL_SETTLEMENT_OPERATION,
    GRAPH_PROPOSAL_WITHDRAW_OPERATION,
    GraphEngine,
} from '@memberjunction/core-entities';
import * as CoreModule from '@memberjunction/core';
import {
    AIAgentContextItemPostRunViewHook,
    CanonProposalPostRunViewHook,
    CanonProposalSourcePostRunViewHook,
    LEARNING_CYCLE_PROPOSALS_ENTITY,
    LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY,
    AI_AGENT_CONTEXT_ITEMS_ENTITY,
} from '../custom/CanonProposalAndContextReadSecurityHooks';
import { MJAIAgentLearningCycleProposalEntityServer } from '../custom/MJAIAgentLearningCycleProposalEntityServer.server';

const GRAPH_1 = '11111111-1111-4111-8111-111111111111';
const CONCEPT_ALLOWED = '22222222-2222-4222-8222-222222222221';
const CONCEPT_HIDDEN = '22222222-2222-4222-8222-222222222222';
const GRAPHS_ENTITY_ID = '33333333-3333-4333-8333-333333333331';
const CONCEPTS_ENTITY_ID = '33333333-3333-4333-8333-333333333332';
const PROPOSAL_A = '44444444-4444-4444-8444-444444444441';
const PROPOSAL_B = '44444444-4444-4444-8444-444444444442';
const PROPOSAL_UNLINKED = '44444444-4444-4444-8444-444444444443';
const PROPOSER_ID = '55555555-5555-4555-8555-555555555551';
const READER_ID = '55555555-5555-4555-8555-555555555552';

function makeUser(id: string, type = 'User'): UserInfo {
    return new UserInfo(undefined, {
        ID: id,
        Name: `User ${id}`,
        Email: `${id}@example.com`,
        Type: type,
        UserRoles: [{ UserID: id, RoleID: 'role-ui', Role: 'UI' }],
    });
}

function makeProvider(proposalRows: Array<Record<string, unknown>> = []): IMetadataProvider {
    const ents = [
        new EntityInfo({ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs', BaseTable: 'Graph', BaseView: 'vwGraphs' }),
        new EntityInfo({ ID: CONCEPTS_ENTITY_ID, Name: 'MJ: Graph Concepts', BaseTable: 'GraphConcept', BaseView: 'vwGraphConcepts' }),
        new EntityInfo({ ID: 'e-edges', Name: 'MJ: Graph Edges', BaseTable: 'GraphEdge', BaseView: 'vwGraphEdges' }),
        new EntityInfo({
            ID: 'e-prop',
            Name: LEARNING_CYCLE_PROPOSALS_ENTITY,
            BaseTable: 'AIAgentLearningCycleProposal',
            BaseView: 'vwAIAgentLearningCycleProposals',
            Fields: [
                { ID: 'fp1', EntityID: 'e-prop', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowUpdateAPI: false },
                { ID: 'fp2', EntityID: 'e-prop', Name: 'Status', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2, AllowUpdateAPI: true },
                { ID: 'fp3', EntityID: 'e-prop', Name: 'ProposalType', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 3, AllowUpdateAPI: true },
                { ID: 'fp4', EntityID: 'e-prop', Name: 'Title', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 4, AllowUpdateAPI: true },
                { ID: 'fp5', EntityID: 'e-prop', Name: 'Claim', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 5, AllowUpdateAPI: true },
                { ID: 'fp6', EntityID: 'e-prop', Name: 'ProposedPayload', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 6, AllowUpdateAPI: true },
                { ID: 'fp7', EntityID: 'e-prop', Name: 'AppliedGraphConceptID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 7, AllowUpdateAPI: true, AllowsNull: true },
                { ID: 'fp8', EntityID: 'e-prop', Name: 'ApprovalRequestID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 8, AllowUpdateAPI: true, AllowsNull: true },
                { ID: 'fp9', EntityID: 'e-prop', Name: 'UserID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 9, AllowUpdateAPI: true, AllowsNull: true },
                { ID: 'fp10', EntityID: 'e-prop', Name: 'ClaimHash', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 10, AllowUpdateAPI: true, AllowsNull: true },
                { ID: 'fp11', EntityID: 'e-prop', Name: 'ProblemKey', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 11, AllowUpdateAPI: true, AllowsNull: true },
                { ID: 'fp12', EntityID: 'e-prop', Name: 'PrimaryScopeEntityID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 12, AllowUpdateAPI: true, AllowsNull: true },
                { ID: 'fp13', EntityID: 'e-prop', Name: 'PrimaryScopeRecordID', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 13, AllowUpdateAPI: true, AllowsNull: true },
                { ID: 'fp14', EntityID: 'e-prop', Name: 'AppliedGraphEdgeID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 14, AllowUpdateAPI: true, AllowsNull: true },
            ],
        }),
        new EntityInfo({ ID: 'e-psrc', Name: LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY, BaseTable: 'AIAgentLearningCycleProposalSource', BaseView: 'vwAIAgentLearningCycleProposalSources' }),
        new EntityInfo({ ID: 'e-ctx', Name: AI_AGENT_CONTEXT_ITEMS_ENTITY, BaseTable: 'AIAgentContextItem', BaseView: 'vwAIAgentContextItems' }),
    ];
    return {
        ProviderType: 'Database',
        Entities: ents,
        EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
        EntityByID: (id: string) => ents.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
        RunView: async (params: RunViewParams): Promise<RunViewResult> => {
            if (params.EntityName === LEARNING_CYCLE_PROPOSALS_ENTITY) {
                return { Success: true, Results: proposalRows, RowCount: proposalRows.length, TotalRowCount: proposalRows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            }
            if (params.EntityName === 'MJ: Graph Concepts') {
                return {
                    Success: true,
                    Results: [
                        { ID: CONCEPT_ALLOWED, GraphID: GRAPH_1 },
                        { ID: CONCEPT_HIDDEN, GraphID: GRAPH_1 },
                    ],
                    RowCount: 2,
                    TotalRowCount: 2,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
        },
    } as unknown as IMetadataProvider;
}

describe('Canon Proposal & Context Item Read Security Hooks (Findings 417, 429, 431)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('Findings 417 & 429: drops proposals linked to Hidden concepts and restricts unlinked graph proposals to proposer or graph Approve holders', async () => {
        const reader = makeUser(READER_ID);
        const proposer = makeUser(PROPOSER_ID);
        const proposalRows = [
            {
                ID: PROPOSAL_A,
                UserID: PROPOSER_ID,
                PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
                PrimaryScopeRecordID: GRAPH_1,
                AppliedGraphConceptID: CONCEPT_ALLOWED,
                AppliedGraphConcept: 'Public Concept',
                Title: 'Public Concept Proposal',
            },
            {
                ID: PROPOSAL_B,
                UserID: PROPOSER_ID,
                PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
                PrimaryScopeRecordID: GRAPH_1,
                AppliedGraphConceptID: CONCEPT_HIDDEN,
                AppliedGraphConcept: 'Secret Concept',
                Title: 'Secret Concept Proposal',
            },
            {
                ID: PROPOSAL_UNLINKED,
                UserID: PROPOSER_ID,
                PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
                PrimaryScopeRecordID: GRAPH_1,
                AppliedGraphConceptID: null,
                AppliedGraphConcept: null,
                Title: 'Unlinked Draft Proposal',
            },
        ];
        const provider = makeProvider(proposalRows);
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
        vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(false);
        vi.spyOn(CoreModule, 'ResolveVisibility').mockImplementation(async (refs) => {
            const map = new Map<string, CoreModule.VisibilityDecision>();
            for (const r of refs) {
                const key = CoreModule.FormatVisibilityNodeKey(r, provider);
                const allowed = r.RecordID.toLowerCase() === CONCEPT_ALLOWED.toLowerCase();
                map.set(key, {
                    Node: r,
                    Outcome: allowed ? 'Allowed' : 'Hidden',
                    DecidingStep: 'Rule',
                    Reason: allowed ? 'visible' : 'hidden',
                });
            }
            return map;
        });

        // Ordinary reader: sees ONLY PROPOSAL_A (not hidden PROPOSAL_B, not unlinked PROPOSAL_UNLINKED)
        const readerOut = await CanonProposalPostRunViewHook(
            { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ResultType: 'simple' },
            { Success: true, Results: proposalRows, RowCount: 3, TotalRowCount: 3, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            reader,
            provider,
        );
        expect((readerOut.Results as Array<Record<string, unknown>>).map((r) => r['ID'])).toEqual([PROPOSAL_A]);

        // Proposer: sees PROPOSAL_A AND unlinked PROPOSAL_UNLINKED, still NOT hidden PROPOSAL_B
        const proposerOut = await CanonProposalPostRunViewHook(
            { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ResultType: 'simple' },
            { Success: true, Results: proposalRows, RowCount: 3, TotalRowCount: 3, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            proposer,
            provider,
        );
        expect((proposerOut.Results as Array<Record<string, unknown>>).map((r) => r['ID'])).toEqual([PROPOSAL_A, PROPOSAL_UNLINKED]);

        // Proposal Sources: drops source rows attached to hidden parent proposal OR hidden concept
        const sourceRows = [
            { ID: 'src-1', ProposalID: PROPOSAL_A, SourceGraphConceptID: CONCEPT_ALLOWED, SourceGraphConcept: 'Public Concept' },
            { ID: 'src-2', ProposalID: PROPOSAL_A, SourceGraphConceptID: CONCEPT_HIDDEN, SourceGraphConcept: 'Secret Concept' },
            { ID: 'src-3', ProposalID: PROPOSAL_B, SourceGraphConceptID: CONCEPT_ALLOWED, SourceGraphConcept: 'Public Concept' },
        ];
        const srcOut = await CanonProposalSourcePostRunViewHook(
            { EntityName: LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY, ResultType: 'simple' },
            { Success: true, Results: sourceRows, RowCount: 3, TotalRowCount: 3, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            reader,
            provider,
        );
        expect((srcOut.Results as Array<Record<string, unknown>>).map((r) => r['ID'])).toEqual(['src-1']);

        // Context Items (Finding 429): keeps rows but blanks joined GraphConcept label unless concept resolves Allowed
        const ctxRows = [
            { ID: 'ctx-1', GraphConceptID: CONCEPT_ALLOWED, GraphConcept: 'Public Concept' },
            { ID: 'ctx-2', GraphConceptID: CONCEPT_HIDDEN, GraphConcept: 'Secret Concept' },
        ];
        const ctxOut = await AIAgentContextItemPostRunViewHook(
            { EntityName: AI_AGENT_CONTEXT_ITEMS_ENTITY, ResultType: 'simple' },
            { Success: true, Results: ctxRows, RowCount: 2, TotalRowCount: 2, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            reader,
            provider,
        );
        const ctxRes = ctxOut.Results as Array<Record<string, unknown>>;
        expect(ctxRes).toHaveLength(2);
        expect(ctxRes[0]['GraphConcept']).toBe('Public Concept');
        expect(ctxRes[1]['GraphConcept']).toBeNull();
    });
});

describe('MJAIAgentLearningCycleProposalEntityServer (Finding 421 / Frozen Test #8)', () => {
    it('enforces create status gate, freezes payload/targets while Awaiting Approval, and restricts Applied/Rejected to exact-proposal settlement scope', async () => {
        const provider = makeProvider();
        const meta = provider.EntityByName(LEARNING_CYCLE_PROPOSALS_ENTITY)!;
        const dev = makeUser(PROPOSER_ID);

        // 1. Direct create as Applied -> REFUSED
        const directApplied = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        directApplied.ContextCurrentUser = dev;
        directApplied.NewRecord();
        directApplied.Status = 'Applied';
        expect((await directApplied.ValidateAsync()).Success).toBe(false);

        // 2. Create as Awaiting Approval -> ALLOWED
        const validCreate = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        validCreate.ContextCurrentUser = dev;
        validCreate.NewRecord();
        validCreate.Status = 'Awaiting Approval';
        expect((await validCreate.ValidateAsync()).Success).toBe(true);

        // 3. Saved Awaiting Approval proposal: editing ProposedPayload or AppliedGraphConceptID -> REFUSED
        const existing = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        existing.ContextCurrentUser = dev;
        await existing.LoadFromData({
            ID: PROPOSAL_A,
            Status: 'Awaiting Approval',
            ProposalType: 'Graph Concept',
            Title: 'Initial',
            Claim: 'Claim',
            ProposedPayload: '{"name":"Original"}',
            AppliedGraphConceptID: CONCEPT_ALLOWED,
            ApprovalRequestID: null,
        });
        existing.ProposedPayload = '{"name":"Tampered"}';
        expect((await existing.ValidateAsync()).Success).toBe(false);

        // Reset payload, attempt direct Applied transition outside settlement scope -> REFUSED
        await existing.LoadFromData({
            ID: PROPOSAL_A,
            Status: 'Awaiting Approval',
            ProposalType: 'Graph Concept',
            Title: 'Initial',
            Claim: 'Claim',
            ProposedPayload: '{"name":"Original"}',
            AppliedGraphConceptID: CONCEPT_ALLOWED,
            ApprovalRequestID: null,
        });
        existing.Status = 'Applied';
        expect((await existing.ValidateAsync()).Success).toBe(false);

        // Settlement scope for PROPOSAL_B cannot settle PROPOSAL_A -> REFUSED
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_SETTLEMENT_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [LEARNING_CYCLE_PROPOSALS_ENTITY],
                targetRecordId: PROPOSAL_B,
            },
            async () => {
                expect((await existing.ValidateAsync()).Success).toBe(false);
            },
        );

        // Settlement scope narrowed to PROPOSAL_A -> ALLOWED!
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_SETTLEMENT_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [LEARNING_CYCLE_PROPOSALS_ENTITY],
                targetRecordId: PROPOSAL_A,
            },
            async () => {
                const detachRes = await existing.ValidateAsync();
                expect(detachRes.Errors.map((e) => `${e.Source}: ${e.Message}`)).toEqual([]);
                expect(detachRes.Success).toBe(true);
            },
        );
    });

    it('Findings 448, 449, 451, 455 & 463: enforces ApprovalRequestID bind scope, UserID stamping/immutability, open-request status freeze, Delete refusal, target-detach scope, and server-derived ClaimHash', async () => {
        const REQ_1 = '66666666-6666-4666-8666-666666666661';
        const REQ_2 = '66666666-6666-4666-8666-666666666662';
        const provider = makeProvider();
        const meta = provider.EntityByName(LEARNING_CYCLE_PROPOSALS_ENTITY)!;
        const proposer = makeUser(PROPOSER_ID);

        // 449: Create ALWAYS stamps UserID from ContextCurrentUser.ID, ignoring spoofed caller UserID
        const spoofedUser = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        spoofedUser.ContextCurrentUser = proposer;
        spoofedUser.NewRecord();
        spoofedUser.Status = 'Draft';
        spoofedUser.UserID = READER_ID;
        expect((await spoofedUser.ValidateAsync()).Success).toBe(true);
        expect(spoofedUser.UserID).toBe(PROPOSER_ID);

        // 448: Creating with ApprovalRequestID outside bind scope -> REFUSED; inside bind scope -> ALLOWED
        const unauthReqCreate = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        unauthReqCreate.ContextCurrentUser = proposer;
        unauthReqCreate.NewRecord();
        unauthReqCreate.Status = 'Awaiting Approval';
        unauthReqCreate.ApprovalRequestID = REQ_1;
        expect((await unauthReqCreate.ValidateAsync()).Success).toBe(false);

        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_BIND_APPROVAL_REQUEST_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [LEARNING_CYCLE_PROPOSALS_ENTITY],
                operationToken: REQ_1,
            },
            async () => {
                expect((await unauthReqCreate.ValidateAsync()).Success).toBe(true);
            },
        );

        // 463: Create overwrites caller-supplied ClaimHash with server-derived hash
        const hashCheck = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        hashCheck.ContextCurrentUser = proposer;
        hashCheck.NewRecord();
        hashCheck.Status = 'Draft';
        hashCheck.ProposalType = 'Create Canon Concept';
        hashCheck.ProblemKey = 'canon:test-hash';
        hashCheck.Claim = 'Canonical test claim';
        hashCheck.ClaimHash = '0'.repeat(64);
        hashCheck.PrimaryScopeEntityID = GRAPHS_ENTITY_ID;
        hashCheck.PrimaryScopeRecordID = GRAPH_1;
        expect((await hashCheck.ValidateAsync()).Success).toBe(true);
        expect(hashCheck.ClaimHash).toHaveLength(64);
        expect(hashCheck.ClaimHash).not.toBe('0'.repeat(64));

        // 449: Updating UserID on a saved proposal -> REFUSED
        const existing = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        existing.ContextCurrentUser = proposer;
        await existing.LoadFromData({
            ID: PROPOSAL_A,
            Status: 'Awaiting Approval',
            UserID: PROPOSER_ID,
            ProposalType: 'Create Canon Concept',
            Title: 'Initial',
            Claim: 'Claim',
            ProblemKey: 'canon:k',
            ClaimHash: 'a'.repeat(64),
            ProposedPayload: '{"name":"Original"}',
            AppliedGraphConceptID: CONCEPT_ALLOWED,
            ApprovalRequestID: REQ_1,
        });
        existing.UserID = READER_ID;
        expect((await existing.ValidateAsync()).Success).toBe(false);

        // 448: Reassigning ApprovalRequestID once bound -> REFUSED (even inside bind scope)
        await existing.LoadFromData({
            ID: PROPOSAL_A,
            Status: 'Awaiting Approval',
            UserID: PROPOSER_ID,
            ProposalType: 'Create Canon Concept',
            Title: 'Initial',
            Claim: 'Claim',
            ProblemKey: 'canon:k',
            ClaimHash: 'a'.repeat(64),
            ProposedPayload: '{"name":"Original"}',
            AppliedGraphConceptID: CONCEPT_ALLOWED,
            ApprovalRequestID: REQ_1,
        });
        existing.ApprovalRequestID = REQ_2;
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_BIND_APPROVAL_REQUEST_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [LEARNING_CYCLE_PROPOSALS_ENTITY],
                targetRecordId: PROPOSAL_A,
                operationToken: REQ_2,
            },
            async () => {
                expect((await existing.ValidateAsync()).Success).toBe(false);
            },
        );

        // 451: Awaiting Approval -> Draft is REFUSED while approval request is open;
        // Awaiting Approval -> Rolled Back allowed ONLY inside GRAPH_PROPOSAL_WITHDRAW_OPERATION
        await existing.LoadFromData({
            ID: PROPOSAL_A,
            Status: 'Awaiting Approval',
            UserID: PROPOSER_ID,
            ProposalType: 'Create Canon Concept',
            Title: 'Initial',
            Claim: 'Claim',
            ProblemKey: 'canon:k',
            ClaimHash: 'a'.repeat(64),
            ProposedPayload: '{"name":"Original"}',
            AppliedGraphConceptID: CONCEPT_ALLOWED,
            ApprovalRequestID: REQ_1,
        });
        existing.Status = 'Draft';
        expect((await existing.ValidateAsync()).Success).toBe(false);

        existing.Status = 'Rolled Back';
        expect((await existing.ValidateAsync()).Success).toBe(false);
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_WITHDRAW_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [LEARNING_CYCLE_PROPOSALS_ENTITY],
                targetRecordId: PROPOSAL_A,
            },
            async () => {
                const detachRes = await existing.ValidateAsync();
                expect(detachRes.Errors.map((e) => `${e.Source}: ${e.Message}`)).toEqual([]);
                expect(detachRes.Success).toBe(true);
            },
        );

        // 451: Delete() on proposals is unconditionally refused
        expect(await existing.Delete()).toBe(false);
        expect(existing.LatestResult?.Message).toContain('cannot be deleted');

        // 455/457: Detaching AppliedGraphConceptID -> null on an Applied historical proposal succeeds
        // ONLY inside GRAPH_PROPOSAL_DETACH_TARGET_OPERATION
        const appliedProposal = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        appliedProposal.ContextCurrentUser = proposer;
        await appliedProposal.LoadFromData({
            ID: PROPOSAL_A,
            Status: 'Applied',
            UserID: PROPOSER_ID,
            ProposalType: 'Create Canon Concept',
            Title: 'Applied Historical',
            Claim: 'Claim',
            ProblemKey: 'canon:k',
            ClaimHash: 'a'.repeat(64),
            ProposedPayload: '{"name":"Original"}',
            AppliedGraphConceptID: CONCEPT_ALLOWED,
            ApprovalRequestID: REQ_1,
        });
        appliedProposal.AppliedGraphConceptID = null;
        expect((await appliedProposal.ValidateAsync()).Success).toBe(false);
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_DETACH_TARGET_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [LEARNING_CYCLE_PROPOSALS_ENTITY],
                targetRecordId: PROPOSAL_A,
            },
            async () => {
                const detachRes = await appliedProposal.ValidateAsync();
                expect(detachRes.Errors.map((e) => `${e.Source}: ${e.Message}`)).toEqual([]);
                expect(detachRes.Success).toBe(true);
            },
        );
    });
});
