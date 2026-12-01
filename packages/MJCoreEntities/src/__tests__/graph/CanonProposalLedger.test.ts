/**
 * Unit tests for CanonProposalLedger & LearningCycleProposalMaterializer (Slice 4.2, D43, D68, Frozen Test #8).
 */
import { describe, expect, it } from 'vitest';
import { CompositeKey, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import {
    CANON_REVIEWER_AGENT_ID,
    CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID,
    CANON_SOURCE_RETRACTION_REQUEST_TYPE_NAME,
    ComputeCanonProposalClaimHash,
    ComputeMonotonicSourceTrustCeiling,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    PROPOSAL_LEDGER_ENTITY,
    RaiseCanonSourceRetractionReview,
    RecordCanonProposal,
} from '../../graph/CanonProposalLedger';
import {
    ParseProposalSettlementMetadata,
    SettleCanonProposal,
    SettleProposalFromAgentRequest,
} from '../../graph/LearningCycleProposalMaterializer';
import type {
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentRequestEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
} from '../../generated/entity_subclasses';

const GRAPH_ID = '11111111-1111-4111-8111-111111111111';
const CONCEPT_ID = '22222222-2222-4222-8222-222222222222';
const EDGE_ID = '33333333-3333-4333-8333-333333333333';
const ENTITY_ID = '44444444-4444-4444-8444-444444444444';
const OWNER_USER = { ID: '99999999-9999-4999-8999-999999999999', Name: 'Steward', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;

interface MockRecord {
    ID: string;
    [key: string]: string | number | boolean | Date | { CompleteMessage: string } | null | undefined | ((...args: never[]) => unknown);
    NewRecord: () => void;
    InnerLoad: (key: CompositeKey) => Promise<boolean>;
    Save: () => Promise<boolean>;
    LatestResult: { CompleteMessage: string } | null;
}

function makeInMemoryProvider() {
    const proposals = new Map<string, MockRecord>();
    const sources = new Map<string, MockRecord>();
    const requests = new Map<string, MockRecord>();
    const concepts = new Map<string, MockRecord>();
    const edges = new Map<string, MockRecord>();
    let seq = 1;
    let failNextConceptSave = false;

    const copyDataFields = (source: MockRecord): Record<string, string | number | boolean | Date | null> => {
        const out: Record<string, string | number | boolean | Date | null> = {};
        for (const [k, v] of Object.entries(source)) {
            if (typeof v !== 'function' && k !== 'LatestResult') {
                out[k] = v as string | number | boolean | Date | null;
            }
        }
        return out;
    };

    const createRecord = (table: Map<string, MockRecord>, prefix: string, initial?: Record<string, string | number | boolean | Date | null>): MockRecord => {
        const rec: MockRecord = {
            ID: initial?.ID ? String(initial.ID) : '',
            ...(initial ?? {}),
            LatestResult: null,
            NewRecord: () => {
                rec.ID = '';
            },
            InnerLoad: async (key: CompositeKey) => {
                const targetId = key.KeyValuePairs[0]?.Value;
                const found = targetId ? table.get(String(targetId)) : undefined;
                if (!found) {
                    return false;
                }
                Object.assign(rec, copyDataFields(found));
                return true;
            },
            Save: async () => {
                if (prefix === 'concept' && failNextConceptSave) {
                    failNextConceptSave = false;
                    rec.LatestResult = { CompleteMessage: 'Approve permission denied' };
                    return false;
                }
                if (!rec.ID) {
                    rec.ID = `${prefix}-${seq++}`;
                }
                table.set(rec.ID, createRecord(table, prefix, copyDataFields(rec)));
                return true;
            },
        };
        return rec;
    };

    const seedConcept = (id: string, fields: Record<string, string | number | boolean | Date | null>) => {
        const rec = createRecord(concepts, 'concept', { ID: id, ...fields });
        concepts.set(id, rec);
        return rec;
    };

    const seedEdge = (id: string, fields: Record<string, string | number | boolean | Date | null>) => {
        const rec = createRecord(edges, 'edge', { ID: id, ...fields });
        edges.set(id, rec);
        return rec;
    };

    const provider = {
        EntityByName: (name: string) => ({ ID: ENTITY_ID, Name: name }),
        RunView: async (params: RunViewParams) => {
            if (params.EntityName === 'MJ: AI Agents') {
                return { Success: true, Results: [{ ID: CANON_REVIEWER_AGENT_ID, Name: 'Canon Reviewer' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            }
            if (params.EntityName === 'MJ: AI Agent Request Types') {
                const filter = String(params.ExtraFilter ?? '');
                const results = filter.includes(CANON_SOURCE_RETRACTION_REQUEST_TYPE_NAME)
                    ? [{ ID: CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID, Name: CANON_SOURCE_RETRACTION_REQUEST_TYPE_NAME }]
                    : [{ ID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, Name: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME }];
                return { Success: true, Results: results, RowCount: results.length, TotalRowCount: results.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            }
            if (params.EntityName === PROPOSAL_LEDGER_ENTITY) {
                const filter = String(params.ExtraFilter ?? '');
                let rows = Array.from(proposals.values());
                if (filter.includes('[ApprovalRequestID]')) {
                    const m = /\[ApprovalRequestID\] = '([^']+)'/.exec(filter);
                    rows = rows.filter((p) => p.ApprovalRequestID === m?.[1]);
                } else if (filter.includes('[AppliedGraphConceptID]')) {
                    const m = /\[AppliedGraphConceptID\] = '([^']+)'/.exec(filter);
                    rows = rows.filter((p) => p.AppliedGraphConceptID === m?.[1]);
                    if (filter.includes("Source Retraction")) {
                        rows = rows.filter((p) => p.SamplerStrategy === 'Source Retraction' && (p.Status === 'Draft' || p.Status === 'Awaiting Approval'));
                    }
                }
                return {
                    Success: true,
                    Results: rows.map((r) => createRecord(proposals, 'proposal', r as Record<string, string | number | boolean | Date | null>)),
                    RowCount: rows.length,
                    TotalRowCount: rows.length,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
        },
        GetEntityObject: async (entityName: string) => {
            if (entityName === PROPOSAL_LEDGER_ENTITY) return createRecord(proposals, 'proposal');
            if (entityName === 'MJ: AI Agent Learning Cycle Proposal Sources') return createRecord(sources, 'source');
            if (entityName === 'MJ: AI Agent Requests') return createRecord(requests, 'request');
            if (entityName === 'MJ: Graph Concepts') return createRecord(concepts, 'concept');
            if (entityName === 'MJ: Graph Edges') return createRecord(edges, 'edge');
            throw new Error(`Unexpected entity '${entityName}'`);
        },
    } as unknown as IMetadataProvider;

    return {
        provider,
        proposals,
        sources,
        requests,
        concepts,
        edges,
        seedConcept,
        seedEdge,
        setFailNextConceptSave: (v: boolean) => {
            failNextConceptSave = v;
        },
    };
}

describe('CanonProposalLedger', () => {
    it('computes monotonic minimum SourceTrustCeiling and deterministic 64-char ClaimHash', async () => {
        expect(ComputeMonotonicSourceTrustCeiling([])).toBe('Untrusted External');
        expect(ComputeMonotonicSourceTrustCeiling(['Approved Canon', 'Verified Active'])).toBe('Verified Active');
        expect(ComputeMonotonicSourceTrustCeiling(['Approved Canon', 'Untrusted External'], 'Approved Canon')).toBe('Untrusted External');

        const h1 = await ComputeCanonProposalClaimHash('Create Canon Concept', GRAPH_ID, 'Active Member');
        const h2 = await ComputeCanonProposalClaimHash('Create Canon Concept', GRAPH_ID.toUpperCase(), '  active member  ');
        expect(h1).toHaveLength(64);
        expect(h1).toBe(h2);
    });

    it('refuses Approved or Applied initial status from proposers (Frozen Test #8)', async () => {
        const env = makeInMemoryProvider();
        await expect(
            RecordCanonProposal(
                {
                    ProposalType: 'Create Canon Concept',
                    SamplerStrategy: 'Document Extraction',
                    GraphID: GRAPH_ID,
                    Title: 'Bad proposal',
                    Claim: 'Should be refused',
                    Rationale: 'Test',
                    ProblemKey: 'test:bad',
                    ProposedPayload: { graphId: GRAPH_ID },
                    InitialStatus: 'Approved' as 'Draft',
                },
                OWNER_USER,
                env.provider,
            ),
        ).rejects.toThrow(/Frozen Test #8/);
        expect(env.proposals.size).toBe(0);
    });

    it('records a proposal, exclusive-arc sources, and non-waking review request linked by ApprovalRequestID', async () => {
        const env = makeInMemoryProvider();
        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Propose concept "Annual Dues"',
                Claim: 'Annual Dues are billed on January 1.',
                Rationale: 'Extracted from bylaws',
                ProblemKey: 'canon:extract:annual-dues',
                SourceTrustCeiling: 'Approved Canon',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
                Sources: [
                    { Kind: 'Record', EntityID: ENTITY_ID, RecordID: 'chunk-1', Role: 'Other', TrustTier: 'Untrusted External' },
                ],
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: 'Review Annual Dues concept proposal',
                },
            },
            OWNER_USER,
            env.provider,
        );

        expect(recorded.ProposalID).toBeTruthy();
        expect(recorded.ApprovalRequestID).toBeTruthy();
        expect(recorded.SourceIDs).toHaveLength(1);
        const savedProp = env.proposals.get(recorded.ProposalID)!;
        expect(savedProp.Status).toBe('Awaiting Approval');
        // Monotonic trust ceiling dropped to Untrusted External because of the chunk source
        expect(savedProp.SourceTrustCeiling).toBe('Untrusted External');
        expect(savedProp.AppliedGraphConceptID).toBe(CONCEPT_ID);
        expect(savedProp.ApprovalRequestID).toBe(recorded.ApprovalRequestID);

        const savedReq = env.requests.get(recorded.ApprovalRequestID!)!;
        expect(savedReq.AgentID).toBe(CANON_REVIEWER_AGENT_ID);
        expect(savedReq.OriginatingAgentRunID).toBeNull();
        expect(savedReq.OriginatingTaskID).toBeNull();
        const meta = ParseProposalSettlementMetadata(String(savedReq.ResponseSchema));
        expect(meta?.proposalId).toBe(recorded.ProposalID);
    });

    it('D43 RaiseCanonSourceRetractionReview creates a Source Retraction proposal + review request and deduplicates open requests', async () => {
        const env = makeInMemoryProvider();
        const first = await RaiseCanonSourceRetractionReview(
            {
                GraphID: GRAPH_ID,
                ConceptID: CONCEPT_ID,
                ConceptName: 'Grace Period',
                RetractedEntityName: 'MJ: Content Item Chunks',
                RetractedRecordIDs: ['chunk-1'],
            },
            OWNER_USER,
            env.provider,
        );
        expect(first.AlreadyExisted).toBe(false);
        expect(env.proposals.size).toBe(1);
        expect(env.requests.size).toBe(1);

        const second = await RaiseCanonSourceRetractionReview(
            {
                GraphID: GRAPH_ID,
                ConceptID: CONCEPT_ID,
                ConceptName: 'Grace Period',
                RetractedEntityName: 'MJ: Content Item Chunks',
                RetractedRecordIDs: ['chunk-2'],
            },
            OWNER_USER,
            env.provider,
        );
        expect(second.AlreadyExisted).toBe(true);
        expect(second.ProposalID).toBe(first.ProposalID);
        expect(env.proposals.size).toBe(1);
    });
});

describe('LearningCycleProposalMaterializer', () => {
    it('rejecting a Create Canon Concept proposal sets the linked graph concept Status to Rejected (D68)', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Grace Period', Status: 'Proposed', Description: '30 days' });
        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Propose Grace Period',
                Claim: '30 days',
                Rationale: 'Extracted',
                ProblemKey: 'canon:grace-period',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: 'Approve or reject Grace Period',
                },
            },
            OWNER_USER,
            env.provider,
        );

        const result = await SettleProposalFromAgentRequest(
            {
                ID: recorded.ApprovalRequestID!,
                Status: 'Rejected',
                Response: 'Outdated policy',
                ResponseSchema: String(env.requests.get(recorded.ApprovalRequestID!)!.ResponseSchema),
                ResponseData: null,
            },
            OWNER_USER,
            env.provider,
        );

        expect(result.Settled).toBe(true);
        expect(result.ProposalStatus).toBe('Rejected');
        expect(result.TargetStatus).toBe('Rejected');
        expect((env.concepts.get(CONCEPT_ID) as unknown as MJGraphConceptEntity).Status).toBe('Rejected');
        expect((env.proposals.get(recorded.ProposalID) as unknown as MJAIAgentLearningCycleProposalEntity).Status).toBe('Rejected');
    });

    it('rejecting a Create Graph Edge proposal sets the linked edge Status to Rejected', async () => {
        const env = makeInMemoryProvider();
        env.seedEdge(EDGE_ID, { GraphID: GRAPH_ID, Status: 'Proposed' });
        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Create Graph Edge',
                SamplerStrategy: 'DBAutoDoc',
                GraphID: GRAPH_ID,
                Title: 'Describes edge',
                Claim: 'Entity describes Domain',
                Rationale: 'Clustered',
                ProblemKey: 'canon:edge-1',
                AppliedGraphEdgeID: EDGE_ID,
                ProposedPayload: { graphId: GRAPH_ID, edgeId: EDGE_ID },
            },
            OWNER_USER,
            env.provider,
        );

        const result = await SettleCanonProposal(recorded.Proposal, 'Rejected', OWNER_USER, env.provider);
        expect(result.Settled).toBe(true);
        expect((env.edges.get(EDGE_ID) as unknown as MJGraphEdgeEntity).Status).toBe('Rejected');
        expect(env.proposals.get(recorded.ProposalID)!.Status).toBe('Rejected');
    });

    it('approving a Create Canon Concept proposal applies steward edits and marks concept Approved and proposal Applied', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Grace Period', Status: 'Proposed', Description: 'Original' });
        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Propose Grace Period',
                Claim: 'Original',
                Rationale: 'Extracted',
                ProblemKey: 'canon:grace-period-2',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: 'Approve Grace Period',
                },
            },
            OWNER_USER,
            env.provider,
        );

        const req: Pick<MJAIAgentRequestEntity, 'ID' | 'Status' | 'Response' | 'ResponseSchema' | 'ResponseData'> = {
            ID: recorded.ApprovalRequestID!,
            Status: 'Approved',
            Response: null,
            ResponseSchema: String(env.requests.get(recorded.ApprovalRequestID!)!.ResponseSchema),
            ResponseData: JSON.stringify({ description: 'Edited by steward: 30 calendar days' }),
        };
        const result = await SettleProposalFromAgentRequest(req, OWNER_USER, env.provider);
        expect(result.Settled).toBe(true);
        expect(result.ProposalStatus).toBe('Applied');
        expect(env.concepts.get(CONCEPT_ID)!.Status).toBe('Approved');
        expect(env.concepts.get(CONCEPT_ID)!.Description).toBe('Edited by steward: 30 calendar days');
    });

    it('D43 Source Retraction settlement keeps Approved on attach_source and deprecates only on explicit deprecate', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Grace Period', Status: 'Approved', Description: '30 days' });
        const raised = await RaiseCanonSourceRetractionReview(
            {
                GraphID: GRAPH_ID,
                ConceptID: CONCEPT_ID,
                ConceptName: 'Grace Period',
                RetractedEntityName: 'MJ: Content Item Chunks',
                RetractedRecordIDs: ['chunk-1'],
            },
            OWNER_USER,
            env.provider,
        );

        const kept = await SettleProposalFromAgentRequest(
            {
                ID: raised.ApprovalRequestID,
                Status: 'Responded',
                Response: 'Attaching board minutes as new source',
                ResponseSchema: String(env.requests.get(raised.ApprovalRequestID)!.ResponseSchema),
                ResponseData: JSON.stringify({ action: 'attach_source' }),
            },
            OWNER_USER,
            env.provider,
        );
        expect(kept.Settled).toBe(true);
        expect(env.concepts.get(CONCEPT_ID)!.Status).toBe('Approved');

        // A second retraction request explicitly choosing deprecate transitions the concept to Deprecated
        const raised2 = await RaiseCanonSourceRetractionReview(
            {
                GraphID: GRAPH_ID,
                ConceptID: CONCEPT_ID,
                ConceptName: 'Grace Period',
                RetractedEntityName: 'MJ: Content Item Chunks',
                RetractedRecordIDs: ['chunk-2'],
            },
            OWNER_USER,
            env.provider,
        );
        const deprecated = await SettleProposalFromAgentRequest(
            {
                ID: raised2.ApprovalRequestID,
                Status: 'Responded',
                Response: 'Policy retired',
                ResponseSchema: String(env.requests.get(raised2.ApprovalRequestID)!.ResponseSchema),
                ResponseData: JSON.stringify({ action: 'deprecate' }),
            },
            OWNER_USER,
            env.provider,
        );
        expect(deprecated.Settled).toBe(true);
        expect(env.concepts.get(CONCEPT_ID)!.Status).toBe('Deprecated');
    });

    it('fails closed and leaves proposal unsettled when target concept save is refused', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Protected', Status: 'Proposed', Description: 'Protected' });
        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Propose Protected',
                Claim: 'Protected',
                Rationale: 'Test',
                ProblemKey: 'canon:protected',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
            },
            OWNER_USER,
            env.provider,
        );
        env.setFailNextConceptSave(true);
        await expect(SettleCanonProposal(recorded.Proposal, 'Approved', OWNER_USER, env.provider)).rejects.toThrow(
            /Approve permission denied/,
        );
        expect(env.proposals.get(recorded.ProposalID)!.Status).toBe('Awaiting Approval');
    });
});
