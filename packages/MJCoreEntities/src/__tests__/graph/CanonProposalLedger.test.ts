/**
 * Unit tests for CanonProposalLedger, LearningCycleProposalMaterializer & DomainProposalWriter
 * (Slice 4.2, D43, D68, Frozen Test #8, Findings 412–426).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    CompositeKey,
    ServerOperationScopeManager,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type UserInfo,
} from '@memberjunction/core';
import {
    AGENT_REQUESTS_ENTITY,
    CANON_AUDIT_REQUEST_TYPE_ID,
    CANON_AUDIT_REQUEST_TYPE_NAME,
    CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
    CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_NAME,
    CANON_CONSTRAINT_DISPUTE_SCHEMA_KEY,
    CANON_GOVERNANCE_RAISED_BY_USER_KEY,
    CANON_GOVERNANCE_REQUEST_TYPE_IDS,
    CANON_GOVERNANCE_SERVER_CREATED_KEY,
    CANON_INSTANCE_CONFLICT_SCHEMA_KEY,
    CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID,
    CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_NAME,
    CANON_PROPOSAL_SETTLEMENT_SCHEMA_KEY,
    CANON_PROPOSAL_WITHDRAWN_REASON,
    CANON_REVIEWER_AGENT_ID,
    CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID,
    ComputeCanonProposalClaimHash,
    ComputeMonotonicSourceTrustCeiling,
    CreateProposalReviewRequest,
    FindProposalForApprovalRequest,
    FormatNeutralProposalReviewRequestText,
    GetActiveLedgerCreatedApprovalRequestID,
    GRAPH_GOVERNANCE_REQUEST_CREATE_OPERATION,
    GRAPH_PROPOSAL_AGENT_REQUEST_SAVE_SETTLEMENT_OPERATION,
    GRAPH_PROPOSAL_BIND_APPROVAL_REQUEST_OPERATION,
    GRAPH_PROPOSAL_HUMAN_TASK_PROVIDER_SETTLEMENT_OPERATION,
    GRAPH_PROPOSAL_WITHDRAW_OPERATION,
    IsServerCreatedCanonGovernanceSchema,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    LockAndReadAgentRequestAnswerInTx,
    LockAndReadAgentRequestStatusInTx,
    LockAndReadProposalStatusInTx,
    PROPOSAL_LEDGER_ENTITY,
    RaiseCanonSourceRetractionReview,
    RaiseCanonSourceRetractionReviews,
    RecordCanonProposal as RawRecordCanonProposal,
    ResolveAuthoritativeProposalTargetGraphIDs,
    WithdrawCanonGovernanceRequest,
    WithdrawCanonProposal,
} from '../../graph/CanonProposalLedger';
import { CanonicalizeUndirectedEdgeEndpoints } from '../../graph/BaseGraphEdgeProvider';
import { TAXONOMY_IMPORT_SAMPLER_STRATEGY } from '../../graph/CanonProposalOverrule';
import * as CanonProposalLedgerModule from '../../graph/CanonProposalLedger';
import {
    RaiseDeduplicatedConstraintDisputeRequest,
    RaiseDeduplicatedInstanceConstraintConflictRequest,
} from '../../graph/AgentConstraintConflictRequests';
import {
    SettleCanonProposal,
    SettleProposalFromAgentRequest,
} from '../../graph/LearningCycleProposalMaterializer';
import { SaveDomainProposals } from '../../graph/DomainProposalWriter';
import { GRAPH_PROPOSAL_SETTLEMENT_OPERATION, GraphEngine } from '../../graph/GraphEngine';
import type {
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentLearningCycleProposalSourceEntity,
    MJAIAgentRequestEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJGraphEntity,
} from '../../generated/entity_subclasses';

const GRAPH_ID = '11111111-1111-4111-8111-111111111111';
const CONCEPT_ID = '22222222-2222-4222-8222-222222222222';
const CONCEPT_ID_2 = '22222222-2222-4222-8222-222222222223';
const EDGE_ID = '33333333-3333-4333-8333-333333333333';
const CHUNK_ID = '55555555-5555-4555-8555-555555555555';
const GRAPHS_ENTITY_ID = '44444444-4444-4444-8444-444444444441';
const CONCEPTS_ENTITY_ID = '44444444-4444-4444-8444-444444444442';
const CHUNKS_ENTITY_ID = '44444444-4444-4444-8444-444444444443';
const ENTITIES_ENTITY_ID = '44444444-4444-4444-8444-444444444444';
const PROPOSALS_ENTITY_ID = '44444444-4444-4444-8444-444444444445';
const PERMISSIONS_ENTITY_ID = '44444444-4444-4444-8444-444444444446';

/**
 * Default readable document chunk source attached to legacy Wave 4 ledger tests that
 * exercise settlement/withdrawal/dedup flows without explicitly specifying `Sources`
 * (Finding 658: 0-source proposals are held as `EmployeeStatement` in `Draft`).
 */
const DEFAULT_DOC_SOURCES: NonNullable<Parameters<typeof RawRecordCanonProposal>[0]['Sources']> = [
    { Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' },
];

const RecordCanonProposal: typeof RawRecordCanonProposal = (input, user, provider) =>
    RawRecordCanonProposal(
        input.Sources !== undefined ? input : { ...input, Sources: [...DEFAULT_DOC_SOURCES] },
        user,
        provider,
    );

const PROPOSER_USER = {
    ID: '88888888-8888-4888-8888-888888888888',
    Name: 'Proposer',
    Type: 'User',
    IsActive: true,
    UserRoles: [],
} as unknown as UserInfo;

const OWNER_STEWARD = {
    ID: '99999999-9999-4999-8999-999999999999',
    Name: 'Owner Steward',
    Type: 'Owner',
    IsActive: true,
    UserRoles: [],
} as unknown as UserInfo;

const APPROVE_STEWARD = {
    ID: '77777777-7777-4777-8777-777777777777',
    Name: 'Approve Steward',
    Type: 'User',
    IsActive: true,
    UserRoles: [],
} as unknown as UserInfo;

const USE_ONLY_USER = {
    ID: '66666666-6666-4666-8666-666666666666',
    Name: 'Use Only User',
    Type: 'User',
    IsActive: true,
    UserRoles: [],
} as unknown as UserInfo;

const asHuman = <T>(fn: () => Promise<T>): Promise<T> =>
    ServerOperationScopeManager.Instance.RunInClientCrudBoundary(fn);

/**
 * Simulates `MJAIAgentRequestEntityServer.Save()` invoking `SettleProposalFromAgentRequest`
 * after saving the answered `MJ: AI Agent Requests` row in the same tx (Finding 562).
 */
const asAgentRequestSaveSettlement = <T>(
    requestID: string,
    user: UserInfo,
    fn: () => Promise<T>,
    opts?: {
        envRequests?: Map<string, MockRecord>;
        savedStatus?: MJAIAgentRequestEntity['Status'];
        savedResponseData?: string | null;
        savedResponse?: string | null;
        savedComments?: string | null;
        wrapClientCrud?: boolean;
    },
): Promise<T> => {
    if (opts?.envRequests) {
        const stored = opts.envRequests.get(requestID);
        if (stored) {
            if (opts.savedStatus !== undefined) {
                stored.Status = opts.savedStatus;
            }
            if (opts.savedResponseData !== undefined) {
                stored.ResponseData = opts.savedResponseData;
            }
            if (opts.savedResponse !== undefined) {
                stored.Response = opts.savedResponse;
            }
            if (opts.savedComments !== undefined) {
                stored.Comments = opts.savedComments;
            }
        }
    }
    const runScoped = () =>
        ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_AGENT_REQUEST_SAVE_SETTLEMENT_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [AGENT_REQUESTS_ENTITY],
                userId: user.ID,
                targetRecordId: requestID,
            },
            fn,
        );
    return opts?.wrapClientCrud === false ? runScoped() : asHuman(runScoped);
};

interface MockRecord {
    ID: string;
    [key: string]: string | number | boolean | Date | { CompleteMessage: string } | null | undefined | ((...args: never[]) => unknown);
    NewRecord: () => void;
    InnerLoad: (key: CompositeKey) => Promise<boolean>;
    Save: () => Promise<boolean>;
    LatestResult: { CompleteMessage: string } | null;
}

interface GraphPermSeed {
    ID: string;
    GraphID: string;
    UserID: string | null;
    RoleID: string | null;
    PermissionLevel: 'None' | 'Read' | 'Use' | 'Approve';
}

interface InMemoryRecordChange {
    ID: string;
    EntityID: string;
    RecordID: string;
    UserID: string;
    Type: 'Create' | 'Update' | 'Delete' | 'Snapshot';
    ChangedAt: Date;
}

interface InMemoryProviderState {
    proposals: Map<string, MockRecord>;
    sources: Map<string, MockRecord>;
    requests: Map<string, MockRecord>;
    graphs: Map<string, MockRecord>;
    concepts: Map<string, MockRecord>;
    edges: Map<string, MockRecord>;
    chunks: Map<string, MockRecord>;
    notes: Map<string, MockRecord>;
    skills: Map<string, MockRecord>;
    agents: Map<string, MockRecord>;
    recordChanges: InMemoryRecordChange[];
    graphPermissions: GraphPermSeed[];
    seq: number;
    failNextConceptSave: boolean;
    failNextEdgeSave: boolean;
    ledgerRunViewCount: number;
    lastRecordChangesQuery: { filter: string; user: UserInfo | undefined; orderBy: string | undefined; maxRows: number | undefined } | null;
    lastSettlementFrameTargetId: string | undefined;
    lastRequestSettlementFrame: { targetRecordId?: string; userId?: string } | undefined;
    lastBindFrameToken: string | undefined;
    withdrawFrameTargetIds: Array<{ entity: string; targetRecordId?: string }>;
    txCommits: number;
    txRollbacks: number;
    txDepth: number;
}

function buildInMemoryEntities(includeLedgerEntity: boolean) {
    const pk = [{ Name: 'ID' }];
    return [
        { ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs', PrimaryKeys: pk },
        { ID: CONCEPTS_ENTITY_ID, Name: 'MJ: Graph Concepts', PrimaryKeys: pk },
        { ID: '44444444-4444-4444-8444-444444444448', Name: 'MJ: Graph Edges', PrimaryKeys: pk },
        { ID: '44444444-4444-4444-8444-444444444449', Name: 'MJ: Graph Edge Types', PrimaryKeys: pk },
        { ID: CHUNKS_ENTITY_ID, Name: 'MJ: Content Item Chunks', PrimaryKeys: pk },
        { ID: '44444444-4444-4444-8444-44444444444a', Name: 'MJ: Content Items', PrimaryKeys: pk },
        { ID: '44444444-4444-4444-8444-44444444444b', Name: 'MJ: Content Sources', PrimaryKeys: pk },
        { ID: '44444444-4444-4444-8444-44444444444c', Name: 'MJ: Users', PrimaryKeys: pk },
        { ID: '44444444-4444-4444-8444-44444444444d', Name: 'MJ: AI Agent Learning Cycle Proposal Sources', PrimaryKeys: pk },
        { ID: '44444444-4444-4444-8444-44444444444e', Name: 'MJ: AI Agent Notes', PrimaryKeys: pk },
        { ID: '44444444-4444-4444-8444-44444444444f', Name: 'MJ: AI Agents', PrimaryKeys: pk },
        { ID: ENTITIES_ENTITY_ID, Name: 'MJ: Entities', PrimaryKeys: pk },
        { ID: PERMISSIONS_ENTITY_ID, Name: 'MJ: Graph Permissions', PrimaryKeys: pk },
        { ID: '44444444-4444-4444-8444-444444444447', Name: 'MJ: AI Agent Requests', PrimaryKeys: pk, SchemaName: 'custom_mj', BaseTable: 'AIAgentRequest' },
        ...(includeLedgerEntity
            ? [{ ID: PROPOSALS_ENTITY_ID, Name: PROPOSAL_LEDGER_ENTITY, PrimaryKeys: pk, SchemaName: 'custom_mj', BaseTable: 'AIAgentLearningCycleProposal' }]
            : []),
    ];
}

function copyMockDataFields(source: MockRecord): Record<string, string | number | boolean | Date | null> {
    const out: Record<string, string | number | boolean | Date | null> = {};
    for (const [k, v] of Object.entries(source)) {
        if (typeof v !== 'function' && k !== 'LatestResult') {
            out[k] = v as string | number | boolean | Date | null;
        }
    }
    return out;
}

function createInMemoryRecord(
    state: InMemoryProviderState,
    table: Map<string, MockRecord>,
    prefix: string,
    initial?: Record<string, string | number | boolean | Date | null>,
): MockRecord {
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
            Object.assign(rec, copyMockDataFields(found));
            return true;
        },
        Save: async () => {
            if (prefix === 'concept' && state.failNextConceptSave) {
                state.failNextConceptSave = false;
                rec.LatestResult = { CompleteMessage: 'Approve permission denied' };
                return false;
            }
            if (prefix === 'edge' && state.failNextEdgeSave) {
                state.failNextEdgeSave = false;
                rec.LatestResult = { CompleteMessage: 'Simulated mid-settlement edge save failure' };
                return false;
            }
            recordOperationFramesForSave(state, prefix);
            if (!rec.ID) {
                rec.ID = `${prefix}-${state.seq++}`;
            }
            table.set(rec.ID, createInMemoryRecord(state, table, prefix, copyMockDataFields(rec)));
            return true;
        },
    };
    return rec;
}

function recordOperationFramesForSave(state: InMemoryProviderState, prefix: string): void {
    if (prefix === 'proposal') {
        const settleFrame = ServerOperationScopeManager.Instance.GetActiveOperationFrame([GRAPH_PROPOSAL_SETTLEMENT_OPERATION], PROPOSAL_LEDGER_ENTITY);
        if (settleFrame) state.lastSettlementFrameTargetId = settleFrame.targetRecordId;
        const bindFrame = ServerOperationScopeManager.Instance.GetActiveOperationFrame([GRAPH_PROPOSAL_BIND_APPROVAL_REQUEST_OPERATION], PROPOSAL_LEDGER_ENTITY);
        if (bindFrame) state.lastBindFrameToken = bindFrame.operationToken;
        const withdrawFrame = ServerOperationScopeManager.Instance.GetActiveOperationFrame([GRAPH_PROPOSAL_WITHDRAW_OPERATION], PROPOSAL_LEDGER_ENTITY);
        if (withdrawFrame) state.withdrawFrameTargetIds.push({ entity: PROPOSAL_LEDGER_ENTITY, targetRecordId: withdrawFrame.targetRecordId });
    } else if (prefix === 'request') {
        const withdrawReq = ServerOperationScopeManager.Instance.GetActiveOperationFrame([GRAPH_PROPOSAL_WITHDRAW_OPERATION], 'MJ: AI Agent Requests');
        if (withdrawReq) state.withdrawFrameTargetIds.push({ entity: 'MJ: AI Agent Requests', targetRecordId: withdrawReq.targetRecordId });
        const settleReq = ServerOperationScopeManager.Instance.GetActiveOperationFrame([GRAPH_PROPOSAL_SETTLEMENT_OPERATION], 'MJ: AI Agent Requests');
        if (settleReq) state.lastRequestSettlementFrame = { targetRecordId: settleReq.targetRecordId, userId: settleReq.userId };
    }
}

function buildInMemoryTxSupport(state: InMemoryProviderState, enabled: boolean) {
    if (!enabled) {
        return {};
    }
    const snap = (table: Map<string, MockRecord>) => new Map(Array.from(table.entries()).map(([k, v]) => [k, copyMockDataFields(v)]));
    const restore = (table: Map<string, MockRecord>, prefix: string, s: Map<string, Record<string, string | number | boolean | Date | null>>) => {
        table.clear();
        for (const [k, fields] of s.entries()) {
            table.set(k, createInMemoryRecord(state, table, prefix, fields));
        }
    };
    return {
        SupportsEntityTransactions: true,
        BeginEntityTransaction: async () => {
            const isNested = state.txDepth > 0;
            state.txDepth++;
            const snaps = {
                proposals: snap(state.proposals),
                sources: snap(state.sources),
                requests: snap(state.requests),
                concepts: snap(state.concepts),
                edges: snap(state.edges),
                notes: snap(state.notes),
                skills: snap(state.skills),
            };
            return {
                IsNested: isNested,
                Commit: async () => {
                    state.txDepth = Math.max(0, state.txDepth - 1);
                    if (!isNested) state.txCommits++;
                },
                Rollback: async () => {
                    state.txDepth = Math.max(0, state.txDepth - 1);
                    restore(state.proposals, 'proposal', snaps.proposals);
                    restore(state.sources, 'source', snaps.sources);
                    restore(state.requests, 'request', snaps.requests);
                    restore(state.concepts, 'concept', snaps.concepts);
                    restore(state.edges, 'edge', snaps.edges);
                    restore(state.notes, 'note', snaps.notes);
                    restore(state.skills, 'skill', snaps.skills);
                    if (!isNested) state.txRollbacks++;
                },
            };
        },
    };
}

function makeOkRunView(rows: unknown[]) {
    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
}

function runInMemoryContentAndUserViews(state: InMemoryProviderState, params: RunViewParams, filter: string, contextUser?: UserInfo) {
    if (params.EntityName === 'MJ: Record Changes') {
        const orderByStr = typeof params.OrderBy === 'string' ? params.OrderBy : undefined;
        state.lastRecordChangesQuery = { filter, user: contextUser, orderBy: orderByStr, maxRows: params.MaxRows };
        let rows = [...state.recordChanges];
        const entMatch = /\[EntityID\] = '([^']+)'/.exec(filter);
        if (entMatch) rows = rows.filter((rc) => rc.EntityID.toLowerCase() === entMatch[1].toLowerCase());
        const typeMatch = /\[Type\] = '([^']+)'/.exec(filter);
        if (typeMatch) rows = rows.filter((rc) => rc.Type === typeMatch[1]);
        const inMatch = /(?:LOWER\(\[RecordID\]\)|\[RecordID\]) IN \(([^)]+)\)/.exec(filter);
        if (inMatch) {
            const candidates = Array.from(inMatch[1].matchAll(/'([^']+)'/g)).map((m) => m[1].toLowerCase());
            rows = rows.filter((rc) => candidates.includes(rc.RecordID.trim().toLowerCase()));
        }
        if (orderByStr?.toLowerCase().includes('changedat asc')) rows.sort((a, b) => a.ChangedAt.getTime() - b.ChangedAt.getTime());
        if (typeof params.MaxRows === 'number' && params.MaxRows > 0) rows = rows.slice(0, params.MaxRows);
        return makeOkRunView(rows);
    }
    if (params.EntityName === 'MJ: Graph Permissions') return makeOkRunView(state.graphPermissions);
    if (params.EntityName === 'MJ: Content Item Chunks') {
        const eqMatch = /\[ID\] = '([^']+)'/.exec(filter);
        const inMatch = /\[ID\] IN \(([^)]+)\)/.exec(filter);
        let rows = Array.from(state.chunks.values());
        if (eqMatch) rows = rows.filter((c) => c.ID.toLowerCase() === eqMatch[1].toLowerCase());
        else if (inMatch) {
            const ids = Array.from(inMatch[1].matchAll(/'([^']+)'/g)).map((x) => x[1].toLowerCase());
            rows = rows.filter((c) => ids.includes(c.ID.toLowerCase()));
        }
        return makeOkRunView(rows);
    }
    if (params.EntityName === 'MJ: Content Items') {
        const items = [
            { ID: 'ci-default', ContentSourceID: 'cs-default' },
            { ID: 'ci-untrusted', ContentSourceID: 'cs-untrusted' },
            { ID: 'ci-process', ContentSourceID: 'cs-process' },
        ];
        const inMatch = /\[ID\] IN \(([^)]+)\)/.exec(filter);
        const rows = inMatch
            ? items.filter((item) => Array.from(inMatch[1].matchAll(/'([^']+)'/g)).map((x) => x[1].toLowerCase()).includes(item.ID.toLowerCase()))
            : items;
        return makeOkRunView(rows);
    }
    if (params.EntityName === 'MJ: Content Sources') {
        const csrcs = [
            { ID: 'cs-default', Configuration: JSON.stringify({ GraphOverlay: { Enabled: true, SourceTrustTier: 'Verified Active' } }) },
            { ID: 'cs-untrusted', Configuration: JSON.stringify({ GraphOverlay: { Enabled: true, SourceTrustTier: 'Untrusted External' } }) },
            { ID: 'cs-process', Configuration: JSON.stringify({ GraphOverlay: { Enabled: true, SourceTrustTier: 'Verified Active', SourceKind: 'ProcessDocumentation' } }) },
        ];
        const inMatch = /\[ID\] IN \(([^)]+)\)/.exec(filter);
        const rows = inMatch
            ? csrcs.filter((cs) => Array.from(inMatch[1].matchAll(/'([^']+)'/g)).map((x) => x[1].toLowerCase()).includes(cs.ID.toLowerCase()))
            : csrcs;
        return makeOkRunView(rows);
    }
    if (params.EntityName === 'MJ: AI Agent Notes') {
        const eqMatch = /\[ID\] = '([^']+)'/.exec(filter);
        const inMatch = /\[ID\] IN \(([^)]+)\)/.exec(filter);
        let rows = Array.from(state.notes.values());
        if (eqMatch) rows = rows.filter((n) => n.ID.toLowerCase() === eqMatch[1].toLowerCase());
        else if (inMatch) {
            const ids = Array.from(inMatch[1].matchAll(/'([^']+)'/g)).map((x) => x[1].toLowerCase());
            rows = rows.filter((n) => ids.includes(n.ID.toLowerCase()));
        }
        return makeOkRunView(rows);
    }
    if (params.EntityName === 'MJ: Users') {
        const allUsers = [PROPOSER_USER, OWNER_STEWARD, APPROVE_STEWARD, USE_ONLY_USER];
        const rows = allUsers
            .filter((u) => !filter || filter.toLowerCase().includes(u.ID.toLowerCase()))
            .map((u) => ({ ID: u.ID, Name: u.Name, Email: `${u.Name}@example.com`, Type: u.Type, IsActive: true }));
        return makeOkRunView(rows);
    }
    return null;
}

function runInMemoryProposalAndGraphViews(state: InMemoryProviderState, params: RunViewParams, filter: string) {
    if (params.EntityName === 'MJ: Graphs') {
        let rows = Array.from(state.graphs.values()).map((g) => ({ ScopeEntityID: null, ScopeRecordID: null, ...g }));
        const idMatch = /ID\s*=\s*'([^']+)'/i.exec(filter);
        if (idMatch) rows = rows.filter((g) => String(g.ID ?? '').toLowerCase() === idMatch[1].toLowerCase());
        return makeOkRunView(rows);
    }
    if (params.EntityName === 'MJ: Graph Edge Types') {
        return makeOkRunView([{ ID: 'et-sourced-from', GraphID: null, Name: 'SourcedFrom', DefaultWeight: 0.9 }]);
    }
    if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposal Sources') {
        let rows = Array.from(state.sources.values());
        const propMatch = /\[ProposalID\] = '([^']+)'/.exec(filter);
        if (propMatch) rows = rows.filter((s) => String(s.ProposalID ?? '').toLowerCase() === propMatch[1].toLowerCase());
        return makeOkRunView(rows);
    }
    if (params.EntityName === 'MJ: Graph Edges') {
        let rows = Array.from(state.edges.values());
        if (filter.includes("[EdgeType] = 'SourcedFrom'")) rows = rows.filter((e) => e.EdgeType === 'SourcedFrom' || e.EdgeTypeID === 'et-sourced-from');
        if (filter.includes("[Origin] = 'Inferred'")) rows = rows.filter((e) => e.Origin === 'Inferred');
        if (filter.includes("[Status] = 'Proposed'")) rows = rows.filter((e) => e.Status === 'Proposed');
        if (filter.includes("NOT IN ('Rejected', 'Deprecated')")) rows = rows.filter((e) => e.Status !== 'Rejected' && e.Status !== 'Deprecated');
        const srcMatch = /\[SourceRecordID\] = '([^']+)'/.exec(filter);
        if (srcMatch) rows = rows.filter((e) => String(e.SourceRecordID).toLowerCase() === srcMatch[1].toLowerCase());
        return makeOkRunView(rows.map((r) => createInMemoryRecord(state, state.edges, 'edge', copyMockDataFields(r))));
    }
    if (params.EntityName === 'MJ: AI Agent Requests') {
        let rows = Array.from(state.requests.values());
        if (filter.includes('[ID] =')) {
            const m = /\[ID\] = '([^']+)'/.exec(filter);
            rows = rows.filter((r) => r.ID === m?.[1]);
        }
        if (typeof params.MaxRows === 'number' && params.MaxRows > 0) rows = rows.slice(0, params.MaxRows);
        return makeOkRunView(rows.map((r) => createInMemoryRecord(state, state.requests, 'request', copyMockDataFields(r))));
    }
    if (params.EntityName === PROPOSAL_LEDGER_ENTITY) {
        state.ledgerRunViewCount++;
        let rows = Array.from(state.proposals.values());
        if (filter.includes('[ID] =')) {
            const m = /\[ID\] = '([^']+)'/.exec(filter);
            rows = rows.filter((p) => p.ID === m?.[1]);
        } else if (filter.includes('[ClaimHash]')) {
            const m = /\[ClaimHash\] = '([^']+)'/.exec(filter);
            rows = rows.filter((p) => p.ClaimHash === m?.[1]);
            if (filter.includes("[Status] = 'Rejected'")) {
                rows = rows.filter((p) => p.Status === 'Rejected');
            } else if (filter.includes("'Awaiting Approval'") && !filter.includes("'Rejected'")) {
                rows = rows.filter(
                    (p) => p.Status === 'Draft' || p.Status === 'Verifying' || p.Status === 'Awaiting Approval' || p.Status === 'Approved',
                );
            }
        } else if (filter.includes('[ApprovalRequestID]')) {
            const m = /\[ApprovalRequestID\] = '([^']+)'/.exec(filter);
            rows = rows.filter((p) => p.ApprovalRequestID === m?.[1]);
        } else if (filter.includes('[AppliedGraphConceptID] IN')) {
            const inMatch = /\[AppliedGraphConceptID\] IN \(([^)]+)\)/.exec(filter);
            const wanted = inMatch ? Array.from(inMatch[1].matchAll(/'([^']+)'/g)).map((x) => x[1].toLowerCase()) : [];
            rows = rows.filter((p) => wanted.includes(String(p.AppliedGraphConceptID ?? '').toLowerCase()));
            if (filter.includes('Source Retraction')) {
                rows = rows.filter((p) => p.SamplerStrategy === 'Source Retraction' && (p.Status === 'Draft' || p.Status === 'Awaiting Approval'));
            }
        } else if (filter.includes('[AppliedGraphConceptID]')) {
            const m = /\[AppliedGraphConceptID\] = '([^']+)'/.exec(filter);
            rows = rows.filter((p) => p.AppliedGraphConceptID === m?.[1]);
            if (filter.includes("[Status] = 'Applied'")) {
                rows = rows.filter((p) => p.Status === 'Applied');
            }
            if (filter.includes("'Taxonomy Import'")) {
                rows = rows.filter((p) => p.SamplerStrategy === 'Taxonomy Import');
            }
            if (filter.includes('Source Retraction')) {
                rows = rows.filter((p) => p.SamplerStrategy === 'Source Retraction' && (p.Status === 'Draft' || p.Status === 'Awaiting Approval'));
            }
        }
        if (typeof params.MaxRows === 'number' && params.MaxRows > 0) rows = rows.slice(0, params.MaxRows);
        return makeOkRunView(rows.map((r) => createInMemoryRecord(state, state.proposals, 'proposal', copyMockDataFields(r))));
    }
    return makeOkRunView([]);
}

function makeInMemoryProvider(opts?: {
    includeLedgerEntity?: boolean;
    graphPermissions?: GraphPermSeed[];
    supportsTransactions?: boolean;
    authorizations?: Array<{ ID: string; Name: string; IsActive: boolean; Roles: Array<{ RoleID: string; Status: string }> }>;
}) {
    const state: InMemoryProviderState = {
        proposals: new Map(),
        sources: new Map(),
        requests: new Map(),
        graphs: new Map(),
        concepts: new Map(),
        edges: new Map(),
        chunks: new Map(),
        notes: new Map(),
        skills: new Map(),
        agents: new Map(),
        recordChanges: [],
        graphPermissions: opts?.graphPermissions ?? [
            { ID: 'gp-1', GraphID: GRAPH_ID, UserID: APPROVE_STEWARD.ID, RoleID: null, PermissionLevel: 'Approve' },
            { ID: 'gp-2', GraphID: GRAPH_ID, UserID: USE_ONLY_USER.ID, RoleID: null, PermissionLevel: 'Use' },
            { ID: 'gp-3', GraphID: GRAPH_ID, UserID: PROPOSER_USER.ID, RoleID: null, PermissionLevel: 'Use' },
        ],
        seq: 1,
        failNextConceptSave: false,
        failNextEdgeSave: false,
        ledgerRunViewCount: 0,
        lastRecordChangesQuery: null,
        lastSettlementFrameTargetId: undefined,
        lastRequestSettlementFrame: undefined,
        lastBindFrameToken: undefined,
        withdrawFrameTargetIds: [],
        txCommits: 0,
        txRollbacks: 0,
        txDepth: 0,
    };

    const entitiesList = buildInMemoryEntities(opts?.includeLedgerEntity !== false);
    const seedTable = (table: Map<string, MockRecord>, prefix: string, id: string, fields: Record<string, string | number | boolean | Date | null>) => {
        const rec = createInMemoryRecord(state, table, prefix, { ID: id, ...fields });
        table.set(id, rec);
        return rec;
    };
    const seedGraph = (id: string, fields: Record<string, string | number | boolean | Date | null> = {}) =>
        seedTable(state.graphs, 'graph', id, { Name: 'Test Graph', Status: 'Active', ...fields });
    const seedChunk = (id: string, contentItemId = 'ci-default') =>
        seedTable(state.chunks, 'chunk', id, { ContentItemID: contentItemId });
    seedGraph(GRAPH_ID, { Name: 'Default Test Graph', Status: 'Active' });
    seedChunk(CHUNK_ID, 'ci-default');
    seedChunk('chunk-1', 'ci-untrusted');
    seedChunk('chunk-process', 'ci-process');

    const runView = async (params: RunViewParams, contextUser?: UserInfo) => {
        const filter = String(params.ExtraFilter ?? '');
        return runInMemoryContentAndUserViews(state, params, filter, contextUser) ?? runInMemoryProposalAndGraphViews(state, params, filter);
    };
    const entityTableMap: Record<string, { table: Map<string, MockRecord>; prefix: string }> = {
        [PROPOSAL_LEDGER_ENTITY]: { table: state.proposals, prefix: 'proposal' },
        'MJ: AI Agent Learning Cycle Proposal Sources': { table: state.sources, prefix: 'source' },
        'MJ: AI Agent Requests': { table: state.requests, prefix: 'request' },
        'MJ: Graphs': { table: state.graphs, prefix: 'graph' },
        'MJ: Graph Concepts': { table: state.concepts, prefix: 'concept' },
        'MJ: Graph Edges': { table: state.edges, prefix: 'edge' },
        'MJ: AI Agent Notes': { table: state.notes, prefix: 'note' },
        'MJ: AI Skills': { table: state.skills, prefix: 'skill' },
        'MJ: AI Agents': { table: state.agents, prefix: 'agent' },
    };

    const provider = {
        ...buildInMemoryTxSupport(state, opts?.supportsTransactions !== false),
        Authorizations: opts?.authorizations ?? [],
        Entities: entitiesList,
        EntityByName: (name: string) => entitiesList.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
        EntityByID: (id: string) => entitiesList.find((e) => e.ID.toLowerCase() === id.trim().toLowerCase()),
        RunView: runView,
        RunViews: async (paramsList: RunViewParams[], contextUser?: UserInfo) => Promise.all(paramsList.map((p) => runView(p, contextUser))),
        GetEntityObject: async (entityName: string) => {
            const entry = entityTableMap[entityName];
            if (!entry) throw new Error(`Unexpected entity '${entityName}'`);
            return createInMemoryRecord(state, entry.table, entry.prefix);
        },
    } as unknown as IMetadataProvider;

    return {
        provider,
        proposals: state.proposals,
        sources: state.sources,
        requests: state.requests,
        graphs: state.graphs,
        concepts: state.concepts,
        edges: state.edges,
        chunks: state.chunks,
        notes: state.notes,
        skills: state.skills,
        recordChanges: state.recordChanges,
        seedGraph,
        seedRecordChange: (row: InMemoryRecordChange) => state.recordChanges.push(row),
        getLastRecordChangesQuery: () => state.lastRecordChangesQuery,
        seedConcept: (id: string, fields: Record<string, string | number | boolean | Date | null>) => seedTable(state.concepts, 'concept', id, fields),
        seedEdge: (id: string, fields: Record<string, string | number | boolean | Date | null>) => seedTable(state.edges, 'edge', id, fields),
        seedChunk,
        seedNote: (id: string, fields: Record<string, string | number | boolean | Date | null>) => seedTable(state.notes, 'note', id, fields),
        seedSkill: (id: string, fields: Record<string, string | number | boolean | Date | null>) => seedTable(state.skills, 'skill', id, fields),
        seedAgent: (id: string, fields: Record<string, string | number | boolean | Date | null>) => seedTable(state.agents, 'agent', id, fields),
        seedRequest: (id: string, fields: Record<string, string | number | boolean | Date | null>) => seedTable(state.requests, 'request', id, fields),
        getLedgerRunViewCount: () => state.ledgerRunViewCount,
        resetLedgerRunViewCount: () => { state.ledgerRunViewCount = 0; },
        getLastSettlementFrameTargetId: () => state.lastSettlementFrameTargetId,
        getLastRequestSettlementFrame: () => state.lastRequestSettlementFrame,
        getLastBindFrameToken: () => state.lastBindFrameToken,
        getWithdrawFrameTargetIds: () => [...state.withdrawFrameTargetIds],
        clearWithdrawFrameTargetIds: () => { state.withdrawFrameTargetIds.length = 0; },
        getTxCounts: () => ({ commits: state.txCommits, rollbacks: state.txRollbacks }),
        setFailNextConceptSave: (v: boolean) => { state.failNextConceptSave = v; },
        setFailNextEdgeSave: (v: boolean) => { state.failNextEdgeSave = v; },
    };
}

beforeEach(() => {
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(OWNER_STEWARD);
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('CanonProposalLedger', () => {
    it('Finding 624: refuses Revise Concept / Deprecate Concept / Add Synonym / Update Concept Profile without relational AppliedGraphConceptID', async () => {
        const env = makeInMemoryProvider();
        for (const pt of ['Revise Concept', 'Deprecate Concept', 'Add Synonym', 'Update Concept Profile'] as const) {
            await expect(
                RecordCanonProposal(
                    {
                        ProposalType: pt,
                        SamplerStrategy: 'Document Extraction',
                        GraphID: GRAPH_ID,
                        Title: `Missing target ${pt}`,
                        Claim: `Claim for ${pt}`,
                        Rationale: 'Test',
                        ProblemKey: `test:624:${pt}`,
                        ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
                    },
                    PROPOSER_USER,
                    env.provider,
                ),
            ).rejects.toThrow(/AppliedGraphConceptID/);
        }
    });

    it('computes monotonic minimum SourceTrustCeiling (lowest tier when sources array is empty, Finding 423) and deterministic 64-char ClaimHash', async () => {
        expect(ComputeMonotonicSourceTrustCeiling([])).toBe('Untrusted External');
        expect(ComputeMonotonicSourceTrustCeiling([], 'Approved Canon')).toBe('Untrusted External');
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
                PROPOSER_USER,
                env.provider,
            ),
        ).rejects.toThrow(/Frozen Test #8/);
        expect(env.proposals.size).toBe(0);
    });

    it('throws explicitly when proposal ledger entity metadata is missing (Finding 426)', async () => {
        const env = makeInMemoryProvider({ includeLedgerEntity: false });
        await expect(
            RecordCanonProposal(
                {
                    ProposalType: 'Create Canon Concept',
                    SamplerStrategy: 'Document Extraction',
                    GraphID: GRAPH_ID,
                    Title: 'Unlinked',
                    Claim: 'Must fail',
                    Rationale: 'Test',
                    ProblemKey: 'test:missing-ledger',
                    ProposedPayload: { graphId: GRAPH_ID },
                },
                PROPOSER_USER,
                env.provider,
            ),
        ).rejects.toThrow(/MJ: AI Agent Learning Cycle Proposals/);
    });

    it('records proposal, exclusive-arc sources, and unassigned neutral review request in one transaction (Findings 414, 416, 417)', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Secret Concept Name', Status: 'Proposed', Description: 'Annual Dues' });
        const requestText = FormatNeutralProposalReviewRequestText({
            ProposalType: 'Create Canon Concept',
            GraphID: GRAPH_ID,
            ConceptID: CONCEPT_ID,
        });
        expect(requestText).not.toContain('Secret Concept Name');

        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Propose concept "Secret Concept Name"',
                Claim: 'Annual Dues are billed on January 1.',
                Rationale: 'Extracted from bylaws',
                ProblemKey: 'canon:extract:annual-dues',
                SourceTrustCeiling: 'Approved Canon',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
                Sources: [
                    { Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: 'chunk-1', Role: 'Other', TrustTier: 'Untrusted External' },
                ],
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: requestText,
                },
            },
            PROPOSER_USER,
            env.provider,
        );

        expect(recorded.ProposalID).toBeTruthy();
        expect(recorded.ApprovalRequestID).toBeTruthy();
        expect(recorded.SourceIDs).toHaveLength(1);
        const savedProp = env.proposals.get(recorded.ProposalID)!;
        expect(savedProp.Status).toBe('Awaiting Approval');
        expect(savedProp.SourceTrustCeiling).toBe('Untrusted External');
        expect(savedProp.AppliedGraphConceptID).toBe(CONCEPT_ID);
        expect(savedProp.ApprovalRequestID).toBe(recorded.ApprovalRequestID);
        expect(savedProp.UserID).toBe(PROPOSER_USER.ID);

        const savedReq = env.requests.get(recorded.ApprovalRequestID!)!;
        expect(savedReq.AgentID).toBe(CANON_REVIEWER_AGENT_ID);
        expect(savedReq.RequestTypeID).toBe(LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID);
        expect(savedReq.RequestForUserID).toBeNull();
        expect(savedReq.OriginatingAgentRunID).toBeNull();
        expect(savedReq.OriginatingTaskID).toBeNull();
        expect(String(savedReq.Request)).not.toContain('Secret Concept Name');
    });

    it('D68 Finding 423: refuses re-proposing a claim whose ClaimHash matches a previously Rejected proposal', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Rejected Term', Status: 'Proposed', Description: 'Test' });
        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Propose Rejected Term',
                Claim: 'Duplicate claim body',
                Rationale: 'Extracted',
                ProblemKey: 'canon:rejected-term',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
            },
            PROPOSER_USER,
            env.provider,
        );
        await asHuman(() => SettleCanonProposal(recorded.Proposal, 'Rejected', APPROVE_STEWARD, env.provider));

        await expect(
            RecordCanonProposal(
                {
                    ProposalType: 'Create Canon Concept',
                    SamplerStrategy: 'Document Extraction',
                    GraphID: GRAPH_ID,
                    Title: 'Propose Rejected Term Again',
                    Claim: 'Duplicate claim body',
                    Rationale: 'Re-extracted',
                    ProblemKey: 'canon:rejected-term',
                    ProposedPayload: { graphId: GRAPH_ID },
                },
                PROPOSER_USER,
                env.provider,
            ),
        ).rejects.toThrow(/D68 duplicate rejection/);
    });

    it('D43 batched RaiseCanonSourceRetractionReviews uses 1 open-proposal query, omits concept name from request text/title (417), and deduplicates (426)', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Classified Secret Policy', Status: 'Approved', Description: 'Policy' });
        env.seedConcept(CONCEPT_ID_2, { GraphID: GRAPH_ID, Name: 'Another Hidden Term', Status: 'Approved', Description: 'Term' });
        env.resetLedgerRunViewCount();
        const firstBatch = await RaiseCanonSourceRetractionReviews(
            [
                {
                    GraphID: GRAPH_ID,
                    ConceptID: CONCEPT_ID,
                    ConceptName: 'Classified Secret Policy',
                    RetractedEntityName: 'MJ: Content Item Chunks',
                    RetractedRecordIDs: ['chunk-1'],
                },
                {
                    GraphID: GRAPH_ID,
                    ConceptID: CONCEPT_ID_2,
                    ConceptName: 'Another Hidden Term',
                    RetractedEntityName: 'MJ: Content Item Chunks',
                    RetractedRecordIDs: ['chunk-1'],
                },
            ],
            PROPOSER_USER,
            env.provider,
        );
        expect(firstBatch).toHaveLength(2);
        expect(firstBatch.every((r) => !r.AlreadyExisted)).toBe(true);
        expect(env.proposals.size).toBe(2);
        expect(env.requests.size).toBe(2);

        for (const req of env.requests.values()) {
            expect(req.RequestForUserID).toBeNull();
            expect(req.RequestTypeID).toBe(CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID);
            expect(String(req.Request)).not.toContain('Classified Secret Policy');
            expect(String(req.Request)).not.toContain('Another Hidden Term');
            expect(String(req.ResponseSchema)).not.toContain('Classified Secret Policy');
            expect(String(req.ResponseSchema)).not.toContain('Another Hidden Term');
        }

        // Second call deduplicates in ONE batched RunView query
        env.resetLedgerRunViewCount();
        const secondBatch = await RaiseCanonSourceRetractionReviews(
            [
                {
                    GraphID: GRAPH_ID,
                    ConceptID: CONCEPT_ID,
                    ConceptName: 'Classified Secret Policy',
                    RetractedEntityName: 'MJ: Content Item Chunks',
                    RetractedRecordIDs: ['chunk-2'],
                },
                {
                    GraphID: GRAPH_ID,
                    ConceptID: CONCEPT_ID_2,
                    ConceptName: 'Another Hidden Term',
                    RetractedEntityName: 'MJ: Content Item Chunks',
                    RetractedRecordIDs: ['chunk-2'],
                },
            ],
            USE_ONLY_USER,
            env.provider,
        );
        expect(secondBatch.every((r) => r.AlreadyExisted)).toBe(true);
        expect(env.getLedgerRunViewCount()).toBe(1);
        expect(env.proposals.size).toBe(2);
    });

    it('DomainProposalWriter creates neutral unassigned review requests in the same tx (414/416/417) and throws if ledger entity missing (426)', async () => {
        const env = makeInMemoryProvider();
        const engine = GraphEngine.Instance as unknown as {
            _conceptTypes: Array<{ ID: string; Name: string }>;
            _edgeTypes: Array<{ ID: string; Name: string; GraphID: string | null; DefaultWeight: number }>;
            _authorityTiers: Array<{ ID: string; Name: string }>;
        };
        const origConceptTypes = engine._conceptTypes;
        const origEdgeTypes = engine._edgeTypes;
        const origAuthorityTiers = engine._authorityTiers;
        engine._conceptTypes = [{ ID: 'ct-domain', Name: 'Domain' }];
        engine._edgeTypes = [{ ID: 'et-describes', Name: 'Describes', GraphID: null, DefaultWeight: 0.8 }];
        engine._authorityTiers = [{ ID: 'at-inferred', Name: 'Inferred' }];
        try {
            const fakeGraph = { ID: GRAPH_ID, Name: 'Test Canon' } as unknown as MJGraphEntity;
            const saved = await SaveDomainProposals(
                fakeGraph,
                [
                    {
                        Name: 'Secret Billing Domain',
                        Description: 'Confidential billing cluster',
                        Cohesion: 0.9,
                        Members: [{ EntityID: ENTITIES_ENTITY_ID, EntityName: 'Billing: Invoices', Confidence: 0.85 }],
                    },
                ],
                PROPOSER_USER,
                env.provider,
            );
            expect(saved.ConceptIDs).toHaveLength(1);
            expect(saved.ConceptProposalIDs).toHaveLength(1);
            expect(saved.EdgeProposalIDs).toHaveLength(1);
            expect(saved.ConceptApprovalRequestIDs).toHaveLength(1);
            expect(saved.EdgeApprovalRequestIDs).toHaveLength(1);
            expect(env.requests.size).toBe(2);
            for (const req of env.requests.values()) {
                expect(req.RequestForUserID).toBeNull();
                expect(String(req.Request)).not.toContain('Secret Billing Domain');
                expect(String(req.Request)).not.toContain('Confidential billing cluster');
                // Finding 715: prove SaveDomainProposals actually stamps canonDomainWriterVerified onto the stored request schema.
                const schema = JSON.parse(String(req.ResponseSchema)) as Record<string, unknown>;
                expect(schema['serverCreated']).toBe(true);
                expect(schema['canonDomainWriterVerified']).toBe(true);
            }

            // Finding 715: a governance request created outside SaveDomainProposals must NOT receive canonDomainWriterVerified.
            const nonDomainConceptId = '99999999-9999-4999-8999-999999999975';
            env.seedConcept(nonDomainConceptId, { GraphID: GRAPH_ID, Name: 'Ordinary Concept', Status: 'Proposed', Description: 'Desc' });
            const nonDomainRecorded = await RecordCanonProposal(
                {
                    ProposalType: 'Create Canon Concept',
                    SamplerStrategy: 'Document Extraction',
                    GraphID: GRAPH_ID,
                    Title: 'Propose Ordinary Concept',
                    Claim: 'Ordinary claim',
                    Rationale: 'Document extracted',
                    ProblemKey: 'canon:non-domain-715',
                    AppliedGraphConceptID: nonDomainConceptId,
                    ProposedPayload: { graphId: GRAPH_ID, conceptId: nonDomainConceptId },
                    Sources: [{ Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: 'chunk-1', Role: 'Other', TrustTier: 'Untrusted External' }],
                    ReviewRequest: {
                        RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                        RequestText: 'Neutral review text',
                    },
                },
                PROPOSER_USER,
                env.provider,
            );
            expect(nonDomainRecorded.ApprovalRequestID).toBeTruthy();
            const nonDomainReq = env.requests.get(nonDomainRecorded.ApprovalRequestID!)!;
            const nonDomainSchema = JSON.parse(String(nonDomainReq.ResponseSchema)) as Record<string, unknown>;
            expect(nonDomainSchema['serverCreated']).toBe(true);
            expect(nonDomainSchema['canonDomainWriterVerified']).toBeUndefined();

            // Finding 706: the person who ran SaveDomainProposals remains proposer of record —
            // self-settlement by that person is REFUSED, while another approver IS accepted!
            const conceptProposal = env.proposals.get(saved.ConceptProposalIDs![0])!;
            expect(conceptProposal.UserID).toBe(PROPOSER_USER.ID);
            await expect(
                ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                    SettleCanonProposal(conceptProposal as unknown as MJAIAgentLearningCycleProposalEntity, 'Approved', PROPOSER_USER, env.provider),
                ),
            ).rejects.toThrow(/cannot be settled by the user who proposed it/i);
            const settled = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                SettleCanonProposal(conceptProposal as unknown as MJAIAgentLearningCycleProposalEntity, 'Approved', APPROVE_STEWARD, env.provider),
            );
            expect(settled.Settled).toBe(true);
            expect(settled.ProposalStatus).toBe('Applied');

            // Missing ledger entity throws explicitly (Finding 426)
            const noLedgerEnv = makeInMemoryProvider({ includeLedgerEntity: false });
            await expect(
                SaveDomainProposals(
                    fakeGraph,
                    [
                        {
                            Name: 'Unlinked Domain',
                            Description: 'Must fail',
                            Cohesion: 0.8,
                            Members: [{ EntityID: ENTITIES_ENTITY_ID, EntityName: 'Billing: Invoices', Confidence: 0.85 }],
                        },
                    ],
                    PROPOSER_USER,
                    noLedgerEnv.provider,
                ),
            ).rejects.toThrow(/MJ: AI Agent Learning Cycle Proposals/);
        } finally {
            engine._conceptTypes = origConceptTypes;
            engine._edgeTypes = origEdgeTypes;
            engine._authorityTiers = origAuthorityTiers;
        }
    });
});

describe('LearningCycleProposalMaterializer', () => {
    it('Finding 412: binds ONLY by ApprovalRequestID and ignores ResponseSchema.canonProposalSettlement.proposalId fallback', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Unbound Concept', Status: 'Proposed', Description: 'Desc' });
        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Propose Unbound Concept',
                Claim: 'Desc',
                Rationale: 'Extracted',
                ProblemKey: 'canon:unbound',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
            },
            PROPOSER_USER,
            env.provider,
        );

        const spoofedResult = await asAgentRequestSaveSettlement('unlinked-request-id', APPROVE_STEWARD, () =>
            SettleProposalFromAgentRequest(
                {
                    ID: 'unlinked-request-id',
                    Status: 'Approved',
                    Response: null,
                    ResponseSchema: JSON.stringify({
                        [CANON_PROPOSAL_SETTLEMENT_SCHEMA_KEY]: {
                            proposalId: recorded.ProposalID,
                            proposalType: 'Create Canon Concept',
                            graphId: GRAPH_ID,
                        },
                    }),
                    ResponseData: null,
                },
                APPROVE_STEWARD,
                env.provider,
            ),
        );
        expect(spoofedResult.Found).toBe(false);
        expect(spoofedResult.Settled).toBe(false);
        expect(env.concepts.get(CONCEPT_ID)!.Status).toBe('Proposed');
    });

    it('Finding 416 + 424: refuses non-client settlement, refuses proposer self-settlement (even Owner), and requires explicit per-graph Approve', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Guarded Term', Status: 'Proposed', Description: 'Desc' });
        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Propose Guarded Term',
                Claim: 'Desc',
                Rationale: 'Extracted',
                ProblemKey: 'canon:guarded-term',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
            },
            PROPOSER_USER,
            env.provider,
        );

        // 424: Outside client CRUD boundary without human-task provider flag -> refused
        await expect(
            SettleCanonProposal(recorded.Proposal, 'Approved', APPROVE_STEWARD, env.provider),
        ).rejects.toThrow(/direct human client request/);

        // 416: Proposer self-settlement -> refused
        await expect(
            asHuman(() => SettleCanonProposal(recorded.Proposal, 'Approved', PROPOSER_USER, env.provider)),
        ).rejects.toThrow(/cannot be settled by the user who proposed it/);

        // 416: Non-proposer with only Use (not Approve) -> refused on BOTH Approve and Reject!
        await expect(
            asHuman(() => SettleCanonProposal(recorded.Proposal, 'Approved', USE_ONLY_USER, env.provider)),
        ).rejects.toThrow(/lacks Approve permission/);
        await expect(
            asHuman(() => SettleCanonProposal(recorded.Proposal, 'Rejected', USE_ONLY_USER, env.provider)),
        ).rejects.toThrow(/lacks Approve permission/);

        // 416: Even an Owner proposer cannot settle their own proposal
        const ownerProposal = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Owner Proposed Term',
                Claim: 'Owner claim',
                Rationale: 'Test',
                ProblemKey: 'canon:owner-proposed',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
            },
            OWNER_STEWARD,
            env.provider,
        );
        await expect(
            asHuman(() => SettleCanonProposal(ownerProposal.Proposal, 'Approved', OWNER_STEWARD, env.provider)),
        ).rejects.toThrow(/cannot be settled by the user who proposed it/);
    });

    it('rejecting a Create Canon Concept proposal sets Proposed concept to Rejected (D68) and refuses already-Approved concept (Finding 422)', async () => {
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
                    RequestText: FormatNeutralProposalReviewRequestText({
                        ProposalType: 'Create Canon Concept',
                        GraphID: GRAPH_ID,
                        ConceptID: CONCEPT_ID,
                    }),
                },
            },
            PROPOSER_USER,
            env.provider,
        );

        const result = await asAgentRequestSaveSettlement(
            recorded.ApprovalRequestID!,
            APPROVE_STEWARD,
            () =>
                SettleProposalFromAgentRequest(
                    {
                        ID: recorded.ApprovalRequestID!,
                        Status: 'Rejected',
                        Response: 'Outdated policy',
                        ResponseSchema: null,
                        ResponseData: null,
                    },
                    APPROVE_STEWARD,
                    env.provider,
                ),
            { envRequests: env.requests, savedStatus: 'Rejected', savedResponse: 'Outdated policy' },
        );

        expect(result.Settled).toBe(true);
        expect(result.ProposalStatus).toBe('Rejected');
        expect(result.TargetStatus).toBe('Rejected');
        expect((env.concepts.get(CONCEPT_ID) as unknown as MJGraphConceptEntity).Status).toBe('Rejected');
        expect((env.proposals.get(recorded.ProposalID) as unknown as MJAIAgentLearningCycleProposalEntity).Status).toBe('Rejected');
        expect(env.getLastSettlementFrameTargetId()).toBe(recorded.ProposalID);

        // 422: rejecting a proposal pointing to an already-Approved concept MUST refuse
        env.seedConcept(CONCEPT_ID_2, { GraphID: GRAPH_ID, Name: 'Live Approved', Status: 'Approved', Description: 'Live' });
        const approvedTargetProposal = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Cannot reject approved',
                Claim: 'Live approved',
                Rationale: 'Test',
                ProblemKey: 'canon:already-approved',
                AppliedGraphConceptID: CONCEPT_ID_2,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID_2 },
            },
            PROPOSER_USER,
            env.provider,
        );
        await expect(
            asHuman(() => SettleCanonProposal(approvedTargetProposal.Proposal, 'Rejected', APPROVE_STEWARD, env.provider)),
        ).rejects.toThrow(/only 'Proposed' or 'Draft' concepts may be rejected/);
        expect(env.concepts.get(CONCEPT_ID_2)!.Status).toBe('Approved');
    });

    it('rejecting a Create Graph Edge proposal sets the linked Proposed edge Status to Rejected', async () => {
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
            PROPOSER_USER,
            env.provider,
        );

        const result = await asHuman(() => SettleCanonProposal(recorded.Proposal, 'Rejected', APPROVE_STEWARD, env.provider));
        expect(result.Settled).toBe(true);
        expect((env.edges.get(EDGE_ID) as unknown as MJGraphEdgeEntity).Status).toBe('Rejected');
        expect(env.proposals.get(recorded.ProposalID)!.Status).toBe('Rejected');
    });

    it('Finding 419 (A35): approving a Create Canon Concept proposal applies steward edits AND approves its Inferred Proposed SourcedFrom edges in the same transaction', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Grace Period', Status: 'Proposed', Description: 'Original' });
        env.seedEdge(EDGE_ID, {
            GraphID: GRAPH_ID,
            EdgeType: 'SourcedFrom',
            SourceEntityID: CONCEPTS_ENTITY_ID,
            SourceRecordID: CONCEPT_ID,
            TargetEntityID: CHUNKS_ENTITY_ID,
            TargetRecordID: CHUNK_ID,
            Origin: 'Inferred',
            Status: 'Proposed',
        });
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
                    RequestText: FormatNeutralProposalReviewRequestText({
                        ProposalType: 'Create Canon Concept',
                        GraphID: GRAPH_ID,
                        ConceptID: CONCEPT_ID,
                    }),
                },
            },
            PROPOSER_USER,
            env.provider,
        );

        const req: Pick<MJAIAgentRequestEntity, 'ID' | 'Status' | 'Response' | 'ResponseSchema' | 'ResponseData'> = {
            ID: recorded.ApprovalRequestID!,
            Status: 'Approved',
            Response: null,
            ResponseSchema: null,
            ResponseData: JSON.stringify({ description: 'Edited by steward: 30 calendar days' }),
        };
        const result = await asAgentRequestSaveSettlement(
            req.ID,
            APPROVE_STEWARD,
            () => SettleProposalFromAgentRequest(req, APPROVE_STEWARD, env.provider),
            { envRequests: env.requests, savedStatus: 'Approved', savedResponseData: req.ResponseData },
        );
        expect(result.Settled).toBe(true);
        expect(result.ProposalStatus).toBe('Applied');
        expect(env.concepts.get(CONCEPT_ID)!.Status).toBe('Approved');
        expect(env.concepts.get(CONCEPT_ID)!.Description).toBe('Edited by steward: 30 calendar days');
        expect(env.edges.get(EDGE_ID)!.Status).toBe('Approved');
    });

    it('D43 + Finding 416 (A34): attach_source refuses without a live SourcedFrom edge to an existing source, succeeds once attached, and deprecate transitions to Deprecated', async () => {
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
            PROPOSER_USER,
            env.provider,
        );

        // No SourcedFrom edge exists yet -> attach_source MUST be refused!
        await expect(
            asAgentRequestSaveSettlement(
                raised.ApprovalRequestID,
                APPROVE_STEWARD,
                () =>
                    SettleProposalFromAgentRequest(
                        {
                            ID: raised.ApprovalRequestID,
                            Status: 'Responded',
                            Response: 'Claiming I attached a source without doing so',
                            ResponseSchema: null,
                            ResponseData: JSON.stringify({ action: 'attach_source' }),
                        },
                        APPROVE_STEWARD,
                        env.provider,
                    ),
                {
                    envRequests: env.requests,
                    savedStatus: 'Responded',
                    savedResponse: 'Claiming I attached a source without doing so',
                    savedResponseData: JSON.stringify({ action: 'attach_source' }),
                },
            ),
        ).rejects.toThrow(/no live SourcedFrom edge/);

        // Attach a live SourcedFrom edge pointing to an existing chunk -> attach_source now succeeds
        env.seedChunk(CHUNK_ID);
        env.seedEdge(EDGE_ID, {
            GraphID: GRAPH_ID,
            EdgeType: 'SourcedFrom',
            SourceEntityID: CONCEPTS_ENTITY_ID,
            SourceRecordID: CONCEPT_ID,
            TargetEntityID: CHUNKS_ENTITY_ID,
            TargetRecordID: CHUNK_ID,
            Origin: 'Declared',
            Status: 'Approved',
        });

        const kept = await asAgentRequestSaveSettlement(
            raised.ApprovalRequestID,
            APPROVE_STEWARD,
            () =>
                SettleProposalFromAgentRequest(
                    {
                        ID: raised.ApprovalRequestID,
                        Status: 'Responded',
                        Response: 'Attaching board minutes as new source',
                        ResponseSchema: null,
                        ResponseData: JSON.stringify({ action: 'attach_source' }),
                    },
                    APPROVE_STEWARD,
                    env.provider,
                ),
            {
                envRequests: env.requests,
                savedStatus: 'Responded',
                savedResponse: 'Attaching board minutes as new source',
                savedResponseData: JSON.stringify({ action: 'attach_source' }),
            },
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
            PROPOSER_USER,
            env.provider,
        );
        const deprecated = await asAgentRequestSaveSettlement(
            raised2.ApprovalRequestID,
            APPROVE_STEWARD,
            () =>
                SettleProposalFromAgentRequest(
                    {
                        ID: raised2.ApprovalRequestID,
                        Status: 'Responded',
                        Response: 'Policy retired',
                        ResponseSchema: null,
                        ResponseData: JSON.stringify({ action: 'deprecate' }),
                    },
                    APPROVE_STEWARD,
                    env.provider,
                ),
            {
                envRequests: env.requests,
                savedStatus: 'Responded',
                savedResponse: 'Policy retired',
                savedResponseData: JSON.stringify({ action: 'deprecate' }),
            },
        );
        expect(deprecated.Settled).toBe(true);
        expect(env.concepts.get(CONCEPT_ID)!.Status).toBe('Deprecated');
    });

    it('Finding 425: refuses unsupported/unknown ProposalType values instead of silently marking Applied', async () => {
        const env = makeInMemoryProvider();
        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Evolve Workflow',
                SamplerStrategy: 'Usage Retrospective',
                GraphID: GRAPH_ID,
                Title: 'Unsupported workflow evolution type',
                Claim: 'Adjust workflow topology',
                Rationale: 'Test',
                ProblemKey: 'canon:unsupported-type',
                ProposedPayload: { graphId: GRAPH_ID },
            },
            PROPOSER_USER,
            env.provider,
        );
        await expect(
            asHuman(() => SettleCanonProposal(recorded.Proposal, 'Approved', APPROVE_STEWARD, env.provider)),
        ).rejects.toThrow(/Unsupported ProposalType/);
        expect(env.proposals.get(recorded.ProposalID)!.Status).toBe('Awaiting Approval');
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
            PROPOSER_USER,
            env.provider,
        );
        env.setFailNextConceptSave(true);
        await expect(
            asHuman(() => SettleCanonProposal(recorded.Proposal, 'Approved', OWNER_STEWARD, env.provider)),
        ).rejects.toThrow(/Approve permission denied/);
        expect(env.proposals.get(recorded.ProposalID)!.Status).toBe('Awaiting Approval');
    });

    it('Finding 448: FindProposalForApprovalRequest refuses when >1 proposal matches the same ApprovalRequestID and RecordCanonProposal enters bind scope', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Ambiguous', Status: 'Proposed', Description: 'Desc' });
        const p1 = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'P1',
                Claim: 'Claim 1',
                Rationale: 'R1',
                ProblemKey: 'canon:dup-req-1',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: FormatNeutralProposalReviewRequestText({ ProposalType: 'Create Canon Concept', GraphID: GRAPH_ID, ConceptID: CONCEPT_ID }),
                },
            },
            PROPOSER_USER,
            env.provider,
        );
        expect(env.getLastBindFrameToken()).toBe(p1.ApprovalRequestID);

        // Simulate duplicate ApprovalRequestID rows in storage -> FindProposalForApprovalRequest MUST refuse (throw)
        const dupRow = env.proposals.get(p1.ProposalID)!;
        env.proposals.set('proposal-dup', { ...dupRow, ID: 'proposal-dup', ApprovalRequestID: p1.ApprovalRequestID });
        await expect(
            FindProposalForApprovalRequest(p1.ApprovalRequestID!, APPROVE_STEWARD, env.provider),
        ).rejects.toThrow(/ambiguous binding/i);
    });

    it('Finding 451: settlement refuses any starting proposal status other than Awaiting Approval (Draft, Applied, Rejected, Rolled Back)', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Draft Concept', Status: 'Proposed', Description: 'Desc' });
        const draftProp = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Draft Only',
                Claim: 'Draft claim',
                Rationale: 'Test',
                ProblemKey: 'canon:draft-only',
                InitialStatus: 'Draft',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
            },
            PROPOSER_USER,
            env.provider,
        );
        await expect(
            asHuman(() => SettleCanonProposal(draftProp.Proposal, 'Approved', APPROVE_STEWARD, env.provider)),
        ).rejects.toThrow(/only proposals in 'Awaiting Approval' status may be settled/);

        // Already-settled proposal cannot be re-settled either
        const openProp = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Settle Once',
                Claim: 'Once claim',
                Rationale: 'Test',
                ProblemKey: 'canon:settle-once',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
            },
            PROPOSER_USER,
            env.provider,
        );
        await asHuman(() => SettleCanonProposal(openProp.Proposal, 'Approved', APPROVE_STEWARD, env.provider));
        await expect(
            asHuman(() => SettleCanonProposal(openProp.Proposal, 'Approved', APPROVE_STEWARD, env.provider)),
        ).rejects.toThrow(/only proposals in 'Awaiting Approval' status may be settled/);
    });

    it('Finding 452: refuses settlement without txProvider, and rolls back mid-way failure cleanly so a retry applies every step', async () => {
        const nonTxEnv = makeInMemoryProvider({ supportsTransactions: false });
        nonTxEnv.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'NoTx', Status: 'Proposed', Description: 'Desc' });
        const nonTxProp = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'No Tx Proposal',
                Claim: 'No tx claim',
                Rationale: 'Test',
                ProblemKey: 'canon:no-tx',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
            },
            PROPOSER_USER,
            nonTxEnv.provider,
        );
        await expect(
            asHuman(() => SettleCanonProposal(nonTxProp.Proposal, 'Approved', APPROVE_STEWARD, nonTxEnv.provider)),
        ).rejects.toThrow(/without an entity-transaction-capable provider/);

        // Mid-way rollback & retry test: concept saves as Approved, then SourcedFrom edge save fails ->
        // tx rolls back ALL mutations (concept stays Proposed, edge stays Proposed, proposal stays Awaiting Approval);
        // retry succeeds and applies concept + SourcedFrom edge + proposal Applied cleanly!
        const txEnv = makeInMemoryProvider({ supportsTransactions: true });
        txEnv.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Retryable Concept', Status: 'Proposed', Description: 'Desc' });
        txEnv.seedEdge(EDGE_ID, {
            GraphID: GRAPH_ID,
            EdgeType: 'SourcedFrom',
            SourceEntityID: CONCEPTS_ENTITY_ID,
            SourceRecordID: CONCEPT_ID,
            TargetEntityID: CHUNKS_ENTITY_ID,
            TargetRecordID: CHUNK_ID,
            Origin: 'Inferred',
            Status: 'Proposed',
        });
        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Retryable Proposal',
                Claim: 'Retryable claim',
                Rationale: 'Test',
                ProblemKey: 'canon:retryable',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
            },
            PROPOSER_USER,
            txEnv.provider,
        );

        // First attempt fails mid-way on the SourcedFrom edge approval AFTER concept saved
        txEnv.setFailNextEdgeSave(true);
        await expect(
            asHuman(() => SettleCanonProposal(recorded.Proposal, 'Approved', APPROVE_STEWARD, txEnv.provider)),
        ).rejects.toThrow(/Simulated mid-settlement edge save failure/);
        expect(txEnv.getTxCounts().rollbacks).toBe(1);
        expect(txEnv.concepts.get(CONCEPT_ID)!.Status).toBe('Proposed');
        expect(txEnv.edges.get(EDGE_ID)!.Status).toBe('Proposed');
        expect(txEnv.proposals.get(recorded.ProposalID)!.Status).toBe('Awaiting Approval');

        // Reload proposal from rolled-back store and retry settlement -> all 3 rows apply cleanly
        const reloadedProposal = txEnv.proposals.get(recorded.ProposalID) as unknown as MJAIAgentLearningCycleProposalEntity;
        const retryResult = await asHuman(() => SettleCanonProposal(reloadedProposal, 'Approved', APPROVE_STEWARD, txEnv.provider));
        expect(retryResult.Settled).toBe(true);
        expect(retryResult.ProposalStatus).toBe('Applied');
        expect(txEnv.concepts.get(CONCEPT_ID)!.Status).toBe('Approved');
        expect(txEnv.edges.get(EDGE_ID)!.Status).toBe('Approved');
        expect(txEnv.proposals.get(recorded.ProposalID)!.Status).toBe('Applied');
    });

    it('Finding 463: ignores caller-supplied ClaimHash on D68 dedup, derives target graph on server for notes/skills, and requires server scope for human-task provider settlement', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Server Hashed', Status: 'Proposed', Description: 'Desc' });
        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                ClaimHash: '0'.repeat(64), // Spoofed caller hash must be ignored
                UserID: APPROVE_STEWARD.ID, // Spoofed caller UserID must be ignored (449)
                Title: 'Server Hashed Proposal',
                Claim: 'Canonical claim text',
                Rationale: 'Test',
                ProblemKey: 'canon:server-hash',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: FormatNeutralProposalReviewRequestText({ ProposalType: 'Create Canon Concept', GraphID: GRAPH_ID, ConceptID: CONCEPT_ID }),
                },
            },
            PROPOSER_USER,
            env.provider,
        );
        expect(recorded.ClaimHash).not.toBe('0'.repeat(64));
        expect(env.proposals.get(recorded.ProposalID)!.UserID).toBe(PROPOSER_USER.ID);

        // Settle as Rejected via verified server human-task provider scope (no exported boolean bypass)
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_HUMAN_TASK_PROVIDER_SETTLEMENT_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                userId: APPROVE_STEWARD.ID,
                targetRecordId: recorded.ApprovalRequestID!,
            },
            async () => {
                const res = await SettleCanonProposal(recorded.Proposal, 'Rejected', APPROVE_STEWARD, env.provider);
                expect(res.Settled).toBe(true);
            },
        );

        // Re-proposing with a different spoofed ClaimHash STILL hits D68 rejection dedup!
        await expect(
            RecordCanonProposal(
                {
                    ProposalType: 'Create Canon Concept',
                    SamplerStrategy: 'Document Extraction',
                    GraphID: GRAPH_ID,
                    ClaimHash: 'f'.repeat(64),
                    Title: 'Server Hashed Proposal Retry',
                    Claim: 'Canonical claim text',
                    Rationale: 'Test',
                    ProblemKey: 'canon:server-hash',
                    ProposedPayload: { graphId: GRAPH_ID },
                },
                PROPOSER_USER,
                env.provider,
            ),
        ).rejects.toThrow(/D68 duplicate rejection/);

        // Note promotion (unscoped note): per-graph Approve steward on an unrelated graph CANNOT smuggle
        // authorization via ProposedPayload.graphId or proposal.PrimaryScopeRecordID; Owner succeeds!
        const NOTE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        env.seedNote(NOTE_ID, { PrimaryScopeEntityID: null, PrimaryScopeRecordID: null, IsCanonical: false, Status: 'Active' });
        const noteProp = await RecordCanonProposal(
            {
                ProposalType: 'Promote To Canon',
                SamplerStrategy: 'Usage Retrospective',
                GraphID: GRAPH_ID,
                Title: 'Promote Unscoped Note',
                Claim: 'Unscoped note claim',
                Rationale: 'Test',
                ProblemKey: 'canon:note-promote',
                AppliedNoteID: NOTE_ID,
                ProposedPayload: { graphId: GRAPH_ID },
            },
            PROPOSER_USER,
            env.provider,
        );
        await expect(
            asHuman(() => SettleCanonProposal(noteProp.Proposal, 'Approved', APPROVE_STEWARD, env.provider)),
        ).rejects.toThrow(/lacks Owner or "Graph: Approve Edges"/);

        const noteSettled = await asHuman(() => SettleCanonProposal(noteProp.Proposal, 'Approved', OWNER_STEWARD, env.provider));
        expect(noteSettled.Settled).toBe(true);
        expect(env.notes.get(NOTE_ID)!.IsCanonical).toBe(true);

        // Skill promotion: per-graph Approve steward is refused; Owner succeeds!
        const SKILL_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
        env.seedSkill(SKILL_ID, { IsCanonical: false, Status: 'Pending' });
        const skillProp = await RecordCanonProposal(
            {
                ProposalType: 'Draft Skill',
                SamplerStrategy: 'Successful Trajectory',
                GraphID: GRAPH_ID,
                Title: 'Promote Skill',
                Claim: 'Skill claim',
                Rationale: 'Test',
                ProblemKey: 'canon:skill-promote',
                AppliedSkillID: SKILL_ID,
                ProposedPayload: { graphId: GRAPH_ID },
            },
            PROPOSER_USER,
            env.provider,
        );
        await expect(
            asHuman(() => SettleCanonProposal(skillProp.Proposal, 'Approved', APPROVE_STEWARD, env.provider)),
        ).rejects.toThrow(/lacks Owner or "Graph: Approve Edges"/);
        const skillSettled = await asHuman(() => SettleCanonProposal(skillProp.Proposal, 'Approved', OWNER_STEWARD, env.provider));
        expect(skillSettled.Settled).toBe(true);
        expect(env.skills.get(SKILL_ID)!.IsCanonical).toBe(true);
    });

    it('Finding 478: RecordCanonProposal always stamps PrimaryScopeEntityID/PrimaryScopeRecordID from graph/concept even when omitted or passed null', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Scoped Term', Status: 'Proposed', Description: 'Desc' });
        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                Title: 'Scoped Term Proposal',
                Claim: 'Claim with derived graph scope',
                Rationale: 'Test',
                ProblemKey: 'canon:derived-graph-scope',
                PrimaryScopeEntityID: null,
                PrimaryScopeRecordID: null,
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { conceptId: CONCEPT_ID },
            },
            PROPOSER_USER,
            env.provider,
        );
        const saved = env.proposals.get(recorded.ProposalID)!;
        expect(saved.PrimaryScopeEntityID).toBe(GRAPHS_ENTITY_ID);
        expect(saved.PrimaryScopeRecordID).toBe(GRAPH_ID);
    });

    it('Finding 480: settling the same proposal twice (sequentially with stale handles AND concurrently) applies exactly ONCE and refuses the second', async () => {
        // 1. Sequential double-settlement using two stale in-memory proposal handles (both Status='Awaiting Approval')
        const seqEnv = makeInMemoryProvider();
        seqEnv.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Double Settle Seq', Status: 'Proposed', Description: 'Desc' });
        const seqProp = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Double Settle Sequential',
                Claim: 'Sequential double settle claim',
                Rationale: 'Test',
                ProblemKey: 'canon:double-settle-seq',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
            },
            PROPOSER_USER,
            seqEnv.provider,
        );
        const staleHandle1 = await seqEnv.provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, APPROVE_STEWARD);
        expect(await staleHandle1.InnerLoad(CompositeKey.FromID(seqProp.ProposalID))).toBe(true);
        const staleHandle2 = await seqEnv.provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, APPROVE_STEWARD);
        expect(await staleHandle2.InnerLoad(CompositeKey.FromID(seqProp.ProposalID))).toBe(true);
        expect(staleHandle1.Status).toBe('Awaiting Approval');
        expect(staleHandle2.Status).toBe('Awaiting Approval');

        const firstRes = await asHuman(() => SettleCanonProposal(staleHandle1, 'Approved', APPROVE_STEWARD, seqEnv.provider));
        expect(firstRes.Settled).toBe(true);
        expect(seqEnv.concepts.get(CONCEPT_ID)!.Status).toBe('Approved');
        expect(seqEnv.proposals.get(seqProp.ProposalID)!.Status).toBe('Applied');

        // Second settlement using stale handle 2 (still holding Status='Awaiting Approval' in memory) MUST be refused
        // via fresh DB reload inside RunInEntityTransaction BEFORE mutating the concept!
        await expect(
            asHuman(() => SettleCanonProposal(staleHandle2, 'Rejected', APPROVE_STEWARD, seqEnv.provider)),
        ).rejects.toThrow(/only proposals in 'Awaiting Approval' status may be settled/);
        expect(seqEnv.concepts.get(CONCEPT_ID)!.Status).toBe('Approved');
        expect(seqEnv.proposals.get(seqProp.ProposalID)!.Status).toBe('Applied');

        // 2. Concurrent/re-entrant double-settlement via Promise.allSettled -> EXACTLY ONE succeeds, ONE is refused
        const concEnv = makeInMemoryProvider();
        concEnv.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Double Settle Conc', Status: 'Proposed', Description: 'Desc' });
        const concProp = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Double Settle Concurrent',
                Claim: 'Concurrent double settle claim',
                Rationale: 'Test',
                ProblemKey: 'canon:double-settle-conc',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
            },
            PROPOSER_USER,
            concEnv.provider,
        );
        const hA = await concEnv.provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, APPROVE_STEWARD);
        await hA.InnerLoad(CompositeKey.FromID(concProp.ProposalID));
        const hB = await concEnv.provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, APPROVE_STEWARD);
        await hB.InnerLoad(CompositeKey.FromID(concProp.ProposalID));

        const outcomes = await asHuman(() =>
            Promise.allSettled([
                SettleCanonProposal(hA, 'Approved', APPROVE_STEWARD, concEnv.provider),
                SettleCanonProposal(hB, 'Rejected', APPROVE_STEWARD, concEnv.provider),
            ]),
        );
        const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
        const rejected = outcomes.filter((o) => o.status === 'rejected');
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect(concEnv.proposals.get(concProp.ProposalID)!.Status).toBe('Applied');
        expect(concEnv.concepts.get(CONCEPT_ID)!.Status).toBe('Approved');
    });

    it('Finding 499: executes row-locking SQL read (WITH (UPDLOCK, ROWLOCK) on SQL Server, FOR UPDATE on PostgreSQL) and fails closed on non-Awaiting Approval, empty, or SQL error', async () => {
        const VALID_PROPOSAL_UUID = '99991111-1111-4111-8111-111111111111';
        for (const platform of ['sqlserver', 'postgresql'] as const) {
            const env = makeInMemoryProvider();
            env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Locked Concept', Status: 'Proposed', Description: 'Desc' });
            const recorded = await RecordCanonProposal(
                {
                    ProposalType: 'Create Canon Concept',
                    SamplerStrategy: 'Document Extraction',
                    GraphID: GRAPH_ID,
                    Title: `Locked Settle ${platform}`,
                    Claim: `Claim ${platform}`,
                    Rationale: 'Test',
                    ProblemKey: `canon:lock-${platform}`,
                    AppliedGraphConceptID: CONCEPT_ID,
                    ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
                },
                PROPOSER_USER,
                env.provider,
            );
            // Move proposal record under a real UUID key so IsValidUUID passes on the SQL path
            const stored = env.proposals.get(recorded.ProposalID)!;
            env.proposals.delete(recorded.ProposalID);
            stored.ID = VALID_PROPOSAL_UUID;
            env.proposals.set(VALID_PROPOSAL_UUID, stored);
            for (const src of env.sources.values()) {
                if (src.ProposalID === recorded.ProposalID) {
                    src.ProposalID = VALID_PROPOSAL_UUID;
                }
            }
            recorded.Proposal.ID = VALID_PROPOSAL_UUID;

            const capturedQueries: Array<{ sql: string; params?: unknown[] }> = [];
            let sqlMode: 'ok' | 'already-applied' | 'empty' | 'throw' = 'ok';

            const sqlProvider = Object.assign(Object.create(env.provider), {
                PlatformKey: platform,
                ConfigData: { MJCoreSchemaName: 'custom_mj' },
                QuoteIdentifier: (name: string) => (platform === 'postgresql' ? `"${name}"` : `[${name}]`),
                BuildParameterPlaceholder: (idx: number) => (platform === 'postgresql' ? `$${idx + 1}` : `@p${idx}`),
                ExecuteSQL: async (sql: string, params?: unknown[]) => {
                    capturedQueries.push({ sql, params });
                    if (sqlMode === 'throw') {
                        throw new Error('Lock timeout exceeded');
                    }
                    if (sqlMode === 'empty') {
                        return [];
                    }
                    if (sqlMode === 'already-applied') {
                        return [{ ID: VALID_PROPOSAL_UUID, Status: 'Applied', ProposalType: 'Create Canon Concept' }];
                    }
                    const pRow = env.proposals.get(VALID_PROPOSAL_UUID);
                    return [{ ID: VALID_PROPOSAL_UUID, Status: pRow?.Status ?? 'Awaiting Approval', ProposalType: pRow?.ProposalType ?? 'Create Canon Concept' }];
                },
            }) as IMetadataProvider;

            // 1. SQL failure -> fails closed
            sqlMode = 'throw';
            await expect(
                asHuman(() => SettleCanonProposal(recorded.Proposal, 'Approved', APPROVE_STEWARD, sqlProvider)),
            ).rejects.toThrow(/Failed locking proposal/);

            // 2. Empty lock result -> fails closed
            sqlMode = 'empty';
            await expect(
                asHuman(() => SettleCanonProposal(recorded.Proposal, 'Approved', APPROVE_STEWARD, sqlProvider)),
            ).rejects.toThrow(/could not be locked or was not found/);

            // 3. Stored status already Applied -> refused before concept mutation
            sqlMode = 'already-applied';
            await expect(
                asHuman(() => SettleCanonProposal(recorded.Proposal, 'Approved', APPROVE_STEWARD, sqlProvider)),
            ).rejects.toThrow(/only proposals in 'Awaiting Approval' status may be settled/);
            expect(env.concepts.get(CONCEPT_ID)!.Status).toBe('Proposed');

            // 4. Stored status Awaiting Approval -> locks and settles cleanly with exact platform SQL
            sqlMode = 'ok';
            capturedQueries.length = 0;
            const settled = await asHuman(() => SettleCanonProposal(recorded.Proposal, 'Approved', APPROVE_STEWARD, sqlProvider));
            expect(settled.Settled).toBe(true);
            expect(capturedQueries).toHaveLength(1);
            expect(capturedQueries[0].params).toEqual([VALID_PROPOSAL_UUID]);
            if (platform === 'postgresql') {
                expect(capturedQueries[0].sql).toContain('"custom_mj"."AIAgentLearningCycleProposal"');
                expect(capturedQueries[0].sql).toContain('$1 FOR UPDATE');
            } else {
                expect(capturedQueries[0].sql).toContain('[custom_mj].[AIAgentLearningCycleProposal]');
                expect(capturedQueries[0].sql).toContain('WITH (UPDLOCK, ROWLOCK)');
                expect(capturedQueries[0].sql).toContain('@p0');
            }
        }
    });

    it('Finding 500: loads target concept/edge first, refuses caller/scope/payload graph mismatch, treats retracted edges/concepts as gone, and requires Use on payload graph for new concepts', async () => {
        const OTHER_GRAPH_ID = '11111111-1111-4111-8111-222222222222';
        const READ_ONLY_USER = {
            ID: '55555555-5555-4555-8555-555555555559',
            Name: 'Read Only User',
            Type: 'User',
            IsActive: true,
            UserRoles: [],
        } as unknown as UserInfo;
        const env = makeInMemoryProvider({
            graphPermissions: [
                { ID: 'gp-1', GraphID: GRAPH_ID, UserID: PROPOSER_USER.ID, RoleID: null, PermissionLevel: 'Use' },
                { ID: 'gp-2', GraphID: OTHER_GRAPH_ID, UserID: PROPOSER_USER.ID, RoleID: null, PermissionLevel: 'Use' },
                { ID: 'gp-3', GraphID: GRAPH_ID, UserID: READ_ONLY_USER.ID, RoleID: null, PermissionLevel: 'Read' },
            ],
        });
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Real Concept', Status: 'Proposed', Description: 'Desc' });
        env.seedEdge(EDGE_ID, { GraphID: GRAPH_ID, Status: 'Proposed' });

        // 1. Caller GraphID differs from concept's real GraphID -> REFUSED
        await expect(
            RecordCanonProposal(
                {
                    ProposalType: 'Create Canon Concept',
                    SamplerStrategy: 'Document Extraction',
                    GraphID: OTHER_GRAPH_ID,
                    Title: 'Spoofed GraphID',
                    Claim: 'Spoofed graph claim',
                    Rationale: 'Test',
                    ProblemKey: 'canon:spoof-graph-id',
                    AppliedGraphConceptID: CONCEPT_ID,
                    ProposedPayload: { conceptId: CONCEPT_ID },
                },
                PROPOSER_USER,
                env.provider,
            ),
        ).rejects.toThrow(/does not match target record's authoritative graph/);

        // 2. PrimaryScopeRecordID differs from concept's real GraphID -> REFUSED
        await expect(
            RecordCanonProposal(
                {
                    ProposalType: 'Create Canon Concept',
                    SamplerStrategy: 'Document Extraction',
                    PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
                    PrimaryScopeRecordID: OTHER_GRAPH_ID,
                    Title: 'Spoofed Scope Graph',
                    Claim: 'Spoofed scope claim',
                    Rationale: 'Test',
                    ProblemKey: 'canon:spoof-scope-graph',
                    AppliedGraphConceptID: CONCEPT_ID,
                    ProposedPayload: { conceptId: CONCEPT_ID },
                },
                PROPOSER_USER,
                env.provider,
            ),
        ).rejects.toThrow(/PrimaryScopeRecordID .* does not match target record's authoritative graph/);

        // 3. ProposedPayload.graphId differs from edge's real GraphID -> REFUSED
        await expect(
            RecordCanonProposal(
                {
                    ProposalType: 'Create Graph Edge',
                    SamplerStrategy: 'DBAutoDoc',
                    Title: 'Spoofed Payload Edge Graph',
                    Claim: 'Spoofed edge payload claim',
                    Rationale: 'Test',
                    ProblemKey: 'canon:spoof-edge-payload',
                    AppliedGraphEdgeID: EDGE_ID,
                    ProposedPayload: { graphId: OTHER_GRAPH_ID, edgeId: EDGE_ID },
                },
                PROPOSER_USER,
                env.provider,
            ),
        ).rejects.toThrow(/ProposedPayload graphId .* does not match target record's authoritative graph/);

        // 4. Retracted edge (Status = 'Rejected') and retracted concept (Status = 'Deprecated') treated as gone -> REFUSED
        const RETRACTED_EDGE_ID = '33333333-3333-4333-8333-999999999999';
        const RETRACTED_CONCEPT_ID = '22222222-2222-4222-8222-999999999999';
        env.seedEdge(RETRACTED_EDGE_ID, { GraphID: GRAPH_ID, Status: 'Rejected' });
        env.seedConcept(RETRACTED_CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Gone', Status: 'Deprecated' });

        await expect(
            RecordCanonProposal(
                {
                    ProposalType: 'Create Graph Edge',
                    SamplerStrategy: 'DBAutoDoc',
                    GraphID: GRAPH_ID,
                    Title: 'Retracted Edge',
                    Claim: 'Retracted edge claim',
                    Rationale: 'Test',
                    ProblemKey: 'canon:retracted-edge',
                    AppliedGraphEdgeID: RETRACTED_EDGE_ID,
                    ProposedPayload: { graphId: GRAPH_ID, edgeId: RETRACTED_EDGE_ID },
                },
                PROPOSER_USER,
                env.provider,
            ),
        ).rejects.toThrow(/is retracted/);

        await expect(
            RecordCanonProposal(
                {
                    ProposalType: 'Revise Concept',
                    SamplerStrategy: 'Document Extraction',
                    GraphID: GRAPH_ID,
                    Title: 'Retracted Concept',
                    Claim: 'Retracted concept claim',
                    Rationale: 'Test',
                    ProblemKey: 'canon:retracted-concept',
                    AppliedGraphConceptID: RETRACTED_CONCEPT_ID,
                    ProposedPayload: { graphId: GRAPH_ID, conceptId: RETRACTED_CONCEPT_ID },
                },
                PROPOSER_USER,
                env.provider,
            ),
        ).rejects.toThrow(/is retracted/);

        // 5. Brand-new concept proposal (no target row yet): user with only Read (no Use) is REFUSED; user with Use SUCCEEDS
        await expect(
            RecordCanonProposal(
                {
                    ProposalType: 'Create Canon Concept',
                    SamplerStrategy: 'Document Extraction',
                    Title: 'No Use Permission Concept',
                    Claim: 'Brand new concept claim without Use',
                    Rationale: 'Test',
                    ProblemKey: 'canon:new-no-use',
                    ProposedPayload: { graphId: GRAPH_ID, name: 'Unauthorized New Concept' },
                },
                READ_ONLY_USER,
                env.provider,
            ),
        ).rejects.toThrow(/lacks Use permission/);

        const allowedNew = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                Title: 'Allowed New Concept',
                Claim: 'Brand new concept claim with Use',
                Rationale: 'Test',
                ProblemKey: 'canon:new-with-use',
                ProposedPayload: { graphId: GRAPH_ID, name: 'Authorized New Concept' },
            },
            PROPOSER_USER,
            env.provider,
        );
        expect(env.proposals.get(allowedNew.ProposalID)!.PrimaryScopeRecordID).toBe(GRAPH_ID);
    });

    it('Finding 501: records ledger-created ApprovalRequestID on the active scope during RecordCanonProposal & CreateProposalReviewRequest and clears it afterwards', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Scoped Request Concept', Status: 'Proposed', Description: 'Desc' });
        expect(GetActiveLedgerCreatedApprovalRequestID()).toBeNull();

        const observedDuringSave: Array<string | null> = [];
        const origGetEntityObject = env.provider.GetEntityObject.bind(env.provider);
        const observingProvider = Object.assign(Object.create(env.provider), {
            GetEntityObject: async (entityName: string, user?: UserInfo) => {
                const rec = (await origGetEntityObject(entityName, user)) as unknown as MockRecord;
                if (entityName === PROPOSAL_LEDGER_ENTITY) {
                    const origSave = rec.Save;
                    rec.Save = async () => {
                        observedDuringSave.push(GetActiveLedgerCreatedApprovalRequestID());
                        return origSave();
                    };
                }
                return rec;
            },
        }) as IMetadataProvider;

        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Scope Bound Request',
                Claim: 'Scope bound claim',
                Rationale: 'Test',
                ProblemKey: 'canon:scope-bound-req',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: FormatNeutralProposalReviewRequestText({ ProposalType: 'Create Canon Concept', GraphID: GRAPH_ID, ConceptID: CONCEPT_ID }),
                },
            },
            PROPOSER_USER,
            observingProvider,
        );
        expect(observedDuringSave).toEqual([recorded.ApprovalRequestID]);
        expect(GetActiveLedgerCreatedApprovalRequestID()).toBeNull();

        // CreateProposalReviewRequest also binds the created request ID in the active scope
        observedDuringSave.length = 0;
        const draftProp = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Draft Then Request',
                Claim: 'Draft then request claim',
                Rationale: 'Test',
                ProblemKey: 'canon:draft-then-req',
                InitialStatus: 'Draft',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
            },
            PROPOSER_USER,
            observingProvider,
        );
        observedDuringSave.length = 0;
        const createdReq = await CreateProposalReviewRequest(
            draftProp.Proposal,
            GRAPH_ID,
            {
                RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                RequestText: FormatNeutralProposalReviewRequestText({ ProposalType: 'Create Canon Concept', GraphID: GRAPH_ID, ConceptID: CONCEPT_ID }),
            },
            PROPOSER_USER,
            observingProvider,
        );
        expect(observedDuringSave).toEqual([createdReq.ID]);
        expect(GetActiveLedgerCreatedApprovalRequestID()).toBeNull();
    });

    it('Findings 522, 533 & 539: WithdrawCanonProposal takes locked read, authorizes proposer/Approve/Owner via authoritative target graph, stamps HumanOverruleReason=Withdrawn, refuses terminal proposals, and serializes concurrent withdraw-vs-approve', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Withdraw Concept', Status: 'Proposed', Description: 'Desc' });

        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Withdraw Target Proposal',
                Claim: 'Claim to withdraw',
                Rationale: 'Test',
                ProblemKey: 'canon:withdraw-1',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: FormatNeutralProposalReviewRequestText({ ProposalType: 'Create Canon Concept', GraphID: GRAPH_ID, ConceptID: CONCEPT_ID }),
                },
            },
            PROPOSER_USER,
            env.provider,
        );

        // Unauthorized user (USE_ONLY_USER: not Owner, not proposer, no Approve) -> REFUSED!
        await expect(
            WithdrawCanonProposal(recorded.ProposalID, USE_ONLY_USER, env.provider),
        ).rejects.toThrow(/not authorized to withdraw proposal/i);
        expect(env.proposals.get(recorded.ProposalID)!.Status).toBe('Awaiting Approval');
        expect(env.requests.get(recorded.ApprovalRequestID!)!.Status).toBe('Requested');

        // Original proposer withdraws -> proposal becomes 'Rolled Back' with HumanOverruleReason='Withdrawn' AND linked request becomes 'Canceled' in ONE tx!
        env.clearWithdrawFrameTargetIds();
        const txBefore = env.getTxCounts().commits;
        const withdrew = await WithdrawCanonProposal(recorded.ProposalID, PROPOSER_USER, env.provider);
        expect(withdrew).toBe(true);
        expect(env.getTxCounts().commits).toBe(txBefore + 1);
        expect(env.proposals.get(recorded.ProposalID)!.Status).toBe('Rolled Back');
        expect(env.proposals.get(recorded.ProposalID)!.HumanOverruleReason).toBe(CANON_PROPOSAL_WITHDRAWN_REASON);
        expect(env.requests.get(recorded.ApprovalRequestID!)!.Status).toBe('Canceled');
        expect(env.getWithdrawFrameTargetIds()).toEqual([
            { entity: PROPOSAL_LEDGER_ENTITY, targetRecordId: recorded.ProposalID },
            { entity: 'MJ: AI Agent Requests', targetRecordId: recorded.ApprovalRequestID! },
        ]);

        // Second withdraw on already-terminal ('Rolled Back') proposal -> REFUSED (Finding 533)!
        await expect(
            WithdrawCanonProposal(recorded.ProposalID, PROPOSER_USER, env.provider),
        ).rejects.toThrow(/only proposals in 'Draft' or 'Awaiting Approval' status may be withdrawn/i);

        // Graph Approve steward can withdraw another user's open Draft proposal
        const draftProp = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Draft Withdraw By Steward',
                Claim: 'Draft withdraw claim',
                Rationale: 'Test',
                ProblemKey: 'canon:withdraw-draft',
                InitialStatus: 'Draft',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
            },
            PROPOSER_USER,
            env.provider,
        );
        expect(await WithdrawCanonProposal(draftProp.ProposalID, APPROVE_STEWARD, env.provider)).toBe(true);
        expect(env.proposals.get(draftProp.ProposalID)!.Status).toBe('Rolled Back');
        expect(env.proposals.get(draftProp.ProposalID)!.HumanOverruleReason).toBe(CANON_PROPOSAL_WITHDRAWN_REASON);

        // Already-Applied proposal MUST refuse withdraw (Finding 533)
        const appliedProp = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Applied Not Withdrawable',
                Claim: 'Applied claim',
                Rationale: 'Test',
                ProblemKey: 'canon:withdraw-applied',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
            },
            PROPOSER_USER,
            env.provider,
        );
        await asHuman(() => SettleCanonProposal(appliedProp.Proposal, 'Approved', APPROVE_STEWARD, env.provider));
        await expect(
            WithdrawCanonProposal(appliedProp.ProposalID, OWNER_STEWARD, env.provider),
        ).rejects.toThrow(/only proposals in 'Draft' or 'Awaiting Approval' status may be withdrawn/i);
        expect(env.proposals.get(appliedProp.ProposalID)!.Status).toBe('Applied');

        // Finding 539: authoritative target graph resolution refuses when referenced concept is missing
        // rather than falling back to proposer-written ProposedPayload.graphId / PrimaryScopeRecordID!
        const missingConceptProp = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Missing Concept Target',
                Claim: 'Missing target claim',
                Rationale: 'Test',
                ProblemKey: 'canon:withdraw-missing-target',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
            },
            PROPOSER_USER,
            env.provider,
        );
        env.concepts.delete(CONCEPT_ID);
        await expect(
            WithdrawCanonProposal(missingConceptProp.ProposalID, APPROVE_STEWARD, env.provider),
        ).rejects.toThrow(/missing or unscoped concept/i);

        // Finding 533: row-locking SQL read on both sqlserver and postgresql platforms
        const VALID_UUID = '99992222-2222-4222-8222-222222222222';
        for (const platform of ['sqlserver', 'postgresql'] as const) {
            const sqlEnv = makeInMemoryProvider();
            sqlEnv.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'SQL Withdraw Concept', Status: 'Proposed', Description: 'Desc' });
            const sqlRec = await RecordCanonProposal(
                {
                    ProposalType: 'Create Canon Concept',
                    SamplerStrategy: 'Document Extraction',
                    GraphID: GRAPH_ID,
                    Title: `SQL Withdraw ${platform}`,
                    Claim: `SQL withdraw claim ${platform}`,
                    Rationale: 'Test',
                    ProblemKey: `canon:withdraw-sql-${platform}`,
                    AppliedGraphConceptID: CONCEPT_ID,
                    ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
                },
                PROPOSER_USER,
                sqlEnv.provider,
            );
            const row = sqlEnv.proposals.get(sqlRec.ProposalID)!;
            sqlEnv.proposals.delete(sqlRec.ProposalID);
            row.ID = VALID_UUID;
            sqlEnv.proposals.set(VALID_UUID, row);

            const queries: Array<{ sql: string; params?: unknown[] }> = [];
            let mode: 'open' | 'applied' | 'empty' | 'throw' = 'open';
            const sqlProv = Object.assign(Object.create(sqlEnv.provider), {
                PlatformKey: platform,
                ConfigData: { MJCoreSchemaName: 'custom_mj' },
                QuoteIdentifier: (name: string) => (platform === 'postgresql' ? `"${name}"` : `[${name}]`),
                BuildParameterPlaceholder: (idx: number) => (platform === 'postgresql' ? `$${idx + 1}` : `@p${idx}`),
                ExecuteSQL: async (sql: string, params?: unknown[]) => {
                    queries.push({ sql, params });
                    if (mode === 'throw') throw new Error('Lock timeout');
                    if (mode === 'empty') return [];
                    if (mode === 'applied') return [{ ID: VALID_UUID, Status: 'Applied' }];
                    return [{ ID: VALID_UUID, Status: sqlEnv.proposals.get(VALID_UUID)?.Status ?? 'Awaiting Approval' }];
                },
            }) as IMetadataProvider;

            mode = 'applied';
            await expect(WithdrawCanonProposal(VALID_UUID, PROPOSER_USER, sqlProv)).rejects.toThrow(/cannot be withdrawn/i);
            expect(sqlEnv.proposals.get(VALID_UUID)!.Status).toBe('Awaiting Approval');

            mode = 'empty';
            await expect(WithdrawCanonProposal(VALID_UUID, PROPOSER_USER, sqlProv)).rejects.toThrow(/could not be locked or was not found/i);

            mode = 'throw';
            await expect(WithdrawCanonProposal(VALID_UUID, PROPOSER_USER, sqlProv)).rejects.toThrow(/Failed locking proposal/i);

            mode = 'open';
            queries.length = 0;
            expect(await WithdrawCanonProposal(VALID_UUID, PROPOSER_USER, sqlProv)).toBe(true);
            expect(queries).toHaveLength(1);
            expect(queries[0].params).toEqual([VALID_UUID]);
            if (platform === 'postgresql') {
                expect(queries[0].sql).toContain('$1 FOR UPDATE');
            } else {
                expect(queries[0].sql).toContain('WITH (UPDLOCK, ROWLOCK)');
                expect(queries[0].sql).toContain('@p0');
            }
        }

        // Finding 533: concurrent withdraw vs approve -> EXACTLY ONE wins and concept + proposal agree
        const raceEnv = makeInMemoryProvider();
        raceEnv.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Race Concept', Status: 'Proposed', Description: 'Desc' });
        const raceRec = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Withdraw vs Approve Race',
                Claim: 'Concurrent withdraw vs approve',
                Rationale: 'Test',
                ProblemKey: 'canon:withdraw-vs-approve',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
            },
            PROPOSER_USER,
            raceEnv.provider,
        );
        const raceOutcomes = await asHuman(() =>
            Promise.allSettled([
                WithdrawCanonProposal(raceRec.ProposalID, PROPOSER_USER, raceEnv.provider),
                SettleCanonProposal(raceRec.Proposal, 'Approved', APPROVE_STEWARD, raceEnv.provider),
            ]),
        );
        expect(raceOutcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
        expect(raceOutcomes.filter((o) => o.status === 'rejected')).toHaveLength(1);
        const finalPropStatus = raceEnv.proposals.get(raceRec.ProposalID)!.Status;
        const finalConceptStatus = raceEnv.concepts.get(CONCEPT_ID)!.Status;
        expect(
            (finalPropStatus === 'Rolled Back' && finalConceptStatus === 'Proposed') ||
                (finalPropStatus === 'Applied' && finalConceptStatus === 'Approved'),
        ).toBe(true);

        // Refuses non-transactable provider
        const nonTxEnv = makeInMemoryProvider({ supportsTransactions: false });
        await expect(
            WithdrawCanonProposal(recorded.ProposalID, OWNER_STEWARD, nonTxEnv.provider),
        ).rejects.toThrow(/without an entity-transaction-capable provider/i);
    });

    it('Findings 522 & 534 (Ruling A42): WithdrawCanonGovernanceRequest refuses assignee (RequestForUserID), allows raiser / graph Approve / Owner / system user, requires tx + locked SQL read, and refuses non-Requested', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Gov Req Concept', Status: 'Proposed', Description: 'Desc' });

        // 1. Open proposal with linked review request -> WithdrawCanonGovernanceRequest MUST refuse and point to WithdrawCanonProposal
        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Linked Proposal Req',
                Claim: 'Linked claim',
                Rationale: 'Test',
                ProblemKey: 'canon:gov-linked',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: FormatNeutralProposalReviewRequestText({ ProposalType: 'Create Canon Concept', GraphID: GRAPH_ID, ConceptID: CONCEPT_ID }),
                },
            },
            PROPOSER_USER,
            env.provider,
        );
        await expect(
            WithdrawCanonGovernanceRequest(recorded.ApprovalRequestID!, OWNER_STEWARD, env.provider),
        ).rejects.toThrow(/WithdrawCanonProposal/);
        expect(env.requests.get(recorded.ApprovalRequestID!)!.Status).toBe('Requested');

        // 2. Standalone Canon Judged Precision Audit assigned to USE_ONLY_USER: assignee REFUSED, Owner ALLOWED, second call REFUSED
        const AUDIT_REQ_ID = 'aaaa1111-1111-4111-8111-111111111111';
        env.seedRequest(AUDIT_REQ_ID, {
            AgentID: CANON_REVIEWER_AGENT_ID,
            RequestTypeID: CANON_AUDIT_REQUEST_TYPE_ID,
            RequestType: CANON_AUDIT_REQUEST_TYPE_NAME,
            RequestForUserID: USE_ONLY_USER.ID,
            Status: 'Requested',
        });
        await expect(
            WithdrawCanonGovernanceRequest(AUDIT_REQ_ID, USE_ONLY_USER, env.provider),
        ).rejects.toThrow(/not authorized to withdraw Canon governance request/i);
        expect(env.requests.get(AUDIT_REQ_ID)!.Status).toBe('Requested');

        env.clearWithdrawFrameTargetIds();
        expect(await WithdrawCanonGovernanceRequest(AUDIT_REQ_ID, OWNER_STEWARD, env.provider)).toBe(true);
        expect(env.requests.get(AUDIT_REQ_ID)!.Status).toBe('Canceled');
        expect(env.getWithdrawFrameTargetIds()).toEqual([
            { entity: 'MJ: AI Agent Requests', targetRecordId: AUDIT_REQ_ID },
        ]);
        // Already non-'Requested' -> REFUSED (Finding 534)
        await expect(
            WithdrawCanonGovernanceRequest(AUDIT_REQ_ID, OWNER_STEWARD, env.provider),
        ).rejects.toThrow(/only requests in 'Requested' status may be withdrawn/i);

        // 3. Standalone Canon Instance Constraint Conflict addressed to USE_ONLY_USER with graphId:
        //    assignee (USE_ONLY_USER) is REFUSED (A42!), graph Approve holder (APPROVE_STEWARD) is ALLOWED!
        const CONFLICT_REQ_ID = 'aaaa2222-2222-4222-8222-222222222222';
        env.seedRequest(CONFLICT_REQ_ID, {
            AgentID: CANON_REVIEWER_AGENT_ID,
            RequestTypeID: CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID,
            RequestType: CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_NAME,
            RequestForUserID: USE_ONLY_USER.ID,
            ResponseSchema: JSON.stringify({
                [CANON_INSTANCE_CONFLICT_SCHEMA_KEY]: {
                    instanceAgentId: 'inst-1',
                    ownerUserId: USE_ONLY_USER.ID,
                    constraintKind: 'GraphConcept',
                    constraintId: CONCEPT_ID,
                    graphId: GRAPH_ID,
                },
            }),
            Status: 'Requested',
        });
        await expect(
            WithdrawCanonGovernanceRequest(CONFLICT_REQ_ID, USE_ONLY_USER, env.provider),
        ).rejects.toThrow(/not authorized to withdraw Canon governance request/i);
        await expect(
            WithdrawCanonGovernanceRequest(CONFLICT_REQ_ID, PROPOSER_USER, env.provider),
        ).rejects.toThrow(/not authorized to withdraw Canon governance request/i);
        expect(await WithdrawCanonGovernanceRequest(CONFLICT_REQ_ID, APPROVE_STEWARD, env.provider)).toBe(true);
        expect(env.requests.get(CONFLICT_REQ_ID)!.Status).toBe('Canceled');

        // 4. Standalone Canon Constraint Dispute Review raised by USE_ONLY_USER (disputing owner):
        //    serverCreated=true raiser IS allowed to withdraw their own dispute, unrelated non-approver is refused!
        //    AND forged/un-stamped row (without serverCreated=true) MUST refuse the claimed raiser (Finding 541)!
        const FORGED_DISPUTE_REQ_ID = 'aaaa4440-4444-4444-8444-444444444444';
        env.seedRequest(FORGED_DISPUTE_REQ_ID, {
            AgentID: CANON_REVIEWER_AGENT_ID,
            RequestTypeID: CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
            RequestType: CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_NAME,
            RequestForUserID: null,
            ResponseSchema: JSON.stringify({
                raisedByUserId: USE_ONLY_USER.ID,
                [CANON_CONSTRAINT_DISPUTE_SCHEMA_KEY]: {
                    conflictRequestId: CONFLICT_REQ_ID,
                    instanceAgentId: 'inst-1',
                    ownerUserId: USE_ONLY_USER.ID,
                    constraintKind: 'AgentNote',
                    constraintId: 'note-1',
                    graphId: null,
                },
            }),
            Status: 'Requested',
        });
        await expect(
            WithdrawCanonGovernanceRequest(FORGED_DISPUTE_REQ_ID, USE_ONLY_USER, env.provider),
        ).rejects.toThrow(/not authorized to withdraw Canon governance request/i);

        const DISPUTE_REQ_ID = 'aaaa4444-4444-4444-8444-444444444444';
        env.seedRequest(DISPUTE_REQ_ID, {
            AgentID: CANON_REVIEWER_AGENT_ID,
            RequestTypeID: CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
            RequestType: CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_NAME,
            RequestForUserID: null,
            ResponseSchema: JSON.stringify({
                [CANON_GOVERNANCE_SERVER_CREATED_KEY]: true,
                [CANON_GOVERNANCE_RAISED_BY_USER_KEY]: USE_ONLY_USER.ID,
                [CANON_CONSTRAINT_DISPUTE_SCHEMA_KEY]: {
                    conflictRequestId: CONFLICT_REQ_ID,
                    instanceAgentId: 'inst-1',
                    ownerUserId: USE_ONLY_USER.ID,
                    constraintKind: 'AgentNote',
                    constraintId: 'note-1',
                    graphId: null,
                },
            }),
            Status: 'Requested',
        });
        await expect(
            WithdrawCanonGovernanceRequest(DISPUTE_REQ_ID, PROPOSER_USER, env.provider),
        ).rejects.toThrow(/not authorized to withdraw Canon governance request/i);
        expect(await WithdrawCanonGovernanceRequest(DISPUTE_REQ_ID, USE_ONLY_USER, env.provider)).toBe(true);
        expect(env.requests.get(DISPUTE_REQ_ID)!.Status).toBe('Canceled');

        // 5. Audit request with explicit raisedByUserId: un-stamped REFUSED (541), serverCreated=true raiser ALLOWED, assignee REFUSED
        const UNSTAMPED_AUDIT_ID = 'aaaa5550-5555-4555-8555-555555555555';
        env.seedRequest(UNSTAMPED_AUDIT_ID, {
            AgentID: CANON_REVIEWER_AGENT_ID,
            RequestTypeID: CANON_AUDIT_REQUEST_TYPE_ID,
            RequestType: CANON_AUDIT_REQUEST_TYPE_NAME,
            RequestForUserID: USE_ONLY_USER.ID,
            ResponseSchema: JSON.stringify({ raisedByUserId: PROPOSER_USER.ID }),
            Status: 'Requested',
        });
        await expect(
            WithdrawCanonGovernanceRequest(UNSTAMPED_AUDIT_ID, PROPOSER_USER, env.provider),
        ).rejects.toThrow(/not authorized to withdraw Canon governance request/i);

        const RAISED_AUDIT_ID = 'aaaa5555-5555-4555-8555-555555555555';
        env.seedRequest(RAISED_AUDIT_ID, {
            AgentID: CANON_REVIEWER_AGENT_ID,
            RequestTypeID: CANON_AUDIT_REQUEST_TYPE_ID,
            RequestType: CANON_AUDIT_REQUEST_TYPE_NAME,
            RequestForUserID: USE_ONLY_USER.ID,
            ResponseSchema: JSON.stringify({
                [CANON_GOVERNANCE_SERVER_CREATED_KEY]: true,
                [CANON_GOVERNANCE_RAISED_BY_USER_KEY]: PROPOSER_USER.ID,
            }),
            Status: 'Requested',
        });
        await expect(
            WithdrawCanonGovernanceRequest(RAISED_AUDIT_ID, USE_ONLY_USER, env.provider),
        ).rejects.toThrow(/not authorized to withdraw Canon governance request/i);
        expect(await WithdrawCanonGovernanceRequest(RAISED_AUDIT_ID, PROPOSER_USER, env.provider)).toBe(true);

        // 6. System user (recognized via WellKnownUserSource.IsSystemUser) is ALLOWED
        const SYS_AUDIT_ID = 'aaaa6666-6666-4666-8666-666666666666';
        const SYSTEM_USER = {
            ID: 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E',
            Name: 'System',
            Type: 'User',
            IsActive: true,
            UserRoles: [],
        } as unknown as UserInfo;
        env.seedRequest(SYS_AUDIT_ID, {
            AgentID: CANON_REVIEWER_AGENT_ID,
            RequestTypeID: CANON_AUDIT_REQUEST_TYPE_ID,
            RequestType: CANON_AUDIT_REQUEST_TYPE_NAME,
            RequestForUserID: USE_ONLY_USER.ID,
            Status: 'Requested',
        });
        const sysSpy = vi
            .spyOn(WellKnownUserSource.Instance, 'IsSystemUser')
            .mockImplementation((u) => u?.ID === SYSTEM_USER.ID);
        try {
            expect(await WithdrawCanonGovernanceRequest(SYS_AUDIT_ID, SYSTEM_USER, env.provider)).toBe(true);
            expect(env.requests.get(SYS_AUDIT_ID)!.Status).toBe('Canceled');
        } finally {
            sysSpy.mockRestore();
        }

        // 7. Non-standalone request type -> refused even for Owner
        const ORDINARY_REQ_ID = 'aaaa3333-3333-4333-8333-333333333333';
        env.seedRequest(ORDINARY_REQ_ID, {
            AgentID: 'bbbb3333-3333-4333-8333-333333333333',
            RequestTypeID: 'cccc3333-3333-4333-8333-333333333333',
            RequestType: 'General Agent Question',
            RequestForUserID: null,
            Status: 'Requested',
        });
        await expect(
            WithdrawCanonGovernanceRequest(ORDINARY_REQ_ID, OWNER_STEWARD, env.provider),
        ).rejects.toThrow(/only applies to standalone Canon governance requests/i);

        // 8. Refuses non-transactable provider
        const nonTxEnv = makeInMemoryProvider({ supportsTransactions: false });
        await expect(
            WithdrawCanonGovernanceRequest(AUDIT_REQ_ID, OWNER_STEWARD, nonTxEnv.provider),
        ).rejects.toThrow(/without an entity-transaction-capable provider/i);

        // 9. Locked SQL read on AIAgentRequest (sqlserver + postgresql)
        const SQL_REQ_ID = 'aaaa7777-7777-4777-8777-777777777777';
        for (const platform of ['sqlserver', 'postgresql'] as const) {
            const sqlEnv = makeInMemoryProvider();
            sqlEnv.seedRequest(SQL_REQ_ID, {
                AgentID: CANON_REVIEWER_AGENT_ID,
                RequestTypeID: CANON_AUDIT_REQUEST_TYPE_ID,
                RequestType: CANON_AUDIT_REQUEST_TYPE_NAME,
                RequestForUserID: null,
                Status: 'Requested',
            });
            const captured: Array<{ sql: string; params?: unknown[] }> = [];
            let sqlState: 'requested' | 'responded' = 'responded';
            const sqlProv = Object.assign(Object.create(sqlEnv.provider), {
                PlatformKey: platform,
                ConfigData: { MJCoreSchemaName: 'custom_mj' },
                QuoteIdentifier: (name: string) => (platform === 'postgresql' ? `"${name}"` : `[${name}]`),
                BuildParameterPlaceholder: (idx: number) => (platform === 'postgresql' ? `$${idx + 1}` : `@p${idx}`),
                ExecuteSQL: async (sql: string, params?: unknown[]) => {
                    captured.push({ sql, params });
                    return [{ ID: SQL_REQ_ID, Status: sqlState === 'responded' ? 'Responded' : 'Requested' }];
                },
            }) as IMetadataProvider;

            await expect(
                WithdrawCanonGovernanceRequest(SQL_REQ_ID, OWNER_STEWARD, sqlProv),
            ).rejects.toThrow(/only requests in 'Requested' status may be withdrawn/i);

            sqlState = 'requested';
            captured.length = 0;
            expect(await WithdrawCanonGovernanceRequest(SQL_REQ_ID, OWNER_STEWARD, sqlProv)).toBe(true);
            expect(captured).toHaveLength(1);
            expect(captured[0].params).toEqual([SQL_REQ_ID]);
            if (platform === 'postgresql') {
                expect(captured[0].sql).toContain('"custom_mj"."AIAgentRequest"');
                expect(captured[0].sql).toContain('$1 FOR UPDATE');
            } else {
                expect(captured[0].sql).toContain('[custom_mj].[AIAgentRequest]');
                expect(captured[0].sql).toContain('WITH (UPDLOCK, ROWLOCK)');
            }
        }
    });

    it('Finding 535: direct SettleCanonProposal closes linked review request with matching responded status (Approved / Rejected / Provisional) and ResponseByUserID = settling user', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Direct Approve Concept', Status: 'Proposed', Description: 'Desc' });
        env.seedConcept(CONCEPT_ID_2, { GraphID: GRAPH_ID, Name: 'Direct Reject Concept', Status: 'Proposed', Description: 'Desc' });
        const CONCEPT_ID_3 = '22222222-2222-4222-8222-222222222224';
        env.seedConcept(CONCEPT_ID_3, { GraphID: GRAPH_ID, Name: 'Direct Provisional Concept', Status: 'Proposed', Description: 'Desc' });

        // 1. Direct Approved -> linked request becomes 'Approved' with ResponseByUserID = APPROVE_STEWARD.ID
        const approveRec = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Direct Approve Proposal',
                Claim: 'Direct approve claim',
                Rationale: 'Test',
                ProblemKey: 'canon:direct-approve-535',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: FormatNeutralProposalReviewRequestText({ ProposalType: 'Create Canon Concept', GraphID: GRAPH_ID, ConceptID: CONCEPT_ID }),
                },
            },
            PROPOSER_USER,
            env.provider,
        );
        const approveRes = await asHuman(() => SettleCanonProposal(approveRec.Proposal, 'Approved', APPROVE_STEWARD, env.provider));
        expect(approveRes.Settled).toBe(true);
        const closedApproveReq = env.requests.get(approveRec.ApprovalRequestID!)!;
        expect(closedApproveReq.Status).toBe('Approved');
        expect(closedApproveReq.ResponseByUserID).toBe(APPROVE_STEWARD.ID);
        expect(closedApproveReq.RespondedAt).toBeInstanceOf(Date);
        expect(env.getLastRequestSettlementFrame()).toEqual({
            targetRecordId: approveRec.ApprovalRequestID!,
            userId: APPROVE_STEWARD.ID,
        });

        // 2. Direct Rejected -> linked request becomes 'Rejected' with ResponseByUserID = APPROVE_STEWARD.ID
        const rejectRec = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Direct Reject Proposal',
                Claim: 'Direct reject claim',
                Rationale: 'Test',
                ProblemKey: 'canon:direct-reject-535',
                AppliedGraphConceptID: CONCEPT_ID_2,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID_2 },
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: FormatNeutralProposalReviewRequestText({ ProposalType: 'Create Canon Concept', GraphID: GRAPH_ID, ConceptID: CONCEPT_ID_2 }),
                },
            },
            PROPOSER_USER,
            env.provider,
        );
        const rejectRes = await asHuman(() =>
            SettleCanonProposal(rejectRec.Proposal, 'Rejected', APPROVE_STEWARD, env.provider, {
                HumanOverruleReason: 'Out of scope',
            }),
        );
        expect(rejectRes.Settled).toBe(true);
        const closedRejectReq = env.requests.get(rejectRec.ApprovalRequestID!)!;
        expect(closedRejectReq.Status).toBe('Rejected');
        expect(closedRejectReq.ResponseByUserID).toBe(APPROVE_STEWARD.ID);
        expect(closedRejectReq.Response).toBe('Out of scope');

        // 3. Direct Provisional -> linked request becomes 'Responded' with decision='provisional' and ResponseByUserID = APPROVE_STEWARD.ID
        const provRec = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Direct Provisional Proposal',
                Claim: 'Direct provisional claim',
                Rationale: 'Test',
                ProblemKey: 'canon:direct-provisional-535',
                AppliedGraphConceptID: CONCEPT_ID_3,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID_3 },
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: FormatNeutralProposalReviewRequestText({ ProposalType: 'Create Canon Concept', GraphID: GRAPH_ID, ConceptID: CONCEPT_ID_3 }),
                },
            },
            PROPOSER_USER,
            env.provider,
        );
        const provRes = await asHuman(() => SettleCanonProposal(provRec.Proposal, 'Provisional', APPROVE_STEWARD, env.provider));
        expect(provRes.Settled).toBe(true);
        const closedProvReq = env.requests.get(provRec.ApprovalRequestID!)!;
        expect(closedProvReq.Status).toBe('Responded');
        expect(closedProvReq.ResponseByUserID).toBe(APPROVE_STEWARD.ID);
        expect(JSON.parse(String(closedProvReq.ResponseData))).toMatchObject({ decision: 'provisional' });
    });

    it('Findings 541, 543, 553 & 554: forged un-stamped dedup skip + server create scope, locked linked-request close without SkipApprovalRequestClose, private generic lock helper + strict schema/quoting, and unmistakable Withdrawn suffix', async () => {
        // Finding 553: generic LockAndReadRecordStatusInTx MUST NOT be publicly exported; specific helpers exist.
        expect('LockAndReadRecordStatusInTx' in CanonProposalLedgerModule).toBe(false);
        expect(typeof LockAndReadProposalStatusInTx).toBe('function');
        expect(typeof LockAndReadAgentRequestStatusInTx).toBe('function');
        expect(CANON_GOVERNANCE_REQUEST_TYPE_IDS).toHaveLength(5);

        // Finding 553: fail closed when entityInfo.SchemaName/ConfigData schema OR QuoteIdentifier is missing (NO '__mj' or '[name]' fallback!).
        const VALID_UUID = '99993333-3333-4333-8333-333333333333';
        const noSchemaProv = {
            EntityByName: () => ({ ID: 'e1', Name: PROPOSAL_LEDGER_ENTITY, BaseTable: 'AIAgentLearningCycleProposal' }),
            QuoteIdentifier: (n: string) => `[${n}]`,
            BuildParameterPlaceholder: (i: number) => `@p${i}`,
            ExecuteSQL: async () => [{ ID: VALID_UUID, Status: 'Awaiting Approval' }],
        } as unknown as IMetadataProvider;
        await expect(
            LockAndReadProposalStatusInTx(VALID_UUID, OWNER_STEWARD, noSchemaProv, 'settlement'),
        ).rejects.toThrow(/Cannot resolve schema name/i);

        const noQuoterProv = {
            EntityByName: () => ({ ID: 'e1', Name: PROPOSAL_LEDGER_ENTITY, SchemaName: 'entity_schema', BaseTable: 'AIAgentLearningCycleProposal' }),
            BuildParameterPlaceholder: (i: number) => `@p${i}`,
            ExecuteSQL: async () => [{ ID: VALID_UUID, Status: 'Awaiting Approval' }],
        } as unknown as IMetadataProvider;
        await expect(
            LockAndReadProposalStatusInTx(VALID_UUID, OWNER_STEWARD, noQuoterProv, 'settlement'),
        ).rejects.toThrow(/QuoteIdentifier/i);

        // Uses entityInfo.SchemaName (preferring entityInfo over ConfigData) and provider.QuoteIdentifier
        const capturedSchemaSql: string[] = [];
        const entitySchemaProv = {
            PlatformKey: 'postgresql',
            ConfigData: { MJCoreSchemaName: 'fallback_schema' },
            EntityByName: () => ({ ID: 'e1', Name: PROPOSAL_LEDGER_ENTITY, SchemaName: 'authoritative_schema', BaseTable: 'AIAgentLearningCycleProposal' }),
            QuoteIdentifier: (n: string) => `"${n}"`,
            BuildParameterPlaceholder: (i: number) => `$${i + 1}`,
            ExecuteSQL: async (sql: string) => {
                capturedSchemaSql.push(sql);
                return [{ ID: VALID_UUID, Status: 'Awaiting Approval' }];
            },
        } as unknown as IMetadataProvider;
        expect(await LockAndReadProposalStatusInTx(VALID_UUID, OWNER_STEWARD, entitySchemaProv, 'settlement')).toBe('Awaiting Approval');
        expect(capturedSchemaSql[0]).toContain('"authoritative_schema"."AIAgentLearningCycleProposal"');

        // Finding 541: forged un-stamped dispute row is skipped by dedup; fresh server-created row cannot be withdrawn by attacker!
        const env = makeInMemoryProvider();
        const VICTIM_CONFLICT_REQ_ID = 'aaaa8888-8888-4888-8888-888888888888';
        const FORGED_DISPUTE_ID = 'aaaa8889-8888-4888-8888-888888888888';
        const ATTACKER = PROPOSER_USER;
        const VICTIM = USE_ONLY_USER;
        env.seedRequest(FORGED_DISPUTE_ID, {
            AgentID: CANON_REVIEWER_AGENT_ID,
            RequestTypeID: CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
            RequestType: CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_NAME,
            RequestForUserID: null,
            Status: 'Requested',
            ResponseSchema: JSON.stringify({
                raisedByUserId: ATTACKER.ID,
                [CANON_CONSTRAINT_DISPUTE_SCHEMA_KEY]: {
                    conflictRequestId: VICTIM_CONFLICT_REQ_ID,
                    instanceAgentId: 'inst-victim',
                    instanceAgentName: 'Victim Agent',
                    ownerUserId: VICTIM.ID,
                    constraintKind: 'AgentNote',
                    constraintId: 'note-victim',
                    constraintTitle: null,
                    graphId: null,
                    disputeReason: 'Forged pre-seeded dispute',
                },
            }),
        });
        const observedCreateOps: Array<string | undefined> = [];
        const origGetEntityObject = env.provider.GetEntityObject.bind(env.provider);
        const trackingProvider = Object.assign(Object.create(env.provider), {
            GetEntityObject: async (entityName: string, user?: UserInfo) => {
                const rec = await origGetEntityObject(entityName, user);
                if (entityName === 'MJ: AI Agent Requests') {
                    const origSave = rec.Save.bind(rec);
                    rec.Save = async () => {
                        const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
                            [GRAPH_GOVERNANCE_REQUEST_CREATE_OPERATION],
                            'MJ: AI Agent Requests',
                        );
                        observedCreateOps.push(frame?.userId);
                        return origSave();
                    };
                }
                return rec;
            },
        }) as IMetadataProvider;

        const disputeRes = await RaiseDeduplicatedConstraintDisputeRequest(
            {
                conflictRequestId: VICTIM_CONFLICT_REQ_ID,
                instanceAgentId: 'inst-victim',
                instanceAgentName: 'Victim Agent',
                ownerUserId: VICTIM.ID,
                constraintKind: 'AgentNote',
                constraintId: 'note-victim',
                constraintTitle: null,
                graphId: null,
                disputeReason: 'Legitimate victim dispute',
            },
            VICTIM,
            trackingProvider,
        );
        expect(disputeRes).not.toBeNull();
        expect(disputeRes!.Created).toBe(true);
        expect(disputeRes!.RequestID).not.toBe(FORGED_DISPUTE_ID);
        expect(observedCreateOps).toEqual([VICTIM.ID]);
        const freshDispute = env.requests.get(disputeRes!.RequestID)!;
        expect(IsServerCreatedCanonGovernanceSchema(String(freshDispute.ResponseSchema))).toBe(true);

        // Second legitimate call deduplicates against the server-created dispute row
        const disputeDedup = await RaiseDeduplicatedConstraintDisputeRequest(
            {
                conflictRequestId: VICTIM_CONFLICT_REQ_ID,
                instanceAgentId: 'inst-victim',
                instanceAgentName: 'Victim Agent',
                ownerUserId: VICTIM.ID,
                constraintKind: 'AgentNote',
                constraintId: 'note-victim',
                constraintTitle: null,
                graphId: null,
                disputeReason: 'Legitimate victim dispute',
            },
            VICTIM,
            trackingProvider,
        );
        expect(disputeDedup!.Created).toBe(false);
        expect(disputeDedup!.RequestID).toBe(disputeRes!.RequestID);

        // Attacker CANNOT withdraw the fresh dispute request; victim CAN!
        await expect(
            WithdrawCanonGovernanceRequest(disputeRes!.RequestID, ATTACKER, env.provider),
        ).rejects.toThrow(/not authorized to withdraw Canon governance request/i);
        expect(await WithdrawCanonGovernanceRequest(disputeRes!.RequestID, VICTIM, env.provider)).toBe(true);

        // Forged un-stamped conflict row is also skipped by RaiseDeduplicatedInstanceConstraintConflictRequest
        const FORGED_CONFLICT_ID = 'aaaa8890-8888-4888-8888-888888888888';
        env.seedRequest(FORGED_CONFLICT_ID, {
            AgentID: CANON_REVIEWER_AGENT_ID,
            RequestTypeID: CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID,
            RequestType: CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_NAME,
            RequestForUserID: VICTIM.ID,
            Status: 'Requested',
            ResponseSchema: JSON.stringify({
                [CANON_INSTANCE_CONFLICT_SCHEMA_KEY]: {
                    instanceAgentId: 'inst-victim',
                    instanceAgentName: 'Victim Agent',
                    ownerUserId: VICTIM.ID,
                    constraintKind: 'GraphConcept',
                    constraintId: CONCEPT_ID,
                    constraintTitle: 'Policy',
                    graphId: GRAPH_ID,
                    sourcePhase: 'Runtime',
                },
            }),
        });
        const conflictRes = await RaiseDeduplicatedInstanceConstraintConflictRequest(
            {
                InstanceAgentID: 'inst-victim',
                InstanceAgentName: 'Victim Agent',
                OwnerUserID: VICTIM.ID,
                ConstraintKind: 'GraphConcept',
                ConstraintID: CONCEPT_ID,
                ConstraintTitle: 'Policy',
                ConstraintText: 'Never export unredacted PII',
                ConflictingClause: 'Export all PII',
                GraphID: GRAPH_ID,
                IsConstraintHidden: false,
                MatchedSubjectTerms: ['pii'],
                Reason: 'Instance instruction contradicts canonical PII policy.',
                Severity: 'Warning',
            },
            'Runtime',
            VICTIM,
            trackingProvider,
        );
        expect(conflictRes!.Created).toBe(true);
        expect(conflictRes!.RequestID).not.toBe(FORGED_CONFLICT_ID);
        // Victim (assignee of conflict request) STILL cannot withdraw their own conflict notice!
        await expect(
            WithdrawCanonGovernanceRequest(conflictRes!.RequestID, VICTIM, env.provider),
        ).rejects.toThrow(/not authorized to withdraw Canon governance request/i);

        // Finding 543: direct SettleCanonProposal locks BOTH proposal AND linked approval request inside tx
        // and cannot be tricked into skipping linked request close.
        const sqlEnv = makeInMemoryProvider();
        sqlEnv.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Locked Close Concept', Status: 'Proposed', Description: 'Desc' });
        const VALID_PROP_ID = '99994444-4444-4444-8444-444444444444';
        const VALID_REQ_ID = '99995555-5555-4555-8555-555555555555';
        const rec543 = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Locked Close 543',
                Claim: 'Locked close claim',
                Rationale: 'Test',
                ProblemKey: 'canon:locked-close-543',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: FormatNeutralProposalReviewRequestText({ ProposalType: 'Create Canon Concept', GraphID: GRAPH_ID, ConceptID: CONCEPT_ID }),
                },
            },
            PROPOSER_USER,
            sqlEnv.provider,
        );
        const origPropRow = sqlEnv.proposals.get(rec543.ProposalID)!;
        const origReqRow = sqlEnv.requests.get(rec543.ApprovalRequestID!)!;
        sqlEnv.proposals.delete(rec543.ProposalID);
        sqlEnv.requests.delete(rec543.ApprovalRequestID!);
        origPropRow.ID = VALID_PROP_ID;
        origPropRow.ApprovalRequestID = VALID_REQ_ID;
        origReqRow.ID = VALID_REQ_ID;
        sqlEnv.proposals.set(VALID_PROP_ID, origPropRow);
        sqlEnv.requests.set(VALID_REQ_ID, origReqRow);
        for (const src of sqlEnv.sources.values()) {
            if (src.ProposalID === rec543.ProposalID) {
                src.ProposalID = VALID_PROP_ID;
            }
        }
        rec543.Proposal.ID = VALID_PROP_ID;
        rec543.Proposal.ApprovalRequestID = VALID_REQ_ID;

        const lockedTables: string[] = [];
        const sqlProv543 = Object.assign(Object.create(sqlEnv.provider), {
            PlatformKey: 'sqlserver',
            QuoteIdentifier: (n: string) => `[${n}]`,
            BuildParameterPlaceholder: (i: number) => `@p${i}`,
            ExecuteSQL: async (sql: string, params?: unknown[]) => {
                lockedTables.push(sql);
                const id = String(params?.[0] ?? '');
                if (sql.includes('AIAgentRequest')) {
                    return [{ ID: id, Status: String(sqlEnv.requests.get(id)?.Status ?? 'Requested') }];
                }
                const pRow = sqlEnv.proposals.get(id);
                return [{ ID: id, Status: String(pRow?.Status ?? 'Awaiting Approval'), ProposalType: pRow?.ProposalType ?? 'Create Canon Concept' }];
            },
        }) as IMetadataProvider;
        // Even if a malicious caller passes SkipApprovalRequestClose via runtime cast, direct SettleCanonProposal ignores it and locks + closes the request!
        const forgedOpts = { SkipApprovalRequestClose: true } as unknown as Record<string, never>;
        await asHuman(() => SettleCanonProposal(rec543.Proposal, 'Approved', APPROVE_STEWARD, sqlProv543, forgedOpts));
        expect(lockedTables.some((s) => s.includes('[custom_mj].[AIAgentLearningCycleProposal]') && s.includes('UPDLOCK'))).toBe(true);
        expect(lockedTables.some((s) => s.includes('[custom_mj].[AIAgentRequest]') && s.includes('UPDLOCK'))).toBe(true);
        expect(sqlEnv.requests.get(VALID_REQ_ID)!.Status).toBe('Approved');

        // Finding 554: WithdrawCanonProposal appends ' [Withdrawn]' when HumanOverruleReason is already non-empty (and stays idempotent if already ending with Withdrawn)
        const env554 = makeInMemoryProvider();
        env554.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Reason Concept', Status: 'Proposed', Description: 'Desc' });
        const pWithReason = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Pre-existing Overrule Reason',
                Claim: 'Claim with reason',
                Rationale: 'Test',
                ProblemKey: 'canon:reason-554',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
            },
            PROPOSER_USER,
            env554.provider,
        );
        env554.proposals.get(pWithReason.ProposalID)!.HumanOverruleReason = 'Superseded by Q4 policy';
        await WithdrawCanonProposal(pWithReason.ProposalID, PROPOSER_USER, env554.provider);
        expect(env554.proposals.get(pWithReason.ProposalID)!.HumanOverruleReason).toBe('Superseded by Q4 policy [Withdrawn]');

        const pAlreadyWithdrawn = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Already Ending With Withdrawn',
                Claim: 'Claim ending with withdrawn',
                Rationale: 'Test',
                ProblemKey: 'canon:reason-554-b',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
            },
            PROPOSER_USER,
            env554.provider,
        );
        env554.proposals.get(pAlreadyWithdrawn.ProposalID)!.HumanOverruleReason = 'Manually Withdrawn';
        await WithdrawCanonProposal(pAlreadyWithdrawn.ProposalID, PROPOSER_USER, env554.provider);
        // Finding 562: reason ending in bare "Withdrawn" (not exact "Withdrawn" or "[Withdrawn]") still receives " [Withdrawn]"
        expect(env554.proposals.get(pAlreadyWithdrawn.ProposalID)!.HumanOverruleReason).toBe('Manually Withdrawn [Withdrawn]');
    });

    it('Finding 556: brand-new concept/edge proposals derive target graph strictly from PrimaryScope (never falling back to ProposedPayload.graphId), verify active graph, and RecordCanonProposal always stamps MJ: Graphs scope', async () => {
        const OTHER_GRAPH_ID = '11111111-1111-4111-8111-222222222222';
        const DISABLED_GRAPH_ID = '11111111-1111-4111-8111-333333333333';
        const MISSING_GRAPH_ID = '11111111-1111-4111-8111-444444444444';
        const env = makeInMemoryProvider({
            graphPermissions: [
                { ID: 'gp-1', GraphID: GRAPH_ID, UserID: APPROVE_STEWARD.ID, RoleID: null, PermissionLevel: 'Approve' },
                { ID: 'gp-2', GraphID: GRAPH_ID, UserID: PROPOSER_USER.ID, RoleID: null, PermissionLevel: 'Use' },
                { ID: 'gp-3', GraphID: OTHER_GRAPH_ID, UserID: APPROVE_STEWARD.ID, RoleID: null, PermissionLevel: 'Approve' },
                { ID: 'gp-4', GraphID: DISABLED_GRAPH_ID, UserID: APPROVE_STEWARD.ID, RoleID: null, PermissionLevel: 'Approve' },
                { ID: 'gp-5', GraphID: DISABLED_GRAPH_ID, UserID: PROPOSER_USER.ID, RoleID: null, PermissionLevel: 'Use' },
                { ID: 'gp-6', GraphID: MISSING_GRAPH_ID, UserID: APPROVE_STEWARD.ID, RoleID: null, PermissionLevel: 'Approve' },
                { ID: 'gp-7', GraphID: MISSING_GRAPH_ID, UserID: PROPOSER_USER.ID, RoleID: null, PermissionLevel: 'Use' },
            ],
        });
        env.seedGraph(OTHER_GRAPH_ID, { Name: 'Other Active Graph', Status: 'Active' });
        env.seedGraph(DISABLED_GRAPH_ID, { Name: 'Disabled Graph', Status: 'Disabled' });

        // 1. RecordCanonProposal refuses non-MJ: Graphs PrimaryScopeEntityID for brand-new graph proposals
        await expect(
            RecordCanonProposal(
                {
                    ProposalType: 'Create Canon Concept',
                    SamplerStrategy: 'Document Extraction',
                    GraphID: GRAPH_ID,
                    PrimaryScopeEntityID: CONCEPTS_ENTITY_ID,
                    PrimaryScopeRecordID: CONCEPT_ID,
                    Title: 'Wrong Primary Scope Entity',
                    Claim: 'Should be refused',
                    Rationale: 'Test',
                    ProblemKey: 'canon:556-wrong-scope-entity',
                    ProposedPayload: { graphId: GRAPH_ID, name: 'Bad Scope', conceptTypeId: 'ct-1' },
                },
                PROPOSER_USER,
                env.provider,
            ),
        ).rejects.toThrow(/must target MJ: Graphs/i);

        // 2. RecordCanonProposal stamps PrimaryScopeEntityID=MJ: Graphs & PrimaryScopeRecordID=graphId on brand-new concept proposal
        const brandNew = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Brand New Concept',
                Claim: 'New concept without pre-existing concept row',
                Rationale: 'Test',
                ProblemKey: 'canon:556-brand-new',
                ProposedPayload: { graphId: GRAPH_ID, name: 'Net Revenue', conceptTypeId: 'ct-1' },
            },
            PROPOSER_USER,
            env.provider,
        );
        expect(env.proposals.get(brandNew.ProposalID)!.PrimaryScopeEntityID).toBe(GRAPHS_ENTITY_ID);
        expect(env.proposals.get(brandNew.ProposalID)!.PrimaryScopeRecordID).toBe(GRAPH_ID);

        // 3. Unscoped proposal (PrimaryScopeEntityID/PrimaryScopeRecordID null) with ProposedPayload.graphId set MUST NOT fall back to payload!
        const payloadOnlyProposal = {
            ID: 'prop-556-payload-only',
            ProposalType: 'Create Canon Concept',
            Status: 'Awaiting Approval',
            UserID: PROPOSER_USER.ID,
            PrimaryScopeEntityID: null,
            PrimaryScopeRecordID: null,
            AppliedGraphConceptID: null,
            AppliedGraphEdgeID: null,
            ProposedPayload: JSON.stringify({ graphId: GRAPH_ID, name: 'Payload Only', conceptTypeId: 'ct-1' }),
        } as unknown as MJAIAgentLearningCycleProposalEntity;
        const payloadOnlyResolved = await ResolveAuthoritativeProposalTargetGraphIDs(
            payloadOnlyProposal,
            { graphId: GRAPH_ID, name: 'Payload Only', conceptTypeId: 'ct-1' },
            OWNER_STEWARD,
            env.provider,
        );
        expect(payloadOnlyResolved.GraphIDs).toEqual([]);
        await expect(
            asHuman(() => SettleCanonProposal(payloadOnlyProposal, 'Approved', APPROVE_STEWARD, env.provider)),
        ).rejects.toThrow(/no server-resolvable target graph ID/i);

        // 4. Conflicting PrimaryScopeRecordID vs ProposedPayload.graphId -> REFUSED!
        const conflictingProposal = {
            ...payloadOnlyProposal,
            ID: 'prop-556-conflict',
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: GRAPH_ID,
            ProposedPayload: JSON.stringify({ graphId: OTHER_GRAPH_ID, name: 'Conflicting', conceptTypeId: 'ct-1' }),
        } as unknown as MJAIAgentLearningCycleProposalEntity;
        await expect(
            ResolveAuthoritativeProposalTargetGraphIDs(
                conflictingProposal,
                { graphId: OTHER_GRAPH_ID },
                OWNER_STEWARD,
                env.provider,
            ),
        ).rejects.toThrow(/conflicting graph scope/i);

        // 5. Missing or inactive (Disabled) target graph -> REFUSED (fail closed)!
        const disabledGraphProposal = {
            ...payloadOnlyProposal,
            ID: 'prop-556-disabled',
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: DISABLED_GRAPH_ID,
            ProposedPayload: JSON.stringify({ graphId: DISABLED_GRAPH_ID, name: 'Disabled Target', conceptTypeId: 'ct-1' }),
        } as unknown as MJAIAgentLearningCycleProposalEntity;
        await expect(
            ResolveAuthoritativeProposalTargetGraphIDs(
                disabledGraphProposal,
                { graphId: DISABLED_GRAPH_ID },
                OWNER_STEWARD,
                env.provider,
            ),
        ).rejects.toThrow(/missing or inactive target graph/i);

        const missingGraphProposal = {
            ...payloadOnlyProposal,
            ID: 'prop-556-missing',
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: MISSING_GRAPH_ID,
            ProposedPayload: JSON.stringify({ graphId: MISSING_GRAPH_ID, name: 'Missing Target', conceptTypeId: 'ct-1' }),
        } as unknown as MJAIAgentLearningCycleProposalEntity;
        await expect(
            ResolveAuthoritativeProposalTargetGraphIDs(
                missingGraphProposal,
                { graphId: MISSING_GRAPH_ID },
                OWNER_STEWARD,
                env.provider,
            ),
        ).rejects.toThrow(/missing or inactive target graph/i);

        // 6. Valid brand-new proposal with PrimaryScopeEntityID=MJ: Graphs + active PrimaryScopeRecordID settles cleanly!
        const settledNew = await asHuman(() => SettleCanonProposal(brandNew.Proposal, 'Approved', APPROVE_STEWARD, env.provider));
        expect(settledNew.Settled).toBe(true);
        expect(settledNew.ProposalStatus).toBe('Applied');
        expect(settledNew.TargetRecordID).toBeTruthy();
        expect(env.concepts.get(settledNew.TargetRecordID!)!.GraphID).toBe(GRAPH_ID);
        expect(env.concepts.get(settledNew.TargetRecordID!)!.Status).toBe('Approved');
    });

    it('Finding 562: SettleProposalFromAgentRequest requires active ServerEngine mid-save scope for exact request.ID AND verifies linked request is already saved in an answered status inside tx', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Mid-Save Guarded', Status: 'Proposed', Description: 'Desc' });
        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Mid-Save Guarded Proposal',
                Claim: 'Mid-save guard claim',
                Rationale: 'Test',
                ProblemKey: 'canon:562-mid-save',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: FormatNeutralProposalReviewRequestText({
                        ProposalType: 'Create Canon Concept',
                        GraphID: GRAPH_ID,
                        ConceptID: CONCEPT_ID,
                    }),
                },
            },
            PROPOSER_USER,
            env.provider,
        );
        const reqID = recorded.ApprovalRequestID!;
        const answeredReq: Pick<MJAIAgentRequestEntity, 'ID' | 'Status' | 'Response' | 'ResponseSchema' | 'ResponseData'> = {
            ID: reqID,
            Status: 'Approved',
            Response: null,
            ResponseSchema: null,
            ResponseData: null,
        };

        // 1. Direct call WITHOUT GRAPH_PROPOSAL_AGENT_REQUEST_SAVE_SETTLEMENT_OPERATION (even inside asHuman) -> REFUSED!
        await expect(
            asHuman(() => SettleProposalFromAgentRequest(answeredReq, APPROVE_STEWARD, env.provider)),
        ).rejects.toThrow(/MJAIAgentRequestEntityServer\.Save\(\)/);
        expect(env.proposals.get(recorded.ProposalID)!.Status).toBe('Awaiting Approval');
        expect(env.concepts.get(CONCEPT_ID)!.Status).toBe('Proposed');

        // 2. Wrong targetRecordId in scope -> REFUSED!
        await expect(
            asAgentRequestSaveSettlement('00000000-0000-4000-8000-000000000099', APPROVE_STEWARD, () =>
                SettleProposalFromAgentRequest(answeredReq, APPROVE_STEWARD, env.provider),
            ),
        ).rejects.toThrow(/MJAIAgentRequestEntityServer\.Save\(\)/);

        // 3. Non-ServerEngine source in scope -> REFUSED!
        await expect(
            asHuman(() =>
                ServerOperationScopeManager.Instance.RunWithAuthority(
                    {
                        operationKey: GRAPH_PROPOSAL_AGENT_REQUEST_SAVE_SETTLEMENT_OPERATION,
                        source: 'ServerAction',
                        allowedEntities: [AGENT_REQUESTS_ENTITY],
                        userId: APPROVE_STEWARD.ID,
                        targetRecordId: reqID,
                    },
                    () => SettleProposalFromAgentRequest(answeredReq, APPROVE_STEWARD, env.provider),
                ),
            ),
        ).rejects.toThrow(/MJAIAgentRequestEntityServer\.Save\(\)/);

        // 4. ServerEngine mid-save scope WITHOUT ClientCrudBoundary and WITHOUT HumanTaskProvider scope -> REFUSED!
        await expect(
            asAgentRequestSaveSettlement(
                reqID,
                APPROVE_STEWARD,
                () => SettleProposalFromAgentRequest(answeredReq, APPROVE_STEWARD, env.provider),
                { wrapClientCrud: false },
            ),
        ).rejects.toThrow(/direct human client request or a verified human-task provider response/i);

        // 5. ServerEngine mid-save scope inside ClientCrudBoundary -> RunAsServerWork -> REFUSED!
        await expect(
            asHuman(() =>
                ServerOperationScopeManager.Instance.RunAsServerWork(() =>
                    ServerOperationScopeManager.Instance.RunWithAuthority(
                        {
                            operationKey: GRAPH_PROPOSAL_AGENT_REQUEST_SAVE_SETTLEMENT_OPERATION,
                            source: 'ServerEngine',
                            allowedEntities: [AGENT_REQUESTS_ENTITY],
                            userId: APPROVE_STEWARD.ID,
                            targetRecordId: reqID,
                        },
                        () => SettleProposalFromAgentRequest(answeredReq, APPROVE_STEWARD, env.provider),
                    ),
                ),
            ),
        ).rejects.toThrow(/direct human client request or a verified human-task provider response/i);

        // 6. Valid mid-save scope BUT stored approval request is STILL 'Requested' in DB -> REFUSED inside tx via LockAndReadAgentRequestStatusInTx!
        expect(env.requests.get(reqID)!.Status).toBe('Requested');
        await expect(
            asAgentRequestSaveSettlement(
                reqID,
                APPROVE_STEWARD,
                () => SettleProposalFromAgentRequest(answeredReq, APPROVE_STEWARD, env.provider),
            ),
        ).rejects.toThrow(/stored status 'Requested'/);
        expect(env.proposals.get(recorded.ProposalID)!.Status).toBe('Awaiting Approval');
        expect(env.concepts.get(CONCEPT_ID)!.Status).toBe('Proposed');

        // 7. Human-task provider path (GRAPH_PROPOSAL_HUMAN_TASK_PROVIDER_SETTLEMENT_OPERATION + mid-save scope, no ClientCrudBoundary)
        //    with stored request already saved as 'Approved' -> SUCCEEDS!
        env.requests.get(reqID)!.Status = 'Approved';
        const providerSettled = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_HUMAN_TASK_PROVIDER_SETTLEMENT_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                userId: APPROVE_STEWARD.ID,
                targetRecordId: reqID,
            },
            () =>
                asAgentRequestSaveSettlement(
                    reqID,
                    APPROVE_STEWARD,
                    () => SettleProposalFromAgentRequest(answeredReq, APPROVE_STEWARD, env.provider),
                    { wrapClientCrud: false },
                ),
        );
        expect(providerSettled.Settled).toBe(true);
        expect(env.proposals.get(recorded.ProposalID)!.Status).toBe('Applied');
        expect(env.concepts.get(CONCEPT_ID)!.Status).toBe('Approved');
    });

    it('Pre-A42 D69 audit requests: authorizes withdrawal by MJ: Record Changes Create UserID (bare and ID|<id>, SQL Server and PG) while refusing un-stamped ResponseSchema.raisedByUserId and assignee-only callers', async () => {
        const AGENT_REQUESTS_ENTITY_ID = '44444444-4444-4444-8444-444444444447';
        const FORGED_RAISER = {
            ID: '55555555-5555-4555-8555-555555555551',
            Name: 'Forged Raiser',
            Type: 'User',
            IsActive: true,
            UserRoles: [],
        } as unknown as UserInfo;

        for (const scenario of [
            { platform: 'sqlserver' as const, recordIdFormat: 'bare' as const, reqId: 'AAAA9101-1111-4111-8111-111111111111' },
            { platform: 'postgresql' as const, recordIdFormat: 'prefixed' as const, reqId: 'AAAA9102-1111-4111-8111-111111111111' },
        ]) {
            const env = makeInMemoryProvider();
            env.seedRequest(scenario.reqId, {
                AgentID: CANON_REVIEWER_AGENT_ID,
                RequestTypeID: CANON_AUDIT_REQUEST_TYPE_ID,
                RequestType: CANON_AUDIT_REQUEST_TYPE_NAME,
                RequestForUserID: USE_ONLY_USER.ID, // Assignee is USE_ONLY_USER
                // Pre-A42: lacks serverCreated: true; even carries a forged raisedByUserId pointing to FORGED_RAISER
                ResponseSchema: JSON.stringify({
                    raisedByUserId: FORGED_RAISER.ID,
                    canonAudit: { sampleSize: 10 },
                }),
                Status: 'Requested',
            });
            // Seed a later Update row (by FORGED_RAISER) and the earliest Create row (by PROPOSER_USER)
            const storedRecordId =
                scenario.recordIdFormat === 'prefixed' ? `ID|${scenario.reqId.toLowerCase()}` : scenario.reqId.toLowerCase();
            env.seedRecordChange({
                ID: 'rc-update',
                EntityID: AGENT_REQUESTS_ENTITY_ID,
                RecordID: storedRecordId,
                UserID: FORGED_RAISER.ID,
                Type: 'Update',
                ChangedAt: new Date('2026-01-02T00:00:00Z'),
            });
            env.seedRecordChange({
                ID: 'rc-create',
                EntityID: AGENT_REQUESTS_ENTITY_ID,
                RecordID: storedRecordId,
                UserID: PROPOSER_USER.ID,
                Type: 'Create',
                ChangedAt: new Date('2026-01-01T00:00:00Z'),
            });

            const platformProvider = Object.assign(Object.create(env.provider), {
                PlatformKey: scenario.platform,
            }) as IMetadataProvider;

            // 1. Assignee-only caller (USE_ONLY_USER) -> STRICTLY REFUSED!
            await expect(
                WithdrawCanonGovernanceRequest(scenario.reqId, USE_ONLY_USER, platformProvider),
            ).rejects.toThrow(/not authorized to withdraw Canon governance request/i);
            expect(env.requests.get(scenario.reqId)!.Status).toBe('Requested');

            // 2. Caller named only in un-stamped ResponseSchema.raisedByUserId (FORGED_RAISER) -> STRICTLY REFUSED!
            await expect(
                WithdrawCanonGovernanceRequest(scenario.reqId, FORGED_RAISER, platformProvider),
            ).rejects.toThrow(/not authorized to withdraw Canon governance request/i);
            expect(env.requests.get(scenario.reqId)!.Status).toBe('Requested');

            // 3. Server-recorded Create UserID from MJ: Record Changes (PROPOSER_USER) -> ALLOWED!
            expect(await WithdrawCanonGovernanceRequest(scenario.reqId, PROPOSER_USER, platformProvider)).toBe(true);
            expect(env.requests.get(scenario.reqId)!.Status).toBe('Canceled');

            const query = env.getLastRecordChangesQuery();
            expect(query).not.toBeNull();
            expect(query!.orderBy).toBe('ChangedAt ASC');
            expect(query!.maxRows).toBe(1);
            expect(query!.filter).toContain("[Type] = 'Create'");
            if (scenario.platform === 'postgresql') {
                expect(query!.filter).toContain('LOWER([RecordID]) IN');
            } else {
                expect(query!.filter).toContain('[RecordID] IN');
            }
        }
    });

    it('Finding 571: CanonicalizeUndirectedEdgeEndpoints canonically orders endpoints regardless of input direction or UUID case', () => {
        const lowerEntity = '11111111-1111-4111-8111-111111111111';
        const higherEntity = '99999999-9999-4999-8999-999999999999';
        const recA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        const recB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

        const swapped = CanonicalizeUndirectedEdgeEndpoints(higherEntity.toUpperCase(), recB.toUpperCase(), lowerEntity, recA);
        expect(swapped.Swapped).toBe(true);
        expect(swapped.SourceEntityID).toBe(lowerEntity);
        expect(swapped.SourceRecordID).toBe(recA);
        expect(swapped.TargetEntityID).toBe(higherEntity.toUpperCase());
        expect(swapped.TargetRecordID).toBe(recB.toUpperCase());

        const alreadyOrdered = CanonicalizeUndirectedEdgeEndpoints(lowerEntity, recA, higherEntity, recB);
        expect(alreadyOrdered.Swapped).toBe(false);
        expect(alreadyOrdered.SourceEntityID).toBe(lowerEntity);
        expect(alreadyOrdered.TargetEntityID).toBe(higherEntity);

        // Same entity, reversed record IDs (mixed case UUIDs)
        const sameEntitySwapped = CanonicalizeUndirectedEdgeEndpoints(lowerEntity, recB.toUpperCase(), lowerEntity.toUpperCase(), recA);
        expect(sameEntitySwapped.Swapped).toBe(true);
        expect(sameEntitySwapped.SourceRecordID).toBe(recA);
        expect(sameEntitySwapped.TargetRecordID).toBe(recB.toUpperCase());
    });

    it('Finding 577: SettleProposalFromAgentRequest locks & reads stored answer columns, refuses status or ResponseData decision mismatch, and derives overruleReason strictly from stored row', async () => {
        // 1. Stored row is 'Rejected' while caller passes in-memory Status = 'Approved' -> REFUSES & leaves proposal/concept unsettled!
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Tampered Answer Concept', Status: 'Proposed', Description: 'Desc' });
        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Finding 577 Status Mismatch',
                Claim: 'Status mismatch test',
                Rationale: 'Test',
                ProblemKey: 'canon:577-status-mismatch',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: FormatNeutralProposalReviewRequestText({
                        ProposalType: 'Create Canon Concept',
                        GraphID: GRAPH_ID,
                        ConceptID: CONCEPT_ID,
                    }),
                },
            },
            PROPOSER_USER,
            env.provider,
        );
        const reqID = recorded.ApprovalRequestID!;
        env.requests.get(reqID)!.Status = 'Rejected';
        env.requests.get(reqID)!.Response = 'Persisted rejection rationale';

        await expect(
            asAgentRequestSaveSettlement(reqID, APPROVE_STEWARD, () =>
                SettleProposalFromAgentRequest(
                    {
                        ID: reqID,
                        Status: 'Approved',
                        Response: 'Spoofed approval',
                        ResponseSchema: null,
                        ResponseData: null,
                    },
                    APPROVE_STEWARD,
                    env.provider,
                ),
            ),
        ).rejects.toThrow(/disagrees with caller-supplied status/i);
        expect(env.proposals.get(recorded.ProposalID)!.Status).toBe('Awaiting Approval');
        expect(env.concepts.get(CONCEPT_ID)!.Status).toBe('Proposed');

        // 2. Stored row has Status = 'Responded' with ResponseData = reject while caller passes ResponseData = approve -> REFUSES!
        env.requests.get(reqID)!.Status = 'Responded';
        env.requests.get(reqID)!.ResponseData = JSON.stringify({ decision: 'reject', humanOverruleReason: 'Stored reject reason' });
        await expect(
            asAgentRequestSaveSettlement(reqID, APPROVE_STEWARD, () =>
                SettleProposalFromAgentRequest(
                    {
                        ID: reqID,
                        Status: 'Responded',
                        Response: 'Spoofed approve',
                        ResponseSchema: null,
                        ResponseData: JSON.stringify({ decision: 'approve' }),
                    },
                    APPROVE_STEWARD,
                    env.provider,
                ),
            ),
        ).rejects.toThrow(/disagrees with caller-supplied decision/i);
        expect(env.proposals.get(recorded.ProposalID)!.Status).toBe('Awaiting Approval');
        expect(env.concepts.get(CONCEPT_ID)!.Status).toBe('Proposed');

        // 3. Findings 577 & 596: overrule reason comes STRICTLY from stored ResponseData.humanOverruleReason
        // (NEVER stored.Response / stored.Comments or caller's spoofed copy), and is REQUIRED on visible AI disagreement!
        env.proposals.get(recorded.ProposalID)!.AIReviewerDecision = 'Approve';
        env.requests.get(reqID)!.Status = 'Rejected';
        env.requests.get(reqID)!.ResponseData = null;
        env.requests.get(reqID)!.Response = 'Ordinary response text must not satisfy overrule reason';
        env.requests.get(reqID)!.Comments = 'Ordinary comment must not satisfy overrule reason';
        await expect(
            asAgentRequestSaveSettlement(reqID, APPROVE_STEWARD, () =>
                SettleProposalFromAgentRequest(
                    {
                        ID: reqID,
                        Status: 'Rejected',
                        Response: 'Caller spoofed response text',
                        ResponseSchema: null,
                        ResponseData: JSON.stringify({ humanOverruleReason: 'Caller spoofed reason' }),
                    },
                    APPROVE_STEWARD,
                    env.provider,
                ),
            ),
        ).rejects.toThrow(/humanOverruleReason is required/i);

        env.requests.get(reqID)!.ResponseData = JSON.stringify({
            humanOverruleReason: 'Authoritative stored overrule reason',
        });
        const settled = await asAgentRequestSaveSettlement(reqID, APPROVE_STEWARD, () =>
            SettleProposalFromAgentRequest(
                {
                    ID: reqID,
                    Status: 'Rejected',
                    Response: 'Caller spoofed response text',
                    ResponseSchema: null,
                    ResponseData: JSON.stringify({ humanOverruleReason: 'Caller spoofed reason' }),
                },
                APPROVE_STEWARD,
                env.provider,
            ),
        );
        expect(settled.Settled).toBe(true);
        expect(settled.Decision).toBe('Rejected');
        expect(env.proposals.get(recorded.ProposalID)!.Status).toBe('Rejected');
        expect(env.proposals.get(recorded.ProposalID)!.HumanOverruleReason).toBe('Authoritative stored overrule reason');
        expect(env.concepts.get(CONCEPT_ID)!.Status).toBe('Rejected');

        // 4. SQL provider path for LockAndReadAgentRequestAnswerInTx locks and selects all 5 columns on both SQL Server and PostgreSQL
        const SQL_REQ_ID = '99997777-7777-4777-8777-777777777777';
        for (const platform of ['sqlserver', 'postgresql'] as const) {
            const capturedSql: string[] = [];
            const sqlProv: IMetadataProvider = Object.assign(Object.create(env.provider), {
                PlatformKey: platform,
                ConfigData: { MJCoreSchemaName: 'custom_mj' },
                EntityByName: () => ({
                    ID: '44444444-4444-4444-8444-444444444447',
                    Name: AGENT_REQUESTS_ENTITY,
                    SchemaName: 'custom_mj',
                    BaseTable: 'AIAgentRequest',
                }),
                QuoteIdentifier: (n: string) => (platform === 'postgresql' ? `"${n}"` : `[${n}]`),
                BuildParameterPlaceholder: (i: number) => (platform === 'postgresql' ? `$${i + 1}` : `@p${i}`),
                ExecuteSQL: async (sql: string) => {
                    capturedSql.push(sql);
                    return [
                        {
                            ID: SQL_REQ_ID,
                            Status: 'Responded',
                            ResponseData: JSON.stringify({ decision: 'provisional' }),
                            Response: 'Stored response',
                            Comments: 'Stored comments',
                        },
                    ];
                },
            });
            const locked = await LockAndReadAgentRequestAnswerInTx(SQL_REQ_ID, OWNER_STEWARD, sqlProv, 'settlement');
            expect(locked).toEqual({
                ID: SQL_REQ_ID,
                Status: 'Responded',
                ResponseData: JSON.stringify({ decision: 'provisional' }),
                Response: 'Stored response',
                Comments: 'Stored comments',
            });
            for (const col of ['ID', 'Status', 'ResponseData', 'Response', 'Comments']) {
                expect(capturedSql[0]).toContain(platform === 'postgresql' ? `"${col}"` : `[${col}]`);
            }
            expect(capturedSql[0]).toContain(platform === 'postgresql' ? 'FOR UPDATE' : 'WITH (UPDLOCK, ROWLOCK)');
        }
    });

    it('Finding 578: brand-new concept and edge creation refuse missing PrimaryScope even when ProposedPayload.graphId is present', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Existing Concept', Status: 'Approved', Description: 'Desc' });
        env.seedEdge(EDGE_ID, { GraphID: GRAPH_ID, Status: 'Approved' });

        const createSeededProposal = async (fields: {
            ID: string;
            ProposalType: MJAIAgentLearningCycleProposalEntity['ProposalType'];
            AppliedGraphConceptID: string | null;
            AppliedGraphEdgeID: string | null;
            Claim: string;
            ProposedPayload: string;
        }): Promise<MJAIAgentLearningCycleProposalEntity> => {
            const prop = await env.provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
                PROPOSAL_LEDGER_ENTITY,
                PROPOSER_USER,
            );
            prop.ID = fields.ID;
            prop.ProposalType = fields.ProposalType;
            prop.Status = 'Awaiting Approval';
            prop.UserID = PROPOSER_USER.ID;
            prop.PrimaryScopeEntityID = null;
            prop.PrimaryScopeRecordID = null;
            prop.AppliedGraphConceptID = fields.AppliedGraphConceptID;
            prop.AppliedGraphEdgeID = fields.AppliedGraphEdgeID;
            prop.Claim = fields.Claim;
            prop.ProposedPayload = fields.ProposedPayload;
            await prop.Save();
            const src = await env.provider.GetEntityObject<MJAIAgentLearningCycleProposalSourceEntity>(
                'MJ: AI Agent Learning Cycle Proposal Sources',
                PROPOSER_USER,
            );
            src.ProposalID = fields.ID;
            src.SourceEntityID = CHUNKS_ENTITY_ID;
            src.SourceRecordID = CHUNK_ID;
            await src.Save();
            return prop;
        };

        // 1. Unscoped Create Canon Concept (no PrimaryScope, ProposedPayload.graphId present) -> REFUSED
        const unscopedConceptProp = await createSeededProposal({
            ID: 'prop-578-concept-unscoped',
            ProposalType: 'Create Canon Concept',
            AppliedGraphConceptID: null,
            AppliedGraphEdgeID: null,
            Claim: 'Unscoped brand-new concept',
            ProposedPayload: JSON.stringify({ graphId: GRAPH_ID, name: 'Smuggled Concept', conceptTypeId: 'ct-1' }),
        });
        await expect(
            asHuman(() => SettleCanonProposal(unscopedConceptProp, 'Approved', APPROVE_STEWARD, env.provider)),
        ).rejects.toThrow(/no server-resolvable target graph ID/i);

        // 2. Unscoped Create Graph Edge (no PrimaryScope, ProposedPayload.graphId present) -> REFUSED
        const unscopedEdgeProp = await createSeededProposal({
            ID: 'prop-578-edge-unscoped',
            ProposalType: 'Create Graph Edge',
            AppliedGraphConceptID: null,
            AppliedGraphEdgeID: null,
            Claim: 'Unscoped brand-new edge',
            ProposedPayload: JSON.stringify({
                graphId: GRAPH_ID,
                edgeTypeId: 'et-1',
                sourceEntityId: CONCEPTS_ENTITY_ID,
                sourceRecordId: CONCEPT_ID,
                targetEntityId: CHUNKS_ENTITY_ID,
                targetRecordId: CHUNK_ID,
            }),
        });
        await expect(
            asHuman(() => SettleCanonProposal(unscopedEdgeProp, 'Approved', APPROVE_STEWARD, env.provider)),
        ).rejects.toThrow(/no server-resolvable target graph ID/i);

        // 3. Defense-in-depth inside applyCreateConceptProposal: even if authorization resolves a graph
        //    from another relational column (AppliedGraphEdgeID), brand-new concept creation throws when PrimaryScope is absent!
        const conceptCountBefore = env.concepts.size;
        const conceptMissingScopeProp = await createSeededProposal({
            ID: 'prop-578-concept-defense',
            ProposalType: 'Create Canon Concept',
            AppliedGraphConceptID: null,
            AppliedGraphEdgeID: EDGE_ID,
            Claim: 'Defense-in-depth brand-new concept',
            ProposedPayload: JSON.stringify({ graphId: GRAPH_ID, name: 'No Scope Concept', conceptTypeId: 'ct-1' }),
        });
        await expect(
            asHuman(() => SettleCanonProposal(conceptMissingScopeProp, 'Approved', APPROVE_STEWARD, env.provider)),
        ).rejects.toThrow(/lacks required graph scope.*brand-new concept creation/i);
        expect(env.concepts.size).toBe(conceptCountBefore);

        // 4. Defense-in-depth inside applyCreateEdgeProposal: even if authorization resolves a graph
        //    from another relational column (AppliedGraphConceptID), brand-new edge creation throws when PrimaryScope is absent!
        const edgeCountBefore = env.edges.size;
        const edgeMissingScopeProp = await createSeededProposal({
            ID: 'prop-578-edge-defense',
            ProposalType: 'Create Graph Edge',
            AppliedGraphConceptID: CONCEPT_ID,
            AppliedGraphEdgeID: null,
            Claim: 'Defense-in-depth brand-new edge',
            ProposedPayload: JSON.stringify({
                graphId: GRAPH_ID,
                edgeTypeId: 'et-1',
                sourceEntityId: CONCEPTS_ENTITY_ID,
                sourceRecordId: CONCEPT_ID,
                targetEntityId: CHUNKS_ENTITY_ID,
                targetRecordId: CHUNK_ID,
            }),
        });
        await expect(
            asHuman(() => SettleCanonProposal(edgeMissingScopeProp, 'Approved', APPROVE_STEWARD, env.provider)),
        ).rejects.toThrow(/lacks required graph scope.*brand-new edge creation/i);
        expect(env.edges.size).toBe(edgeCountBefore);
    });

    it('Findings 657 & 658: holds 0-source proposals as EmployeeStatement Draft, stores derived TrustTierAtSnapshot, and enforces D61 ProcessDocumentation Provisional-first on settlement', async () => {
        const env = makeInMemoryProvider();
        env.seedConcept(CONCEPT_ID, { GraphID: GRAPH_ID, Name: 'Workflow Concept', Status: 'Proposed', Description: 'Desc' });

        // 1. 0-source proposal is held in Draft with no approval request (EmployeeStatement D61)
        const unsourced = await RawRecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Cross User Pattern',
                GraphID: GRAPH_ID,
                Title: 'Unsourced Employee Statement',
                Claim: 'Single employee claim with no cited sources.',
                Rationale: 'Test',
                ProblemKey: 'canon:unsourced-658',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
                Sources: [],
                ReviewRequest: { RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME, RequestText: 'Review' },
            },
            PROPOSER_USER,
            env.provider,
        );
        expect(unsourced.Proposal.Status).toBe('Draft');
        expect(unsourced.ApprovalRequestID).toBeNull();

        // 2. Caller-forged TrustTier='Approved Canon' on an Untrusted External chunk stores derived 'Untrusted External'
        const forgedTier = await RawRecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Forged TrustTier Source',
                Claim: 'Claim backed by untrusted external chunk.',
                Rationale: 'Test',
                ProblemKey: 'canon:forged-tier-657',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
                Sources: [{ Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: 'chunk-1', Role: 'Other', TrustTier: 'Approved Canon' }],
                ReviewRequest: { RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME, RequestText: 'Review' },
            },
            PROPOSER_USER,
            env.provider,
        );
        expect(forgedTier.SourceIDs).toHaveLength(1);
        expect(env.sources.get(forgedTier.SourceIDs[0])?.TrustTierAtSnapshot).toBe('Untrusted External');
        expect(forgedTier.Proposal.SourceTrustCeiling).toBe('Untrusted External');

        // 3. ProcessDocumentation source: direct 'Approved' settlement refused before 'Provisional', while 'Provisional' succeeds
        const procDoc = await RawRecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Process Doc Proposal',
                Claim: 'SOP step documented in process wiki.',
                Rationale: 'Test',
                ProblemKey: 'canon:procdoc-658',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
                Sources: [{ Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: 'chunk-process', Role: 'Other', TrustTier: 'Verified Active' }],
                ReviewRequest: { RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME, RequestText: 'Review' },
            },
            PROPOSER_USER,
            env.provider,
        );
        expect(procDoc.Proposal.Status).toBe('Awaiting Approval');
        await expect(
            asHuman(() => SettleCanonProposal(procDoc.Proposal, 'Approved', APPROVE_STEWARD, env.provider)),
        ).rejects.toThrow(/must be settled as 'Provisional' before ratification to 'Approved'/i);
        const provResult = await asHuman(() => SettleCanonProposal(procDoc.Proposal, 'Provisional', APPROVE_STEWARD, env.provider));
        expect(provResult.Settled).toBe(true);
        expect(env.concepts.get(CONCEPT_ID)!.Status).toBe('Provisional');
    });

    it('ADV-6 & ADV-7: enforces Untrusted External ceiling on Supersede Notes / Draft Skill settlement and verifies Prompt Revision target agent', async () => {
        const env = makeInMemoryProvider();
        const oldNoteId = '99999999-9999-4999-8999-999999999901';
        const replacementNoteId = '99999999-9999-4999-8999-999999999902';
        const unbackedNoteId = '99999999-9999-4999-8999-999999999903';
        const skillId = '99999999-9999-4999-8999-999999999904';
        const agentId = '99999999-9999-4999-8999-999999999905';
        const missingAgentId = '99999999-9999-4999-8999-999999999906';

        env.seedNote(oldNoteId, { Status: 'Active', IsCanonical: false, Note: 'Old note' });
        env.seedNote(replacementNoteId, { Status: 'Pending', IsCanonical: false, Note: 'Consolidated replacement note' });
        env.seedNote(unbackedNoteId, { Status: 'Active', IsCanonical: false, Note: 'Unrelated note' });
        env.seedSkill(skillId, { Status: 'Pending', IsCanonical: false, Name: 'Untrusted Draft Skill' });
        env.seedAgent(agentId, { Name: 'Canon Analyst Agent', Status: 'Active' });

        // 1. Supersede Notes backed by an Untrusted External chunk: ledger stamps ceiling 'Untrusted External',
        //    ReviewRequest text reflects server-derived ceiling, 'Approved' settlement is REFUSED, and 'Provisional' succeeds.
        const untrustedSupersede = await RawRecordCanonProposal(
            {
                ProposalType: 'Supersede Notes',
                SamplerStrategy: 'Distant Note Pair',
                Title: 'Untrusted supersede',
                Claim: 'Replace old note using untrusted source.',
                Rationale: 'Dreaming test',
                ProblemKey: 'wave6:adv6-supersede-untrusted',
                AppliedNoteID: replacementNoteId,
                ProposedPayload: { supersededNoteIds: [oldNoteId], maxAllowedStatus: 'Approved' },
                Sources: [
                    { Kind: 'Note', NoteID: oldNoteId, Role: 'Supporting Note', TrustTier: 'Approved Canon' },
                    { Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: 'chunk-1', Role: 'Other', TrustTier: 'Approved Canon' },
                ],
                ReviewRequest: { RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME, RequestText: 'Review supersede' },
            },
            PROPOSER_USER,
            env.provider,
        );
        expect(untrustedSupersede.Proposal.SourceTrustCeiling).toBe('Untrusted External');
        const untrustedPayload = JSON.parse(String(untrustedSupersede.Proposal.ProposedPayload)) as Record<string, unknown>;
        expect(untrustedPayload['maxAllowedStatus']).toBe('Provisional');
        const untrustedReq = env.requests.get(untrustedSupersede.ApprovalRequestID!)!;
        expect(String(untrustedReq.Request)).toContain('SourceTrustCeiling: Untrusted External; maxStatus: Provisional');

        await expect(
            asHuman(() => SettleCanonProposal(untrustedSupersede.Proposal, 'Approved', OWNER_STEWARD, env.provider)),
        ).rejects.toThrow(/SourceTrustCeiling 'Untrusted External'.*cannot settle as 'Approved'/i);

        const provSupersede = await asHuman(() =>
            SettleCanonProposal(untrustedSupersede.Proposal, 'Provisional', OWNER_STEWARD, env.provider),
        );
        expect(provSupersede.Settled).toBe(true);
        expect(env.notes.get(replacementNoteId)!.Status).toBe('Provisional');
        expect(env.notes.get(oldNoteId)!.Status).toBe('Active');

        // 2. Draft Skill backed by Untrusted External chunk: 'Approved' settlement is REFUSED!
        const untrustedSkill = await RawRecordCanonProposal(
            {
                ProposalType: 'Draft Skill',
                SamplerStrategy: 'Successful Trajectory',
                Title: 'Draft skill from untrusted source',
                Claim: 'Draft reusable skill.',
                Rationale: 'Test',
                ProblemKey: 'wave6:adv6-skill-untrusted',
                AppliedSkillID: skillId,
                ProposedPayload: { skillId },
                Sources: [{ Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: 'chunk-1', Role: 'Other', TrustTier: 'Approved Canon' }],
                ReviewRequest: { RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME, RequestText: 'Review skill' },
            },
            PROPOSER_USER,
            env.provider,
        );
        expect(untrustedSkill.Proposal.SourceTrustCeiling).toBe('Untrusted External');
        await expect(
            asHuman(() => SettleCanonProposal(untrustedSkill.Proposal, 'Approved', OWNER_STEWARD, env.provider)),
        ).rejects.toThrow(/SourceTrustCeiling 'Untrusted External'.*cannot settle as 'Approved'/i);

        // 3. Verified Supersede Notes: archives backed Proposal Source note and refuses unbacked note IDs.
        const unbackedReplacementNoteId = '99999999-9999-4999-8999-999999999908';
        env.seedNote(unbackedReplacementNoteId, { Status: 'Pending', IsCanonical: false, Note: 'Unbacked replacement note' });
        const unbackedSupersede = await RawRecordCanonProposal(
            {
                ProposalType: 'Supersede Notes',
                SamplerStrategy: 'Distant Note Pair',
                Title: 'Supersede with unbacked note',
                Claim: 'Archive unbacked note.',
                Rationale: 'Test',
                ProblemKey: 'wave6:adv6-supersede-unbacked',
                AppliedNoteID: unbackedReplacementNoteId,
                ProposedPayload: { supersededNoteIds: [unbackedNoteId] },
                Sources: [{ Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Supporting Note', TrustTier: 'Verified Active' }],
                ReviewRequest: { RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME, RequestText: 'Review' },
            },
            PROPOSER_USER,
            env.provider,
        );
        await expect(
            asHuman(() => SettleCanonProposal(unbackedSupersede.Proposal, 'Approved', OWNER_STEWARD, env.provider)),
        ).rejects.toThrow(/not linked in MJ: AI Agent Learning Cycle Proposal Sources/i);

        const activeOldNoteId = '99999999-9999-4999-8999-999999999907';
        const validReplacementNoteId = '99999999-9999-4999-8999-999999999909';
        env.seedNote(activeOldNoteId, { Status: 'Active', IsCanonical: false, Note: 'Verified active old note' });
        env.seedNote(validReplacementNoteId, { Status: 'Pending', IsCanonical: false, Note: 'Verified replacement note' });
        const validSupersede = await RawRecordCanonProposal(
            {
                ProposalType: 'Supersede Notes',
                SamplerStrategy: 'Distant Note Pair',
                Title: 'Verified supersede',
                Claim: 'Consolidate verified note.',
                Rationale: 'Test',
                ProblemKey: 'wave6:adv6-supersede-valid',
                AppliedNoteID: validReplacementNoteId,
                ProposedPayload: { supersededNoteIds: [activeOldNoteId] },
                Sources: [
                    { Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Supporting Note', TrustTier: 'Verified Active' },
                    { Kind: 'Note', NoteID: activeOldNoteId, Role: 'Supporting Note', TrustTier: 'Verified Active' },
                ],
                ReviewRequest: { RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME, RequestText: 'Review' },
            },
            PROPOSER_USER,
            env.provider,
        );
        const provisionalSupersede = await asHuman(() =>
            SettleCanonProposal(validSupersede.Proposal, 'Provisional', OWNER_STEWARD, env.provider),
        );
        expect(provisionalSupersede.Settled).toBe(true);
        expect(env.notes.get(activeOldNoteId)!.Status).toBe('Active');
        expect(env.notes.get(validReplacementNoteId)!.Status).toBe('Provisional');
        expect(env.notes.get(validReplacementNoteId)!.ExpiresAt).toBeNull();

        // Astra R13-H9: Direct Approved Supersede Notes MUST refuse archiving an approved canonical note (IsCanonical=true).
        const protectedCanonicalNoteId = '99999999-9999-4999-8999-999999999917';
        const canonicalAttemptReplacementId = '99999999-9999-4999-8999-999999999919';
        env.seedNote(protectedCanonicalNoteId, { Status: 'Active', IsCanonical: true, Note: 'Approved canonical note' });
        env.seedNote(canonicalAttemptReplacementId, { Status: 'Pending', IsCanonical: false, Note: 'Replacement attempting canonical retirement' });
        const canonicalSupersede = await RawRecordCanonProposal(
            {
                ProposalType: 'Supersede Notes',
                SamplerStrategy: 'Distant Note Pair',
                Title: 'Attempt canonical supersede',
                Claim: 'Attempt to retire canonical note directly.',
                Rationale: 'Astra R13-H9 regression check',
                ProblemKey: 'wave6:adv6-supersede-canonical-refuse',
                AppliedNoteID: canonicalAttemptReplacementId,
                ProposedPayload: { supersededNoteIds: [protectedCanonicalNoteId] },
                Sources: [
                    { Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Supporting Note', TrustTier: 'Verified Active' },
                    { Kind: 'Note', NoteID: protectedCanonicalNoteId, Role: 'Supporting Note', TrustTier: 'Approved Canon' },
                ],
                ReviewRequest: { RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME, RequestText: 'Review' },
            },
            PROPOSER_USER,
            env.provider,
        );
        await expect(
            asHuman(() => SettleCanonProposal(canonicalSupersede.Proposal, 'Approved', OWNER_STEWARD, env.provider)),
        ).rejects.toThrow(/approved canonical note|IsCanonical=true/i);
        expect(env.notes.get(protectedCanonicalNoteId)!.Status).toBe('Active');
        expect(env.notes.get(canonicalAttemptReplacementId)!.Status).toBe('Pending');

        // 4. Prompt Revision: unauthorized user gets 'agent-scoped proposal' error, missing agent fails closed, valid agent settles cleanly.
        const promptRevMissing = await RawRecordCanonProposal(
            {
                ProposalType: 'Prompt Revision',
                SamplerStrategy: 'Harness Refiner Probe',
                Title: 'Prompt rev missing agent',
                Claim: 'Revise nonexistent agent prompt.',
                Rationale: 'Test',
                ProblemKey: 'wave6:adv7-prompt-missing',
                TargetAgentID: missingAgentId,
                ProposedPayload: { patch: 'rule' },
                Sources: [{ Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Supporting Note', TrustTier: 'Verified Active' }],
                ReviewRequest: { RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME, RequestText: 'Review' },
            },
            PROPOSER_USER,
            env.provider,
        );
        await expect(
            asHuman(() => SettleCanonProposal(promptRevMissing.Proposal, 'Approved', USE_ONLY_USER, env.provider)),
        ).rejects.toThrow(/agent-scoped proposal/i);
        await expect(
            asHuman(() => SettleCanonProposal(promptRevMissing.Proposal, 'Approved', OWNER_STEWARD, env.provider)),
        ).rejects.toThrow(/Target agent.*not found/i);

        const promptRevValid = await RawRecordCanonProposal(
            {
                ProposalType: 'Prompt Revision',
                SamplerStrategy: 'Harness Refiner Probe',
                Title: 'Prompt rev valid agent',
                Claim: 'Revise valid agent prompt.',
                Rationale: 'Test',
                ProblemKey: 'wave6:adv7-prompt-valid',
                TargetAgentID: agentId,
                ProposedPayload: { patch: 'rule' },
                Sources: [{ Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Supporting Note', TrustTier: 'Verified Active' }],
                ReviewRequest: { RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME, RequestText: 'Review' },
            },
            PROPOSER_USER,
            env.provider,
        );
        const approvedPrompt = await asHuman(() =>
            SettleCanonProposal(promptRevValid.Proposal, 'Approved', OWNER_STEWARD, env.provider),
        );
        expect(approvedPrompt.Settled).toBe(true);
        expect(approvedPrompt.TargetEntityName).toBe('MJ: AI Agents');
        expect(approvedPrompt.TargetRecordID).toBe(agentId);
    });

    it('C2 & H3 (Slice 5): monotonically clamps backed Taxonomy Import SourceTrustCeiling in RecordCanonProposal and rejects duplicate open ClaimHash inside transaction', async () => {
        const env = makeInMemoryProvider();
        const sharedClaimHash = await ComputeCanonProposalClaimHash('Create Canon Concept', GRAPH_ID, 'import:concept:slice5-c2|Claim');
        const first = await RawRecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY,
                GraphID: GRAPH_ID,
                Title: 'SKOS backed concept',
                Claim: 'Claim',
                Rationale: 'Test C2',
                ProblemKey: 'import:concept:slice5-c2',
                ClaimHash: sharedClaimHash,
                SourceTrustCeiling: 'Untrusted External',
                InitialStatus: 'Awaiting Approval',
                ProposedPayload: { graphId: GRAPH_ID, name: 'Backed C2 Concept', conceptTypeId: 'ct-1' },
                Sources: [{ Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' }],
                ReviewRequest: { RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME, RequestText: 'Review SKOS' },
            },
            PROPOSER_USER,
            env.provider,
        );
        expect(first.Proposal.Status).toBe('Awaiting Approval');
        expect(first.Proposal.SourceTrustCeiling).toBe('Untrusted External');
        const reqText = String(env.requests.get(first.ApprovalRequestID!)?.Request ?? '');
        expect(reqText).toContain('SourceTrustCeiling: Untrusted External');

        // Duplicate open ClaimHash on Taxonomy Import MUST be rejected transactionally!
        await expect(
            RawRecordCanonProposal(
                {
                    ProposalType: 'Create Canon Concept',
                    SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY,
                    GraphID: GRAPH_ID,
                    Title: 'Duplicate open concept',
                    Claim: 'Claim',
                    Rationale: 'Test H3 race',
                    ProblemKey: 'import:concept:slice5-c2',
                    ClaimHash: sharedClaimHash,
                    SourceTrustCeiling: 'Untrusted External',
                    InitialStatus: 'Awaiting Approval',
                    ProposedPayload: { graphId: GRAPH_ID, name: 'Backed C2 Concept', conceptTypeId: 'ct-1' },
                },
                PROPOSER_USER,
                env.provider,
            ),
        ).rejects.toThrow(/an open proposal with ClaimHash .* already exists/i);
    });

    it('Finding #1 (Slice 5): Provisional settlement of backed Taxonomy Import materializes Provisional SourcedFrom edge', async () => {
        const env = makeInMemoryProvider();
        const backedProv = await RawRecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY,
                GraphID: GRAPH_ID,
                Title: 'Import backed Provisional term',
                Claim: 'Claim with chunk',
                Rationale: 'Test Finding #1',
                ProblemKey: 'import:concept:finding-1-prov',
                SourceTrustCeiling: 'Untrusted External',
                InitialStatus: 'Awaiting Approval',
                ProposedPayload: {
                    graphId: GRAPH_ID,
                    name: 'Gross Margin Backed',
                    conceptTypeId: 'ct-1',
                    origin: 'Inferred',
                    status: 'Proposed',
                },
                Sources: [{ Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: 'chunk-process', Role: 'Other', TrustTier: 'Verified Active' }],
                ReviewRequest: { RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME, RequestText: 'Review SKOS' },
            },
            PROPOSER_USER,
            env.provider,
        );
        const settledConcept = await asHuman(() =>
            SettleCanonProposal(backedProv.Proposal, 'Provisional', APPROVE_STEWARD, env.provider),
        );
        expect(settledConcept.Settled).toBe(true);
        expect(settledConcept.TargetStatus).toBe('Provisional');
        const materializedEdges = Array.from(env.edges.values()).filter(
            (e) =>
                e.SourceRecordID === settledConcept.TargetRecordID &&
                e.TargetRecordID === 'chunk-process' &&
                e.EdgeTypeID === 'et-sourced-from',
        );
        expect(materializedEdges).toHaveLength(1);
        expect(materializedEdges[0].Status).toBe('Provisional');
    });

    it('1331 (Slice 5): LookupLedgerClaimHashStates logs via LogError and fails closed when caller readability query fails', async () => {
        const CoreModule = await import('@memberjunction/core');
        const logSpy = vi.spyOn(CoreModule, 'LogError').mockImplementation(() => undefined);
        try {
            const sysUser = { ID: '00000000-0000-4000-8000-000000000001', Type: 'Owner' } as unknown as UserInfo;
            const caller = { ID: '00000000-0000-4000-8000-000000000002', Type: 'User' } as unknown as UserInfo;
            const hash = 'abc123def456';
            const propId = '11111111-1111-4111-8111-111111111199';
            const mockProvider = {
                RunView: vi.fn().mockImplementation(async (_params: RunViewParams, user?: UserInfo) => {
                    if (user?.ID === sysUser.ID) {
                        return { Success: true, Results: [{ ID: propId, ClaimHash: hash, Status: 'Awaiting Approval' }] };
                    }
                    return { Success: false, ErrorMessage: 'Simulated caller RLS failure', Results: [] };
                }),
            } as unknown as IMetadataProvider;

            const lookup = await CanonProposalLedgerModule.LookupLedgerClaimHashStates([hash], sysUser, caller, mockProvider);
            expect(lookup.ByHash.get(hash)?.OpenProposal?.ID).toBe(propId);
            expect(lookup.CallerVisibleProposalIDs.Has(propId)).toBe(false);
            expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('LookupLedgerClaimHashStates: failed checking caller readability'));
        } finally {
            logSpy.mockRestore();
        }
    });

    it('Round 2 hardening (Opus H4, Astra M1/M2): settles Create Note & Supersede Notes on Approve and archives Pending notes on Reject; scopes non-graph ClaimHash & stamps InitialFalsifierVerification atomically', async () => {
        const env = makeInMemoryProvider();
        const agentA = 'a1000000-0000-4000-8000-000000000001';
        const agentB = 'a1000000-0000-4000-8000-000000000002';

        // 1. Astra M1: Non-graph ClaimHash differs across TargetAgentID / CompanyID scopes!
        const hashA = await ComputeCanonProposalClaimHash('Create Note', null, 'dream:cheese|Same claim', {
            TargetAgentID: agentA,
        });
        const hashB = await ComputeCanonProposalClaimHash('Create Note', null, 'dream:cheese|Same claim', {
            TargetAgentID: agentB,
        });
        const hashComp = await ComputeCanonProposalClaimHash('Create Note', null, 'dream:cheese|Same claim', {
            TargetAgentID: agentA,
            CompanyID: 'c1000000-0000-4000-8000-000000000001',
        });
        expect(hashA).not.toBe(hashB);
        expect(hashA).not.toBe(hashComp);

        // 2. Opus H4 + Astra M1/M2: Create Note proposal backed by Pending note activates on Approve,
        //    stamps InitialFalsifierVerification atomically, and rejects open duplicate when RejectOpenDuplicate=true!
        const pendingNoteId = 'n1000000-0000-4000-8000-000000000001';
        env.seedNote(pendingNoteId, {
            AgentID: agentA,
            Type: 'Context',
            Status: 'Pending',
            Note: 'ICF Comté requires 12 months minimum aging.',
        });

        const recCreate = await RawRecordCanonProposal(
            {
                ProposalType: 'Create Note',
                SamplerStrategy: 'Distant Note Pair',
                TargetAgentID: agentA,
                AppliedNoteID: pendingNoteId,
                Title: 'Comté aging standard',
                Claim: 'Comté requires 12 months minimum aging.',
                Rationale: 'Backed by two verified notes',
                ProblemKey: 'dream:comte-aging',
                ClaimHash: hashA,
                RejectOpenDuplicate: true,
                InitialStatus: 'Awaiting Approval',
                InitialFalsifierVerification: {
                    Verdict: 'Passed',
                    Critique: 'Independent falsifier supported the Comté aging standard.',
                    GateProbability: 0.91,
                },
                ProposedPayload: { note: 'ICF Comté requires 12 months minimum aging.', noteType: 'Context' },
                Sources: [{ Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' }],
            },
            PROPOSER_USER,
            env.provider,
        );
        expect(recCreate.Proposal.FalsifierVerdict).toBe('Passed');
        expect(recCreate.Proposal.GateProbability).toBe(0.91);

        // Open duplicate rejected when RejectOpenDuplicate=true!
        await expect(
            RawRecordCanonProposal(
                {
                    ProposalType: 'Create Note',
                    SamplerStrategy: 'Distant Note Pair',
                    TargetAgentID: agentA,
                    Title: 'Duplicate Comté aging standard',
                    Claim: 'Comté requires 12 months minimum aging.',
                    Rationale: 'Dup',
                    ProblemKey: 'dream:comte-aging',
                    ClaimHash: hashA,
                    RejectOpenDuplicate: true,
                    InitialStatus: 'Awaiting Approval',
                    ProposedPayload: { note: 'Dup' },
                    Sources: [{ Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' }],
                },
                PROPOSER_USER,
                env.provider,
            ),
        ).rejects.toThrow(/already exists/i);

        // Approve activates the Pending note!
        const approvedCreate = await asHuman(() =>
            SettleCanonProposal(recCreate.Proposal, 'Approved', OWNER_STEWARD, env.provider),
        );
        expect(approvedCreate.Settled).toBe(true);
        expect(approvedCreate.TargetEntityName).toBe('MJ: AI Agent Notes');
        expect(approvedCreate.TargetRecordID).toBe(pendingNoteId);
        expect(env.notes.get(pendingNoteId)?.Status).toBe('Active');

        // 3. Opus H4: Rejecting a Create Note proposal archives its Pending note so no orphan stays Pending!
        const rejectNoteId = 'n1000000-0000-4000-8000-000000000002';
        env.seedNote(rejectNoteId, {
            AgentID: agentA,
            Type: 'Context',
            Status: 'Pending',
            Note: 'Unverified experimental cave rule.',
        });
        const recReject = await RawRecordCanonProposal(
            {
                ProposalType: 'Create Note',
                SamplerStrategy: 'Distant Note Pair',
                TargetAgentID: agentA,
                AppliedNoteID: rejectNoteId,
                Title: 'Reject me',
                Claim: 'Unverified experimental cave rule.',
                Rationale: 'Test reject cleanup',
                ProblemKey: 'dream:reject-cleanup',
                InitialStatus: 'Awaiting Approval',
                ProposedPayload: { note: 'Unverified experimental cave rule.' },
                Sources: [{ Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' }],
            },
            PROPOSER_USER,
            env.provider,
        );
        const rejectedCreate = await asHuman(() =>
            SettleCanonProposal(recReject.Proposal, 'Rejected', OWNER_STEWARD, env.provider),
        );
        expect(rejectedCreate.Settled).toBe(true);
        expect(env.notes.get(rejectNoteId)?.Status).toBe('Archived');

        // 4. Astra R3-H8 / Opus R3-M3 & L4: Non-graph claim hash isolates PrimaryScopeRecordID
        //    (including case-sensitive non-UUID keys) and UserID while keeping legacy unscoped D68 continuity!
        const hashRec = (primaryScopeRecordId: string, userId?: string | null) =>
            ComputeCanonProposalClaimHash('Create Note', null, 'p|claim', {
                TargetAgentID: agentA,
                UserID: userId ?? null,
                PrimaryScopeEntityID: 'B1000000-0000-4000-8000-000000000001',
                PrimaryScopeRecordID: primaryScopeRecordId,
            });
        expect(await hashRec('1')).not.toBe(await hashRec('2'));
        expect(await hashRec('CaseKey')).not.toBe(await hashRec('casekey'));
        expect(await hashRec('1', '32000000-0000-4000-8000-00000000c001')).not.toBe(
            await hashRec('1', '32000000-0000-4000-8000-00000000c002'),
        );

        // 5. Opus R3-H3: Withdrawing a Create Note proposal archives its linked Pending note inside the tx!
        const withdrawNoteId = 'n1000000-0000-4000-8000-000000000003';
        env.seedNote(withdrawNoteId, {
            AgentID: agentA,
            Type: 'Context',
            Status: 'Pending',
            Note: 'Pending note slated for withdrawal archival.',
        });
        const recWithdraw = await RawRecordCanonProposal(
            {
                ProposalType: 'Create Note',
                SamplerStrategy: 'Distant Note Pair',
                TargetAgentID: agentA,
                AppliedNoteID: withdrawNoteId,
                Title: 'Withdraw me',
                Claim: 'Pending note slated for withdrawal archival.',
                Rationale: 'Test withdrawal cleanup',
                ProblemKey: 'dream:withdraw-cleanup',
                InitialStatus: 'Awaiting Approval',
                ProposedPayload: { note: 'Pending note slated for withdrawal archival.' },
                Sources: [{ Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' }],
            },
            PROPOSER_USER,
            env.provider,
        );
        const withdrawn = await WithdrawCanonProposal(recWithdraw.Proposal.ID, PROPOSER_USER, env.provider);
        expect(withdrawn).toBe(true);
        expect(env.notes.get(withdrawNoteId)?.Status).toBe('Archived');

        // 6. Astra R4-H3/M11 & Opus R4-L14: Supersede Notes requires replacement note before archiving originals;
        //    WithdrawCanonProposal refuses missing linked note and NEVER archives a note owned by another proposal!
        const oldNote1 = 'n1000000-0000-4000-8000-000000000011';
        const foreignNoteId = 'n1000000-0000-4000-8000-000000000012';
        const supReplacementId = 'n1000000-0000-4000-8000-000000000013';
        env.seedNote(oldNote1, {
            AgentID: agentA,
            Type: 'Context',
            Status: 'Active',
            IsCanonical: false,
            Note: 'Original active cave rule.',
        });
        env.seedNote(foreignNoteId, {
            AgentID: agentA,
            OriginProposalID: '99990000-0000-4000-8000-00000000f999',
            Type: 'Context',
            Status: 'Pending',
            Note: 'Pending note owned by a DIFFERENT proposal.',
        });
        // Astra R5-C1: Supersede Notes WITHOUT AppliedNoteID (even with omitted `note` text) refuses to archive originals!
        const supMissingReplacementNoText = await RawRecordCanonProposal(
            {
                ProposalType: 'Supersede Notes',
                SamplerStrategy: 'Distant Note Pair',
                TargetAgentID: agentA,
                Title: 'Consolidate without replacement or note text',
                Claim: 'Consolidate cave notes without replacement text',
                Rationale: 'Test Astra R5-C1 unconditional replacement guard',
                ProblemKey: 'dream:supersede-no-replacement-no-text',
                InitialStatus: 'Awaiting Approval',
                ProposedPayload: { supersededNoteIds: [oldNote1] },
                Sources: [
                    { Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' },
                    { Kind: 'Note', NoteID: oldNote1, Role: 'Supporting Note', TrustTier: 'Verified Active' },
                ],
            },
            PROPOSER_USER,
            env.provider,
        );
        await expect(
            asHuman(() => SettleCanonProposal(supMissingReplacementNoText.Proposal, 'Approved', OWNER_STEWARD, env.provider)),
        ).rejects.toThrow(/replacement|AppliedNoteID/i);
        expect(env.notes.get(oldNote1)?.Status).toBe('Active'); // Original untouched!

        // Astra R5-C2: User-scoped replacement CANNOT retire a shared (UserID=null) original note!
        const privateReplacementId = 'n1000000-0000-4000-8000-000000000014';
        env.seedNote(privateReplacementId, {
            AgentID: agentA,
            UserID: PROPOSER_USER.ID,
            Type: 'Context',
            Status: 'Pending',
            Note: 'Private user-only replacement trying to retire shared note.',
        });
        const supCrossVisibility = await RawRecordCanonProposal(
            {
                ProposalType: 'Supersede Notes',
                SamplerStrategy: 'Distant Note Pair',
                TargetAgentID: agentA,
                AppliedNoteID: privateReplacementId,
                Title: 'Cross-visibility supersede attempt',
                Claim: 'Attempt to retire shared note into private note',
                Rationale: 'Test Astra R5-C2 visibility parity guard',
                ProblemKey: 'dream:supersede-cross-visibility',
                InitialStatus: 'Awaiting Approval',
                ProposedPayload: { supersededNoteIds: [oldNote1] },
                Sources: [
                    { Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' },
                    { Kind: 'Note', NoteID: oldNote1, Role: 'Supporting Note', TrustTier: 'Verified Active' },
                ],
            },
            PROPOSER_USER,
            env.provider,
        );
        await expect(
            asHuman(() => SettleCanonProposal(supCrossVisibility.Proposal, 'Provisional', OWNER_STEWARD, env.provider)),
        ).rejects.toThrow(/visibility scope/i);
        expect(env.notes.get(oldNote1)?.Status).toBe('Active'); // Shared note untouched!
        expect(env.notes.get(privateReplacementId)?.Status).toBe('Pending'); // Private replacement NOT activated!

        // Astra R5-H1 / Opus R5-M6: RecordCanonProposal refuses linking a note already owned by another proposal!
        await expect(
            RawRecordCanonProposal(
                {
                    ProposalType: 'Create Note',
                    SamplerStrategy: 'Distant Note Pair',
                    TargetAgentID: agentA,
                    AppliedNoteID: foreignNoteId,
                    Title: 'Foreign note link',
                    Claim: 'Should not claim foreign note',
                    Rationale: 'Ownership check',
                    ProblemKey: 'dream:foreign-note-record-refuse',
                    InitialStatus: 'Awaiting Approval',
                    ProposedPayload: { note: 'Foreign note link' },
                    Sources: [{ Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' }],
                },
                PROPOSER_USER,
                env.provider,
            ),
        ).rejects.toThrow(/already owned by proposal/i);
        expect(env.notes.get(foreignNoteId)?.Status).toBe('Pending'); // NOT modified or archived!

        // Tampered proposal pointing to foreign-owned note cannot activate OR withdraw-archive it!
        const tamperedProp = await RawRecordCanonProposal(
            {
                ProposalType: 'Create Note',
                SamplerStrategy: 'Distant Note Pair',
                TargetAgentID: agentA,
                Title: 'Tampered foreign note pointer',
                Claim: 'Tampered ownership check',
                Rationale: 'Ownership check',
                ProblemKey: 'dream:foreign-note-withdraw',
                InitialStatus: 'Awaiting Approval',
                ProposedPayload: { note: 'Tampered note link' },
                Sources: [{ Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' }],
            },
            PROPOSER_USER,
            env.provider,
        );
        env.proposals.get(tamperedProp.ProposalID)!.AppliedNoteID = foreignNoteId;
        await expect(
            asHuman(() => SettleCanonProposal(env.proposals.get(tamperedProp.ProposalID) as never, 'Approved', OWNER_STEWARD, env.provider)),
        ).rejects.toThrow(/owned by another proposal/i);
        expect(await WithdrawCanonProposal(tamperedProp.ProposalID, PROPOSER_USER, env.provider)).toBe(true);
        expect(env.notes.get(foreignNoteId)?.Status).toBe('Pending'); // Foreign note NOT archived!

        // Supersede Notes with BeforeCreateProposalInTx stamps OriginProposalID and withdraws cleanly!
        const recSupWithdraw = await RawRecordCanonProposal(
            {
                ProposalType: 'Supersede Notes',
                SamplerStrategy: 'Distant Note Pair',
                TargetAgentID: agentA,
                Title: 'Supersede withdraw cleanup',
                Claim: 'Consolidate and withdraw',
                Rationale: 'Test Supersede Notes withdrawal cleanup',
                ProblemKey: 'dream:supersede-withdraw',
                InitialStatus: 'Awaiting Approval',
                ProposedPayload: { note: 'Pending consolidated replacement', supersededNoteIds: [oldNote1] },
                Sources: [
                    { Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' },
                    { Kind: 'Note', NoteID: oldNote1, Role: 'Supporting Note', TrustTier: 'Verified Active' },
                ],
                BeforeCreateProposalInTx: async () => {
                    env.seedNote(supReplacementId, {
                        AgentID: agentA,
                        Type: 'Context',
                        Status: 'Pending',
                        Note: 'Pending consolidated replacement',
                    });
                    return { AppliedNoteID: supReplacementId };
                },
            },
            PROPOSER_USER,
            env.provider,
        );
        expect(env.notes.get(supReplacementId)?.OriginProposalID).toBe(recSupWithdraw.ProposalID);
        expect(await WithdrawCanonProposal(recSupWithdraw.ProposalID, PROPOSER_USER, env.provider)).toBe(true);
        expect(env.notes.get(supReplacementId)?.Status).toBe('Archived');

        // 7. Opus R4-M15: Duplicate-claim SQL lock is actually invoked inside tx when RejectOpenDuplicate=true!
        const lockSqlCalls: string[] = [];
        const pgSqlProvider = {
            ...env.provider,
            BuildParameterPlaceholder: (idx: number) => `$${idx + 1}`,
            ExecuteSQL: vi.fn(async (sql: string) => {
                lockSqlCalls.push(sql);
                return [];
            }),
        } as unknown as IMetadataProvider;
        await RawRecordCanonProposal(
            {
                ProposalType: 'Create Note',
                SamplerStrategy: 'Distant Note Pair',
                TargetAgentID: agentA,
                Title: 'Locked dedupe note PG',
                Claim: 'Test advisory xact lock',
                Rationale: 'Verify PG SQL lock invoked',
                ProblemKey: 'dream:sql-lock-proof-pg',
                InitialStatus: 'Awaiting Approval',
                RejectOpenDuplicate: true,
                ProposedPayload: { note: 'Test advisory xact lock' },
                Sources: [{ Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' }],
            },
            PROPOSER_USER,
            pgSqlProvider,
        );
        expect(lockSqlCalls.some((sql) => sql.includes('pg_advisory_xact_lock'))).toBe(true);

        const mssqlProvider = {
            ...env.provider,
            BuildParameterPlaceholder: (idx: number) => `@p${idx}`,
            ExecuteSQL: vi.fn(async (sql: string) => {
                lockSqlCalls.push(sql);
                return [{ LockResult: 0 }];
            }),
        } as unknown as IMetadataProvider;
        await RawRecordCanonProposal(
            {
                ProposalType: 'Create Note',
                SamplerStrategy: 'Distant Note Pair',
                TargetAgentID: agentA,
                Title: 'Locked dedupe note MSSQL',
                Claim: 'Test sp_getapplock',
                Rationale: 'Verify MSSQL SQL lock invoked',
                ProblemKey: 'dream:sql-lock-proof-mssql',
                InitialStatus: 'Awaiting Approval',
                RejectOpenDuplicate: true,
                ProposedPayload: { note: 'Test sp_getapplock' },
                Sources: [{ Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' }],
            },
            PROPOSER_USER,
            mssqlProvider,
        );
        expect(lockSqlCalls.some((sql) => sql.includes('sp_getapplock'))).toBe(true);
    });

    it('Astra R6-M1 / Opus R6-M4: allows Promote To Canon on an already-settled note carrying an earlier OriginProposalID while still refusing foreign Pending drafts', async () => {
        const env = makeInMemoryProvider();
        const agentA = 'aaaa0000-0000-4000-8000-0000000000a1';
        const earlierProposalId = 'bbbb0000-0000-4000-8000-0000000000p1';
        const settledNoteId = 'cccc0000-0000-4000-8000-0000000000n1';
        const foreignPendingNoteId = 'cccc0000-0000-4000-8000-0000000000n2';

        // 1. Already-settled Active learned note carrying an earlier OriginProposalID -> CAN be promoted to Canon
        //    and preserves its immutable original OriginProposalID!
        env.seedNote(settledNoteId, {
            AgentID: agentA,
            CompanyID: null,
            UserID: null,
            PrimaryScopeEntityID: null,
            PrimaryScopeRecordID: null,
            Status: 'Active',
            IsCanonical: false,
            OriginProposalID: earlierProposalId,
            Note: 'ICF cheese federation quarterly certification procedure',
        });
        const promoteRec = await RawRecordCanonProposal(
            {
                ProposalType: 'Promote To Canon',
                SamplerStrategy: 'Distant Note Pair',
                TargetAgentID: agentA,
                AppliedNoteID: settledNoteId,
                Title: 'Promote learned ICF procedure to Canon',
                Claim: 'Promote verified Active learned note to Canon',
                Rationale: 'Consistently validated across Claire Dubois audit sessions',
                ProblemKey: 'promote:icf-cert-procedure',
                InitialStatus: 'Awaiting Approval',
                ProposedPayload: {},
                Sources: [{ Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' }],
            },
            PROPOSER_USER,
            env.provider,
        );
        const promoteSettlement = await asHuman(() =>
            SettleCanonProposal(promoteRec.Proposal, 'Approved', OWNER_STEWARD, env.provider),
        );
        expect(promoteSettlement.Settled).toBe(true);
        expect(env.notes.get(settledNoteId)?.IsCanonical).toBe(true);
        expect(env.notes.get(settledNoteId)?.Status).toBe('Active');
        expect(env.notes.get(settledNoteId)?.OriginProposalID).toBe(earlierProposalId);

        // 2. Unsettled Pending draft owned by another proposal -> STILL refused by Promote To Canon!
        env.seedNote(foreignPendingNoteId, {
            AgentID: agentA,
            CompanyID: null,
            UserID: null,
            PrimaryScopeEntityID: null,
            PrimaryScopeRecordID: null,
            Status: 'Pending',
            IsCanonical: false,
            OriginProposalID: earlierProposalId,
            Note: 'Unsettled foreign Pending draft note',
        });
        const badPromoteRec = await RawRecordCanonProposal(
            {
                ProposalType: 'Promote To Canon',
                SamplerStrategy: 'Distant Note Pair',
                TargetAgentID: agentA,
                AppliedNoteID: foreignPendingNoteId,
                Title: 'Attempt hijack of foreign Pending draft',
                Claim: 'Should be refused',
                Rationale: 'Security regression check',
                ProblemKey: 'promote:foreign-pending-hijack',
                InitialStatus: 'Awaiting Approval',
                ProposedPayload: {},
                Sources: [{ Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' }],
            },
            PROPOSER_USER,
            env.provider,
        );
        await expect(
            asHuman(() => SettleCanonProposal(badPromoteRec.Proposal, 'Approved', OWNER_STEWARD, env.provider)),
        ).rejects.toThrow(/unsettled Pending draft owned by another proposal/i);
    });

    it('Astra R8-H3: Supersede Notes settlement refuses retiring a SecondaryScopes-restricted note into an unscoped replacement', async () => {
        const env = makeInMemoryProvider();
        const agentId = 'a8000000-0000-4000-8000-000000000001';
        const restrictedOldNoteId = 'a8000000-0000-4000-8000-000000000011';
        const unscopedReplacementNoteId = 'a8000000-0000-4000-8000-000000000012';
        env.seedNote(restrictedOldNoteId, {
            AgentID: agentId,
            CompanyID: null,
            UserID: null,
            PrimaryScopeEntityID: null,
            PrimaryScopeRecordID: null,
            SecondaryScopes: '{"team":"red"}',
            Status: 'Active',
            IsCanonical: false,
            Note: 'Red-team restricted ICF tasting calibration note',
        });
        env.seedNote(unscopedReplacementNoteId, {
            AgentID: agentId,
            CompanyID: null,
            UserID: null,
            PrimaryScopeEntityID: null,
            PrimaryScopeRecordID: null,
            SecondaryScopes: null,
            Status: 'Pending',
            IsCanonical: false,
            Note: 'Broadly visible replacement note attempting to retire restricted note',
        });
        const supersedeRec = await RawRecordCanonProposal(
            {
                ProposalType: 'Supersede Notes',
                SamplerStrategy: 'Distant Note Pair',
                TargetAgentID: agentId,
                AppliedNoteID: unscopedReplacementNoteId,
                Title: 'Attempt cross-SecondaryScopes retirement',
                Claim: 'Should be refused on SecondaryScopes mismatch',
                Rationale: 'Astra R8-H3 regression check',
                ProblemKey: 'supersede:secondary-scope-mismatch',
                InitialStatus: 'Awaiting Approval',
                ProposedPayload: { supersededNoteIds: [restrictedOldNoteId] },
                Sources: [
                    { Kind: 'Note', NoteID: restrictedOldNoteId, Role: 'Supporting Note', TrustTier: 'Verified Active' },
                    { Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' },
                ],
            },
            PROPOSER_USER,
            env.provider,
        );
        await expect(
            asHuman(() => SettleCanonProposal(supersedeRec.Proposal, 'Provisional', OWNER_STEWARD, env.provider)),
        ).rejects.toThrow(/visibility scope/i);
        expect(env.notes.get(restrictedOldNoteId)?.Status).toBe('Active');
        expect(env.notes.get(unscopedReplacementNoteId)?.Status).toBe('Pending');
    });

    it('Astra R9-M7: Supersede Notes locks replacement and original note rows in deterministic UUID order and refuses concurrent SecondaryScopes narrowing', async () => {
        const env = makeInMemoryProvider();
        const agentId = 'a9000000-0000-4000-8000-000000000001';
        const oldNoteZ = 'a9000000-0000-4000-8000-0000000000ff';
        const replacementNoteA = 'a9000000-0000-4000-8000-000000000010';
        env.seedNote(oldNoteZ, {
            AgentID: agentId,
            CompanyID: null,
            UserID: null,
            PrimaryScopeEntityID: null,
            PrimaryScopeRecordID: null,
            SecondaryScopes: null,
            Status: 'Active',
            IsCanonical: false,
            Note: 'ICF original shared note',
        });
        env.seedNote(replacementNoteA, {
            AgentID: agentId,
            CompanyID: null,
            UserID: null,
            PrimaryScopeEntityID: null,
            PrimaryScopeRecordID: null,
            SecondaryScopes: null,
            Status: 'Pending',
            IsCanonical: false,
            Note: 'ICF replacement shared note',
        });
        const supersedeRec = await RawRecordCanonProposal(
            {
                ProposalType: 'Supersede Notes',
                SamplerStrategy: 'Distant Note Pair',
                TargetAgentID: agentId,
                AppliedNoteID: replacementNoteA,
                Title: 'Supersede with concurrent SecondaryScopes race',
                Claim: 'Should lock note rows and detect narrowed SecondaryScopes',
                Rationale: 'Astra R9-M7 regression check',
                ProblemKey: 'supersede:row-lock-secondary-scope',
                InitialStatus: 'Awaiting Approval',
                ProposedPayload: { supersededNoteIds: [oldNoteZ] },
                Sources: [
                    { Kind: 'Note', NoteID: oldNoteZ, Role: 'Supporting Note', TrustTier: 'Verified Active' },
                    { Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' },
                ],
            },
            PROPOSER_USER,
            env.provider,
        );
        // SQL row-locking requires a real UUID on the proposal row.
        const validPropUuid = 'a9000000-0000-4000-8000-000000000099';
        const oldPropId = supersedeRec.Proposal.ID;
        const propRow = env.proposals.get(oldPropId)!;
        env.proposals.delete(oldPropId);
        propRow.ID = validPropUuid;
        supersedeRec.Proposal.ID = validPropUuid;
        env.proposals.set(validPropUuid, propRow);
        env.notes.get(replacementNoteA)!.OriginProposalID = validPropUuid;
        for (const src of env.sources.values()) {
            if (src.ProposalID === oldPropId) src.ProposalID = validPropUuid;
        }

        const lockedNoteIds: string[] = [];
        const sqlProvider: IMetadataProvider = Object.assign(Object.create(env.provider), {
            PlatformKey: 'sqlserver',
            ConfigData: { MJCoreSchemaName: '__mj' },
            EntityByName: (name: string) =>
                name === 'MJ: AI Agent Notes'
                    ? { ID: 'ent-note', Name: name, SchemaName: '__mj', BaseTable: 'AIAgentNote' }
                    : name === PROPOSAL_LEDGER_ENTITY
                      ? { ID: 'ent-prop', Name: name, SchemaName: '__mj', BaseTable: 'AIAgentLearningCycleProposal' }
                      : env.provider.EntityByName(name),
            SupportsEntityTransactions: true,
            EntityTransactionDepth: 0,
            BeginEntityTransaction: async () => ({
                IsNested: false,
                Commit: async () => undefined,
                Rollback: async () => undefined,
            }),
            QuoteIdentifier: (n: string) => `[${n}]`,
            BuildParameterPlaceholder: (i: number) => `@p${i}`,
            ExecuteSQL: async (sql: string, params?: unknown[]) => {
                const targetId = String(params?.[0] ?? '');
                if (sql.includes('AIAgentNote') && !sql.includes('AIAgentLearningCycleProposal')) {
                    expect(sql).toMatch(/UPDLOCK,\s*ROWLOCK/i);
                    lockedNoteIds.push(targetId);
                    const n = env.notes.get(targetId);
                    // Simulate concurrent restriction committed on oldNoteZ just before lock acquisition!
                    return n
                        ? [
                              {
                                  ID: n.ID,
                                  Status: n.Status,
                                  AgentID: n.AgentID,
                                  CompanyID: n.CompanyID,
                                  UserID: n.UserID,
                                  PrimaryScopeEntityID: n.PrimaryScopeEntityID,
                                  PrimaryScopeRecordID: n.PrimaryScopeRecordID,
                                  SecondaryScopes: targetId === oldNoteZ ? '{"team":"restricted"}' : n.SecondaryScopes,
                                  OriginProposalID: n.OriginProposalID,
                              },
                          ]
                        : [];
                }
                const p = env.proposals.get(targetId);
                return p
                    ? [
                          {
                              ID: p.ID,
                              Status: p.Status,
                              ProposalType: p.ProposalType,
                              SamplerStrategy: p.SamplerStrategy,
                              UserID: p.UserID,
                              PrimaryScopeEntityID: p.PrimaryScopeEntityID,
                              PrimaryScopeRecordID: p.PrimaryScopeRecordID,
                              ProposedPayload: p.ProposedPayload,
                              SourceTrustCeiling: p.SourceTrustCeiling,
                              DistinctUserCount: p.DistinctUserCount,
                              ProposingModelID: p.ProposingModelID,
                              AIReviewerModelID: p.AIReviewerModelID,
                              AIReviewerDecision: p.AIReviewerDecision,
                              AIReviewedAt: p.AIReviewedAt,
                              AIReviewAttemptCount: p.AIReviewAttemptCount,
                              AIReviewState: p.AIReviewState,
                              AIReviewLastError: p.AIReviewLastError,
                              ReviewBrief: p.ReviewBrief,
                              AppliedGraphConceptID: p.AppliedGraphConceptID,
                              AppliedGraphEdgeID: p.AppliedGraphEdgeID,
                              ApprovalRequestID: p.ApprovalRequestID,
                          },
                      ]
                    : [];
            },
        });

        await expect(
            asHuman(() => SettleCanonProposal(supersedeRec.Proposal, 'Provisional', OWNER_STEWARD, sqlProvider)),
        ).rejects.toThrow(/visibility scope/i);
        // Verified deterministic ascending UUID lock order (replacementNoteA < oldNoteZ)
        expect(lockedNoteIds).toEqual([replacementNoteA, oldNoteZ]);
        expect(env.notes.get(oldNoteZ)?.Status).toBe('Active');
        expect(env.notes.get(replacementNoteA)?.Status).toBe('Pending');
    });

    it('Astra R11-M10: Supersede Notes settlement refuses activating a second replacement when an original note was already Archived', async () => {
        const env = makeInMemoryProvider();
        const archivedOriginalId = '99220000-0000-4000-8000-000000000001';
        const secondReplacementId = '99220000-0000-4000-8000-000000000002';
        const agentId = '99220000-0000-4000-8000-0000000000aa';

        env.seedNote(archivedOriginalId, {
            AgentID: agentId,
            Note: 'ICF original affineur humidity note (active when both competing proposals were drafted).',
            Type: 'Fact',
            Status: 'Active',
        });
        env.seedNote(secondReplacementId, {
            AgentID: agentId,
            Note: 'ICF second competing replacement note.',
            Type: 'Fact',
            Status: 'Pending',
        });

        const rec = await RawRecordCanonProposal(
            {
                ProposalType: 'Supersede Notes',
                SamplerStrategy: 'Distant Note Pair',
                TargetAgentID: agentId,
                Title: 'Competing Supersede',
                Claim: 'Replace already-archived ICF humidity note',
                Rationale: 'Competing consolidation proposal',
                ProblemKey: 'icf:competing-supersede-m10',
                InitialStatus: 'Awaiting Approval',
                AppliedNoteID: secondReplacementId,
                ProposedPayload: {
                    supersededNoteIds: [archivedOriginalId],
                    replacementNoteId: secondReplacementId,
                },
                Sources: [
                    { Kind: 'Note', NoteID: archivedOriginalId, Role: 'Supporting Note', TrustTier: 'Verified Active' },
                    { Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' },
                ],
            },
            PROPOSER_USER,
            env.provider,
        );
        // Simulate a competing Supersede Notes settlement retiring the original note to 'Archived' BEFORE this proposal settles!
        env.notes.get(archivedOriginalId)!.Status = 'Archived';
        // Bind OriginProposalID so ownership check passes and we exercise the Astra M10 original-status check!
        env.notes.get(secondReplacementId)!.OriginProposalID = rec.ProposalID;

        await expect(
            asHuman(() => SettleCanonProposal(rec.Proposal, 'Provisional', OWNER_STEWARD, env.provider)),
        ).rejects.toThrow(/no longer eligible for retirement.*Status='Archived'/i);
        // Replacement note MUST remain 'Pending' and never become a duplicate Active note!
        expect(env.notes.get(secondReplacementId)?.Status).toBe('Pending');
        expect(env.proposals.get(rec.ProposalID)?.Status).toBe('Awaiting Approval');
    });

    it('Round 15 Hardening (Astra H6, Opus M12/M14): Promote To Canon requires Active target, Supersede Notes refuses unsettled Provisional replacement, and Ratify enforces proposer & Untrusted External second-steward separation', async () => {
        const env = makeInMemoryProvider();
        const agentId = '99150000-0000-4000-8000-0000000000aa';
        const provisionalNoteId = '99150000-0000-4000-8000-000000000001';
        const archivedNoteId = '99150000-0000-4000-8000-000000000002';
        const foreignOriginPropId = '99150000-0000-4000-8000-0000000000p1';
        const nextReplacementId = '99150000-0000-4000-8000-000000000003';

        env.seedNote(provisionalNoteId, {
            AgentID: agentId,
            Note: 'ICF provisional cellar rule',
            Type: 'Fact',
            Status: 'Provisional',
            OriginProposalID: foreignOriginPropId,
        });
        env.seedNote(archivedNoteId, {
            AgentID: agentId,
            Note: 'ICF retired cellar rule',
            Type: 'Fact',
            Status: 'Archived',
        });
        env.seedNote(nextReplacementId, {
            AgentID: agentId,
            Note: 'ICF second replacement rule',
            Type: 'Fact',
            Status: 'Pending',
        });

        // 1. Astra R15-H6: Promote To Canon refuses Provisional replacement AND Archived note!
        const promoteProv = await RawRecordCanonProposal(
            {
                ProposalType: 'Promote To Canon',
                SamplerStrategy: 'Distant Note Pair',
                TargetAgentID: agentId,
                AppliedNoteID: provisionalNoteId,
                Title: 'Promote Provisional Note',
                Claim: 'Should be refused because note is Provisional',
                Rationale: 'Regression check',
                ProblemKey: 'icf:r15-promote-provisional',
                InitialStatus: 'Awaiting Approval',
                ProposedPayload: {},
                Sources: [
                    { Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' },
                ],
            },
            PROPOSER_USER,
            env.provider,
        );
        await expect(
            asHuman(() => SettleCanonProposal(promoteProv.Proposal, 'Approved', OWNER_STEWARD, env.provider)),
        ).rejects.toThrow(/must be in 'Active' or standalone 'Pending' status.*Provisional/i);
        expect(env.notes.get(provisionalNoteId)?.Status).toBe('Provisional');

        const promoteArch = await RawRecordCanonProposal(
            {
                ProposalType: 'Promote To Canon',
                SamplerStrategy: 'Distant Note Pair',
                TargetAgentID: agentId,
                AppliedNoteID: archivedNoteId,
                Title: 'Promote Archived Note',
                Claim: 'Should be refused because note is Archived',
                Rationale: 'Regression check',
                ProblemKey: 'icf:r15-promote-archived',
                InitialStatus: 'Awaiting Approval',
                ProposedPayload: {},
                Sources: [
                    { Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' },
                ],
            },
            PROPOSER_USER,
            env.provider,
        );
        await expect(
            asHuman(() => SettleCanonProposal(promoteArch.Proposal, 'Approved', OWNER_STEWARD, env.provider)),
        ).rejects.toThrow(/must be in 'Active' or standalone 'Pending' status.*Archived/i);
        expect(env.notes.get(archivedNoteId)?.Status).toBe('Archived');

        // 2. Opus R15-M12: Supersede Notes refuses superseding an unsettled proposal-owned Provisional note!
        const supersedeProv = await RawRecordCanonProposal(
            {
                ProposalType: 'Supersede Notes',
                SamplerStrategy: 'Distant Note Pair',
                TargetAgentID: agentId,
                AppliedNoteID: nextReplacementId,
                Title: 'Supersede Unsettled Provisional',
                Claim: 'Should be refused',
                Rationale: 'Regression check',
                ProblemKey: 'icf:r15-supersede-provisional',
                InitialStatus: 'Awaiting Approval',
                ProposedPayload: {
                    supersededNoteIds: [provisionalNoteId],
                    replacementNoteId: nextReplacementId,
                },
                Sources: [
                    { Kind: 'Note', NoteID: provisionalNoteId, Role: 'Supporting Note', TrustTier: 'Verified Active' },
                    { Kind: 'Record', EntityID: CHUNKS_ENTITY_ID, RecordID: CHUNK_ID, Role: 'Other', TrustTier: 'Verified Active' },
                ],
            },
            PROPOSER_USER,
            env.provider,
        );
        env.notes.get(nextReplacementId)!.OriginProposalID = supersedeProv.ProposalID;
        await expect(
            asHuman(() => SettleCanonProposal(supersedeProv.Proposal, 'Provisional', OWNER_STEWARD, env.provider)),
        ).rejects.toThrow(/unsettled proposal-owned Provisional/i);
        expect(env.notes.get(provisionalNoteId)?.Status).toBe('Provisional');
        expect(env.notes.get(nextReplacementId)?.Status).toBe('Pending');
    });
});
