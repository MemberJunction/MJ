/**
 * Security unit tests for:
 * - Findings 417, 429 & 431: Read hooks on MJ: AI Agent Learning Cycle Proposals,
 *   MJ: AI Agent Learning Cycle Proposal Sources, and MJ: AI Agent Context Items
 *   (batched ResolveVisibility, blanking joined concept names, paged TotalRowCount).
 * - Finding 421: MJAIAgentLearningCycleProposalEntityServer enforcing Frozen Test #8
 *   at the entity layer (Draft/Awaiting Approval create gate, frozen payload/targets
 *   while Awaiting Approval, settlement-only Applied/Rejected scoped to proposal.ID).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    CheckRedactedGraphEdgeClientEditError,
    EnforceGraphEdgeContradictionDirectLoadVisibility,
    GraphEdgeContradictionPostRunViewHook,
    HydrateUnredactedGraphEdgeFieldsForSaveAsync,
    IsGraphEdgeRedactedOnLoad,
    ReapplyRestrictedContradictionEdgeRedaction,
} from '../custom/GraphEdgeContradictionReadSecurityHook';
import { EntityFieldInfo,
    DatabasePlatform,
    DatabaseProviderBase,
    EntityInfo,
    GetServerSecurityPredicates,
    IMetadataProvider,
    ProviderConfigDataBase,
    RunViewParams,
    RunViewResult,
    ServerOperationScopeManager,
    TransactionVariable,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    AGENT_REQUESTS_ENTITY,
    ComputeCanonProposalClaimHash,
    GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
    GRAPH_PROPOSAL_BIND_APPROVAL_REQUEST_OPERATION,
    GRAPH_PROPOSAL_CREATE_INITIAL_SOURCES_OPERATION,
    GRAPH_PROPOSAL_DETACH_TARGET_OPERATION,
    GRAPH_PROPOSAL_SCORE_STAMP_OPERATION,
    GRAPH_PROPOSAL_SETTLEMENT_OPERATION,
    GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION,
    GRAPH_PROPOSAL_WITHDRAW_OPERATION,
    GraphEngine,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    PROPOSAL_BLIND_REVIEW_ENTITY,
    SettleCanonProposal,
    type MJAIAgentLearningCycleProposalEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import * as CoreModule from '@memberjunction/core';
import {
    AIAgentContextItemPostRunViewHook,
    AIAgentContextItemPreRunViewHook,
    CanonProposalPostRunViewHook,
    CanonProposalPreRunViewHook,
    CanonProposalSourcePostRunViewHook,
    CheckRedactedProposalClientEditError,
    CheckSingleProposalSourceRecordVisibilityForUser,
    CONTEXT_ITEM_RETRIEVED_PROBE_MAX_ROWS_ENV,
    DoesProposalQueryProbeRestrictedColumns,
    DoesProposalSourceQueryProbeRestrictedColumns,
    HydrateUnredactedProposalFieldsForSaveAsync,
    IsProposalRedactedOnLoad,
    LEARNING_CYCLE_PROPOSALS_ENTITY,
    LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY,
    AI_AGENT_CONTEXT_ITEMS_ENTITY,
    MJAIAgentContextItemEntityServer,
    MJAIAgentLearningCycleProposalSourceEntityServer,
    ReapplyRestrictedContradictionProposalRedaction,
} from '../custom/CanonProposalAndContextReadSecurityHooks';
import { MJGraphEdgeEntityServer } from '../custom/MJGraphEdgeEntityServer.server';
import { MJSearchScopeGraphEntityServer } from '../custom/MJSearchScopeGraphEntityServer.server';
import {
    ALL_PROPOSAL_SERVER_ONLY_FIELDS,
} from '../custom/canonProposalServerGuards';
import { MJAIAgentLearningCycleProposalEntityServer } from '../custom/MJAIAgentLearningCycleProposalEntityServer.server';

const GRAPH_1 = '11111111-1111-4111-8111-111111111111';
const CONCEPT_ALLOWED = '22222222-2222-4222-8222-222222222221';
const CONCEPT_HIDDEN = '22222222-2222-4222-8222-222222222222';
const CONCEPT_RETRACTED = '22222222-2222-4222-8222-222222222223';
const GRAPHS_ENTITY_ID = '33333333-3333-4333-8333-333333333331';
const CONCEPTS_ENTITY_ID = '33333333-3333-4333-8333-333333333332';
const PROPOSAL_A = '44444444-4444-4444-8444-444444444441';
const PROPOSAL_B = '44444444-4444-4444-8444-444444444442';
const PROPOSAL_UNLINKED = '44444444-4444-4444-8444-444444444443';
const PROPOSAL_DRAFT = '44444444-4444-4444-8444-444444444444';
const PROPOSAL_RETRACTED = '44444444-4444-4444-8444-444444444445';
const PROPOSER_ID = '55555555-5555-4555-8555-555555555551';
const READER_ID = '55555555-5555-4555-8555-555555555552';
const APPROVER_ID = '55555555-5555-4555-8555-555555555553';
const VALID_OPEN_REQ_ID = '66666666-6666-4666-8666-666666666661';
const CLOSED_REQ_ID = '66666666-6666-4666-8666-666666666663';
const NON_CANON_REQ_ID = '66666666-6666-4666-8666-666666666664';
const MISSING_REQ_ID = '66666666-6666-4666-8666-666666666665';

function makeUser(id: string, type = 'User'): UserInfo {
    return new UserInfo(undefined, {
        ID: id,
        Name: `User ${id}`,
        Email: `${id}@example.com`,
        Type: type,
        IsActive: true,
        UserRoles: [{ UserID: id, RoleID: 'role-ui', Role: 'UI' }],
    });
}

function buildProposalEntityInfo(): EntityInfo {
    return new EntityInfo({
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
            { ID: 'fp15', EntityID: 'e-prop', Name: 'ImpactLevel', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 15, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp16', EntityID: 'e-prop', Name: 'ImpactInputs', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 16, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp17', EntityID: 'e-prop', Name: 'ConfidenceScore', Type: 'decimal', IsPrimaryKey: false, Sequence: 17, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp18', EntityID: 'e-prop', Name: 'ConfidenceInputs', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 18, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp19', EntityID: 'e-prop', Name: 'ProposingModelID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 19, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp20', EntityID: 'e-prop', Name: 'AIReviewerModelID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 20, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp21', EntityID: 'e-prop', Name: 'AIReviewerDecision', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 21, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp22', EntityID: 'e-prop', Name: 'AIReviewerRationale', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 22, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp23', EntityID: 'e-prop', Name: 'AIReviewerConfidence', Type: 'decimal', IsPrimaryKey: false, Sequence: 23, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp24', EntityID: 'e-prop', Name: 'AIReviewedAt', Type: 'datetimeoffset', IsPrimaryKey: false, Sequence: 24, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp25', EntityID: 'e-prop', Name: 'ReviewBrief', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 25, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp26', EntityID: 'e-prop', Name: 'PromotionRoute', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 26, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp27', EntityID: 'e-prop', Name: 'HumanOverruleReason', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 27, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp28', EntityID: 'e-prop', Name: 'DistinctUserCount', Type: 'int', IsPrimaryKey: false, Sequence: 28, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp29', EntityID: 'e-prop', Name: 'SourceTrustCeiling', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 29, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp30', EntityID: 'e-prop', Name: 'ReviewByDate', Type: 'datetimeoffset', IsPrimaryKey: false, Sequence: 30, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp31', EntityID: 'e-prop', Name: 'AppliedAt', Type: 'datetimeoffset', IsPrimaryKey: false, Sequence: 31, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp32', EntityID: 'e-prop', Name: 'CrossModelAgreementCount', Type: 'int', IsPrimaryKey: false, Sequence: 32, AllowUpdateAPI: true, AllowsNull: false },
            { ID: 'fp33', EntityID: 'e-prop', Name: 'IsSingleModelOutlier', Type: 'bit', IsPrimaryKey: false, Sequence: 33, AllowUpdateAPI: true, AllowsNull: false },
            { ID: 'fp34', EntityID: 'e-prop', Name: 'GateProbability', Type: 'decimal', IsPrimaryKey: false, Sequence: 34, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp35', EntityID: 'e-prop', Name: 'FalsifierVerdict', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 35, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp36', EntityID: 'e-prop', Name: 'FalsifierCritique', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 36, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp37', EntityID: 'e-prop', Name: 'VerificationMethod', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 37, AllowUpdateAPI: true, AllowsNull: false },
            { ID: 'fp38', EntityID: 'e-prop', Name: 'ReplayTrialsCount', Type: 'int', IsPrimaryKey: false, Sequence: 38, AllowUpdateAPI: true, AllowsNull: false },
            { ID: 'fp39', EntityID: 'e-prop', Name: 'ReplayWinsCount', Type: 'int', IsPrimaryKey: false, Sequence: 39, AllowUpdateAPI: true, AllowsNull: false },
            { ID: 'fp40', EntityID: 'e-prop', Name: 'ReplayLossesCount', Type: 'int', IsPrimaryKey: false, Sequence: 40, AllowUpdateAPI: true, AllowsNull: false },
            { ID: 'fp41', EntityID: 'e-prop', Name: 'ReplayWinDelta', Type: 'decimal', IsPrimaryKey: false, Sequence: 41, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp42', EntityID: 'e-prop', Name: 'QueryCheckPassed', Type: 'bit', IsPrimaryKey: false, Sequence: 42, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp43', EntityID: 'e-prop', Name: 'VerificationEvidence', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 43, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp44', EntityID: 'e-prop', Name: 'AIReviewAttemptCount', Type: 'int', IsPrimaryKey: false, Sequence: 44, AllowUpdateAPI: true, AllowsNull: false },
            { ID: 'fp45', EntityID: 'e-prop', Name: 'AIReviewState', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 45, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp46', EntityID: 'e-prop', Name: 'AIReviewLastError', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 46, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp47', EntityID: 'e-prop', Name: 'TargetAgentID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 47, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp48', EntityID: 'e-prop', Name: 'CompanyID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 48, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'fp49', EntityID: 'e-prop', Name: 'GeneratorMetadata', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 49, AllowUpdateAPI: true, AllowsNull: true },
        ],
    });
}

function buildSecurityTestEntities(): EntityInfo[] {
    return [
        new EntityInfo({ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs', BaseTable: 'Graph', BaseView: 'vwGraphs' }),
        new EntityInfo({ ID: CONCEPTS_ENTITY_ID, Name: 'MJ: Graph Concepts', BaseTable: 'GraphConcept', BaseView: 'vwGraphConcepts' }),
        new EntityInfo({ ID: 'e-edges', Name: 'MJ: Graph Edges', BaseTable: 'GraphEdge', BaseView: 'vwGraphEdges' }),
        new EntityInfo({
            ID: 'e-chunks',
            Name: 'MJ: Content Item Chunks',
            BaseTable: 'ContentItemChunk',
            BaseView: 'vwContentItemChunks',
            Fields: [{ ID: 'f-cc-id', EntityID: 'e-chunks', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }],
            Permissions: [{ ID: 'ep-cc-ui', EntityID: 'e-chunks', RoleID: 'role-ui', CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }],
        }),
        new EntityInfo({
            ID: 'e-citems',
            Name: 'MJ: Content Items',
            BaseTable: 'ContentItem',
            BaseView: 'vwContentItems',
            Fields: [{ ID: 'f-ci-id', EntityID: 'e-citems', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }],
            Permissions: [{ ID: 'ep-ci-ui', EntityID: 'e-citems', RoleID: 'role-ui', CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }],
        }),
        new EntityInfo({ ID: 'e-csrcs', Name: 'MJ: Content Sources', BaseTable: 'ContentSource', BaseView: 'vwContentSources' }),
        new EntityInfo({ ID: 'e-users', Name: 'MJ: Users', BaseTable: 'User', BaseView: 'vwUsers' }),
        buildProposalEntityInfo(),
        new EntityInfo({
            ID: 'e-psrc',
            Name: LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY,
            BaseTable: 'AIAgentLearningCycleProposalSource',
            BaseView: 'vwAIAgentLearningCycleProposalSources',
            Fields: [
                { ID: 'fs1', EntityID: 'e-psrc', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowUpdateAPI: false },
                { ID: 'fs2', EntityID: 'e-psrc', Name: 'ProposalID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 2, AllowUpdateAPI: true },
                { ID: 'fs3', EntityID: 'e-psrc', Name: 'SourceGraphConceptID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 3, AllowUpdateAPI: true, AllowsNull: true },
                { ID: 'fs4', EntityID: 'e-psrc', Name: 'SourceEntityID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 4, AllowUpdateAPI: true, AllowsNull: true },
                { ID: 'fs5', EntityID: 'e-psrc', Name: 'SourceRecordID', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 5, AllowUpdateAPI: true, AllowsNull: true },
            ],
        }),
        new EntityInfo({ ID: 'e-ctx', Name: AI_AGENT_CONTEXT_ITEMS_ENTITY, BaseTable: 'AIAgentContextItem', BaseView: 'vwAIAgentContextItems' }),
        new EntityInfo({ ID: 'e-req', Name: AGENT_REQUESTS_ENTITY, BaseTable: 'AIAgentRequest', BaseView: 'vwAIAgentRequests' }),
    ];
}

function makeMockConceptLoader() {
    const conceptObj = {
        ID: '',
        GraphID: '',
        Status: 'Approved',
        ConceptType: 'Term',
        ConceptTypeID: 'ct-term',
        AuthorityTierID: null as string | null,
        InnerLoad: async (key: CoreModule.CompositeKey) => {
            const id = String(key.KeyValuePairs[0]?.Value ?? '').toLowerCase();
            if (id === CONCEPT_ALLOWED.toLowerCase()) {
                conceptObj.ID = id;
                conceptObj.GraphID = GRAPH_1;
                conceptObj.Status = 'Approved';
                conceptObj.ConceptType = 'Policy';
                return true;
            }
            if (id === CONCEPT_HIDDEN.toLowerCase()) {
                conceptObj.ID = id;
                conceptObj.GraphID = GRAPH_1;
                conceptObj.Status = 'Proposed';
                conceptObj.ConceptType = 'Term';
                return true;
            }
            if (id === CONCEPT_RETRACTED.toLowerCase()) {
                conceptObj.ID = id;
                conceptObj.GraphID = GRAPH_1;
                conceptObj.Status = 'Deprecated';
                conceptObj.ConceptType = 'Term';
                return true;
            }
            return false;
        },
    };
    return conceptObj;
}

function makeProvider(
    proposalRows: Array<Record<string, unknown>> = [],
    options?: { plainObjectWithoutDbBase?: boolean; dialect?: DatabasePlatform },
): IMetadataProvider {
    const dialect: DatabasePlatform = options?.dialect ?? 'sqlserver';
    const ents = buildSecurityTestEntities();
    const requestRows = [
        { ID: VALID_OPEN_REQ_ID, Status: 'Requested', RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, RequestType: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME },
        { ID: CLOSED_REQ_ID, Status: 'Approved', RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, RequestType: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME },
        { ID: NON_CANON_REQ_ID, Status: 'Requested', RequestTypeID: '99999999-9999-4999-8999-999999999999', RequestType: 'General Agent Question' },
    ];
    const ok = (Results: unknown[]): RunViewResult => ({
        Success: true,
        Results,
        RowCount: Results.length,
        TotalRowCount: Results.length,
        ExecutionTime: 0,
        ErrorMessage: '',
        UserViewRunID: '',
    });
    const baseObj = {
        ProviderType: 'Database',
        PlatformKey: dialect,
        Entities: ents,
        Authorizations: [],
        CurrentUser: undefined,
        Roles: [],
        ExecuteSQL: async () => [],
        EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
        EntityByID: (id: string) => ents.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
        QuoteIdentifier: (name: string) => (dialect === 'postgresql' ? `"${name}"` : `[${name}]`),
        QuoteSchemaAndView: (schema: string, obj: string) =>
            dialect === 'postgresql' ? `"${schema}"."${obj}"` : `[${schema}].[${obj}]`,
        GetEntityObject: async (entityName: string) => {
            if (entityName === 'MJ: Graph Concepts') return makeMockConceptLoader();
            throw new Error(`Unexpected GetEntityObject '${entityName}'`);
        },
        RunView: async (params: RunViewParams): Promise<RunViewResult> => {
            const filter = String(params.ExtraFilter ?? '');
            if (params.EntityName === 'MJ: Graphs') {
                return ok([{ ID: GRAPH_1, ScopeEntityID: null, ScopeRecordID: null, LoadMode: 'OnDemand' }]);
            }
            if (params.EntityName === LEARNING_CYCLE_PROPOSALS_ENTITY) {
                let rows = [...proposalRows];
                const idMatch = /(?:\[ID\]|"ID") = '([^']+)'/.exec(filter);
                if (idMatch) rows = rows.filter((r) => String(r['ID']).toLowerCase() === idMatch[1].toLowerCase());
                const hashMatch = /(?:\[ClaimHash\]|"ClaimHash") = '([^']+)'/.exec(filter);
                if (hashMatch) rows = rows.filter((r) => String(r['ClaimHash'] ?? '').toLowerCase() === hashMatch[1].toLowerCase());
                if (filter.includes("[Status] = 'Rejected'") || filter.includes('"Status" = \'Rejected\'')) {
                    rows = rows.filter((r) => r['Status'] === 'Rejected');
                }
                return ok(rows);
            }
            if (params.EntityName === LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY) {
                if (filter.toLowerCase().includes(PROPOSAL_DRAFT.toLowerCase())) {
                    return ok([{ ID: 'ps-draft-1', ProposalID: PROPOSAL_DRAFT, SourceEntityID: 'e-chunks', SourceRecordID: '77777777-7777-4777-8777-777777777771' }]);
                }
                return ok([]);
            }
            if (params.EntityName === 'MJ: Content Item Chunks') return ok([{ ID: '77777777-7777-4777-8777-777777777771', ContentItemID: '77777777-7777-4777-8777-777777777772' }]);
            if (params.EntityName === 'MJ: Content Items') {
                return ok([{ ID: '77777777-7777-4777-8777-777777777772', ContentSourceID: '77777777-7777-4777-8777-777777777773', ParentID: null, RootParentID: null, EntityRecordDocumentID: null }]);
            }
            if (params.EntityName === 'MJ: Content Sources') {
                return ok([{ ID: '77777777-7777-4777-8777-777777777773', Configuration: JSON.stringify({ GraphOverlay: { Enabled: true, SourceTrustTier: 'Verified Active' } }) }]);
            }
            if (params.EntityName === 'MJ: Users') {
                return ok([
                    { ID: PROPOSER_ID, Name: 'Proposer', Email: 'proposer@example.com', Type: 'User', IsActive: true },
                    { ID: READER_ID, Name: 'Reader', Email: 'reader@example.com', Type: 'User', IsActive: true },
                    { ID: APPROVER_ID, Name: 'Approver', Email: 'approver@example.com', Type: 'User', IsActive: true },
                ]);
            }
            if (params.EntityName === AGENT_REQUESTS_ENTITY) {
                const idMatch = /(?:\[ID\]|"ID") = '([^']+)'/.exec(filter);
                return ok(idMatch ? requestRows.filter((r) => r.ID.toLowerCase() === idMatch[1].toLowerCase()) : requestRows);
            }
            if (params.EntityName === 'MJ: Graph Concepts') {
                return ok([
                    { ID: CONCEPT_ALLOWED, GraphID: GRAPH_1, Status: 'Approved' },
                    { ID: CONCEPT_HIDDEN, GraphID: GRAPH_1, Status: 'Proposed' },
                    { ID: CONCEPT_RETRACTED, GraphID: GRAPH_1, Status: 'Deprecated' },
                ]);
            }
            return ok([]);
        },
        RunViews: async (paramsList: RunViewParams[]): Promise<RunViewResult[]> =>
            Promise.all(paramsList.map((p) => baseObj.RunView(p))),
    };
    if (!options?.plainObjectWithoutDbBase) {
        Object.setPrototypeOf(baseObj, DatabaseProviderBase.prototype);
    }
    return baseObj as unknown as IMetadataProvider;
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

    it('Findings 472 & 478: never passes SkipBaseRowCheck: true to ResolveVisibility, and treats Deprecated/Rejected concepts as retracted (visible to proposer & graph Approve holders with label blanked)', async () => {
        const reader = makeUser(READER_ID);
        const proposer = makeUser(PROPOSER_ID);
        const approver = makeUser(APPROVER_ID);
        const proposalRows = [
            {
                ID: PROPOSAL_A,
                UserID: PROPOSER_ID,
                PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
                PrimaryScopeRecordID: GRAPH_1,
                AppliedGraphConceptID: CONCEPT_ALLOWED,
                AppliedGraphConcept: 'Public Concept',
            },
            {
                ID: PROPOSAL_RETRACTED,
                UserID: PROPOSER_ID,
                PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
                PrimaryScopeRecordID: GRAPH_1,
                AppliedGraphConceptID: CONCEPT_RETRACTED,
                AppliedGraphConcept: 'Retracted Secret Concept',
            },
        ];
        const provider = makeProvider(proposalRows);
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
        vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockImplementation(async (u) => u.ID === APPROVER_ID);
        const resolveSpy = vi.spyOn(CoreModule, 'ResolveVisibility').mockImplementation(async (refs, _u, opts) => {
            // Finding 472: SkipBaseRowCheck must NEVER be true
            expect(opts?.SkipBaseRowCheck).not.toBe(true);
            const map = new Map<string, CoreModule.VisibilityDecision>();
            for (const r of refs) {
                const key = CoreModule.FormatVisibilityNodeKey(r, provider);
                map.set(key, {
                    Node: r,
                    Outcome: r.RecordID.toLowerCase() === CONCEPT_ALLOWED.toLowerCase() ? 'Allowed' : 'Hidden',
                    DecidingStep: 'Rule',
                    Reason: 'mock',
                });
            }
            return map;
        });

        // Ordinary reader: sees ONLY PROPOSAL_A (retracted concept proposal dropped)
        const readerOut = await CanonProposalPostRunViewHook(
            { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ResultType: 'simple' },
            { Success: true, Results: proposalRows, RowCount: 2, TotalRowCount: 2, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            reader,
            provider,
        );
        expect(resolveSpy).toHaveBeenCalled();
        expect((readerOut.Results as Array<Record<string, unknown>>).map((r) => r['ID'])).toEqual([PROPOSAL_A]);

        // Proposer & graph Approve holder: BOTH see PROPOSAL_RETRACTED with AppliedGraphConcept blanked!
        for (const privileged of [proposer, approver]) {
            const out = await CanonProposalPostRunViewHook(
                { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ResultType: 'simple' },
                { Success: true, Results: proposalRows, RowCount: 2, TotalRowCount: 2, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                privileged,
                provider,
            );
            const rows = out.Results as Array<Record<string, unknown>>;
            expect(rows.map((r) => r['ID'])).toEqual([PROPOSAL_A, PROPOSAL_RETRACTED]);
            expect(rows[1]['AppliedGraphConcept']).toBeNull();
        }
    });

    it('Findings 505 & 507: batches Proposals graph permissions into ONE query per request, uses typed DatabaseProviderBase.QuoteIdentifier for PostgreSQL/SQL Server, and fails closed without QuoteIdentifier', async () => {
        const reader = makeUser(READER_ID);
        const G1 = '11111111-1111-4505-8505-000000000001';
        const G2 = '11111111-1111-4505-8505-000000000002';
        const G3 = '11111111-1111-4505-8505-000000000003';
        const G4 = '11111111-1111-4505-8505-000000000004';
        const G5 = '11111111-1111-4505-8505-000000000005';
        const EDGE_RETRACTED = '22222222-2222-4505-8505-000000000099';

        const ents = [
            new EntityInfo({ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs', BaseTable: 'Graph', BaseView: 'vwGraphs' }),
            new EntityInfo({ ID: CONCEPTS_ENTITY_ID, Name: 'MJ: Graph Concepts', BaseTable: 'GraphConcept', BaseView: 'vwGraphConcepts' }),
            new EntityInfo({ ID: 'e-edges-505', Name: 'MJ: Graph Edges', BaseTable: 'GraphEdge', BaseView: 'vwGraphEdges' }),
            new EntityInfo({ ID: 'e-perms-505', Name: 'MJ: Graph Permissions', BaseTable: 'GraphPermission', BaseView: 'vwGraphPermissions' }),
            new EntityInfo({ ID: 'e-prop-505', Name: LEARNING_CYCLE_PROPOSALS_ENTITY, BaseTable: 'AIAgentLearningCycleProposal', BaseView: 'vwAIAgentLearningCycleProposals' }),
            new EntityInfo({ ID: 'e-ctx-505', Name: AI_AGENT_CONTEXT_ITEMS_ENTITY, BaseTable: 'AIAgentContextItem', BaseView: 'vwAIAgentContextItems' }),
        ];

        const proposalRows = [
            {
                ID: PROPOSAL_A,
                UserID: PROPOSER_ID,
                PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
                PrimaryScopeRecordID: G1,
                AppliedGraphConceptID: CONCEPT_ALLOWED,
                AppliedGraphConcept: 'Visible Concept',
            },
            {
                ID: PROPOSAL_B,
                UserID: READER_ID,
                PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
                PrimaryScopeRecordID: G1,
                AppliedGraphEdgeID: EDGE_RETRACTED,
                AppliedGraphConcept: 'Retracted Edge Label',
            },
        ];

        class TestDialectProvider extends DatabaseProviderBase {
            public permQueryCount = 0;
            public capturedFiltersByEntity: Array<{ entity: string; filter: string }> = [];
            private readonly _dialect: DatabasePlatform;
            public constructor(dialect: DatabasePlatform) {
                super();
                this._dialect = dialect;
            }
            public override get ProviderType(): CoreModule.ProviderType { return CoreModule.ProviderType.Database; }
            public override get PlatformKey(): DatabasePlatform { return this._dialect; }
            public override get ConfigData(): ProviderConfigDataBase { return { MJCoreSchemaName: '__mj' } as ProviderConfigDataBase; }
            public override get Entities(): EntityInfo[] { return ents; }
            public override EntityByName(name: string): EntityInfo | undefined {
                return ents.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase());
            }
            public override EntityByID(id: string): EntityInfo | undefined {
                return ents.find((e) => e.ID.toLowerCase() === id.toLowerCase());
            }
            public override QuoteIdentifier(name: string): string {
                return this._dialect === 'postgresql' ? `"${name}"` : `[${name}]`;
            }
            public override QuoteSchemaAndView(schema: string, obj: string): string {
                return `${this.QuoteIdentifier(schema)}.${this.QuoteIdentifier(obj)}`;
            }
            public override BuildParameterPlaceholder(index: number): string {
                return this._dialect === 'postgresql' ? `$${index + 1}` : `@p${index}`;
            }
            protected override get UUIDFunctionPattern(): RegExp { return /^$/; }
            protected override get DBDefaultFunctionPattern(): RegExp { return /^$/; }
            public override async BeginTransaction(): Promise<void> {}
            public override async CommitTransaction(): Promise<void> {}
            public override async RollbackTransaction(): Promise<void> {}
            public override async ExecuteSQL<T>(): Promise<Array<T>> { return []; }
            public override async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                if (params.ExtraFilter) {
                    this.capturedFiltersByEntity.push({ entity: params.EntityName ?? '', filter: params.ExtraFilter });
                }
                if (params.EntityName === 'MJ: Graph Permissions') {
                    this.permQueryCount++;
                    const rows = [{ ID: 'gp-1', GraphID: G1, UserID: reader.ID, RoleID: null, PermissionLevel: 'Read' }];
                    return { Success: true, Results: rows as unknown as T[], RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    const rows = [{ ID: CONCEPT_ALLOWED, GraphID: G1, Status: 'Approved' }];
                    return { Success: true, Results: rows as unknown as T[], RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === 'MJ: Graph Edges') {
                    const rows = [{ ID: EDGE_RETRACTED, GraphID: G1, Status: 'Rejected', SourceEntityID: null, SourceRecordID: null, TargetEntityID: null, TargetRecordID: null }];
                    return { Success: true, Results: rows as unknown as T[], RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === LEARNING_CYCLE_PROPOSALS_ENTITY) {
                    return { Success: true, Results: proposalRows as unknown as T[], RowCount: proposalRows.length, TotalRowCount: proposalRows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            }
        }

        vi.spyOn(GraphEngine.Instance, 'Graphs', 'get').mockReturnValue(
            [G1, G2, G3, G4, G5].map((id) => ({ ID: id, Status: 'Active' }) as unknown as MJGraphEntity),
        );
        vi.spyOn(CoreModule, 'ResolveVisibility').mockImplementation(async (refs, _u, opts) => {
            const prov = opts?.Provider!;
            const map = new Map<string, CoreModule.VisibilityDecision>();
            for (const r of refs) {
                map.set(CoreModule.FormatVisibilityNodeKey(r, prov), {
                    Node: r,
                    Outcome: 'Allowed',
                    DecidingStep: 'Rule',
                    Reason: 'allowed',
                });
            }
            return map;
        });

        // 1. PostgreSQL provider: double-quoted identifiers, ONLY ONE MJ: Graph Permissions query across PreRunView (5 graphs) + PostRunView + paged count probe!
        const pgProv = new TestDialectProvider('postgresql');
        const preParamsPg = await CanonProposalPreRunViewHook(
            { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, MaxRows: 1, StartRow: 0, ResultType: 'simple' },
            reader,
            pgProv,
        );
        const pgPreds = GetServerSecurityPredicates(preParamsPg);
        expect(pgPreds).toHaveLength(1);
        expect(pgPreds[0]).toContain('"PrimaryScopeEntityID"');
        expect(pgPreds[0]).toContain('"PrimaryScopeRecordID"');
        expect(pgPreds[0]).toContain('"UserID"');
        expect(pgPreds[0]).not.toContain('[');
        expect(pgPreds[0]).not.toContain(G1);
        expect(pgPreds[0]).toContain(G2);
        expect(pgPreds[0]).toContain(G5);

        const postPg = await CanonProposalPostRunViewHook(
            preParamsPg,
            { Success: true, Results: [proposalRows[0]], RowCount: 1, TotalRowCount: 2, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            reader,
            pgProv,
        );
        expect(postPg.Success).toBe(true);
        // Both PROPOSAL_A (live allowed concept) and PROPOSAL_B (retracted edge proposed by reader) are visible -> TotalRowCount = 2!
        expect(postPg.TotalRowCount).toBe(2);
        // Critical Finding 505 check: 5 graphs * PreRunView + PostRunView + paged count probe -> EXACTLY 1 permission query total!
        expect(pgProv.permQueryCount).toBe(1);
        // Finding 528: concept & edge ID IN filters on PostgreSQL use double-quoted "ID" via QuoteIdentifier (NO [ID] brackets!)
        const pgConceptFilters = pgProv.capturedFiltersByEntity.filter((f) => f.entity === 'MJ: Graph Concepts').map((f) => f.filter);
        const pgEdgeFilters = pgProv.capturedFiltersByEntity.filter((f) => f.entity === 'MJ: Graph Edges').map((f) => f.filter);
        expect(pgConceptFilters.length).toBeGreaterThan(0);
        expect(pgEdgeFilters.length).toBeGreaterThan(0);
        for (const flt of [...pgConceptFilters, ...pgEdgeFilters]) {
            expect(flt).toContain('"ID" IN (');
            expect(flt).not.toContain('[ID]');
        }

        // 2. SQL Server provider: bracket-quoted identifiers via DatabaseProviderBase.QuoteIdentifier
        const ssProv = new TestDialectProvider('sqlserver');
        const preParamsSs = await CanonProposalPreRunViewHook(
            { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, MaxRows: 10, StartRow: 0, ResultType: 'simple' },
            reader,
            ssProv,
        );
        expect(GetServerSecurityPredicates(preParamsSs)[0]).toContain('[PrimaryScopeEntityID]');
        expect(ssProv.permQueryCount).toBe(1);

        // 3. Finding 507: plain provider without DatabaseProviderBase.QuoteIdentifier -> MUST fail closed with '1 = 0' (NO [col] fallback)!
        const noDialectProv = makeProvider(proposalRows, { plainObjectWithoutDbBase: true });
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(false);
        vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(false);
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const propFailClosed = await CanonProposalPreRunViewHook(
                { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, MaxRows: 10, StartRow: 0, ResultType: 'simple' },
                reader,
                noDialectProv,
            );
            expect(GetServerSecurityPredicates(propFailClosed)).toEqual(['1 = 0']);

            const ctxFailClosed = await AIAgentContextItemPreRunViewHook(
                { EntityName: AI_AGENT_CONTEXT_ITEMS_ENTITY, MaxRows: 10, StartRow: 0, ResultType: 'simple' },
                reader,
                noDialectProv,
            );
            expect(GetServerSecurityPredicates(ctxFailClosed)).toEqual(['1 = 0']);
        } finally {
            errSpy.mockRestore();
        }
    });

    it('Finding 505: Context Items Retrieved probe is bounded (MaxRows = limit + 1), uses PostgreSQL QuoteIdentifier, and fails closed on probe error or cap overflow instead of returning 0', async () => {
        const reader = makeUser(READER_ID);
        const ctxEntity = new EntityInfo({ ID: 'e-ctx-505b', Name: AI_AGENT_CONTEXT_ITEMS_ENTITY, BaseTable: 'AIAgentContextItem', BaseView: 'vwAIAgentContextItems' });
        const conceptEntity = new EntityInfo({ ID: CONCEPTS_ENTITY_ID, Name: 'MJ: Graph Concepts', BaseTable: 'GraphConcept', BaseView: 'vwGraphConcepts' });
        const ents = [ctxEntity, conceptEntity];

        let probeResponse: RunViewResult = { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
        const capturedProbes: RunViewParams[] = [];

        class PgContextProvider extends DatabaseProviderBase {
            public override get ProviderType(): CoreModule.ProviderType { return CoreModule.ProviderType.Database; }
            public override get PlatformKey(): DatabasePlatform { return 'postgresql'; }
            public override get ConfigData(): ProviderConfigDataBase { return { MJCoreSchemaName: '__mj' } as ProviderConfigDataBase; }
            public override get Entities(): EntityInfo[] { return ents; }
            public override EntityByName(name: string): EntityInfo | undefined {
                return ents.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase());
            }
            public override EntityByID(id: string): EntityInfo | undefined {
                return ents.find((e) => e.ID.toLowerCase() === id.toLowerCase());
            }
            public override QuoteIdentifier(name: string): string { return `"${name}"`; }
            public override QuoteSchemaAndView(schema: string, obj: string): string { return `"${schema}"."${obj}"`; }
            public override BuildParameterPlaceholder(index: number): string { return `$${index + 1}`; }
            protected override get UUIDFunctionPattern(): RegExp { return /^$/; }
            protected override get DBDefaultFunctionPattern(): RegExp { return /^$/; }
            public override async BeginTransaction(): Promise<void> {}
            public override async CommitTransaction(): Promise<void> {}
            public override async RollbackTransaction(): Promise<void> {}
            public override async ExecuteSQL<T>(): Promise<Array<T>> { return []; }
            public override async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                capturedProbes.push(params);
                return probeResponse as RunViewResult<T>;
            }
        }

        const pgProv = new PgContextProvider();
        vi.spyOn(CoreModule, 'ResolveVisibility').mockImplementation(async (refs) => {
            const map = new Map<string, CoreModule.VisibilityDecision>();
            for (const r of refs) {
                map.set(CoreModule.FormatVisibilityNodeKey(r, pgProv), {
                    Node: r,
                    Outcome: r.RecordID.toLowerCase() === CONCEPT_ALLOWED.toLowerCase() ? 'Allowed' : 'Hidden',
                    DecidingStep: 'Rule',
                    Reason: 'mock',
                });
            }
            return map;
        });

        const prevLimit = process.env[CONTEXT_ITEM_RETRIEVED_PROBE_MAX_ROWS_ENV];
        process.env[CONTEXT_ITEM_RETRIEVED_PROBE_MAX_ROWS_ENV] = '2';
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const preParams = await AIAgentContextItemPreRunViewHook(
                { EntityName: AI_AGENT_CONTEXT_ITEMS_ENTITY, MaxRows: 1, StartRow: 0, ResultType: 'simple' },
                reader,
                pgProv,
            );
            expect(GetServerSecurityPredicates(preParams)).toEqual([`("EventType" IS NULL OR "EventType" <> 'Withheld')`]);

            // 1. Within cap (2 Retrieved rows: 1 allowed, 1 hidden): MaxRows is limit+1 (3), NOT IgnoreMaxRows!
            capturedProbes.length = 0;
            probeResponse = {
                Success: true,
                Results: [
                    { ID: 'ret-1', GraphConceptID: CONCEPT_ALLOWED },
                    { ID: 'ret-2', GraphConceptID: CONCEPT_HIDDEN },
                ],
                RowCount: 2,
                TotalRowCount: 2,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
            const okOut = await AIAgentContextItemPostRunViewHook(
                preParams,
                { Success: true, Results: [{ ID: 'ctx-1', EventType: 'Injected', GraphConceptID: CONCEPT_ALLOWED, GraphConcept: 'Public' }], RowCount: 1, TotalRowCount: 5, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                reader,
                pgProv,
            );
            expect(okOut.Success).toBe(true);
            expect(okOut.TotalRowCount).toBe(4); // 5 - 1 hidden Retrieved row
            expect(capturedProbes).toHaveLength(1);
            expect(capturedProbes[0].MaxRows).toBe(3);
            expect(capturedProbes[0].IgnoreMaxRows).toBeUndefined();
            expect(GetServerSecurityPredicates(capturedProbes[0])).toContain(`("EventType" = 'Retrieved' AND "GraphConceptID" IS NOT NULL)`);

            // 2. Cap overflow (3 > 2 Retrieved rows) -> FAILS CLOSED (Success: false, never truncates!)
            probeResponse = {
                Success: true,
                Results: [
                    { ID: 'ret-1', GraphConceptID: CONCEPT_ALLOWED },
                    { ID: 'ret-2', GraphConceptID: CONCEPT_ALLOWED },
                    { ID: 'ret-3', GraphConceptID: CONCEPT_HIDDEN },
                ],
                RowCount: 3,
                TotalRowCount: 3,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
            const overflowOut = await AIAgentContextItemPostRunViewHook(
                preParams,
                { Success: true, Results: [{ ID: 'ctx-1', EventType: 'Injected', GraphConceptID: CONCEPT_ALLOWED, GraphConcept: 'Public' }], RowCount: 1, TotalRowCount: 5, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                reader,
                pgProv,
            );
            expect(overflowOut.Success).toBe(false);
            expect(overflowOut.Results).toEqual([]);
            expect(overflowOut.ErrorMessage).toMatch(/maximum of 2 rows/i);

            // 2b. Finding 526: provider capped below limit + 1 (1 row returned <= 2, BUT TotalRowCount = 10 > 1) -> FAILS CLOSED!
            probeResponse = {
                Success: true,
                Results: [{ ID: 'ret-1', GraphConceptID: CONCEPT_ALLOWED }],
                RowCount: 1,
                TotalRowCount: 10,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
            const truncatedOut = await AIAgentContextItemPostRunViewHook(
                preParams,
                { Success: true, Results: [{ ID: 'ctx-1', EventType: 'Injected', GraphConceptID: CONCEPT_ALLOWED, GraphConcept: 'Public' }], RowCount: 1, TotalRowCount: 5, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                reader,
                pgProv,
            );
            expect(truncatedOut.Success).toBe(false);
            expect(truncatedOut.Results).toEqual([]);
            expect(truncatedOut.ErrorMessage).toMatch(/truncated/i);

            // 3. Probe error (Success: false) -> FAILS CLOSED (Success: false, never silently returning 0!)
            probeResponse = {
                Success: false,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 0,
                ErrorMessage: 'db connection dropped',
                UserViewRunID: '',
            };
            const errOut = await AIAgentContextItemPostRunViewHook(
                preParams,
                { Success: true, Results: [{ ID: 'ctx-1', EventType: 'Injected', GraphConceptID: CONCEPT_ALLOWED, GraphConcept: 'Public' }], RowCount: 1, TotalRowCount: 5, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                reader,
                pgProv,
            );
            expect(errOut.Success).toBe(false);
            expect(errOut.Results).toEqual([]);
            expect(errOut.ErrorMessage).toContain('db connection dropped');
        } finally {
            errSpy.mockRestore();
            if (prevLimit === undefined) {
                delete process.env[CONTEXT_ITEM_RETRIEVED_PROBE_MAX_ROWS_ENV];
            } else {
                process.env[CONTEXT_ITEM_RETRIEVED_PROBE_MAX_ROWS_ENV] = prevLimit;
            }
        }
    });
});

describe('MJAIAgentLearningCycleProposalEntityServer (Finding 421 / Frozen Test #8)', () => {
    beforeEach(() => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(makeUser('99999999-9999-4999-8999-999999999999', 'Owner'));
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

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

        // 448 & 501: Creating with ApprovalRequestID outside bind scope -> REFUSED; raw RunWithAuthority
        // without the private CanonProposalLedger creation scope -> ALSO REFUSED (Finding 501)!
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
                expect((await unauthReqCreate.ValidateAsync()).Success).toBe(false);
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

        // Opus R3-H4 + R4-M7: Create-time SetMany forgery of verification, AI review, AND ledger-meta
        // (ProposingModelID, DistinctUserCount, PromotionRoute, SourceTrustCeiling) fields MUST be rejected
        // even when field.Dirty is false on a brand-new record!
        const forgedCreate = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        forgedCreate.ContextCurrentUser = proposer;
        forgedCreate.NewRecord();
        forgedCreate.SetMany({
            Status: 'Draft',
            ProposalType: 'Create Note',
            GateProbability: 0.99,
            FalsifierVerdict: 'Passed',
            VerificationMethod: 'Counterfactual Replay',
            ReplayWinDelta: 0.85,
            CrossModelAgreementCount: 3,
            AIReviewAttemptCount: 5,
            ProposingModelID: '99990000-0000-4000-8000-000000000001',
            DistinctUserCount: 9,
            PromotionRoute: 'Approved by Policy',
            SourceTrustCeiling: 'Approved Canon',
        });
        const forgedValidation = await forgedCreate.ValidateAsync();
        expect(forgedValidation.Success).toBe(false);
        const forgedSources = forgedValidation.Errors.map((e) => e.Source);
        expect(forgedSources).toContain('GateProbability');
        expect(forgedSources).toContain('FalsifierVerdict');
        expect(forgedSources).toContain('VerificationMethod');
        expect(forgedSources).toContain('ReplayWinDelta');
        expect(forgedSources).toContain('CrossModelAgreementCount');
        expect(forgedSources).toContain('AIReviewAttemptCount');
        expect(forgedSources).toContain('ProposingModelID');
        expect(forgedSources).toContain('DistinctUserCount');
        expect(forgedSources).toContain('PromotionRoute');
        expect(forgedSources).toContain('SourceTrustCeiling');

        // Astra R4-H4 + Opus R4-M3: Non-graph ClaimHash hashes target scope ONLY (never proposer UserID),
        // so two different proposers proposing the same shared claim produce the EXACT same ClaimHash,
        // and mutating TargetAgentID on a Draft invalidates and recomputes ClaimHash!
        const otherProposer = makeUser('99990000-0000-4000-8000-000000000099', 'Other Proposer', 'User');
        const sharedAgentId = '99990000-0000-4000-8000-00000000a001';
        const otherAgentId = '99990000-0000-4000-8000-00000000a002';
        const p1Hash = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        p1Hash.ContextCurrentUser = proposer;
        p1Hash.NewRecord();
        p1Hash.Status = 'Draft';
        p1Hash.ProposalType = 'Create Note';
        p1Hash.TargetAgentID = sharedAgentId;
        p1Hash.ProblemKey = 'dream:shared-claim';
        p1Hash.Claim = 'Shared ICF affineur guideline';
        expect((await p1Hash.ValidateAsync()).Success).toBe(true);

        const p2Hash = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        p2Hash.ContextCurrentUser = otherProposer;
        p2Hash.NewRecord();
        p2Hash.Status = 'Draft';
        p2Hash.ProposalType = 'Create Note';
        p2Hash.TargetAgentID = sharedAgentId;
        p2Hash.ProblemKey = 'dream:shared-claim';
        p2Hash.Claim = 'Shared ICF affineur guideline';
        expect((await p2Hash.ValidateAsync()).Success).toBe(true);
        expect(p2Hash.ClaimHash).toBe(p1Hash.ClaimHash);

        // Draft TargetAgentID mutation recomputes ClaimHash
        const draftTargetChange = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        draftTargetChange.ContextCurrentUser = proposer;
        await draftTargetChange.LoadFromData({
            ID: '99990000-0000-4000-8000-00000000d001',
            Status: 'Draft',
            UserID: PROPOSER_ID,
            ProposalType: 'Create Note',
            TargetAgentID: sharedAgentId,
            Title: 'Shared Guideline',
            ProblemKey: 'dream:shared-claim',
            Claim: 'Shared ICF affineur guideline',
            ClaimHash: p1Hash.ClaimHash,
            ProposedPayload: '{"note":"Shared ICF affineur guideline"}',
        });
        draftTargetChange.TargetAgentID = otherAgentId;
        expect((await draftTargetChange.ValidateAsync()).Success).toBe(true);
        expect(draftTargetChange.ClaimHash).not.toBe(p1Hash.ClaimHash);

        // Astra R3-C1: Two-step atomic flow used by RecordCanonProposal — create without verification
        // fields under score-stamp scope passes create guard, then stamping InitialFalsifierVerification
        // on update under record-specific GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION passes update guard!
        const cleanDreamCreate = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        cleanDreamCreate.ContextCurrentUser = proposer;
        cleanDreamCreate.NewRecord();
        cleanDreamCreate.Status = 'Awaiting Approval';
        cleanDreamCreate.ProposalType = 'Create Note';
        cleanDreamCreate.ProblemKey = 'dream:icf-comte-c1';
        cleanDreamCreate.Claim = 'Age Comté 18 months at 12C';
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_SCORE_STAMP_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [LEARNING_CYCLE_PROPOSALS_ENTITY],
                userId: PROPOSER_ID,
            },
            async () => {
                const createRes = await cleanDreamCreate.ValidateAsync();
                expect(createRes.Errors.map((e) => `${e.Source}: ${e.Message}`)).toEqual([]);
                expect(createRes.Success).toBe(true);
            },
        );

        const stampedDream = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        stampedDream.ContextCurrentUser = proposer;
        await stampedDream.LoadFromData({
            ID: PROPOSAL_A,
            Status: 'Awaiting Approval',
            UserID: PROPOSER_ID,
            ProposalType: 'Create Note',
            Title: 'Comté Aging',
            Claim: 'Age Comté 18 months at 12C',
            ProblemKey: 'dream:icf-comte-c1',
            ClaimHash: 'b'.repeat(64),
            ProposedPayload: '{"note":"Age Comté 18 months at 12C","type":"Context"}',
            ApprovalRequestID: null,
            FalsifierVerdict: null,
            FalsifierCritique: null,
            GateProbability: null,
        });
        stampedDream.FalsifierVerdict = 'Passed';
        stampedDream.FalsifierCritique = 'Verified across independent caves';
        stampedDream.GateProbability = 0.87;
        // Without verification scope -> REFUSED
        expect((await stampedDream.ValidateAsync()).Success).toBe(false);
        // Under record-specific GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION -> ALLOWED!
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [LEARNING_CYCLE_PROPOSALS_ENTITY],
                userId: PROPOSER_ID,
                targetRecordId: PROPOSAL_A,
            },
            async () => {
                const stampRes = await stampedDream.ValidateAsync();
                expect(stampRes.Errors.map((e) => `${e.Source}: ${e.Message}`)).toEqual([]);
                expect(stampRes.Success).toBe(true);
            },
        );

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

        // Astra R5-H2: TargetAgentID, CompanyID, and ProblemKey are frozen while Awaiting Approval
        // (both ordinary entity updates AND transaction-variable bindings are refused!).
        for (const [field, nextVal] of [
            ['TargetAgentID', '90000000-0000-4000-8000-00000000a999'],
            ['CompanyID', '90000000-0000-4000-8000-00000000c999'],
            ['ProblemKey', 'dream:tampered-key'],
        ] as const) {
            const frozenProp = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
            frozenProp.ContextCurrentUser = proposer;
            await frozenProp.LoadFromData({
                ID: PROPOSAL_A,
                Status: 'Awaiting Approval',
                UserID: PROPOSER_ID,
                ProposalType: 'Create Note',
                TargetAgentID: '90000000-0000-4000-8000-00000000a001',
                CompanyID: '90000000-0000-4000-8000-00000000c001',
                Title: 'Comté Aging',
                Claim: 'Original claim',
                ProblemKey: 'dream:original-key',
                ClaimHash: 'b'.repeat(64),
                ProposedPayload: '{"note":"Original"}',
                ApprovalRequestID: REQ_1,
            });
            (frozenProp as unknown as Record<string, unknown>)[field] = nextVal;
            const ordinaryRes = await frozenProp.ValidateAsync();
            expect(ordinaryRes.Success).toBe(false);
            expect(ordinaryRes.Errors.some((e) => e.Source === field && /frozen/i.test(e.Message))).toBe(true);

            // Transaction variable binding is also refused
            const tvProp = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
            tvProp.ContextCurrentUser = proposer;
            await tvProp.LoadFromData({
                ID: PROPOSAL_A,
                Status: 'Awaiting Approval',
                UserID: PROPOSER_ID,
                ProposalType: 'Create Note',
                TargetAgentID: '90000000-0000-4000-8000-00000000a001',
                CompanyID: '90000000-0000-4000-8000-00000000c001',
                Title: 'Comté Aging',
                Claim: 'Original claim',
                ProblemKey: 'dream:original-key',
                ClaimHash: 'b'.repeat(64),
                ProposedPayload: '{"note":"Original"}',
                ApprovalRequestID: REQ_1,
            });
            tvProp.TransactionGroup = {
                Variables: [{ EntityObject: tvProp, Type: 'Use', FieldName: field }],
            } as unknown as typeof tvProp.TransactionGroup;
            const tvRes = await tvProp.ValidateAsync();
            expect(tvRes.Success).toBe(false);
            expect(tvRes.Errors.some((e) => /transaction variables/i.test(e.Message))).toBe(true);
        }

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

    it('Findings 478, 480, 481, 482, 494 & 496: stamps graph scope on create, verifies bound request in DB, blocks double settlement, blocks Draft D68 bypass, and freezes ProposalSource.ProposalID', async () => {
        const proposer = makeUser(PROPOSER_ID);
        const rejectedClaimHash = await ComputeCanonProposalClaimHash(
            'Create Canon Concept',
            GRAPH_1,
            'canon:blocked-key|Blocked rejected claim',
        );
        const provider = makeProvider([
            { ID: PROPOSAL_A, Status: 'Awaiting Approval', ApprovalRequestID: VALID_OPEN_REQ_ID },
            { ID: PROPOSAL_DRAFT, Status: 'Draft', ApprovalRequestID: null },
            { ID: '44444444-4444-4444-8444-444444444499', Status: 'Rejected', ClaimHash: rejectedClaimHash },
        ]);
        const meta = provider.EntityByName(LEARNING_CYCLE_PROPOSALS_ENTITY)!;
        const srcMeta = provider.EntityByName(LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY)!;

        // Finding 478: create with AppliedGraphConceptID and unset PrimaryScope -> server derives & stamps graph scope
        const autoScoped = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        autoScoped.ContextCurrentUser = proposer;
        autoScoped.NewRecord();
        autoScoped.Status = 'Draft';
        autoScoped.ProposalType = 'Create Canon Concept';
        autoScoped.ProblemKey = 'canon:auto-scope';
        autoScoped.Claim = 'Fresh claim';
        autoScoped.AppliedGraphConceptID = CONCEPT_ALLOWED;
        expect((await autoScoped.ValidateAsync()).Success).toBe(true);
        expect(autoScoped.PrimaryScopeEntityID).toBe(GRAPHS_ENTITY_ID);
        expect(autoScoped.PrimaryScopeRecordID).toBe(GRAPH_1);

        // Finding 496: bind scope refuses non-existent, closed ('Approved'), or non-Canon request types
        for (const badReqId of [MISSING_REQ_ID, CLOSED_REQ_ID, NON_CANON_REQ_ID]) {
            const badBind = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
            badBind.ContextCurrentUser = proposer;
            badBind.NewRecord();
            badBind.Status = 'Awaiting Approval';
            badBind.ApprovalRequestID = badReqId;
            await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: GRAPH_PROPOSAL_BIND_APPROVAL_REQUEST_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: [LEARNING_CYCLE_PROPOSALS_ENTITY],
                    operationToken: badReqId,
                },
                async () => {
                    expect((await badBind.ValidateAsync()).Success).toBe(false);
                },
            );
        }

        // Finding 480: double settlement ('Applied' -> 'Rejected', 'Applied' -> 'Applied', 'Rejected' -> 'Applied', 'Draft' -> 'Applied')
        // is REFUSED even inside GRAPH_PROPOSAL_SETTLEMENT_OPERATION!
        for (const [fromStatus, toStatus] of [
            ['Applied', 'Rejected'],
            ['Applied', 'Applied'],
            ['Rejected', 'Applied'],
            ['Draft', 'Applied'],
        ] as const) {
            const prop = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
            prop.ContextCurrentUser = proposer;
            await prop.LoadFromData({
                ID: PROPOSAL_A,
                Status: fromStatus,
                UserID: PROPOSER_ID,
                ProposalType: 'Create Canon Concept',
                Claim: 'C',
                ProblemKey: 'k',
                ClaimHash: 'a'.repeat(64),
            });
            prop.Status = toStatus;
            await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: GRAPH_PROPOSAL_SETTLEMENT_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: [LEARNING_CYCLE_PROPOSALS_ENTITY],
                    targetRecordId: PROPOSAL_A,
                },
                async () => {
                    expect((await prop.ValidateAsync()).Success).toBe(false);
                },
            );
        }

        // Finding 481: D68 dodged through a Draft -> editing claim to rejected hash AND moving Draft -> Awaiting Approval is REFUSED!
        const draftProp = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        draftProp.ContextCurrentUser = proposer;
        await draftProp.LoadFromData({
            ID: PROPOSAL_DRAFT,
            Status: 'Draft',
            UserID: PROPOSER_ID,
            ProposalType: 'Create Canon Concept',
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: GRAPH_1,
            ProblemKey: 'canon:benign-key',
            Claim: 'Benign initial draft claim',
            ClaimHash: 'b'.repeat(64),
            ApprovalRequestID: null,
        });
        draftProp.ProblemKey = 'canon:blocked-key';
        draftProp.Claim = 'Blocked rejected claim';
        draftProp.Status = 'Awaiting Approval';
        const d68Res = await draftProp.ValidateAsync();
        expect(d68Res.Success).toBe(false);
        expect(d68Res.Errors.some((e) => e.Message.includes('D68 duplicate rejection'))).toBe(true);

        // Findings 482 & 494: ProposalSource refuses changing ProposalID (moving out of frozen proposal into Draft)
        // AND refuses GRAPH_PROPOSAL_DETACH_TARGET_OPERATION with an empty targetRecordId!
        const src = new MJAIAgentLearningCycleProposalSourceEntityServer(srcMeta, provider);
        src.ContextCurrentUser = proposer;
        await src.LoadFromData({
            ID: '77777777-7777-4777-8777-777777777771',
            ProposalID: PROPOSAL_A,
            SourceGraphConceptID: CONCEPT_ALLOWED,
            SourceEntityID: null,
            SourceRecordID: null,
        });
        src.ProposalID = PROPOSAL_DRAFT;
        const moveRes = await src.ValidateAsync();
        expect(moveRes.Success).toBe(false);
        expect(moveRes.Errors.some((e) => e.Message.includes('ProposalID'))).toBe(true);

        // Reset ProposalID and attempt detach with EMPTY targetRecordId -> REFUSED (494); with matching targetRecordId -> ALLOWED!
        await src.LoadFromData({
            ID: '77777777-7777-4777-8777-777777777771',
            ProposalID: PROPOSAL_A,
            SourceGraphConceptID: CONCEPT_ALLOWED,
            SourceEntityID: null,
            SourceRecordID: null,
        });
        src.SourceGraphConceptID = null;
        src.SourceEntityID = CONCEPTS_ENTITY_ID;
        src.SourceRecordID = CONCEPT_ALLOWED;
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_DETACH_TARGET_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY],
                // No targetRecordId -> MUST be refused!
            },
            async () => {
                expect((await src.ValidateAsync()).Success).toBe(false);
            },
        );
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_DETACH_TARGET_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY],
                targetRecordId: PROPOSAL_A,
            },
            async () => {
                expect((await src.ValidateAsync()).Success).toBe(true);
            },
        );
    });

    it('Finding 589 (Slice 5.1): refuses direct client writes to ImpactLevel/ImpactInputs/ConfidenceScore/ConfidenceInputs on create & update, allowing ONLY GRAPH_PROPOSAL_SCORE_STAMP_OPERATION', async () => {
        const provider = makeProvider();
        const meta = provider.EntityByName(LEARNING_CYCLE_PROPOSALS_ENTITY)!;
        const proposer = makeUser(PROPOSER_ID);
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);

        // 1. Direct client create supplying ImpactLevel or ConfidenceScore outside server frame -> REFUSED
        const forgedCreate = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        forgedCreate.NewRecord();
        forgedCreate.ContextCurrentUser = proposer;
        forgedCreate.Status = 'Draft';
        forgedCreate.ProposalType = 'Create Canon Concept';
        forgedCreate.PrimaryScopeEntityID = GRAPHS_ENTITY_ID;
        forgedCreate.PrimaryScopeRecordID = GRAPH_1;
        forgedCreate.ImpactLevel = 'Low';
        forgedCreate.ConfidenceScore = 0.99;
        const forgedCreateRes = await forgedCreate.ValidateAsync();
        expect(forgedCreateRes.Success).toBe(false);
        expect(forgedCreateRes.Errors.some((e) => e.Source === 'ImpactLevel' && e.Message.includes('server-computed'))).toBe(true);
        expect(forgedCreateRes.Errors.some((e) => e.Source === 'ConfidenceScore' && e.Message.includes('server-computed'))).toBe(true);

        // 2. Create inside GRAPH_PROPOSAL_SCORE_STAMP_OPERATION -> ALLOWED
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_SCORE_STAMP_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [LEARNING_CYCLE_PROPOSALS_ENTITY],
                userId: PROPOSER_ID,
            },
            async () => {
                const scopedCreateRes = await forgedCreate.ValidateAsync();
                expect(scopedCreateRes.Success).toBe(true);
            },
        );

        // 3. Direct client update on Draft OR Awaiting Approval attempting to mutate ImpactLevel/ConfidenceScore -> REFUSED
        for (const status of ['Draft', 'Awaiting Approval'] as const) {
            const prop = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
            prop.ContextCurrentUser = proposer;
            await prop.LoadFromData({
                ID: PROPOSAL_A,
                Status: status,
                UserID: PROPOSER_ID,
                ProposalType: 'Create Canon Concept',
                PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
                PrimaryScopeRecordID: GRAPH_1,
                ImpactLevel: 'High',
                ImpactInputs: '{"ConceptTypeName":"Policy"}',
                ConfidenceScore: 0.45,
                ConfidenceInputs: '{"SourceTrustCeiling":"Untrusted External"}',
            });
            prop.ImpactLevel = 'Low';
            prop.ConfidenceScore = 0.98;
            const tamperRes = await prop.ValidateAsync();
            expect(tamperRes.Success).toBe(false);
            expect(tamperRes.Errors.some((e) => e.Message.includes('server-computed'))).toBe(true);

            // Pure score update inside GRAPH_PROPOSAL_SCORE_STAMP_OPERATION scoped to PROPOSAL_A -> ALLOWED
            await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: GRAPH_PROPOSAL_SCORE_STAMP_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: [LEARNING_CYCLE_PROPOSALS_ENTITY],
                    userId: PROPOSER_ID,
                    targetRecordId: PROPOSAL_A,
                },
                async () => {
                    const scopedRes = await prop.ValidateAsync();
                    expect(scopedRes.Success).toBe(true);
                },
            );
        }
    });

    it('Findings 589, 622, 623, 624, 632, 638, 639 & 651: auto-scores direct creates, rescores mutated Drafts preserving ExtractionConfidence, enforces relational concept target, locks EVERY server-only field, and binds ServerEngine source + userId', async () => {
        const provider = makeProvider();
        const meta = provider.EntityByName(LEARNING_CYCLE_PROPOSALS_ENTITY)!;
        const proposer = makeUser(PROPOSER_ID);
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);

        // 1. Finding 622: direct client create without score fields automatically computes & stamps non-null ImpactLevel/ConfidenceScore
        const directCreate = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        directCreate.NewRecord();
        directCreate.ContextCurrentUser = proposer;
        directCreate.Status = 'Draft';
        directCreate.ProposalType = 'Create Canon Concept';
        directCreate.PrimaryScopeEntityID = GRAPHS_ENTITY_ID;
        directCreate.PrimaryScopeRecordID = GRAPH_1;
        directCreate.AppliedGraphConceptID = CONCEPT_HIDDEN; // Term
        directCreate.Title = 'Direct Create Term';
        directCreate.Claim = 'Direct create must auto-score.';
        const directRes = await directCreate.ValidateAsync();
        expect(directRes.Success).toBe(true);
        // Unsourced direct client create receives fail-closed 'Untrusted External' trust ceiling -> Medium impact
        expect(directCreate.ImpactLevel).toBe('Medium');
        expect(directCreate.ConfidenceScore).not.toBeNull();
        expect(directCreate.ImpactInputs).toContain('"ConceptTypeName":"Term"');

        // 2. Finding 623: Draft Add Synonym on Term (Low) mutated to Deprecate Concept on Approved Policy + submitted to Awaiting Approval -> rescores upward!
        const draftEscalation = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        draftEscalation.ContextCurrentUser = proposer;
        await draftEscalation.LoadFromData({
            ID: PROPOSAL_DRAFT,
            Status: 'Draft',
            UserID: PROPOSER_ID,
            ProposalType: 'Add Synonym',
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: GRAPH_1,
            AppliedGraphConceptID: CONCEPT_HIDDEN,
            ProblemKey: 'canon:draft-escalation',
            Claim: 'Original low-impact synonym claim',
            ImpactLevel: 'Low',
            ImpactInputs: '{"ConceptTypeName":"Term"}',
            ConfidenceScore: 0.5,
            ConfidenceInputs: JSON.stringify({ ExtractionConfidence: 0.91 }),
        });
        draftEscalation.ProposalType = 'Deprecate Concept';
        draftEscalation.AppliedGraphConceptID = CONCEPT_ALLOWED; // Approved Policy
        draftEscalation.Status = 'Awaiting Approval';
        const escRes = await draftEscalation.ValidateAsync();
        expect(escRes.Success).toBe(true);
        expect(draftEscalation.ImpactLevel === 'High' || draftEscalation.ImpactLevel === 'Critical').toBe(true);
        expect(draftEscalation.ImpactInputs).toContain('"ConceptTypeName":"Policy"');
        expect(draftEscalation.ImpactInputs).toContain('"SupersedesApproved":true');
        // Finding 639: previously stored asserted ExtractionConfidence=0.91 survives Draft rescore!
        expect(draftEscalation.ConfidenceInputs).toContain('"ExtractionConfidence":0.91');

        // 3. Finding 624: concept-targeting ProposalType with payload-only conceptId (missing AppliedGraphConceptID) -> REFUSED
        const payloadOnly = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        payloadOnly.NewRecord();
        payloadOnly.ContextCurrentUser = proposer;
        payloadOnly.Status = 'Draft';
        payloadOnly.ProposalType = 'Revise Concept';
        payloadOnly.PrimaryScopeEntityID = GRAPHS_ENTITY_ID;
        payloadOnly.PrimaryScopeRecordID = GRAPH_1;
        payloadOnly.ProposedPayload = JSON.stringify({ conceptId: CONCEPT_ALLOWED });
        const payloadRes = await payloadOnly.ValidateAsync();
        expect(payloadRes.Success).toBe(false);
        expect(payloadRes.Errors.some((e) => e.Source === 'AppliedGraphConceptID')).toBe(true);

        // 4. Findings 589, 638 & 651: direct client writes to EVERY field in ALL_PROPOSAL_SERVER_ONLY_FIELDS -> REFUSED
        const sampleValues: Record<(typeof ALL_PROPOSAL_SERVER_ONLY_FIELDS)[number], unknown> = {
            ImpactLevel: 'Low',
            ImpactInputs: '{"tampered":true}',
            ConfidenceScore: 0.99,
            ConfidenceInputs: '{"tampered":true}',
            ProposingModelID: '11111111-1111-4111-8111-111111111198',
            SourceTrustCeiling: 'Approved Canon',
            DistinctUserCount: 99,
            CrossModelAgreementCount: 5,
            IsSingleModelOutlier: true,
            GateProbability: 0.99,
            FalsifierVerdict: 'Passed',
            FalsifierCritique: 'Forged',
            VerificationMethod: 'Counterfactual Replay',
            ReplayTrialsCount: 10,
            ReplayWinsCount: 10,
            ReplayLossesCount: 0,
            ReplayWinDelta: 1.0,
            QueryCheckPassed: true,
            VerificationEvidence: '{"forged":true}',
            AIReviewerDecision: 'Approve',
            AIReviewerModelID: '11111111-1111-4111-8111-111111111199',
            AIReviewerRationale: 'Forged rationale',
            AIReviewerConfidence: 0.99,
            AIReviewedAt: new Date(),
            AIReviewAttemptCount: 5,
            AIReviewState: 'Failed',
            AIReviewLastError: 'Forged error',
            ReviewBrief: '{"forged":true}',
            ReviewByDate: new Date(),
            PromotionRoute: 'Approved by Policy',
            HumanOverruleReason: 'Forged overrule',
            GeneratorMetadata: '{"proposingModelVendor":"SpoofedVendor"}',
        };
        for (const fieldName of ALL_PROPOSAL_SERVER_ONLY_FIELDS) {
            const tamperOne = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
            tamperOne.ContextCurrentUser = proposer;
            await tamperOne.LoadFromData({
                ID: PROPOSAL_A,
                Status: 'Awaiting Approval',
                UserID: PROPOSER_ID,
                ProposalType: 'Create Canon Concept',
                PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
                PrimaryScopeRecordID: GRAPH_1,
            });
            const f = tamperOne.GetFieldByName(fieldName);
            expect(f).toBeDefined();
            f!.Value = sampleValues[fieldName];
            const res = await tamperOne.ValidateAsync();
            expect(res.Success).toBe(false);
            expect(res.Errors.some((e) => e.Source === fieldName)).toBe(true);
        }

        // 5. Finding 632: mismatched userId or non-ServerEngine source on AI review stamp frame -> REFUSED
        const aiStamp = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        aiStamp.ContextCurrentUser = proposer;
        await aiStamp.LoadFromData({
            ID: PROPOSAL_A,
            Status: 'Awaiting Approval',
            UserID: PROPOSER_ID,
            ProposalType: 'Create Canon Concept',
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: GRAPH_1,
        });
        aiStamp.AIReviewerDecision = 'Approve';
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [LEARNING_CYCLE_PROPOSALS_ENTITY],
                userId: READER_ID, // Wrong user!
                targetRecordId: PROPOSAL_A,
            },
            async () => {
                expect((await aiStamp.ValidateAsync()).Success).toBe(false);
            },
        );
    });

    it('Finding 657 & 665: locks proposal sources to initial server creation on unreviewed proposals only and fails loudly on corrupt ConfidenceInputs JSON', async () => {
        const provider = makeProvider([
            { ID: PROPOSAL_DRAFT, Status: 'Draft', AIReviewerDecision: null, AIReviewedAt: null },
            { ID: PROPOSAL_A, Status: 'Awaiting Approval', AIReviewerDecision: 'Approve', AIReviewedAt: new Date() },
        ]);
        const propMeta = provider.EntityByName(LEARNING_CYCLE_PROPOSALS_ENTITY)!;
        const srcMeta = provider.EntityByName(LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY)!;
        const proposer = makeUser(PROPOSER_ID);
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);

        // 1. Direct client create on Proposal Sources is REFUSED even when parent proposal is Draft
        const directSrc = new MJAIAgentLearningCycleProposalSourceEntityServer(srcMeta, provider);
        directSrc.NewRecord();
        directSrc.ContextCurrentUser = proposer;
        directSrc.ProposalID = PROPOSAL_DRAFT;
        directSrc.SourceEntityID = 'e-chunks';
        directSrc.SourceRecordID = 'cc-draft-1';
        expect((await directSrc.ValidateAsync()).Success).toBe(false);

        // 2. Scoped initial create on unreviewed Draft proposal SUCCEEDS
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_CREATE_INITIAL_SOURCES_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY],
                targetRecordId: PROPOSAL_DRAFT,
            },
            async () => {
                expect((await directSrc.ValidateAsync()).Success).toBe(true);
            },
        );

        // 3. Scoped initial create on already AI-reviewed proposal is REFUSED
        const lateSrc = new MJAIAgentLearningCycleProposalSourceEntityServer(srcMeta, provider);
        lateSrc.NewRecord();
        lateSrc.ContextCurrentUser = proposer;
        lateSrc.ProposalID = PROPOSAL_A;
        lateSrc.SourceEntityID = 'e-chunks';
        lateSrc.SourceRecordID = 'cc-draft-1';
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_CREATE_INITIAL_SOURCES_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY],
                targetRecordId: PROPOSAL_A,
            },
            async () => {
                expect((await lateSrc.ValidateAsync()).Success).toBe(false);
            },
        );

        // 4. Direct client update on saved Proposal Source (outside detach scope) is REFUSED
        const updateSrc = new MJAIAgentLearningCycleProposalSourceEntityServer(srcMeta, provider);
        updateSrc.ContextCurrentUser = proposer;
        await updateSrc.LoadFromData({
            ID: 'ps-draft-1',
            ProposalID: PROPOSAL_DRAFT,
            SourceEntityID: 'e-chunks',
            SourceRecordID: 'cc-draft-1',
        });
        updateSrc.SourceRecordID = 'cc-tampered';
        expect((await updateSrc.ValidateAsync()).Success).toBe(false);

        // 5. Finding 665: corrupt ConfidenceInputs JSON on Draft rescore logs and throws loudly
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const corruptDraft = new MJAIAgentLearningCycleProposalEntityServer(propMeta, provider);
        corruptDraft.ContextCurrentUser = proposer;
        await corruptDraft.LoadFromData({
            ID: PROPOSAL_DRAFT,
            Status: 'Draft',
            UserID: PROPOSER_ID,
            ProposalType: 'Add Synonym',
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: GRAPH_1,
            AppliedGraphConceptID: CONCEPT_HIDDEN,
            ProblemKey: 'canon:corrupt-conf',
            Claim: 'Claim',
            ConfidenceInputs: '{corrupt-json',
        });
        corruptDraft.ProposalType = 'Deprecate Concept';
        corruptDraft.Status = 'Awaiting Approval';
        const corruptRes = await corruptDraft.ValidateAsync();
        expect(corruptRes.Success).toBe(false);
        expect(corruptRes.Errors[0]?.Message).toMatch(/stored ConfidenceInputs JSON is corrupt/i);
        expect(errSpy).toHaveBeenCalled();
    });

    it('Findings 676 & 702: Draft rescore call site checks source readability as proposal UserID, never the saving steward', async () => {
        const provider = makeProvider([{ ID: PROPOSAL_DRAFT, Status: 'Draft', AIReviewerDecision: null, AIReviewedAt: null }]);
        const propMeta = provider.EntityByName(LEARNING_CYCLE_PROPOSALS_ENTITY)!;
        const steward = makeUser(APPROVER_ID, 'Owner');
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);
        // Approver CAN read the chunk, but proposer (PROPOSER_ID) is DENIED!
        const visSpy = vi.spyOn(CoreModule, 'ResolveVisibility').mockImplementation(async (refs, user, opts) => {
            const prov = opts?.Provider!;
            const map = new Map<string, CoreModule.VisibilityDecision>();
            const allowed = user.ID.toLowerCase() === APPROVER_ID.toLowerCase();
            for (const r of refs) {
                map.set(CoreModule.FormatVisibilityNodeKey(r, prov), {
                    Node: r,
                    Outcome: allowed ? 'Allowed' : 'Denied',
                    DecidingStep: 'Rule',
                    Reason: allowed ? 'steward-allowed' : 'proposer-denied',
                });
            }
            return map;
        });
        try {
            const draft = new MJAIAgentLearningCycleProposalEntityServer(propMeta, provider);
            draft.ContextCurrentUser = steward;
            await draft.LoadFromData({
                ID: PROPOSAL_DRAFT,
                Status: 'Draft',
                UserID: PROPOSER_ID,
                ProposalType: 'Create Canon Concept',
                PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
                PrimaryScopeRecordID: GRAPH_1,
                AppliedGraphConceptID: CONCEPT_HIDDEN,
                ProblemKey: 'canon:rescore-676',
                Claim: 'Claim owned by proposer',
            });
            draft.ProposedPayload = JSON.stringify({ graphId: GRAPH_1, editedBy: 'steward' });
            const res = await draft.ValidateAsync();
            expect(res.Success).toBe(true);
            // Readability MUST have been checked as PROPOSER_ID (denied), NEVER steward (allowed)!
            expect(visSpy).toHaveBeenCalled();
            expect(visSpy.mock.calls.every((call) => call[1].ID.toLowerCase() === PROPOSER_ID.toLowerCase())).toBe(true);
            expect(draft.SourceTrustCeiling).toBe('Untrusted External');
        } finally {
            visSpy.mockRestore();
        }
    });

    it('Slice 5 (1333): refuses TransactionVariable Use binding on SamplerStrategy', async () => {
        const provider = makeProvider([
            { ID: PROPOSAL_DRAFT, UserID: PROPOSER_ID, Status: 'Draft', AIReviewerDecision: null, AIReviewedAt: null },
        ]);
        const propMeta = provider.EntityByName(LEARNING_CYCLE_PROPOSALS_ENTITY)!;
        const proposer = makeUser(PROPOSER_ID, 'User');
        const entity = new MJAIAgentLearningCycleProposalEntityServer(propMeta, provider);
        entity.ContextCurrentUser = proposer;
        entity.NewRecord();
        entity.ProposalType = 'Create Canon Concept';
        entity.Status = 'Draft';
        entity.Title = 'TxVar attack';
        entity.Claim = 'TxVar claim';
        entity.ProblemKey = 'canon:txvar-block';
        const txVar = new TransactionVariable(
            'tv_SamplerStrategy',
            entity as unknown as ConstructorParameters<typeof TransactionVariable>[1],
            'SamplerStrategy',
            'Use',
            'SamplerStrategy',
        );
        entity.TransactionGroup = {
            Variables: [txVar],
            PendingTransactions: [{ BaseEntity: entity }],
        } as unknown as typeof entity.TransactionGroup;
        const valRes = await entity.ValidateAsync();
        expect(valRes.Success).toBe(false);
        expect(valRes.Errors.some((e) => /transaction variables/i.test(e.Message))).toBe(true);
        const saveOk = await entity.Save({ SkipAsyncValidation: true });
        expect(saveOk).toBe(false);
        expect(String(entity.LatestResult?.CompleteMessage ?? '')).toMatch(/transaction variables/i);
    });

    it('Decision A69 (Findings 1231 & 1237): blanks ALL text fields and ProposedPayload judge text on Proposed and Rejected contradiction proposals AND Contradicts edges unless reader sees BOTH concepts', async () => {
        const EDGE_CONTRADICTS = 'eeeeeeee-1111-4111-8111-000000001231';
        const CONCEPT_PUBLIC = 'cccccccc-1111-4111-8111-000000001231';
        const CONCEPT_RESTRICTED = 'cccccccc-2222-4222-8222-000000001231';
        const PROPOSAL_CONTRADICTION = 'dddddddd-1111-4111-8111-000000001231';
        const EDGES_ENTITY_ID_LOCAL = 'eeeeeeee-0000-4000-8000-000000000001';
        const PROPOSALS_ENTITY_ID_LOCAL = 'ffffffff-0000-4000-8000-000000000001';
        const SECRET_CONCEPT_NAME = 'Secret Executive Note';
        const SECRET_JUDGE_REASON = 'Secret Executive Note states confidential override details.';
        const SECRET_AUTH_NOTE = 'Board Policy supersedes Secret Executive Note clause.';

        const ents: EntityInfo[] = [
            { ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs', BaseView: 'vwGraphs' } as EntityInfo,
            { ID: CONCEPTS_ENTITY_ID, Name: 'MJ: Graph Concepts', BaseView: 'vwGraphConcepts' } as EntityInfo,
            { ID: EDGES_ENTITY_ID_LOCAL, Name: 'MJ: Graph Edges', BaseView: 'vwGraphEdges' } as EntityInfo,
            { ID: PROPOSALS_ENTITY_ID_LOCAL, Name: LEARNING_CYCLE_PROPOSALS_ENTITY, BaseView: 'vwAIAgentLearningCycleProposals' } as EntityInfo,
        ];

        const baseProposalRow = {
            ID: PROPOSAL_CONTRADICTION,
            UserID: PROPOSER_ID,
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: GRAPH_1,
            AppliedGraphConceptID: null,
            AppliedGraphEdgeID: EDGE_CONTRADICTS,
            AppliedGraphConcept: null,
            ProposalType: 'Resolve Graph Contradiction',
            ProblemKey: 'canon:contradiction:test-pair',
            Title: `Contradiction: Public Policy vs ${SECRET_CONCEPT_NAME}`,
            Claim: SECRET_JUDGE_REASON,
            Rationale: `Vector-neighbor sweep conflict. Authority note: ${SECRET_AUTH_NOTE}`,
            ReviewBrief: `Review conflict involving ${SECRET_CONCEPT_NAME}`,
            AIReviewerRationale: `AI noted ${SECRET_JUDGE_REASON}`,
            HumanOverruleReason: `Overrule quoting ${SECRET_CONCEPT_NAME}`,
            ProblemSummary: `Summary quoting ${SECRET_CONCEPT_NAME}`,
            ProposedPayload: JSON.stringify({
                proposalKind: 'ResolveGraphContradiction',
                graphId: GRAPH_1,
                edgeId: EDGE_CONTRADICTS,
                edgeTypeName: 'Contradicts',
                sourceEntityId: CONCEPTS_ENTITY_ID,
                sourceRecordId: CONCEPT_PUBLIC,
                targetEntityId: CONCEPTS_ENTITY_ID,
                targetRecordId: CONCEPT_RESTRICTED,
                weight: 0.9,
                confidence: 0.95,
                similarity: 0.88,
                description: SECRET_JUDGE_REASON,
                higherAuthorityNote: SECRET_AUTH_NOTE,
            }),
        };

        let edgeStatusForTest: 'Proposed' | 'Rejected' = 'Proposed';
        const provider = {
            ProviderType: CoreModule.ProviderType.Database,
            PlatformKey: 'sqlserver',
            ConfigData: { MJCoreSchemaName: '__mj' },
            Authorizations: [],
            Roles: [],
            CurrentUser: undefined,
            Entities: ents,
            EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            EntityByID: (id: string) => ents.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
            QuoteIdentifier: (n: string) => `[${n}]`,
            QuoteSchemaAndView: (s: string, o: string) => `[${s}].[${o}]`,
            BuildParameterPlaceholder: (idx: number) => `@p${idx}`,
            ExecuteSQL: async () => [],
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                if (params.EntityName === 'MJ: Graph Edges') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: EDGE_CONTRADICTS,
                                GraphID: GRAPH_1,
                                Status: edgeStatusForTest,
                                EdgeType: 'Contradicts',
                                SourceEntityID: CONCEPTS_ENTITY_ID,
                                SourceRecordID: CONCEPT_PUBLIC,
                                TargetEntityID: CONCEPTS_ENTITY_ID,
                                TargetRecordID: CONCEPT_RESTRICTED,
                            },
                        ],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            RunViews: async (paramsList: RunViewParams[]): Promise<RunViewResult[]> =>
                Promise.all(paramsList.map((p) => provider.RunView(p))),
        };
        Object.setPrototypeOf(provider, DatabaseProviderBase.prototype);

        const approverUser = makeUser(APPROVER_ID, 'User');
        const fullReaderUser = makeUser('99999999-9999-4999-8999-000000001231', 'User');

        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
        vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
        const visSpy = vi.spyOn(CoreModule, 'ResolveVisibility').mockImplementation(async (refs, user, opts) => {
            const prov = opts?.Provider!;
            const map = new Map<string, CoreModule.VisibilityDecision>();
            for (const r of refs) {
                const isRestricted = r.RecordID.toLowerCase() === CONCEPT_RESTRICTED.toLowerCase();
                const allowed = user.ID.toLowerCase() === fullReaderUser.ID.toLowerCase() || !isRestricted;
                map.set(CoreModule.FormatVisibilityNodeKey(r, prov), {
                    Node: r,
                    Outcome: allowed ? 'Allowed' : 'Denied',
                    DecidingStep: 'Rule',
                    Reason: allowed ? 'visible' : 'restricted-concept',
                });
            }
            return map;
        });

        try {
            // 1. Test Proposed, Approved, Provisional, AND Rejected contradiction proposals (Findings 1237 & 1257):
            for (const status of ['Proposed', 'Approved', 'Provisional', 'Rejected'] as const) {
                edgeStatusForTest = status;
                const resPartial = await CanonProposalPostRunViewHook(
                    { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ResultType: 'simple' },
                    { Success: true, Results: [{ ...baseProposalRow }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                    approverUser,
                    provider as unknown as IMetadataProvider,
                );
                expect(resPartial.Success).toBe(true);
                expect(resPartial.Results).toHaveLength(1);
                const partialRow = resPartial.Results[0] as Record<string, unknown>;
                expect(partialRow['ID']).toBe(PROPOSAL_CONTRADICTION);
                expect(partialRow['Title']).toBeNull();
                expect(partialRow['Claim']).toBeNull();
                expect(partialRow['Rationale']).toBeNull();
                expect(partialRow['ReviewBrief']).toBeNull();
                expect(partialRow['AIReviewerRationale']).toBeNull();
                expect(partialRow['HumanOverruleReason']).toBeNull();
                expect(partialRow['ProblemSummary']).toBeNull();
                const payloadObj = JSON.parse(String(partialRow['ProposedPayload'])) as Record<string, unknown>;
                expect(payloadObj['edgeId']).toBe(EDGE_CONTRADICTS);
                expect(payloadObj['description']).toBeUndefined();
                expect(payloadObj['higherAuthorityNote']).toBeUndefined();
                const serializedRow = JSON.stringify(partialRow);
                expect(serializedRow).not.toContain(SECRET_CONCEPT_NAME);
                expect(serializedRow).not.toContain(SECRET_JUDGE_REASON);
                expect(serializedRow).not.toContain(SECRET_AUTH_NOTE);

                // Reader who sees BOTH endpoints gets full text intact.
                const resFull = await CanonProposalPostRunViewHook(
                    { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ResultType: 'simple' },
                    { Success: true, Results: [{ ...baseProposalRow }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                    fullReaderUser,
                    provider as unknown as IMetadataProvider,
                );
                expect(resFull.Success).toBe(true);
                expect(resFull.Results).toHaveLength(1);
                const fullRow = resFull.Results[0] as Record<string, unknown>;
                expect(fullRow['Title']).toBe(baseProposalRow.Title);
                expect(fullRow['Claim']).toBe(baseProposalRow.Claim);
                expect(fullRow['Rationale']).toBe(baseProposalRow.Rationale);
            }

            // 2. Contradicts edge itself (Finding 1237): Description & Attributes free text blanked when one concept is hidden!
            const rawEdgeRow = {
                ID: EDGE_CONTRADICTS,
                GraphID: GRAPH_1,
                Status: 'Rejected',
                EdgeType: 'Contradicts',
                SourceEntityID: CONCEPTS_ENTITY_ID,
                SourceRecordID: CONCEPT_PUBLIC,
                TargetEntityID: CONCEPTS_ENTITY_ID,
                TargetRecordID: CONCEPT_RESTRICTED,
                Description: SECRET_JUDGE_REASON,
                Attributes: JSON.stringify({
                    similarity: 0.88,
                    higherAuthorityNote: SECRET_AUTH_NOTE,
                    priorRejections: [{ reviewedAt: '2026-12-04T00:00:00Z', previousDescription: SECRET_JUDGE_REASON }],
                }),
            };
            const edgePartial = await GraphEdgeContradictionPostRunViewHook(
                { EntityName: 'MJ: Graph Edges', ResultType: 'simple' },
                { Success: true, Results: [{ ...rawEdgeRow }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                approverUser,
                provider as unknown as IMetadataProvider,
            );
            expect(edgePartial.Success).toBe(true);
            expect(edgePartial.Results).toHaveLength(1);
            const redactedEdge = edgePartial.Results[0] as Record<string, unknown>;
            expect(redactedEdge['Description']).toBeNull();
            const serializedEdge = JSON.stringify(redactedEdge);
            expect(serializedEdge).not.toContain(SECRET_JUDGE_REASON);
            expect(serializedEdge).not.toContain(SECRET_AUTH_NOTE);
            const redactedAttrs = JSON.parse(String(redactedEdge['Attributes'])) as Record<string, unknown>;
            expect(redactedAttrs['similarity']).toBe(0.88);
            expect(redactedAttrs['higherAuthorityNote']).toBeUndefined();

            // Full reader sees edge Description & higherAuthorityNote intact.
            const edgeFull = await GraphEdgeContradictionPostRunViewHook(
                { EntityName: 'MJ: Graph Edges', ResultType: 'simple' },
                { Success: true, Results: [{ ...rawEdgeRow }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                fullReaderUser,
                provider as unknown as IMetadataProvider,
            );
            expect((edgeFull.Results[0] as Record<string, unknown>)['Description']).toBe(SECRET_JUDGE_REASON);

            // 3. Finding 1251: failed MJ: Graph Edge Types lookup fails closed (redacts row missing EdgeType name)
            const failingEdgeTypeProvider = {
                ...provider,
                RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                    if (params.EntityName === 'MJ: Graph Edge Types') {
                        return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: 'DB down', UserViewRunID: '' };
                    }
                    return provider.RunView(params);
                },
            };
            Object.setPrototypeOf(failingEdgeTypeProvider, DatabaseProviderBase.prototype);
            const rowWithoutEdgeTypeName = { ...rawEdgeRow, EdgeType: null, EdgeTypeID: 'C0000000-0000-4000-8000-000000001251' };
            const failedTypeRes = await GraphEdgeContradictionPostRunViewHook(
                { EntityName: 'MJ: Graph Edges', ResultType: 'simple' },
                { Success: true, Results: [rowWithoutEdgeTypeName], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                fullReaderUser,
                failingEdgeTypeProvider as unknown as IMetadataProvider,
            );
            expect((failedTypeRes.Results[0] as Record<string, unknown>)['Description']).toBeNull();
            expect(JSON.stringify(failedTypeRes.Results[0])).not.toContain(SECRET_AUTH_NOTE);

            // 4. Finding 1255: non-concept endpoint (e.g. MJ: Content Item Chunks) enforces visibility on BOTH actual endpoints
            const CHUNKS_ENTITY_ID = '33333333-3333-4333-8333-000000001255';
            const CHUNK_PUBLIC = 'CCCCCCCC-CCCC-4CCC-8CCC-000000000001';
            const chunkProvider = {
                ...provider,
                EntityByID: (id: string) => {
                    if (id.toLowerCase() === CONCEPTS_ENTITY_ID.toLowerCase()) return { ID: CONCEPTS_ENTITY_ID, Name: 'MJ: Graph Concepts' };
                    if (id.toLowerCase() === CHUNKS_ENTITY_ID.toLowerCase()) return { ID: CHUNKS_ENTITY_ID, Name: 'MJ: Content Item Chunks' };
                    return undefined;
                },
                Entities: [
                    { ID: CONCEPTS_ENTITY_ID, Name: 'MJ: Graph Concepts' },
                    { ID: CHUNKS_ENTITY_ID, Name: 'MJ: Content Item Chunks' },
                ],
            };
            Object.setPrototypeOf(chunkProvider, DatabaseProviderBase.prototype);
            const chunkAnchoredEdge = {
                ...rawEdgeRow,
                SourceEntityID: CONCEPTS_ENTITY_ID,
                SourceRecordID: CONCEPT_PUBLIC,
                TargetEntityID: CHUNKS_ENTITY_ID,
                TargetRecordID: CHUNK_PUBLIC,
            };
            const chunkVisibleRes = await GraphEdgeContradictionPostRunViewHook(
                { EntityName: 'MJ: Graph Edges', ResultType: 'simple' },
                { Success: true, Results: [chunkAnchoredEdge], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                approverUser,
                chunkProvider as unknown as IMetadataProvider,
            );
            // approverUser can see BOTH CONCEPT_PUBLIC and CHUNK_PUBLIC -> NOT redacted!
            expect((chunkVisibleRes.Results[0] as Record<string, unknown>)['Description']).toBe(SECRET_JUDGE_REASON);

            const unresolvedEndpointEdge = { ...chunkAnchoredEdge, TargetEntityID: '99999999-9999-4999-8999-999999999999' };
            const unresolvedRes = await GraphEdgeContradictionPostRunViewHook(
                { EntityName: 'MJ: Graph Edges', ResultType: 'simple' },
                { Success: true, Results: [unresolvedEndpointEdge], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                approverUser,
                chunkProvider as unknown as IMetadataProvider,
            );
            // Unresolved entity fails closed (redacted)
            expect((unresolvedRes.Results[0] as Record<string, unknown>)['Description']).toBeNull();

            // 5. Findings 1248 & 1257: BaseEntity direct load (InnerLoad) + RunView(entity_object) redaction marks entity,
            // refuses client edit to redacted fields, hydrates unredacted stored text for server save, and re-redacts after save!
            const makeMockEntity = (initial: Record<string, unknown>) => {
                const fields = new Map<string, { Name: string; Value: unknown; OldValue: unknown; Dirty: boolean; ReadOnly: boolean; IsVirtual: boolean; ResetOldValue: () => void; ResetNeverSetFlag: () => void }>();
                for (const [k, v] of Object.entries(initial)) {
                    const f = {
                        Name: k,
                        Value: v,
                        OldValue: v,
                        get Dirty() { return this.Value !== this.OldValue; },
                        ReadOnly: false,
                        IsVirtual: false,
                        ResetOldValue() { this.OldValue = this.Value; },
                        ResetNeverSetFlag() {},
                    };
                    fields.set(k.toLowerCase(), f);
                }
                const ent = Object.create(CoreModule.BaseEntity.prototype) as CoreModule.BaseEntity;
                Object.defineProperty(ent, 'GetFieldByName', {
                    value: (name: string) => fields.get(name.toLowerCase()) ?? null,
                });
                Object.defineProperty(ent, 'Fields', { value: Array.from(fields.values()) });
                return ent;
            };

            const edgeEntity = makeMockEntity({ ...rawEdgeRow });
            const directLoadOk = await EnforceGraphEdgeContradictionDirectLoadVisibility(
                edgeEntity,
                approverUser,
                provider as unknown as IMetadataProvider,
            );
            expect(directLoadOk).toBe(true);
            expect(IsGraphEdgeRedactedOnLoad(edgeEntity)).toBe(true);
            expect(edgeEntity.GetFieldByName('Description')?.Value).toBeNull();
            expect(JSON.stringify(edgeEntity.GetFieldByName('Attributes')?.Value)).not.toContain(SECRET_AUTH_NOTE);

            // Editing redacted Description is refused
            edgeEntity.GetFieldByName('Description')!.Value = 'tampered';
            expect(CheckRedactedGraphEdgeClientEditError(edgeEntity)).not.toBeNull();
            edgeEntity.GetFieldByName('Description')!.Value = null;
            edgeEntity.GetFieldByName('Description')!.ResetOldValue();
            expect(CheckRedactedGraphEdgeClientEditError(edgeEntity)).toBeNull();

            // Hydrating for save restores FULL unredacted Description & Attributes from DB as system user
            const sysUser = makeUser('00000000-0000-4000-8000-000000000001', 'Owner');
            const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
            try {
                const hydrateProvider = {
                    ...provider,
                    RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                        if (params.EntityName === 'MJ: Graph Edges') {
                            return { Success: true, Results: [{ ...rawEdgeRow }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                        }
                        if (params.EntityName === LEARNING_CYCLE_PROPOSALS_ENTITY) {
                            return { Success: true, Results: [{ ...baseProposalRow }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                        }
                        return provider.RunView(params);
                    },
                };
                Object.setPrototypeOf(hydrateProvider, DatabaseProviderBase.prototype);
                const err = await HydrateUnredactedGraphEdgeFieldsForSaveAsync(edgeEntity, hydrateProvider as unknown as IMetadataProvider);
                expect(err).toBeNull();
                expect(edgeEntity.GetFieldByName('Description')?.Value).toBe(SECRET_JUDGE_REASON);
                expect(String(edgeEntity.GetFieldByName('Attributes')?.Value)).toContain(SECRET_AUTH_NOTE);
                // Re-redacting after save restores A69 in-memory redaction
                ReapplyRestrictedContradictionEdgeRedaction(edgeEntity);
                expect(edgeEntity.GetFieldByName('Description')?.Value).toBeNull();
                expect(String(edgeEntity.GetFieldByName('Attributes')?.Value)).not.toContain(SECRET_AUTH_NOTE);

                // Same end-to-end check on Proposal entity (RunView entity_object -> redacted -> hydrate -> re-redact)
                const propEntity = makeMockEntity({ ...baseProposalRow });
                const propObjRes = await CanonProposalPostRunViewHook(
                    { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ResultType: 'entity_object' },
                    { Success: true, Results: [propEntity], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                    approverUser,
                    provider as unknown as IMetadataProvider,
                );
                expect(propObjRes.Results).toHaveLength(1);
                expect(IsProposalRedactedOnLoad(propEntity)).toBe(true);
                expect(propEntity.GetFieldByName('Title')?.Value).toBeNull();
                expect(String(propEntity.GetFieldByName('ProposedPayload')?.Value)).not.toContain(SECRET_AUTH_NOTE);
                propEntity.GetFieldByName('Title')!.Value = 'tampered';
                expect(CheckRedactedProposalClientEditError(propEntity)).not.toBeNull();
                propEntity.GetFieldByName('Title')!.Value = null;
                propEntity.GetFieldByName('Title')!.ResetOldValue();
                const propErr = await HydrateUnredactedProposalFieldsForSaveAsync(propEntity, hydrateProvider as unknown as IMetadataProvider);
                expect(propErr).toBeNull();
                expect(propEntity.GetFieldByName('Title')?.Value).toBe(baseProposalRow.Title);
                expect(String(propEntity.GetFieldByName('ProposedPayload')?.Value)).toContain(SECRET_AUTH_NOTE);
                ReapplyRestrictedContradictionProposalRedaction(propEntity);
                expect(propEntity.GetFieldByName('Title')?.Value).toBeNull();
                expect(String(propEntity.GetFieldByName('ProposedPayload')?.Value)).not.toContain(SECRET_AUTH_NOTE);

                // RunView entity_object on MJ: Graph Edges also redacts in place
                const edgeEntityObj = makeMockEntity({ ...rawEdgeRow });
                await GraphEdgeContradictionPostRunViewHook(
                    { EntityName: 'MJ: Graph Edges', ResultType: 'entity_object' },
                    { Success: true, Results: [edgeEntityObj], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                    approverUser,
                    provider as unknown as IMetadataProvider,
                );
                expect(IsGraphEdgeRedactedOnLoad(edgeEntityObj)).toBe(true);
                expect(edgeEntityObj.GetFieldByName('Description')?.Value).toBeNull();
            } finally {
                sysSpy.mockRestore();
            }
        } finally {
            visSpy.mockRestore();
        }
    });

    it('Finding 1256 (A69 + A50): SettleCanonProposal reveals blind review & persists HumanOverruleReason in DB while keeping caller redacted copy sanitized', async () => {
        const EDGE_ID = 'eeeeeeee-1256-4111-8111-000000001256';
        const PROP_ID = 'dddddddd-1256-4111-8111-000000001256';
        const CONCEPT_PUB = 'cccccccc-1111-4111-8111-000000001256';
        const CONCEPT_PRIV = 'cccccccc-2222-4222-8222-000000001256';
        const SECRET_CONCEPT = 'Executive Acquisition Window';
        const SECRET_REASON = 'Executive Acquisition Window mandates confidential 72h blackout.';
        const SECRET_AI_RATIONALE = 'AI recommends approving contradiction citing Executive Acquisition Window clause.';
        const SECRET_CASE_FOR = 'Confidential merger clause triggers blackout.';
        const SECRET_CASE_AGAINST = 'Retail team uses 14-day public notice window.';
        const HUMAN_OVERRULE_TEXT = 'Overruling blind AI Approve verdict based on updated board waiver.';

        const propEntInfo = buildProposalEntityInfo();
        propEntInfo.Fields.push(
            new EntityFieldInfo({ ID: 'fp47', EntityID: 'e-prop', Name: 'SamplerStrategy', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 47, AllowUpdateAPI: true, AllowsNull: true }),
            new EntityFieldInfo({ ID: 'fp48', EntityID: 'e-prop', Name: 'Rationale', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 48, AllowUpdateAPI: true, AllowsNull: true }),
        );
        const edgeEntInfo = new EntityInfo({
            ID: 'eeeeeeee-0000-4000-8000-000000001256',
            Name: 'MJ: Graph Edges',
            BaseTable: 'GraphEdge',
            BaseView: 'vwGraphEdges',
            Fields: [
                { ID: 'fe1', EntityID: 'eeeeeeee-0000-4000-8000-000000001256', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                { ID: 'fe2', EntityID: 'eeeeeeee-0000-4000-8000-000000001256', Name: 'GraphID', Type: 'uniqueidentifier', Sequence: 2 },
                { ID: 'fe3', EntityID: 'eeeeeeee-0000-4000-8000-000000001256', Name: 'Status', Type: 'nvarchar', Sequence: 3 },
            ],
        });
        const ents = [
            new EntityInfo({ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs', BaseTable: 'Graph', BaseView: 'vwGraphs' }),
            new EntityInfo({ ID: CONCEPTS_ENTITY_ID, Name: 'MJ: Graph Concepts', BaseTable: 'GraphConcept', BaseView: 'vwGraphConcepts' }),
            edgeEntInfo,
            propEntInfo,
            new EntityInfo({ ID: 'e-psrc-1256', Name: LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY, BaseTable: 'AIAgentLearningCycleProposalSource', BaseView: 'vwAIAgentLearningCycleProposalSources' }),
            new EntityInfo({ ID: 'e-blind-1256', Name: PROPOSAL_BLIND_REVIEW_ENTITY, BaseTable: 'AIAgentProposalBlindReview', BaseView: 'vwAIAgentProposalBlindReviews' }),
        ];

        const blindedReviewBrief = JSON.stringify({
            Version: 1,
            ProposalID: PROP_ID,
            ProposalType: 'Resolve Graph Contradiction',
            Title: `Contradicts: Public Policy <-> ${SECRET_CONCEPT}`,
            Claim: SECRET_REASON,
            TargetSummary: `Graph -> Edge ${EDGE_ID}`,
            EvidenceLinks: [],
            Dependents: [],
            IsRecommendationHidden: true,
            Recommendation: null,
            DisplayedRecommendation: null,
        });
        const storedProposalDb: Record<string, unknown> = {
            ID: PROP_ID,
            Status: 'Awaiting Approval',
            ProposalType: 'Resolve Graph Contradiction',
            SamplerStrategy: 'Contradiction Sweep',
            UserID: PROPOSER_ID,
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: GRAPH_1,
            Title: `Contradicts: Public Policy <-> ${SECRET_CONCEPT}`,
            Claim: SECRET_REASON,
            Rationale: `Contradiction sweep conflict involving ${SECRET_CONCEPT}.`,
            AppliedGraphConceptID: null,
            AppliedGraphEdgeID: EDGE_ID,
            ApprovalRequestID: null,
            SourceTrustCeiling: 'Approved Canon',
            DistinctUserCount: 1,
            ProposingModelID: '99999999-0000-4000-8000-000000000001',
            AIReviewerModelID: '99999999-0000-4000-8000-000000000002',
            AIReviewerDecision: null,
            AIReviewerRationale: null,
            AIReviewerConfidence: null,
            AIReviewedAt: '2026-12-06T00:00:00Z',
            AIReviewAttemptCount: 1,
            AIReviewState: 'Completed',
            ReviewBrief: blindedReviewBrief,
            HumanOverruleReason: null,
            CrossModelAgreementCount: 0,
            IsSingleModelOutlier: false,
            VerificationMethod: 'Manual Only',
            ReplayTrialsCount: 0,
            ReplayWinsCount: 0,
            ReplayLossesCount: 0,
            ProposedPayload: JSON.stringify({
                proposalKind: 'ResolveGraphContradiction',
                graphId: GRAPH_1,
                edgeId: EDGE_ID,
                sourceEntityId: CONCEPTS_ENTITY_ID,
                sourceRecordId: CONCEPT_PUB,
                targetEntityId: CONCEPTS_ENTITY_ID,
                targetRecordId: CONCEPT_PRIV,
                description: SECRET_REASON,
                higherAuthorityNote: SECRET_CONCEPT,
            }),
        };
        const storedEdgeDb: Record<string, unknown> = {
            ID: EDGE_ID,
            GraphID: GRAPH_1,
            Status: 'Proposed',
            EdgeType: 'Contradicts',
            SourceEntityID: CONCEPTS_ENTITY_ID,
            SourceRecordID: CONCEPT_PUB,
            TargetEntityID: CONCEPTS_ENTITY_ID,
            TargetRecordID: CONCEPT_PRIV,
            Description: SECRET_REASON,
        };
        let blindRevealedTimestamp: unknown = null;
        let txDepth = 0;

        const approverUser = makeUser(APPROVER_ID, 'User');
        const sysUser = makeUser('00000000-0000-4000-8000-000000000001', 'Owner');

        const txProvider = {
            ProviderType: CoreModule.ProviderType.Database,
            PlatformKey: 'sqlserver' as CoreModule.DatabasePlatform,
            ConfigData: { MJCoreSchemaName: '__mj' },
            SupportsEntityTransactions: true,
            get TransactionScopeCacheKey(): string | null {
                return txDepth > 0 ? 'tx-active-1256' : null;
            },
            get TransactionDepth(): number {
                return txDepth;
            },
            get IsInTransaction(): boolean {
                return txDepth > 0;
            },
            Entities: ents,
            Authorizations: [],
            Roles: [],
            CurrentUser: sysUser,
            EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            EntityByID: (id: string) => ents.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
            QuoteIdentifier: (n: string) => `[${n}]`,
            QuoteSchemaAndView: (s: string, o: string) => `[${s}].[${o}]`,
            BuildParameterPlaceholder: (idx: number) => `@p${idx}`,
            BeginEntityTransaction: async () => {
                txDepth++;
                return {
                    IsNested: false,
                    Commit: async () => {
                        txDepth = Math.max(0, txDepth - 1);
                    },
                    Rollback: async () => {
                        txDepth = Math.max(0, txDepth - 1);
                    },
                };
            },
            CommitEntityTransaction: async () => {
                txDepth = Math.max(0, txDepth - 1);
            },
            RollbackEntityTransaction: async () => {
                txDepth = Math.max(0, txDepth - 1);
            },
            ExecuteSQL: async (sql: string, sqlParams: unknown[] = []) => {
                if (sql.includes('AIAgentLearningCycleProposal')) {
                    return [{ ...storedProposalDb }];
                }
                if (sql.includes('AIAgentProposalBlindReview') && sql.startsWith('SELECT')) {
                    return [
                        {
                            ID: 'blind-row-1256',
                            AIReviewerDecision: 'Approve',
                            AIReviewerRationale: SECRET_AI_RATIONALE,
                            AIReviewerConfidence: 0.91,
                            RecommendationJSON: JSON.stringify({
                                Recommendation: {
                                    Decision: 'Approve',
                                    Rationale: SECRET_AI_RATIONALE,
                                    Confidence: 0.91,
                                    CalibratedConfidence: 0.89,
                                    ReviewerModelID: '99999999-0000-4000-8000-000000000002',
                                },
                                CaseFor: [SECRET_CASE_FOR],
                                CaseAgainst: [SECRET_CASE_AGAINST],
                            }),
                        },
                    ];
                }
                if (sql.includes('AIAgentProposalBlindReview') && sql.startsWith('UPDATE')) {
                    blindRevealedTimestamp = sqlParams[0];
                    return [];
                }
                return [];
            },
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                if (params.EntityName === 'MJ: Graphs') {
                    return { Success: true, Results: [{ ID: GRAPH_1, ScopeEntityID: null, ScopeRecordID: null, LoadMode: 'OnDemand' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === LEARNING_CYCLE_PROPOSALS_ENTITY) {
                    return { Success: true, Results: [{ ...storedProposalDb }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    const conceptRows = [
                        { ID: CONCEPT_PUB, GraphID: GRAPH_1, Status: 'Approved' },
                        { ID: CONCEPT_PRIV, GraphID: GRAPH_1, Status: 'Approved' },
                    ];
                    return { Success: true, Results: conceptRows, RowCount: conceptRows.length, TotalRowCount: conceptRows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === 'MJ: Graph Edges') {
                    return { Success: true, Results: [{ ...storedEdgeDb }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            RunViews: async (paramsList: RunViewParams[]): Promise<RunViewResult[]> =>
                Promise.all(paramsList.map((p) => txProvider.RunView(p))),
            GetEntityObject: async (entityName: string, callUser?: UserInfo) => {
                if (entityName === LEARNING_CYCLE_PROPOSALS_ENTITY) {
                    const propObj = new MJAIAgentLearningCycleProposalEntityServer(propEntInfo, txProvider as unknown as IMetadataProvider);
                    propObj.ContextCurrentUser = callUser ?? sysUser;
                    Object.defineProperty(propObj, 'ProviderToUse', { get: () => txProvider, configurable: true });
                    propObj.InnerLoad = async () => {
                        await propObj.LoadFromData({ ...storedProposalDb });
                        return true;
                    };
                    propObj.Save = async () => {
                        for (const f of propObj.Fields) {
                            if (!f.EntityFieldInfo?.IsVirtual) {
                                storedProposalDb[f.Name] = f.Value;
                            }
                        }
                        return true;
                    };
                    return propObj;
                }
                if (entityName === 'MJ: Graph Edges') {
                    const edgeObj: Record<string, unknown> = {
                        ...storedEdgeDb,
                        LatestResult: { CompleteMessage: '' },
                        InnerLoad: async () => {
                            Object.assign(edgeObj, { ...storedEdgeDb });
                            return true;
                        },
                        Save: async () => {
                            storedEdgeDb['Status'] = edgeObj['Status'];
                            return true;
                        },
                    };
                    return edgeObj;
                }
                throw new Error(`Unexpected GetEntityObject '${entityName}'`);
            },
        };
        Object.setPrototypeOf(txProvider, DatabaseProviderBase.prototype);

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(GraphEngine.Instance, 'Graphs', 'get').mockReturnValue([
            { ID: GRAPH_1, Name: 'Test Canon Graph', GraphType: 'Canon', Status: 'Active' } as unknown as MJGraphEntity,
        ]);
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
        vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
        const visSpy = vi.spyOn(CoreModule, 'ResolveVisibility').mockImplementation(async (refs, user, opts) => {
            const prov = opts?.Provider!;
            const map = new Map<string, CoreModule.VisibilityDecision>();
            for (const r of refs) {
                const isPriv = r.RecordID.toLowerCase() === CONCEPT_PRIV.toLowerCase();
                const isOwner = user.ID.toLowerCase() === sysUser.ID.toLowerCase();
                map.set(CoreModule.FormatVisibilityNodeKey(r, prov), {
                    Node: r,
                    Outcome: isOwner || !isPriv ? 'Allowed' : 'Denied',
                    DecidingStep: 'Rule',
                    Reason: isPriv ? 'private-concept' : 'public-concept',
                });
            }
            return map;
        });

        try {
            const callerProposal = (await txProvider.GetEntityObject(
                LEARNING_CYCLE_PROPOSALS_ENTITY,
                approverUser,
            )) as unknown as MJAIAgentLearningCycleProposalEntity;
            await callerProposal.InnerLoad(CoreModule.CompositeKey.FromID(PROP_ID));
            // Apply A69 redaction on load (as EntityServer.InnerLoad / PostRunView does)
            const hooked = await CanonProposalPostRunViewHook(
                { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ResultType: 'entity_object' },
                { Success: true, Results: [callerProposal], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                approverUser,
                txProvider as unknown as IMetadataProvider,
            );
            expect(hooked.Results).toHaveLength(1);
            expect(IsProposalRedactedOnLoad(callerProposal)).toBe(true);
            expect(callerProposal.Title).toBeNull();
            expect(callerProposal.ReviewBrief).toBeNull();

            const settleRes = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                SettleCanonProposal(
                    callerProposal,
                    'Rejected',
                    approverUser,
                    txProvider as unknown as IMetadataProvider,
                    { HumanOverruleReason: HUMAN_OVERRULE_TEXT },
                ),
            );
            expect(settleRes.Settled).toBe(true);
            expect(blindRevealedTimestamp).toBeInstanceOf(Date);

            // 1. Caller's in-memory redacted copy MUST keep redacted text fields nulled even after revealing & overruling!
            expect(callerProposal.Status).toBe('Rejected');
            expect(callerProposal.Title).toBeNull();
            expect(callerProposal.Claim).toBeNull();
            expect(callerProposal.Rationale).toBeNull();
            expect(callerProposal.HumanOverruleReason).toBeNull();
            expect(callerProposal.AIReviewerRationale).toBeNull();
            expect(callerProposal.ReviewBrief).toBeNull();
            expect(String(callerProposal.ProposedPayload ?? '')).not.toContain(SECRET_REASON);
            expect(callerProposal.AIReviewerDecision).toBe('Approve');
            expect(callerProposal.AIReviewerConfidence).toBe(0.91);

            // 2. Stored DB row MUST have full unredacted text + HumanOverruleReason + full revealed blind review intact!
            expect(storedProposalDb['Status']).toBe('Rejected');
            expect(storedProposalDb['Title']).toBe(`Contradicts: Public Policy <-> ${SECRET_CONCEPT}`);
            expect(storedProposalDb['Claim']).toBe(SECRET_REASON);
            expect(storedProposalDb['HumanOverruleReason']).toBe(HUMAN_OVERRULE_TEXT);
            expect(storedProposalDb['AIReviewerDecision']).toBe('Approve');
            expect(storedProposalDb['AIReviewerRationale']).toBe(SECRET_AI_RATIONALE);
            expect(storedProposalDb['AIReviewerConfidence']).toBe(0.91);
            expect(String(storedProposalDb['ReviewBrief'])).toContain(SECRET_CASE_FOR);
            expect(String(storedProposalDb['ReviewBrief'])).toContain(SECRET_CASE_AGAINST);

            // 3. A69 + Finding 1256 follow-up: Reading Proposal Sources for the public side of an A69-redacted
            // contradiction proposal MUST blank the virtual `Proposal` column (contradiction title) in BOTH
            // PostRunViewHook and the single-record GraphQL checker!
            const psrcRow: Record<string, unknown> = {
                ID: '66660000-0000-4000-8000-000000000001',
                ProposalID: PROP_ID,
                Proposal: `Contradicts: Public Policy <-> ${SECRET_CONCEPT}`,
                SourceGraphConceptID: CONCEPT_PUB,
                SourceGraphEdgeID: null,
                SourceGraphConcept: 'Public Policy',
            };
            const psrcOut = await CanonProposalSourcePostRunViewHook(
                { EntityName: LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY, ResultType: 'simple' },
                { Success: true, Results: [{ ...psrcRow }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                approverUser,
                txProvider as unknown as IMetadataProvider,
            );
            const keptPsrc = psrcOut.Results as Array<Record<string, unknown>>;
            expect(keptPsrc).toHaveLength(1);
            expect(keptPsrc[0]['Proposal']).toBeNull();
            expect(keptPsrc[0]['SourceGraphConcept']).toBe('Public Policy');

            const singleRecordCopy = { ...psrcRow };
            const singleAllowed = await CheckSingleProposalSourceRecordVisibilityForUser(
                txProvider as unknown as IMetadataProvider,
                approverUser,
                LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY,
                singleRecordCopy,
            );
            expect(singleAllowed).toBe(true);
            expect(singleRecordCopy['Proposal']).toBeNull();
        } finally {
            visSpy.mockRestore();
        }
    });

    it('B1: .Load(ID) delegates through InnerLoad security guards across Proposals, Proposal Sources, Context Items, Graph Edges, and Search Scope Graphs', async () => {
        const reader = makeUser(READER_ID);
        const approver = makeUser(APPROVER_ID);
        const CONCEPT_PUB = 'cccccccc-1111-4111-8111-00000000b101';
        const CONCEPT_SEC = 'cccccccc-2222-4222-8222-00000000b102';
        const EDGE_ID = 'eeeeeeee-1111-4111-8111-00000000b101';
        const PROP_CONTRADICTION_ID = 'dddddddd-1111-4111-8111-00000000b101';
        const PROP_UNLINKED_ID = 'dddddddd-2222-4222-8222-00000000b102';
        const PSRC_REDACTED_ID = 'aaaaaaaa-1111-4111-8111-00000000b101';
        const PSRC_HIDDEN_ID = 'aaaaaaaa-2222-4222-8222-00000000b102';
        const CTX_WITHHELD_ID = 'bbbbbbbb-1111-4111-8111-00000000b101';
        const CTX_INJECTED_HIDDEN_ID = 'bbbbbbbb-2222-4222-8222-00000000b102';
        const SSG_DENIED_ID = 'ffffffff-1111-4111-8111-00000000b101';

        const ents = buildSecurityTestEntities();
        const edgeEntInfo = ents.find((e) => e.Name === 'MJ: Graph Edges')!;
        edgeEntInfo.Fields.push(
            new EntityFieldInfo({ ID: 'ef1', EntityID: edgeEntInfo.ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }),
            new EntityFieldInfo({ ID: 'ef2', EntityID: edgeEntInfo.ID, Name: 'GraphID', Type: 'uniqueidentifier', Sequence: 2, AllowUpdateAPI: true, AllowsNull: true }),
            new EntityFieldInfo({ ID: 'ef3', EntityID: edgeEntInfo.ID, Name: 'EdgeType', Type: 'nvarchar', Sequence: 3, AllowUpdateAPI: true, AllowsNull: true }),
            new EntityFieldInfo({ ID: 'ef4', EntityID: edgeEntInfo.ID, Name: 'SourceEntityID', Type: 'uniqueidentifier', Sequence: 4, AllowUpdateAPI: true, AllowsNull: true }),
            new EntityFieldInfo({ ID: 'ef5', EntityID: edgeEntInfo.ID, Name: 'SourceRecordID', Type: 'nvarchar', Sequence: 5, AllowUpdateAPI: true, AllowsNull: true }),
            new EntityFieldInfo({ ID: 'ef6', EntityID: edgeEntInfo.ID, Name: 'TargetEntityID', Type: 'uniqueidentifier', Sequence: 6, AllowUpdateAPI: true, AllowsNull: true }),
            new EntityFieldInfo({ ID: 'ef7', EntityID: edgeEntInfo.ID, Name: 'TargetRecordID', Type: 'nvarchar', Sequence: 7, AllowUpdateAPI: true, AllowsNull: true }),
            new EntityFieldInfo({ ID: 'ef8', EntityID: edgeEntInfo.ID, Name: 'Description', Type: 'nvarchar', Sequence: 8, AllowUpdateAPI: true, AllowsNull: true }),
            new EntityFieldInfo({ ID: 'ef9', EntityID: edgeEntInfo.ID, Name: 'Attributes', Type: 'nvarchar', Sequence: 9, AllowUpdateAPI: true, AllowsNull: true }),
        );
        const ctxEntInfo = ents.find((e) => e.Name === AI_AGENT_CONTEXT_ITEMS_ENTITY)!;
        ctxEntInfo.Fields.push(
            new EntityFieldInfo({ ID: 'cf1', EntityID: ctxEntInfo.ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }),
            new EntityFieldInfo({ ID: 'cf2', EntityID: ctxEntInfo.ID, Name: 'EventType', Type: 'nvarchar', Sequence: 2, AllowUpdateAPI: true, AllowsNull: true }),
            new EntityFieldInfo({ ID: 'cf3', EntityID: ctxEntInfo.ID, Name: 'GraphConceptID', Type: 'uniqueidentifier', Sequence: 3, AllowUpdateAPI: true, AllowsNull: true }),
            new EntityFieldInfo({ ID: 'cf4', EntityID: ctxEntInfo.ID, Name: 'GraphConcept', Type: 'nvarchar', Sequence: 4, AllowUpdateAPI: true, AllowsNull: true }),
        );
        const psrcEntInfo = ents.find((e) => e.Name === LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY)!;
        psrcEntInfo.Fields.push(
            new EntityFieldInfo({ ID: 'ps_prop', EntityID: psrcEntInfo.ID, Name: 'Proposal', Type: 'nvarchar', Sequence: 6, AllowUpdateAPI: true, AllowsNull: true }),
            new EntityFieldInfo({ ID: 'ps_se', EntityID: psrcEntInfo.ID, Name: 'SourceGraphEdgeID', Type: 'uniqueidentifier', Sequence: 7, AllowUpdateAPI: true, AllowsNull: true }),
            new EntityFieldInfo({ ID: 'ps_sc', EntityID: psrcEntInfo.ID, Name: 'SourceGraphConcept', Type: 'nvarchar', Sequence: 8, AllowUpdateAPI: true, AllowsNull: true }),
        );
        const ssgEntInfo = new EntityInfo({
            ID: 'e-ssg-b1',
            Name: 'MJ: Search Scope Graphs',
            BaseTable: 'SearchScopeGraph',
            BaseView: 'vwSearchScopeGraphs',
            Fields: [
                { ID: 'ssf1', EntityID: 'e-ssg-b1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                { ID: 'ssf2', EntityID: 'e-ssg-b1', Name: 'GraphID', Type: 'uniqueidentifier', Sequence: 2 },
                { ID: 'ssf3', EntityID: 'e-ssg-b1', Name: 'SearchScopeID', Type: 'uniqueidentifier', Sequence: 3 },
            ],
        });
        ents.push(ssgEntInfo);

        const contradictionProposalRow = {
            ID: PROP_CONTRADICTION_ID,
            UserID: PROPOSER_ID,
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: GRAPH_1,
            AppliedGraphConceptID: null,
            AppliedGraphEdgeID: EDGE_ID,
            AppliedGraphConcept: null,
            ProposalType: 'Resolve Graph Contradiction',
            ProblemKey: 'canon:contradiction-sweep:b1',
            Title: 'Secret Contradiction Title',
            Claim: 'Secret Contradiction Claim',
            ProposedPayload: JSON.stringify({
                proposalKind: 'ResolveGraphContradiction',
                graphId: GRAPH_1,
                edgeId: EDGE_ID,
                sourceEntityId: CONCEPTS_ENTITY_ID,
                sourceRecordId: CONCEPT_PUB,
                targetEntityId: CONCEPTS_ENTITY_ID,
                targetRecordId: CONCEPT_SEC,
                higherAuthorityNote: 'SECRET_B1_AUTHORITY_NOTE',
            }),
        };
        const unlinkedProposalRow = {
            ID: PROP_UNLINKED_ID,
            UserID: PROPOSER_ID,
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: GRAPH_1,
            AppliedGraphConceptID: null,
            AppliedGraphEdgeID: null,
            ProposalType: 'Create Canon Concept',
            ProblemKey: 'canon:unlinked:b1',
            Title: 'Private Draft Proposal',
            Claim: 'Draft Claim',
            ProposedPayload: '{}',
        };
        const edgeRow = {
            ID: EDGE_ID,
            GraphID: GRAPH_1,
            EdgeType: 'Contradicts',
            SourceEntityID: CONCEPTS_ENTITY_ID,
            SourceRecordID: CONCEPT_PUB,
            TargetEntityID: CONCEPTS_ENTITY_ID,
            TargetRecordID: CONCEPT_SEC,
            Description: 'SECRET_EDGE_DESC',
            Attributes: JSON.stringify({ similarity: 0.91, higherAuthorityNote: 'SECRET_EDGE_NOTE' }),
        };
        const psrcRedactedRow = {
            ID: PSRC_REDACTED_ID,
            ProposalID: PROP_CONTRADICTION_ID,
            Proposal: 'Secret Contradiction Title',
            SourceGraphConceptID: CONCEPT_PUB,
            SourceGraphConcept: 'Public Concept',
        };
        const psrcHiddenRow = {
            ID: PSRC_HIDDEN_ID,
            ProposalID: PROP_CONTRADICTION_ID,
            Proposal: 'Secret Contradiction Title',
            SourceGraphConceptID: CONCEPT_SEC,
            SourceGraphConcept: 'Secret Concept',
        };
        const ctxWithheldRow = {
            ID: CTX_WITHHELD_ID,
            EventType: 'Withheld',
            GraphConceptID: CONCEPT_SEC,
            GraphConcept: 'Secret Concept',
        };
        const ctxInjectedHiddenRow = {
            ID: CTX_INJECTED_HIDDEN_ID,
            EventType: 'Injected',
            GraphConceptID: CONCEPT_SEC,
            GraphConcept: 'Secret Concept',
        };
        const ssgDeniedRow = {
            ID: SSG_DENIED_ID,
            GraphID: GRAPH_1,
            SearchScopeID: '99999999-9999-4999-8999-000000000001',
        };

        const rowsById = new Map<string, Record<string, unknown>>([
            [PROP_CONTRADICTION_ID, contradictionProposalRow],
            [PROP_UNLINKED_ID, unlinkedProposalRow],
            [PSRC_REDACTED_ID, psrcRedactedRow],
            [PSRC_HIDDEN_ID, psrcHiddenRow],
            [CTX_WITHHELD_ID, ctxWithheldRow],
            [CTX_INJECTED_HIDDEN_ID, ctxInjectedHiddenRow],
            [EDGE_ID, edgeRow],
            [SSG_DENIED_ID, ssgDeniedRow],
        ]);

        const mockProvider = {
            ...makeProvider([contradictionProposalRow, unlinkedProposalRow]),
            Entities: ents,
            EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            EntityByID: (id: string) => ents.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                if (params.EntityName === 'MJ: Graphs') {
                    return { Success: true, Results: [{ ID: GRAPH_1, ScopeEntityID: null, ScopeRecordID: null, LoadMode: 'OnDemand' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === LEARNING_CYCLE_PROPOSALS_ENTITY) {
                    return { Success: true, Results: [{ ...contradictionProposalRow }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === 'MJ: Graph Edges') {
                    return { Success: true, Results: [{ ...edgeRow }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return {
                        Success: true,
                        Results: [
                            { ID: CONCEPT_PUB, GraphID: GRAPH_1, Status: 'Approved' },
                            { ID: CONCEPT_SEC, GraphID: GRAPH_1, Status: 'Proposed' },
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
            RunViews: async (paramsList: RunViewParams[]) => Promise.all(paramsList.map((p) => mockProvider.RunView(p))),
        } as unknown as IMetadataProvider;
        Object.setPrototypeOf(mockProvider, DatabaseProviderBase.prototype);

        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
        vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(false);
        vi.spyOn(CoreModule, 'ResolveVisibility').mockImplementation(async (refs, _u, opts) => {
            const prov = opts?.Provider!;
            const map = new Map<string, CoreModule.VisibilityDecision>();
            for (const r of refs) {
                const isPub = r.RecordID.toLowerCase() === CONCEPT_PUB.toLowerCase();
                map.set(CoreModule.FormatVisibilityNodeKey(r, prov), {
                    Node: r,
                    Outcome: isPub ? 'Allowed' : 'Hidden',
                    DecidingStep: 'Rule',
                    Reason: isPub ? 'pub' : 'sec',
                });
            }
            return map;
        });

        const baseLoadSpy = vi
            .spyOn(CoreModule.BaseEntity.prototype, 'InnerLoad')
            .mockImplementation(async function mockBaseLoad(this: CoreModule.BaseEntity, key: CoreModule.CompositeKey): Promise<boolean> {
                const targetId = String(key.KeyValuePairs[0]?.Value ?? '');
                const data = rowsById.get(targetId);
                if (!data) return false;
                await this.LoadFromData({ ...data });
                return true;
            });

        // 1. MJAIAgentLearningCycleProposalEntityServer.Load(ID)
        const propLoadRedacted = new MJAIAgentLearningCycleProposalEntityServer(
            ents.find((e) => e.Name === LEARNING_CYCLE_PROPOSALS_ENTITY)!,
            mockProvider,
        );
        propLoadRedacted.ContextCurrentUser = approver;
        expect(await propLoadRedacted.Load(PROP_CONTRADICTION_ID)).toBe(true);
        expect(IsProposalRedactedOnLoad(propLoadRedacted)).toBe(true);
        expect(propLoadRedacted.Title).toBeNull();
        expect(String(propLoadRedacted.ProposedPayload)).not.toContain('SECRET_B1_AUTHORITY_NOTE');

        const propLoadDenied = new MJAIAgentLearningCycleProposalEntityServer(
            ents.find((e) => e.Name === LEARNING_CYCLE_PROPOSALS_ENTITY)!,
            mockProvider,
        );
        propLoadDenied.ContextCurrentUser = reader;
        expect(await propLoadDenied.Load(PROP_UNLINKED_ID)).toBe(false);
        expect(propLoadDenied.IsSaved).toBe(false);
        expect(propLoadDenied.ID).not.toBe(PROP_UNLINKED_ID);
        expect(propLoadDenied.Title).toBeNull();

        // 2. MJAIAgentLearningCycleProposalSourceEntityServer.Load(ID)
        const psrcLoadRedacted = new MJAIAgentLearningCycleProposalSourceEntityServer(psrcEntInfo, mockProvider);
        psrcLoadRedacted.ContextCurrentUser = reader;
        expect(await psrcLoadRedacted.Load(PSRC_REDACTED_ID)).toBe(true);
        expect(psrcLoadRedacted.Proposal).toBeNull();

        const psrcLoadDenied = new MJAIAgentLearningCycleProposalSourceEntityServer(psrcEntInfo, mockProvider);
        psrcLoadDenied.ContextCurrentUser = reader;
        expect(await psrcLoadDenied.Load(PSRC_HIDDEN_ID)).toBe(false);
        expect(psrcLoadDenied.IsSaved).toBe(false);
        expect(psrcLoadDenied.ID).not.toBe(PSRC_HIDDEN_ID);
        expect(psrcLoadDenied.ProposalID).toBeNull();

        // 3. MJAIAgentContextItemEntityServer.Load(ID)
        const ctxLoadWithheld = new MJAIAgentContextItemEntityServer(ctxEntInfo, mockProvider);
        ctxLoadWithheld.ContextCurrentUser = reader;
        expect(await ctxLoadWithheld.Load(CTX_WITHHELD_ID)).toBe(false);
        expect(ctxLoadWithheld.IsSaved).toBe(false);
        expect(ctxLoadWithheld.ID).not.toBe(CTX_WITHHELD_ID);
        expect(ctxLoadWithheld.GraphConceptID).toBeNull();

        const ctxLoadInjected = new MJAIAgentContextItemEntityServer(ctxEntInfo, mockProvider);
        ctxLoadInjected.ContextCurrentUser = reader;
        expect(await ctxLoadInjected.Load(CTX_INJECTED_HIDDEN_ID)).toBe(true);
        expect(ctxLoadInjected.GraphConcept).toBeNull();

        // 4. MJGraphEdgeEntityServer.Load(ID)
        const edgeLoadRedacted = new MJGraphEdgeEntityServer(edgeEntInfo, mockProvider);
        edgeLoadRedacted.ContextCurrentUser = reader;
        expect(await edgeLoadRedacted.Load(EDGE_ID)).toBe(true);
        expect(IsGraphEdgeRedactedOnLoad(edgeLoadRedacted)).toBe(true);
        expect(edgeLoadRedacted.Description).toBeNull();
        expect(String(edgeLoadRedacted.Attributes)).not.toContain('SECRET_EDGE_NOTE');

        // 5. MJSearchScopeGraphEntityServer.Load(ID) (graph Read = false for denied user)
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(false);
        const ssgLoadDenied = new MJSearchScopeGraphEntityServer(ssgEntInfo, mockProvider);
        ssgLoadDenied.ContextCurrentUser = reader;
        expect(await ssgLoadDenied.Load(SSG_DENIED_ID)).toBe(false);
        expect(ssgLoadDenied.IsSaved).toBe(false);
        expect(ssgLoadDenied.ID).not.toBe(SSG_DENIED_ID);
        expect(ssgLoadDenied.GraphID).toBeNull();

        expect(baseLoadSpy).toHaveBeenCalledTimes(8);
    });

    it('B2: Drops A69/A38 redacted Proposals and A69 Proposal Sources when queries probe restricted columns (no SQL/count_only existence oracle)', async () => {
        const approver = makeUser(APPROVER_ID);
        const fullReader = makeUser('99999999-9999-4999-8999-00000000b201');
        const CONCEPT_PUB = 'cccccccc-1111-4111-8111-00000000b201';
        const CONCEPT_SEC = 'cccccccc-2222-4222-8222-00000000b202';
        const EDGE_SEC = 'eeeeeeee-1111-4111-8111-00000000b201';
        const PROP_SEC_ID = 'dddddddd-1111-4111-8111-00000000b201';
        const PROP_PUB_ID = 'dddddddd-2222-4222-8222-00000000b202';
        const PROP_A38_ID = 'dddddddd-3333-4333-8333-00000000b203';

        const ents = [
            new EntityInfo({ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs', BaseTable: 'Graph', BaseView: 'vwGraphs' }),
            new EntityInfo({ ID: CONCEPTS_ENTITY_ID, Name: 'MJ: Graph Concepts', BaseTable: 'GraphConcept', BaseView: 'vwGraphConcepts' }),
            new EntityInfo({ ID: 'e-edges-b2', Name: 'MJ: Graph Edges', BaseTable: 'GraphEdge', BaseView: 'vwGraphEdges' }),
            new EntityInfo({ ID: 'e-perms-b2', Name: 'MJ: Graph Permissions', BaseTable: 'GraphPermission', BaseView: 'vwGraphPermissions' }),
            buildProposalEntityInfo(),
            new EntityInfo({ ID: 'e-psrc-b2', Name: LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY, BaseTable: 'AIAgentLearningCycleProposalSource', BaseView: 'vwAIAgentLearningCycleProposalSources' }),
        ];

        const secProposalRow = {
            ID: PROP_SEC_ID,
            UserID: PROPOSER_ID,
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: GRAPH_1,
            AppliedGraphConceptID: null,
            AppliedGraphEdgeID: EDGE_SEC,
            AppliedGraphConcept: null,
            ProposalType: 'Resolve Graph Contradiction',
            ProblemKey: 'canon:contradiction-sweep:sec',
            Status: 'Awaiting Approval',
            Title: 'Contradiction: Public vs TopSecretConcept',
            Claim: 'TopSecretConcept override',
            Rationale: 'Judge secret rationale',
            HumanOverruleReason: 'Overrule secret reason',
            ProposedPayload: JSON.stringify({
                proposalKind: 'ResolveGraphContradiction',
                graphId: GRAPH_1,
                edgeId: EDGE_SEC,
                sourceEntityId: CONCEPTS_ENTITY_ID,
                sourceRecordId: CONCEPT_PUB,
                targetEntityId: CONCEPTS_ENTITY_ID,
                targetRecordId: CONCEPT_SEC,
                higherAuthorityNote: 'TopSecretAuthority',
            }),
        };
        const pubProposalRow = {
            ID: PROP_PUB_ID,
            UserID: PROPOSER_ID,
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: GRAPH_1,
            AppliedGraphConceptID: CONCEPT_PUB,
            AppliedGraphEdgeID: null,
            AppliedGraphConcept: 'Public Concept',
            ProposalType: 'Create Canon Concept',
            ProblemKey: 'canon:concept:pub',
            Status: 'Awaiting Approval',
            Title: 'Create Public Concept',
            Claim: 'Public Claim',
            ProposedPayload: '{}',
        };
        const a38RetractedRow = {
            ID: PROP_A38_ID,
            UserID: APPROVER_ID,
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: GRAPH_1,
            AppliedGraphConceptID: CONCEPT_RETRACTED,
            AppliedGraphEdgeID: null,
            AppliedGraphConcept: 'SecretRetractedConceptName',
            ProposalType: 'Create Canon Concept',
            ProblemKey: 'canon:concept:retracted',
            Status: 'Rejected',
            Title: 'Retracted Concept Proposal',
            Claim: 'Retracted Claim',
            ProposedPayload: '{}',
        };
        const sourceRowForSecProposal = {
            ID: 'ps-b2-sec-1',
            ProposalID: PROP_SEC_ID,
            Proposal: 'Contradiction: Public vs TopSecretConcept',
            SourceGraphConceptID: CONCEPT_PUB,
            SourceGraphEdgeID: null,
            SourceGraphConcept: 'Public Concept',
        };

        // 1. Predicate classification checks
        expect(DoesProposalQueryProbeRestrictedColumns({ EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ExtraFilter: "[Status] = 'Awaiting Approval' AND [PrimaryScopeRecordID] = '11111111-1111-4111-8111-111111111111'", OrderBy: '__mj_CreatedAt DESC' })).toBe(false);
        expect(DoesProposalQueryProbeRestrictedColumns({ EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, Filter: { logic: 'and', filters: [{ field: 'Status', operator: 'eq', value: 'Rejected' }] } })).toBe(false);
        expect(DoesProposalQueryProbeRestrictedColumns({ EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ExtraFilter: "[Title] LIKE '%TopSecretConcept%'" })).toBe(true);
        expect(DoesProposalQueryProbeRestrictedColumns({ EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ExtraFilter: "Claim LIKE N'%override%'" })).toBe(true);
        expect(DoesProposalQueryProbeRestrictedColumns({ EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ExtraFilter: "HumanOverruleReason IS NOT NULL" })).toBe(true);
        expect(DoesProposalQueryProbeRestrictedColumns({ EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ExtraFilter: "ProposedPayload LIKE '%TopSecret%'" })).toBe(true);
        expect(DoesProposalQueryProbeRestrictedColumns({ EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ExtraFilter: "AppliedGraphConcept LIKE '%Retracted%'" })).toBe(true);
        expect(DoesProposalQueryProbeRestrictedColumns({ EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ExtraFilter: "EXISTS (SELECT 1 FROM __mj.AIAgentLearningCycleProposal p2 WHERE p2.Title LIKE '%x%')" })).toBe(true);
        expect(DoesProposalQueryProbeRestrictedColumns({ EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, OrderBy: 'Title ASC' })).toBe(true);
        expect(DoesProposalQueryProbeRestrictedColumns({ EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, UserSearchString: 'TopSecret' })).toBe(true);
        expect(DoesProposalQueryProbeRestrictedColumns({ EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, Filter: { field: 'Claim', operator: 'contains', value: 'TopSecret' } })).toBe(true);
        expect(DoesProposalQueryProbeRestrictedColumns({ EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ViewID: '11111111-1111-4111-8111-111111111119' })).toBe(true);

        expect(DoesProposalSourceQueryProbeRestrictedColumns({ EntityName: LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY, ExtraFilter: `[SourceGraphConceptID] = '${CONCEPT_PUB}'`, OrderBy: '"ID" ASC' })).toBe(false);
        expect(DoesProposalSourceQueryProbeRestrictedColumns({ EntityName: LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY, ExtraFilter: "[Proposal] LIKE '%TopSecretConcept%'" })).toBe(true);
        expect(DoesProposalSourceQueryProbeRestrictedColumns({ EntityName: LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY, OrderBy: 'Proposal ASC' })).toBe(true);
        expect(DoesProposalSourceQueryProbeRestrictedColumns({ EntityName: LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY, UserSearchString: 'TopSecret' })).toBe(true);
        expect(DoesProposalSourceQueryProbeRestrictedColumns({ EntityName: LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY, Filter: { field: 'Proposal', operator: 'contains', value: 'TopSecret' } })).toBe(true);

        const provider = {
            ProviderType: CoreModule.ProviderType.Database,
            PlatformKey: 'sqlserver',
            ConfigData: { MJCoreSchemaName: '__mj' },
            Authorizations: [],
            Roles: [],
            CurrentUser: undefined,
            Entities: ents,
            EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            EntityByID: (id: string) => ents.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
            QuoteIdentifier: (n: string) => `[${n}]`,
            QuoteSchemaAndView: (s: string, o: string) => `[${s}].[${o}]`,
            BuildParameterPlaceholder: (idx: number) => `@p${idx}`,
            ExecuteSQL: async () => [],
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                if (params.EntityName === 'MJ: Graph Permissions') {
                    return {
                        Success: true,
                        Results: [
                            { ID: 'gp-1', GraphID: GRAPH_1, UserID: APPROVER_ID, RoleID: null, PermissionLevel: 'Approve' },
                            { ID: 'gp-2', GraphID: GRAPH_1, UserID: fullReader.ID, RoleID: null, PermissionLevel: 'Read' },
                        ],
                        RowCount: 2,
                        TotalRowCount: 2,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                if (params.EntityName === 'MJ: Graph Edges') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: EDGE_SEC,
                                GraphID: GRAPH_1,
                                Status: 'Proposed',
                                EdgeType: 'Contradicts',
                                SourceEntityID: CONCEPTS_ENTITY_ID,
                                SourceRecordID: CONCEPT_PUB,
                                TargetEntityID: CONCEPTS_ENTITY_ID,
                                TargetRecordID: CONCEPT_SEC,
                            },
                        ],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return {
                        Success: true,
                        Results: [
                            { ID: CONCEPT_PUB, GraphID: GRAPH_1, Status: 'Approved' },
                            { ID: CONCEPT_SEC, GraphID: GRAPH_1, Status: 'Proposed' },
                            { ID: CONCEPT_RETRACTED, GraphID: GRAPH_1, Status: 'Deprecated' },
                        ],
                        RowCount: 3,
                        TotalRowCount: 3,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                if (params.EntityName === LEARNING_CYCLE_PROPOSALS_ENTITY) {
                    const filter = String(params.ExtraFilter ?? '');
                    const matched =
                        filter.includes('Title') || filter.includes('Claim')
                            ? [{ ...secProposalRow }]
                            : filter.includes('AppliedGraphConcept')
                              ? [{ ...a38RetractedRow }]
                              : [{ ...secProposalRow }, { ...pubProposalRow }, { ...a38RetractedRow }];
                    return { Success: true, Results: matched, RowCount: matched.length, TotalRowCount: matched.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY) {
                    return { Success: true, Results: [{ ...sourceRowForSecProposal }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            RunViews: async (list: RunViewParams[]) => Promise.all(list.map((p) => provider.RunView(p))),
        };
        Object.setPrototypeOf(provider, DatabaseProviderBase.prototype);

        vi.spyOn(CoreModule, 'ResolveVisibility').mockImplementation(async (refs, user, opts) => {
            const prov = opts?.Provider!;
            const map = new Map<string, CoreModule.VisibilityDecision>();
            for (const r of refs) {
                const isPub = r.RecordID.toLowerCase() === CONCEPT_PUB.toLowerCase();
                const allowed = user.ID === fullReader.ID ? !r.RecordID.toLowerCase().includes(CONCEPT_RETRACTED.toLowerCase()) : isPub;
                map.set(CoreModule.FormatVisibilityNodeKey(r, prov), {
                    Node: r,
                    Outcome: allowed ? 'Allowed' : 'Denied',
                    DecidingStep: 'Rule',
                    Reason: 'b2-test',
                });
            }
            return map;
        });

        // 2a. Structural Proposals query preserves & redacts secProposalRow + keeps pubProposalRow + blanks A38 AppliedGraphConcept
        const stdPropOut = await CanonProposalPostRunViewHook(
            { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ExtraFilter: "[Status] = 'Awaiting Approval'", ResultType: 'simple' },
            { Success: true, Results: [{ ...secProposalRow }, { ...pubProposalRow }, { ...a38RetractedRow }], RowCount: 3, TotalRowCount: 3, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            approver,
            provider as unknown as IMetadataProvider,
        );
        const stdRows = stdPropOut.Results as Array<Record<string, unknown>>;
        expect(stdRows.map((r) => r['ID'])).toEqual([PROP_SEC_ID, PROP_PUB_ID, PROP_A38_ID]);
        expect(stdRows[0]['Title']).toBeNull();
        expect(stdRows[2]['AppliedGraphConcept']).toBeNull();

        // 2b. Oracle probe on Proposals (`Title LIKE '%TopSecretConcept%'` & `UserSearchString` & `AppliedGraphConcept LIKE` & `count_only`) drops redacted rows (Results: [], TotalRowCount: 0)
        for (const probeParams of [
            { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ExtraFilter: "[Title] LIKE '%TopSecretConcept%'", ResultType: 'simple' as const },
            { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, UserSearchString: 'TopSecretConcept', ResultType: 'simple' as const },
            { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, OrderBy: 'Title ASC', ResultType: 'simple' as const },
        ]) {
            const oraclePropOut = await CanonProposalPostRunViewHook(
                probeParams,
                { Success: true, Results: [{ ...secProposalRow }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                approver,
                provider as unknown as IMetadataProvider,
            );
            expect(oraclePropOut.Results).toEqual([]);
            expect(oraclePropOut.TotalRowCount).toBe(0);
        }
        const oraclePropCount = await CanonProposalPostRunViewHook(
            { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ExtraFilter: "[Title] LIKE '%TopSecretConcept%'", ResultType: 'count_only' },
            { Success: true, Results: [], RowCount: 0, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            approver,
            provider as unknown as IMetadataProvider,
        );
        expect(oraclePropCount.TotalRowCount).toBe(0);

        const oracleA38Count = await CanonProposalPostRunViewHook(
            { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ExtraFilter: "[AppliedGraphConcept] LIKE '%SecretRetracted%'", ResultType: 'count_only' },
            { Success: true, Results: [], RowCount: 0, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            approver,
            provider as unknown as IMetadataProvider,
        );
        expect(oracleA38Count.TotalRowCount).toBe(0);

        // Unredacted fullReader still gets normal query results when filtering on Title if both endpoints are visible
        const fullReaderTitleSearch = await CanonProposalPostRunViewHook(
            { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY, ExtraFilter: "[Title] LIKE '%TopSecretConcept%'", ResultType: 'simple' },
            { Success: true, Results: [{ ...secProposalRow }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            fullReader,
            provider as unknown as IMetadataProvider,
        );
        expect(fullReaderTitleSearch.Results).toHaveLength(1);

        // 3a. Structural Proposal Sources query (`[SourceGraphConceptID] = ...`) MUST NOT false-positive on parent proposal evaluation & blanks Proposal = null!
        const stdSrcOut = await CanonProposalSourcePostRunViewHook(
            { EntityName: LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY, ExtraFilter: `[SourceGraphConceptID] = '${CONCEPT_PUB}'`, ResultType: 'simple' },
            { Success: true, Results: [{ ...sourceRowForSecProposal }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            approver,
            provider as unknown as IMetadataProvider,
        );
        const stdSrcRows = stdSrcOut.Results as Array<Record<string, unknown>>;
        expect(stdSrcRows).toHaveLength(1);
        expect(stdSrcRows[0]['Proposal']).toBeNull();

        // 3b. Oracle probe on Proposal Sources (`[Proposal] LIKE '%TopSecretConcept%'`, `OrderBy: 'Proposal ASC'`, `UserSearchString`, and `count_only`) DROPS row (0 results, TotalRowCount: 0)!
        for (const srcProbeParams of [
            { EntityName: LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY, ExtraFilter: "[Proposal] LIKE '%TopSecretConcept%'", ResultType: 'simple' as const },
            { EntityName: LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY, UserSearchString: 'TopSecretConcept', ResultType: 'simple' as const },
            { EntityName: LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY, OrderBy: 'Proposal ASC', ResultType: 'simple' as const },
        ]) {
            const oracleSrcOut = await CanonProposalSourcePostRunViewHook(
                srcProbeParams,
                { Success: true, Results: [{ ...sourceRowForSecProposal }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                approver,
                provider as unknown as IMetadataProvider,
            );
            expect(oracleSrcOut.Results).toEqual([]);
            expect(oracleSrcOut.TotalRowCount).toBe(0);
        }
        const oracleSrcCount = await CanonProposalSourcePostRunViewHook(
            { EntityName: LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY, ExtraFilter: "[Proposal] LIKE '%TopSecretConcept%'", ResultType: 'count_only' },
            { Success: true, Results: [], RowCount: 0, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            approver,
            provider as unknown as IMetadataProvider,
        );
        expect(oracleSrcCount.TotalRowCount).toBe(0);
    });

    it('Astra R14-H8: refuses client mutation of GeneratorMetadata on unredacted Awaiting Approval proposals outside server score scope', async () => {
        const provider = makeProvider();
        const meta = provider.EntityByName(LEARNING_CYCLE_PROPOSALS_ENTITY)!;
        const dev = makeUser(PROPOSER_ID);

        const existing = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        existing.ContextCurrentUser = dev;
        await existing.LoadFromData({
            ID: PROPOSAL_A,
            Status: 'Awaiting Approval',
            ProposalType: 'Graph Concept',
            Title: 'ICF Aging Temperature',
            Claim: 'Cellar stays at 12C',
            ProposedPayload: '{"name":"ICF Aging Temperature"}',
            GeneratorMetadata: JSON.stringify({ proposingPromptRunId: '00000000-0000-4000-8000-000000000101' }),
            ProposingModelID: '00000000-0000-4000-8000-000000000201',
            ApprovalRequestID: null,
        });
        existing.GeneratorMetadata = JSON.stringify({ proposingModelVendor: 'SpoofedUnrelatedVendor' });
        const val = await existing.ValidateAsync();
        expect(val.Success).toBe(false);
        expect(val.Errors.map((e) => e.Message).join(' ')).toMatch(/GeneratorMetadata|server-managed|immutable/i);
    });

    it('Astra R15-H11 + Opus R16-H1: editing a fingerprint-relevant field on a verified Draft resets verification fields to SQL schema defaults (never null on NOT NULL columns), leaves unverified Drafts untouched, and resets _serverClearedVerification on Save()', async () => {
        const provider = makeProvider();
        const meta = provider.EntityByName(LEARNING_CYCLE_PROPOSALS_ENTITY)!;
        const proposer = makeUser(PROPOSER_ID);

        // 1. Verified Draft edit -> resets NOT NULL columns to SQL schema defaults (1, false, 'None', 0, 0, 0)
        //    and nullable columns to null (satisfying PostgreSQL NOT NULL and SQL Server ISNULL(@X, [X])!).
        const draft = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        draft.ContextCurrentUser = proposer;
        await draft.LoadFromData({
            ID: PROPOSAL_A,
            Status: 'Draft',
            ProposalType: 'Create Note',
            UserID: PROPOSER_ID,
            Title: 'ICF Comte Humidity Baseline',
            Claim: 'Maintain cave humidity at 90%',
            Rationale: 'Verified by cellar log',
            ProblemKey: 'icf:comte-humidity',
            ProposedPayload: JSON.stringify({ note: 'Maintain cave humidity at 90%' }),
            CrossModelAgreementCount: 3,
            IsSingleModelOutlier: true,
            GateProbability: 0.88,
            VerificationMethod: 'Counterfactual Replay',
            ReplayTrialsCount: 5,
            ReplayWinsCount: 5,
            ReplayLossesCount: 0,
            ReplayWinDelta: 1.0,
            QueryCheckPassed: true,
            VerificationEvidence: JSON.stringify({ VerifiedContentFingerprint: 'fp-old', TrialsCount: 5 }),
            FalsifierVerdict: 'Passed',
            FalsifierCritique: 'Confirmed by cellar logs',
            AIReviewAttemptCount: 0,
        });
        draft.Claim = 'Maintain cave humidity at 65% (edited after replay)';
        const val = await draft.ValidateAsync();
        expect(val.Errors.map((e) => `${e.Source}: ${e.Message}`)).toEqual([]);
        expect(val.Success).toBe(true);
        // Six NOT NULL DEFAULT columns MUST receive their exact non-null schema defaults:
        expect(draft.CrossModelAgreementCount).toBe(1);
        expect(draft.IsSingleModelOutlier).toBe(false);
        expect(draft.VerificationMethod).toBe('None');
        expect(draft.ReplayTrialsCount).toBe(0);
        expect(draft.ReplayWinsCount).toBe(0);
        expect(draft.ReplayLossesCount).toBe(0);
        // Six nullable columns MUST be reset to null:
        expect(draft.GateProbability).toBeNull();
        expect(draft.ReplayWinDelta).toBeNull();
        expect(draft.QueryCheckPassed).toBeNull();
        expect(draft.VerificationEvidence).toBeNull();
        expect(draft.FalsifierVerdict).toBeNull();
        expect(draft.FalsifierCritique).toBeNull();

        // Simulate Save() persisting those exact values to provider -> sync Validate() + provider.Save()
        // must BOTH accept the non-null schema defaults and reset _serverClearedVerification!
        const capturedSaveValues: Record<string, unknown> = {};
        vi.spyOn(draft, 'CheckPermissions').mockReturnValue(true);
        const origAllowUpdate = (meta as unknown as { AllowUpdateAPI: boolean }).AllowUpdateAPI;
        (meta as unknown as { AllowUpdateAPI: boolean }).AllowUpdateAPI = true;
        const saveSpy = vi.spyOn(provider as unknown as { Save: (entity: unknown) => Promise<Record<string, unknown>> }, 'Save').mockImplementation(async (ent) => {
            const e = ent as MJAIAgentLearningCycleProposalEntityServer;
            for (const f of e.Fields) {
                capturedSaveValues[f.Name] = f.Value;
            }
            return { ...capturedSaveValues };
        });
        const saved = await draft.Save();
        (meta as unknown as { AllowUpdateAPI: boolean }).AllowUpdateAPI = origAllowUpdate;
        expect(draft.LatestResult?.CompleteMessage ?? '', 'Save error').toBe('');
        expect(saved).toBe(true);
        expect(capturedSaveValues['CrossModelAgreementCount']).toBe(1);
        expect(capturedSaveValues['IsSingleModelOutlier']).toBe(false);
        expect(capturedSaveValues['VerificationMethod']).toBe('None');
        expect(capturedSaveValues['ReplayTrialsCount']).toBe(0);
        expect(capturedSaveValues['ReplayWinsCount']).toBe(0);
        expect(capturedSaveValues['ReplayLossesCount']).toBe(0);
        saveSpy.mockRestore();

        // After Save() succeeds, _serverClearedVerification MUST be reset so a direct client write
        // to a verification column without editing a fingerprint field is rejected!
        draft.VerificationMethod = 'Counterfactual Replay';
        const postSaveVal = await draft.ValidateAsync();
        expect(postSaveVal.Success).toBe(false);
        expect(postSaveVal.Errors.map((e) => e.Source)).toContain('VerificationMethod');

        // 2. Unverified Draft already at defaults -> editing Claim MUST NOT dirty any verification column!
        const unverified = new MJAIAgentLearningCycleProposalEntityServer(meta, provider);
        unverified.ContextCurrentUser = proposer;
        await unverified.LoadFromData({
            ID: PROPOSAL_B,
            Status: 'Draft',
            ProposalType: 'Create Note',
            UserID: PROPOSER_ID,
            Title: 'ICF Gruyere Salt Wash',
            Claim: 'Wash rinds weekly with 4% brine',
            Rationale: 'Standard cellar schedule',
            ProblemKey: 'icf:gruyere-brine',
            ProposedPayload: JSON.stringify({ note: 'Wash rinds weekly with 4% brine' }),
            CrossModelAgreementCount: 1,
            IsSingleModelOutlier: false,
            GateProbability: null,
            FalsifierVerdict: null,
            FalsifierCritique: null,
            VerificationMethod: 'None',
            ReplayTrialsCount: 0,
            ReplayWinsCount: 0,
            ReplayLossesCount: 0,
            ReplayWinDelta: null,
            QueryCheckPassed: null,
            VerificationEvidence: null,
        });
        unverified.Claim = 'Wash rinds twice weekly with 3% brine';
        const unverifiedVal = await unverified.ValidateAsync();
        expect(unverifiedVal.Errors.map((e) => `${e.Source}: ${e.Message}`)).toEqual([]);
        expect(unverifiedVal.Success).toBe(true);
        expect(unverified.GetFieldByName('VerificationMethod')?.Dirty).toBe(false);
        expect(unverified.GetFieldByName('ReplayTrialsCount')?.Dirty).toBe(false);
        expect(unverified.GetFieldByName('CrossModelAgreementCount')?.Dirty).toBe(false);
        expect(unverified.GetFieldByName('IsSingleModelOutlier')?.Dirty).toBe(false);
    });
});
