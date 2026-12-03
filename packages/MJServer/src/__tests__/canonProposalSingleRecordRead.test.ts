import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    EntityInfo,
    IMetadataProvider,
    RunView,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { GraphEngine, PROPOSAL_LEDGER_ENTITY } from '@memberjunction/core-entities';
import { EnsureCanonProposalAndContextReadHooksRegistered } from '@memberjunction/core-entities-server';
import { ResolverBase } from '../generic/ResolverBase';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const UNAUTH_USER_ID = '22222222-2222-4222-8222-222222222222';
const PROPOSER_ID = '33333333-3333-4333-8333-333333333333';
const SYSTEM_ID = '44444444-4444-4444-8444-444444444444';
const GRAPH_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const GRAPHS_ENTITY_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const PROPOSAL_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const BLIND_BRIEF = JSON.stringify({
    WhatIsProposed: { ProposalID: PROPOSAL_ID, ProposalType: 'Create Canon Concept', Title: 'Secret Term', Claim: 'Claim', TargetSummary: 'Target' },
    IsRecommendationHidden: true,
    Recommendation: { Decision: 'Approve', Rationale: 'Hidden AI rationale', Confidence: 0.91, ReviewerModelID: 'm-rev', CalibratedConfidence: 0.89 },
    DisplayedRecommendation: null,
});

function makeUser(id: string, type: 'Owner' | 'User', provider?: IMetadataProvider): UserInfo {
    return new UserInfo(provider, {
        ID: id,
        Name: `${type}-${id.slice(0, 4)}`,
        Email: `${id.slice(0, 4)}@example.com`,
        Type: type,
        IsActive: true,
        UserRoles: [{ UserID: id, RoleID: 'role-ui', Role: 'UI' }],
    });
}

class TestProposalResolver extends ResolverBase {
    public MapSingle(
        entityName: string,
        dataObject: Record<string, unknown>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<Record<string, unknown> | null> {
        return this.MapFieldNamesToCodeNames(entityName, dataObject, contextUser, provider) as Promise<Record<string, unknown> | null>;
    }
}

function makeProposalProvider(): IMetadataProvider {
    const propEntity = new EntityInfo({
        ID: 'e-prop',
        Name: PROPOSAL_LEDGER_ENTITY,
        SchemaName: '__mj',
        BaseTable: 'AIAgentLearningCycleProposal',
        BaseView: 'vwAIAgentLearningCycleProposals',
        Fields: [
            { ID: 'f1', EntityID: 'e-prop', Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'f2', EntityID: 'e-prop', Sequence: 2, Name: 'UserID', Type: 'uniqueidentifier' },
            { ID: 'f3', EntityID: 'e-prop', Sequence: 3, Name: 'PrimaryScopeEntityID', Type: 'uniqueidentifier' },
            { ID: 'f4', EntityID: 'e-prop', Sequence: 4, Name: 'PrimaryScopeRecordID', Type: 'nvarchar' },
            { ID: 'f5', EntityID: 'e-prop', Sequence: 5, Name: 'Status', Type: 'nvarchar' },
            { ID: 'f6', EntityID: 'e-prop', Sequence: 6, Name: 'AIReviewerDecision', Type: 'nvarchar' },
            { ID: 'f7', EntityID: 'e-prop', Sequence: 7, Name: 'AIReviewerRationale', Type: 'nvarchar' },
            { ID: 'f8', EntityID: 'e-prop', Sequence: 8, Name: 'AIReviewerConfidence', Type: 'decimal' },
            { ID: 'f9', EntityID: 'e-prop', Sequence: 9, Name: 'AIReviewerModelID', Type: 'uniqueidentifier' },
            { ID: 'f10', EntityID: 'e-prop', Sequence: 10, Name: 'ReviewBrief', Type: 'nvarchar' },
        ],
    });
    const graphsEntity = new EntityInfo({
        ID: GRAPHS_ENTITY_ID,
        Name: 'MJ: Graphs',
        SchemaName: '__mj',
        BaseTable: 'Graph',
        BaseView: 'vwGraphs',
        Fields: [{ ID: 'g1', EntityID: GRAPHS_ENTITY_ID, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }],
    });
    return {
        ProviderType: 'Database',
        Entities: [propEntity, graphsEntity],
        EntityByName: (name: string) => {
            if (name === PROPOSAL_LEDGER_ENTITY) return propEntity;
            if (name === 'MJ: Graphs') return graphsEntity;
            return undefined;
        },
    } as unknown as IMetadataProvider;
}

describe('Single-record GraphQL read authorization and D41 blind-sample redaction for proposals (Finding 736)', () => {
    beforeEach(() => {
        EnsureCanonProposalAndContextReadHooksRegistered();
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u) => Boolean(u && u.ID === SYSTEM_ID),
        );
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(makeUser(SYSTEM_ID, 'Owner'));
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('returns null through ResolverBase.MapFieldNamesToCodeNames when an unauthorized caller reads a proposal by ID', async () => {
        const provider = makeProposalProvider();
        const unauthUser = makeUser(UNAUTH_USER_ID, 'User', provider);
        vi.spyOn(GraphEngine.Instance, 'IsGraphAdminUser').mockReturnValue(false);
        vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(false);
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(false);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        } as unknown as RunView);

        const resolver = new TestProposalResolver();
        const mapped = await resolver.MapSingle(
            PROPOSAL_LEDGER_ENTITY,
            {
                ID: PROPOSAL_ID,
                UserID: PROPOSER_ID,
                PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
                PrimaryScopeRecordID: GRAPH_ID,
                Status: 'Awaiting Approval',
                AIReviewerDecision: 'Approve',
                AIReviewerRationale: 'Hidden AI rationale',
                AIReviewerConfidence: 0.91,
                AIReviewerModelID: 'm-rev',
                ReviewBrief: BLIND_BRIEF,
            },
            unauthUser,
            provider,
        );
        expect(mapped).toBeNull();
    });

    it('redacts blind-sampled AI reviewer fields through ResolverBase.MapFieldNamesToCodeNames for Owners and proposers while unsettled, and reveals once settled', async () => {
        const provider = makeProposalProvider();
        const ownerUser = makeUser(OWNER_ID, 'Owner', provider);
        const proposerUser = makeUser(PROPOSER_ID, 'User', provider);
        const systemUser = makeUser(SYSTEM_ID, 'Owner', provider);
        vi.spyOn(GraphEngine.Instance, 'IsGraphAdminUser').mockReturnValue(false);
        vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(false);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        } as unknown as RunView);

        const resolver = new TestProposalResolver();
        const makeOpenRow = () => ({
            ID: PROPOSAL_ID,
            UserID: PROPOSER_ID,
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: GRAPH_ID,
            Status: 'Awaiting Approval',
            AIReviewerDecision: 'Approve',
            AIReviewerRationale: 'Hidden AI rationale',
            AIReviewerConfidence: 0.91,
            AIReviewerModelID: 'm-rev',
            ReviewBrief: BLIND_BRIEF,
        });

        // Owner reading unsettled blind-sampled proposal gets redacted fields
        const ownerMapped = await resolver.MapSingle(PROPOSAL_LEDGER_ENTITY, makeOpenRow(), ownerUser, provider);
        expect(ownerMapped).not.toBeNull();
        expect(ownerMapped!['AIReviewerDecision']).toBeNull();
        expect(ownerMapped!['AIReviewerRationale']).toBeNull();
        expect(ownerMapped!['AIReviewerConfidence']).toBeNull();
        expect(ownerMapped!['AIReviewerModelID']).toBeNull();
        expect(JSON.parse(String(ownerMapped!['ReviewBrief']))['Recommendation']).toBeNull();

        // Proposer reading unsettled blind-sampled proposal also gets redacted fields
        const proposerMapped = await resolver.MapSingle(PROPOSAL_LEDGER_ENTITY, makeOpenRow(), proposerUser, provider);
        expect(proposerMapped).not.toBeNull();
        expect(proposerMapped!['AIReviewerDecision']).toBeNull();

        // System user sees unredacted fields even while unsettled
        const systemMapped = await resolver.MapSingle(PROPOSAL_LEDGER_ENTITY, makeOpenRow(), systemUser, provider);
        expect(systemMapped!['AIReviewerDecision']).toBe('Approve');

        // Once settled, Owner sees full AIReviewerDecision & ReviewBrief for audit
        const settledMapped = await resolver.MapSingle(
            PROPOSAL_LEDGER_ENTITY,
            { ...makeOpenRow(), Status: 'Applied' },
            ownerUser,
            provider,
        );
        expect(settledMapped!['AIReviewerDecision']).toBe('Approve');
        expect(settledMapped!['AIReviewerRationale']).toBe('Hidden AI rationale');
    });
});
