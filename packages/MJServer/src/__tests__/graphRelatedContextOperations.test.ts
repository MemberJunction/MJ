import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    AgentExecutionContext,
    BaseRemotableOperation,
    EntityInfo,
    UserInfo,
    type IMetadataProvider,
    type RunViewParams,
} from '@memberjunction/core';
import {
    BaseGraphContributor,
    EXTERNAL_DOCUMENT_CONCEPT_TYPE_NAME,
    GRAPH_CONFIRM_RELATED_CONTEXT_OP_KEY,
    GRAPH_DISMISS_RELATED_CONTEXT_OP_KEY,
    GRAPH_GET_RELATED_CONTEXT_OP_KEY,
    GRAPH_RECORD_CONTEXT_OP_KEY,
    GraphContributorRegistry,
    GraphEngine,
    PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
    RegisterPersonalGraphAgentBindingEvaluator,
    type GraphContributorQueryContext,
    type GraphContributorSourceRef,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { FileStorageEngine, StorageAccessEvaluator } from '@memberjunction/storage';
import { MJGlobal, NormalizeUUID } from '@memberjunction/global';
import {
    BuildRelatedContextCandidateKey,
    GraphRelatedContextService,
    type RelatedContextDecisionVerdict,
} from '../operations/GraphRelatedContextService.js';
import { LoadGraphRelatedContextOperations } from '../operations/GraphRelatedContextServerOperations.js';

const USERS_ENTITY_ID = 'E0238F34-2837-EF11-86D4-6045BDEE16E6';
const ALICE_ID = 'AAAAAAAA-1111-4111-8111-000000000001';
const BOB_ID = 'BBBBBBBB-2222-4222-8222-000000000002';
const GRAPH_ALICE_ID = '11111111-1111-4111-8111-000000000001';
const THR_SRC_ID = '22222222-2222-4222-8222-000000000001';
const STORAGE_ACCT_ID = '55555555-5555-4555-8555-000000000001';
const CANON_GRAPH_ID = '66666666-6666-4666-8666-000000000001';
const CANON_TYPE_ID = '66666666-6666-4666-8666-000000000099';

interface StoredEdgeRow {
    ID: string;
    GraphID: string;
    EdgeTypeID: string;
    EdgeType: string;
    SourceEntityID: string;
    SourceRecordID: string;
    TargetEntityID: string;
    TargetEntity: string;
    TargetRecordID: string;
    Status: 'Approved' | 'Rejected' | 'Proposed';
    Weight: number;
    Confidence?: number | null;
    Description?: string | null;
    Origin?: string;
    Attributes?: string | null;
}

class StubInboxContributor extends BaseGraphContributor {
    public readonly ContributorKey = 'TestInbox';
    public readonly SourceEntityNames = ['MJ: Inbox Threads'] as const;

    public async ExtractQueryContext(source: GraphContributorSourceRef): Promise<GraphContributorQueryContext | null> {
        return {
            ContributorKey: this.ContributorKey,
            Source: source,
            Title: 'ICF Credential Renewal Portal Failure',
            SemanticQuery: 'ICF credential renewal portal checkout failure and refund SLA',
            LexicalQuery: 'credential renewal portal checkout refund',
            Excerpt: 'Coach reported portal timeout during ICF renewal checkout.',
            SeedNodes: [{ EntityName: source.EntityName, RecordID: source.RecordID }],
            AlreadyLinkedKeys: [],
        };
    }
}

describe('PR 2 — Stage 1 Universal Search Recall + Stage 2 Decision Model + 3-Target Federation + Confirm/Dismiss', () => {
    let storedEdges: StoredEdgeRow[];
    let storedConcepts: Array<{ ID: string; GraphID: string; Name: string; ConceptType: string; Specification: string | null }>;
    let readableRecords: Set<string>;
    let accessibleStorageAccounts: Set<string>;
    let provider: IMetadataProvider;
    let alice: UserInfo;
    let bob: UserInfo;

    beforeEach(() => {
        LoadGraphRelatedContextOperations();
        GraphRelatedContextService.Instance.ClearCache();
        GraphRelatedContextService.Instance.SetDecisionExecutorForTesting(null);
        GraphRelatedContextService.Instance.SetSearchExecutorForTesting(null);
        GraphContributorRegistry.Instance.Clear();
        GraphContributorRegistry.Instance.RegisterContributor(new StubInboxContributor());
        RegisterPersonalGraphAgentBindingEvaluator(null);

        storedEdges = [];
        storedConcepts = [];
        readableRecords = new Set([
            `mj: inbox threads|${THR_SRC_ID.toLowerCase()}`,
            'support: cases|case-icf-42',
            'mj: graph concepts|canon-refund-sla',
            'mj: artifacts|art-checkout-spec',
        ]);
        accessibleStorageAccounts = new Set([NormalizeUUID(STORAGE_ACCT_ID)]);

        const entities = [
            new EntityInfo({ ID: USERS_ENTITY_ID, Name: PERSONAL_GRAPH_SCOPE_ENTITY_NAME, BaseTable: 'User', BaseView: 'vwUsers', Fields: [{ ID: 'f-u', Name: 'ID', IsPrimaryKey: true }] }),
            new EntityInfo({ ID: 'e-graphs', Name: 'MJ: Graphs', BaseTable: 'Graph', BaseView: 'vwGraphs', Fields: [{ ID: 'f-g', Name: 'ID', IsPrimaryKey: true }] }),
            new EntityInfo({ ID: 'e-concepts', Name: 'MJ: Graph Concepts', BaseTable: 'GraphConcept', BaseView: 'vwGraphConcepts', Fields: [{ ID: 'f-c', Name: 'ID', IsPrimaryKey: true }] }),
            new EntityInfo({ ID: 'e-ctypes', Name: 'MJ: Graph Concept Types', BaseTable: 'GraphConceptType', BaseView: 'vwGraphConceptTypes', Fields: [{ ID: 'f-ct', Name: 'ID', IsPrimaryKey: true }] }),
            new EntityInfo({ ID: 'e-edges', Name: 'MJ: Graph Edges', BaseTable: 'GraphEdge', BaseView: 'vwGraphEdges', Fields: [{ ID: 'f-e', Name: 'ID', IsPrimaryKey: true }] }),
            new EntityInfo({ ID: 'e-etypes', Name: 'MJ: Graph Edge Types', BaseTable: 'GraphEdgeType', BaseView: 'vwGraphEdgeTypes', Fields: [{ ID: 'f-et', Name: 'ID', IsPrimaryKey: true }] }),
            new EntityInfo({ ID: 'e-ep', Name: 'MJ: Graph Edge Providers', BaseTable: 'GraphEdgeProvider', BaseView: 'vwGraphEdgeProviders', Fields: [{ ID: 'f-ep', Name: 'ID', IsPrimaryKey: true }] }),
            new EntityInfo({ ID: 'e-thr', Name: 'MJ: Inbox Threads', BaseTable: 'InboxThread', BaseView: 'vwInboxThreads', Fields: [{ ID: 'f-t', Name: 'ID', IsPrimaryKey: true }] }),
            new EntityInfo({ ID: 'e-case', Name: 'Support: Cases', BaseTable: 'Case', BaseView: 'vwCases', Fields: [{ ID: 'f-cs', Name: 'ID', IsPrimaryKey: true }] }),
            new EntityInfo({ ID: 'e-art', Name: 'MJ: Artifacts', BaseTable: 'Artifact', BaseView: 'vwArtifacts', Fields: [{ ID: 'f-ar', Name: 'ID', IsPrimaryKey: true }] }),
            new EntityInfo({ ID: 'e-fsa', Name: 'MJ: File Storage Accounts', BaseTable: 'FileStorageAccount', BaseView: 'vwFileStorageAccounts', Fields: [{ ID: 'f-fs', Name: 'ID', IsPrimaryKey: true }] }),
        ];

        const edgeTypes = [
            { ID: 'et-sim', Name: 'SimilarIssue', GraphID: null },
            { ID: 'et-doc', Name: 'ReferencedDocument', GraphID: null },
            { ID: 'et-pol', Name: 'GoverningPolicy', GraphID: null },
            { ID: 'et-ext', Name: 'ExternalDocument', GraphID: null },
            { ID: 'et-cand', Name: 'CandidateRelated', GraphID: null },
            { ID: 'et-conf', Name: 'ConfirmedRelated', GraphID: null },
            { ID: 'et-src', Name: 'SourcedFrom', GraphID: null },
        ];

        const aliceGraph = {
            ID: GRAPH_ALICE_ID,
            ScopeEntityID: USERS_ENTITY_ID,
            ScopeEntity: PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
            ScopeRecordID: ALICE_ID,
            LoadMode: 'OnDemand',
            Status: 'Active',
        } as unknown as MJGraphEntity;

        let idSeq = 1;
        provider = {
            Entities: entities,
            EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
            RunView: vi.fn(async (params: RunViewParams, ctxUser?: UserInfo) => {
                if (params.EntityName === 'MJ: Graphs') {
                    const rows = ctxUser?.ID === ALICE_ID ? [aliceGraph] : [];
                    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 1, ErrorMessage: '' };
                }
                if (params.EntityName === 'MJ: Graph Edge Providers') {
                    return { Success: true, Results: [{ ID: 'ep-1', IsActive: true }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
                }
                if (params.EntityName === 'MJ: Graph Concept Types') {
                    return { Success: true, Results: [{ ID: 'ct-ext', Name: EXTERNAL_DOCUMENT_CONCEPT_TYPE_NAME }, { ID: 'ct-note', Name: 'Note' }], RowCount: 2, TotalRowCount: 2, ExecutionTime: 1, ErrorMessage: '' };
                }
                if (params.EntityName === 'MJ: Graph Edge Types') {
                    const matched = edgeTypes.filter((et) =>
                        params.ExtraFilter?.toLowerCase().includes(`'${et.Name.toLowerCase()}'`),
                    );
                    return { Success: true, Results: matched, RowCount: matched.length, TotalRowCount: matched.length, ExecutionTime: 1, ErrorMessage: '' };
                }
                if (params.EntityName === 'MJ: Graph Concepts' && params.ExtraFilter?.includes('GraphID =')) {
                    const rows = storedConcepts.filter((c) => params.ExtraFilter?.toLowerCase().includes(c.Name.toLowerCase()));
                    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 1, ErrorMessage: '' };
                }
                if (params.EntityName === 'MJ: Graph Edges') {
                    const f = params.ExtraFilter ?? '';
                    const wantsRejectedOrApproved = f.includes("Status IN ('Approved', 'Rejected')");
                    const srcEntMatch = f.match(/SourceEntityID\s*=\s*'([^']+)'/i);
                    const tgtEntMatch = f.match(/TargetEntityID\s*=\s*'([^']+)'/i);
                    const srcRecMatch = f.match(/SourceRecordID[^=]*=\s*(?:LOWER\()?'([^']+)'/i);
                    const tgtRecMatch = f.match(/TargetRecordID[^=]*=\s*(?:LOWER\()?'([^']+)'/i);
                    const etMatch = f.match(/EdgeTypeID\s*=\s*'([^']+)'/i);
                    const cursor = String(params.AfterKey?.GetValueByFieldName('ID') ?? '');
                    const rows = storedEdges
                        .filter((e) => {
                            if (cursor && e.ID <= cursor) return false;
                            if (f.includes("AND Status = 'Rejected'") && e.Status !== 'Rejected') return false;
                            if (wantsRejectedOrApproved && e.Status !== 'Approved' && e.Status !== 'Rejected') return false;
                            if (srcEntMatch && e.SourceEntityID.toLowerCase() !== srcEntMatch[1].toLowerCase()) return false;
                            if (tgtEntMatch && e.TargetEntityID.toLowerCase() !== tgtEntMatch[1].toLowerCase()) return false;
                            const inboxRejection = f.includes("OR Status = 'Rejected'") && e.Status === 'Rejected';
                            if (srcRecMatch && !inboxRejection && e.SourceRecordID.toLowerCase() !== srcRecMatch[1].toLowerCase()) return false;
                            if (tgtRecMatch && e.TargetRecordID.toLowerCase() !== tgtRecMatch[1].toLowerCase()) return false;
                            if (etMatch && e.EdgeTypeID.toLowerCase() !== etMatch[1].toLowerCase()) return false;
                            return true;
                        })
                        .sort((a, b) => a.ID < b.ID ? -1 : 1)
                        .slice(0, params.MaxRows || undefined)
                        .map((e) => ({
                            ...e,
                            Save: vi.fn(async () => true),
                            Delete: vi.fn(async () => {
                                storedEdges = storedEdges.filter((x) => x.ID !== e.ID);
                                return true;
                            }),
                        }));
                    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 1, ErrorMessage: '' };
                }
                // Live entity readability checks (`ID = '...'`)
                const idMatch = params.ExtraFilter?.match(/ID\s*=\s*'([^']+)'/i);
                if (idMatch && params.EntityName) {
                    const k = `${params.EntityName.toLowerCase()}|${idMatch[1].toLowerCase()}`;
                    const allowed = ctxUser?.ID === ALICE_ID && readableRecords.has(k);
                    return { Success: true, Results: allowed ? [{ ID: idMatch[1] }] : [], RowCount: allowed ? 1 : 0, TotalRowCount: allowed ? 1 : 0, ExecutionTime: 1, ErrorMessage: '' };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
            }),
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Graph Concepts') {
                    const obj: Record<string, unknown> = { ID: `concept-${idSeq++}` };
                    obj.Save = vi.fn(async () => {
                        storedConcepts.push({
                            ID: String(obj.ID),
                            GraphID: String(obj.GraphID ?? GRAPH_ALICE_ID),
                            Name: String(obj.Name ?? ''),
                            ConceptType: EXTERNAL_DOCUMENT_CONCEPT_TYPE_NAME,
                            Specification: typeof obj.Specification === 'string' ? obj.Specification : null,
                        });
                        readableRecords.add(`mj: graph concepts|${String(obj.ID).toLowerCase()}`);
                        return true;
                    });
                    return obj;
                }
                const edgeObj: Record<string, unknown> = { ID: `edge-${idSeq++}` };
                edgeObj.Save = vi.fn(async () => {
                    const et = edgeTypes.find((t) => t.ID === edgeObj.EdgeTypeID);
                    const tgtEnt = entities.find((e) => e.ID === edgeObj.TargetEntityID);
                    const rec: StoredEdgeRow = {
                        ID: String(edgeObj.ID),
                        GraphID: String(edgeObj.GraphID ?? GRAPH_ALICE_ID),
                        EdgeTypeID: String(edgeObj.EdgeTypeID ?? ''),
                        EdgeType: et?.Name ?? 'ConfirmedRelated',
                        SourceEntityID: String(edgeObj.SourceEntityID ?? ''),
                        SourceRecordID: String(edgeObj.SourceRecordID ?? ''),
                        TargetEntityID: String(edgeObj.TargetEntityID ?? ''),
                        TargetEntity: tgtEnt?.Name ?? '',
                        TargetRecordID: String(edgeObj.TargetRecordID ?? ''),
                        Status: (edgeObj.Status as StoredEdgeRow['Status']) ?? 'Approved',
                        Weight: Number(edgeObj.Weight ?? 1),
                        Confidence: typeof edgeObj.Confidence === 'number' ? edgeObj.Confidence : null,
                        Description: typeof edgeObj.Description === 'string' ? edgeObj.Description : null,
                        Origin: typeof edgeObj.Origin === 'string' ? edgeObj.Origin : 'Declared',
                        Attributes: typeof edgeObj.Attributes === 'string' ? edgeObj.Attributes : null,
                    };
                    storedEdges = storedEdges.filter((x) => x.ID !== rec.ID);
                    storedEdges.push(rec);
                    return true;
                });
                return edgeObj;
            }),
        } as unknown as IMetadataProvider;

        alice = new UserInfo(provider, { ID: ALICE_ID, Name: 'Alice ICF', Email: 'alice@icf-example.org', Type: 'User', IsActive: true });
        bob = new UserInfo(provider, { ID: BOB_ID, Name: 'Bob ICF', Email: 'bob@icf-example.org', Type: 'User', IsActive: true });

        vi.spyOn(GraphEngine.Instance, 'EdgeProviders', 'get').mockReturnValue([
            { GraphID: GRAPH_ALICE_ID, DriverClass: 'InboxEntityLinkEdgeProvider', IsActive: true } as unknown as (typeof GraphEngine.Instance.EdgeProviders)[number],
        ]);
        vi.spyOn(GraphEngine.Instance, 'Graphs', 'get').mockReturnValue([
            { ID: CANON_GRAPH_ID, Name: 'ICF Governance Canon', GraphTypeID: CANON_TYPE_ID, ScopeEntityID: null, ScopeRecordID: null } as unknown as MJGraphEntity,
        ]);
        vi.spyOn(GraphEngine.Instance, 'GraphTypes', 'get').mockReturnValue([
            { ID: CANON_TYPE_ID, Name: 'Canon', IsCanon: true } as unknown as (typeof GraphEngine.Instance.GraphTypes)[number],
        ]);
        vi.spyOn(GraphEngine.Instance, 'Subgraph').mockResolvedValue({ Nodes: [], Edges: [] });
        vi.spyOn(GraphEngine.Instance, 'InvalidateUserGraphCaches').mockImplementation(() => {});

        vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(FileStorageEngine.Instance, 'GetAccountById').mockImplementation((id: string) =>
            NormalizeUUID(id) === NormalizeUUID(STORAGE_ACCT_ID)
                ? ({ ID: STORAGE_ACCT_ID, ProviderID: 'fsp-icf-drive' } as unknown as ReturnType<typeof FileStorageEngine.Instance.GetAccountById>)
                : undefined,
        );
        vi.spyOn(FileStorageEngine.Instance, 'GetDriver').mockResolvedValue({
            NormalizeObjectKey: (k: string) => k.trim().replace(/^\/+/, ''),
        } as unknown as Awaited<ReturnType<typeof FileStorageEngine.Instance.GetDriver>>);

        vi.spyOn(StorageAccessEvaluator.Instance, 'AccessibleAccountIDs').mockImplementation(async (ids) => {
            const out = new Set<string>();
            for (const id of ids) {
                if (accessibleStorageAccounts.has(NormalizeUUID(id))) {
                    out.add(NormalizeUUID(id));
                }
            }
            return out;
        });
        vi.spyOn(StorageAccessEvaluator.Instance, 'UserCanAccessAccount').mockImplementation(async (id) =>
            accessibleStorageAccounts.has(NormalizeUUID(id)),
        );
        vi.spyOn(StorageAccessEvaluator.Instance, 'UnreadableTrackedObjectKeys').mockResolvedValue(new Set());
    });

    afterEach(() => {
        GraphRelatedContextService.Instance.SetDecisionExecutorForTesting(null);
        GraphRelatedContextService.Instance.SetSearchExecutorForTesting(null);
        RegisterPersonalGraphAgentBindingEvaluator(null);
        vi.restoreAllMocks();
    });

    it('registers all four Graph Related Context remote operations in ClassFactory', () => {
        expect(MJGlobal.Instance.ClassFactory.GetRegistration(BaseRemotableOperation, GRAPH_GET_RELATED_CONTEXT_OP_KEY)).toBeDefined();
        expect(MJGlobal.Instance.ClassFactory.GetRegistration(BaseRemotableOperation, GRAPH_CONFIRM_RELATED_CONTEXT_OP_KEY)).toBeDefined();
        expect(MJGlobal.Instance.ClassFactory.GetRegistration(BaseRemotableOperation, GRAPH_DISMISS_RELATED_CONTEXT_OP_KEY)).toBeDefined();
        expect(MJGlobal.Instance.ClassFactory.GetRegistration(BaseRemotableOperation, GRAPH_RECORD_CONTEXT_OP_KEY)).toBeDefined();
    });

    it('suppresses semantic feedback across Inbox threads but keeps other contributors local', async () => {
        const source = provider.EntityByName('MJ: Inbox Threads')!;
        const edge: StoredEdgeRow = {
            ID: 'dismissal', GraphID: GRAPH_ALICE_ID, EdgeTypeID: 'candidate', EdgeType: 'CandidateRelated',
            SourceEntityID: source.ID, SourceRecordID: 'other-thread', TargetEntityID: 'cases', TargetEntity: 'Support: Cases',
            TargetRecordID: 'case-icf-42', Status: 'Rejected', Weight: 0, Attributes: JSON.stringify({ SourceOrigin: 'SemanticSpan' }),
        };
        storedEdges.push(edge, { ...edge, ID: 'local', Attributes: null, TargetRecordID: 'case-icf-43' });
        const state = await GraphRelatedContextService.Instance['loadSourceEdgeState'](
            provider, alice, GRAPH_ALICE_ID, source.Name, THR_SRC_ID,
        );
        expect([...state.RejectedKeys]).toEqual(['support: cases|case-icf-42']);
    });

    it('retains a source approval and global storage rejection after more than 200 unrelated decisions', async () => {
        const source = provider.EntityByName('MJ: Inbox Threads')!;
        const edge: StoredEdgeRow = {
            ID: 'prior', GraphID: GRAPH_ALICE_ID, EdgeTypeID: 'candidate', EdgeType: 'CandidateRelated',
            SourceEntityID: source.ID, SourceRecordID: 'another', TargetEntityID: 'cases', TargetEntity: 'Support: Cases',
            TargetRecordID: 'case-icf-42', Status: 'Rejected', Weight: 0, Attributes: '{}',
        };
        for (let i = 0; i < 225; i++) storedEdges.push({ ...edge, ID: 'local-' + i, TargetRecordID: 'other-' + i });
        storedEdges.push({ ...edge, ID: 'z-approved', SourceRecordID: THR_SRC_ID, Status: 'Approved', Attributes: null },
            { ...edge, ID: 'z-global', TargetRecordID: 'pointer', Attributes: JSON.stringify({
                DismissalScope: 'InboxGlobal', storageAccountId: STORAGE_ACCT_ID, storageObjectId: 'file-id',
            }) });
        const state = await GraphRelatedContextService.Instance['loadSourceEdgeState'](
            provider, alice, GRAPH_ALICE_ID, source.Name, THR_SRC_ID,
        );
        expect(state.ApprovedByKey.get('support: cases|case-icf-42')?.EdgeID).toBe('z-approved');
        expect(state.RejectedKeys).toEqual(new Set(['support: cases|pointer', `storage|${NormalizeUUID(STORAGE_ACCT_ID)}|file-id`]));
    });

    it('runs Stage 1 recall + Stage 2 Decision Model classification, drops Noise, and maps 3-Target sections accurately', async () => {
        GraphRelatedContextService.Instance.SetSearchExecutorForTesting(async () => ({
            Success: true,
            TotalCount: 4,
            ElapsedMs: 12,
            SourceCounts: { Vector: 1, FullText: 1, Entity: 1, Storage: 1 },
            Providers: [],
            Results: [
                {
                    ID: 'case-icf-42',
                    EntityName: 'Support: Cases',
                    EntityDisplayName: 'Support Case',
                    RecordID: 'case-icf-42',
                    SourceType: 'entity',
                    ResultType: 'entity-record',
                    Title: 'Case #42 — ICF Renewal Portal Checkout Timeout',
                    Snippet: 'Duplicate 504 timeout during ICF coach renewal checkout.',
                    Score: 0.91,
                    ScoreBreakdown: { Entity: 0.91 },
                    Tags: [],
                    MatchedAt: new Date(),
                },
                {
                    ID: 'canon-refund-sla',
                    EntityName: 'MJ: Graph Concepts',
                    EntityDisplayName: 'Canon Policy',
                    RecordID: 'canon-refund-sla',
                    SourceType: 'graph',
                    ResultType: 'entity-record',
                    Title: 'ICF Renewal Refund & Grace Period Policy',
                    Snippet: 'Portal outages trigger automatic 14-day credential grace period.',
                    Score: 0.88,
                    ScoreBreakdown: { Graph: 0.88 },
                    Tags: [],
                    RawMetadata: JSON.stringify({ graphId: CANON_GRAPH_ID, graphName: 'ICF Governance Canon' }),
                    MatchedAt: new Date(),
                },
                {
                    ID: 'drive-obj-spec-9',
                    EntityName: 'MJ: File Storage Accounts',
                    EntityDisplayName: 'SharePoint File',
                    RecordID: 'drive-obj-spec-9',
                    SourceType: 'storage',
                    ResultType: 'storage-file',
                    Title: 'ICF_Portal_Checkout_Runbook.pdf',
                    Snippet: 'Steps to verify renewal checkout payment gateway retries.',
                    Score: 0.82,
                    ScoreBreakdown: { Storage: 0.82 },
                    Tags: [],
                    RawMetadata: JSON.stringify({ storageAccountId: STORAGE_ACCT_ID, storageObjectId: 'drive-obj-spec-9', storagePath: '/ICF/Ops/ICF_Portal_Checkout_Runbook.pdf' }),
                    MatchedAt: new Date(),
                },
                {
                    ID: 'case-noise-99',
                    EntityName: 'Support: Cases',
                    EntityDisplayName: 'Support Case',
                    RecordID: 'case-noise-99',
                    SourceType: 'fulltext',
                    ResultType: 'entity-record',
                    Title: 'Office Catering Order Portal Password',
                    Snippet: 'Unrelated lunch catering portal login reset.',
                    Score: 0.75,
                    ScoreBreakdown: { FullText: 0.75 },
                    Tags: [],
                    MatchedAt: new Date(),
                },
            ],
        }));

        GraphRelatedContextService.Instance.SetDecisionExecutorForTesting(async ({ Candidates }) => {
            const verdicts = new Map<string, RelatedContextDecisionVerdict>();
            for (const c of Candidates) {
                const k = BuildRelatedContextCandidateKey(c);
                if (c.RecordID === 'case-icf-42') {
                    verdicts.set(k, { CandidateKey: k, RelationType: 'SimilarIssue', Confidence: 0.94 });
                } else if (c.RecordID === 'canon-refund-sla') {
                    verdicts.set(k, { CandidateKey: k, RelationType: 'GoverningPolicy', Confidence: 0.91 });
                } else if (c.RecordID === 'drive-obj-spec-9') {
                    verdicts.set(k, { CandidateKey: k, RelationType: 'ReferencedDocument', Confidence: 0.87 });
                } else {
                    verdicts.set(k, { CandidateKey: k, RelationType: 'Noise', Confidence: 0.96 });
                }
            }
            return { ModelUsed: 'gemini-decision-2', Verdicts: verdicts };
        });

        const res = await GraphRelatedContextService.Instance.GetRelatedContext(
            { SourceEntityName: 'MJ: Inbox Threads', SourceRecordID: THR_SRC_ID },
            provider,
            alice,
        );

        expect(res.Success).toBe(true);
        expect(res.ClassifierModelUsed).toBe('gemini-decision-2');
        expect(res.FilteredNoiseCount).toBe(1); // Catering portal noise cleanly dropped!
        expect(res.Items).toHaveLength(3);

        const simCase = res.Items.find((i) => i.RecordID === 'case-icf-42');
        expect(simCase?.RelationType).toBe('SimilarIssue');
        expect(simCase?.Section).toBe('SimilarIssues');
        expect(simCase?.EpistemicTier).toBe('SharedRecord');

        const policy = res.Items.find((i) => i.RecordID === 'canon-refund-sla');
        expect(policy?.RelationType).toBe('GoverningPolicy');
        expect(policy?.Section).toBe('PoliciesAndCanon');
        expect(policy?.EpistemicTier).toBe('GovernedCanon');

        const extDoc = res.Items.find((i) => i.RecordID === 'drive-obj-spec-9');
        expect(extDoc?.RelationType).toBe('ReferencedDocument');
        expect(extDoc?.Section).toBe('RelatedDocsAndStorage');
        expect(extDoc?.TargetKind).toBe('ExternalStorageFile');
    });

    it('supports Confirm (Target B & Target C ExternalDocument pointer + SourcedFrom), live storage revocation, and unconditional Dismiss suppression', async () => {
        // Confirm Target C ExternalStorageFile -> creates ExternalDocument pointer concept + SourcedFrom edge + outbound edge!
        const confirmExt = await GraphRelatedContextService.Instance.ConfirmRelatedContext(
            {
                SourceEntityName: 'MJ: Inbox Threads',
                SourceRecordID: THR_SRC_ID,
                TargetEntityName: 'MJ: File Storage Accounts',
                TargetRecordID: 'drive-obj-spec-9',
                TargetKind: 'ExternalStorageFile',
                EdgeTypeName: 'ReferencedDocument',
                Title: 'ICF_Portal_Checkout_Runbook.pdf',
                Rationale: 'Direct runbook for checkout timeouts',
                StorageAccountID: STORAGE_ACCT_ID,
                StorageObjectID: 'drive-obj-spec-9',
                StoragePath: '/ICF/Ops/ICF_Portal_Checkout_Runbook.pdf',
            },
            provider,
            alice,
        );
        expect(confirmExt.Success).toBe(true);
        expect(confirmExt.PointerConceptID).toBeTruthy();
        expect(confirmExt.Status).toBe('Approved');
        expect(confirmExt.Weight).toBe(1);
        expect(storedConcepts).toHaveLength(1);
        expect(storedEdges.some((e) => e.EdgeType === 'SourcedFrom' && e.TargetRecordID === STORAGE_ACCT_ID)).toBe(true);

        // Dismiss Support Case #42 -> persists Status = 'Rejected', Weight = 0.0
        const dismissRes = await GraphRelatedContextService.Instance.DismissRelatedContext(
            {
                SourceEntityName: 'MJ: Inbox Threads',
                SourceRecordID: THR_SRC_ID,
                TargetEntityName: 'Support: Cases',
                TargetRecordID: 'case-icf-42',
                TargetKind: 'EntityRecord',
                Reason: 'Different root cause',
            },
            provider,
            alice,
        );
        expect(dismissRes.Success).toBe(true);
        expect(dismissRes.Status).toBe('Rejected');

        // Subsequent GetRelatedContext MUST unconditionally suppress dismissed case-icf-42!
        GraphRelatedContextService.Instance.SetSearchExecutorForTesting(async () => ({
            Success: true,
            TotalCount: 2,
            ElapsedMs: 5,
            SourceCounts: { Entity: 1, Storage: 1 },
            Providers: [],
            Results: [
                {
                    ID: 'case-icf-42',
                    EntityName: 'Support: Cases',
                    RecordID: 'case-icf-42',
                    SourceType: 'entity',
                    ResultType: 'entity-record',
                    Title: 'Case #42',
                    Snippet: 'Dismissed case',
                    Score: 0.99,
                    ScoreBreakdown: { Entity: 0.99 },
                    Tags: [],
                    MatchedAt: new Date(),
                },
                {
                    ID: 'drive-obj-spec-9',
                    EntityName: 'MJ: File Storage Accounts',
                    RecordID: 'drive-obj-spec-9',
                    SourceType: 'storage',
                    ResultType: 'storage-file',
                    Title: 'ICF_Portal_Checkout_Runbook.pdf',
                    Snippet: 'Runbook',
                    Score: 0.85,
                    ScoreBreakdown: { Storage: 0.85 },
                    Tags: [],
                    RawMetadata: JSON.stringify({ storageAccountId: STORAGE_ACCT_ID, storageObjectId: 'drive-obj-spec-9', storagePath: '/ICF/Ops/ICF_Portal_Checkout_Runbook.pdf' }),
                    MatchedAt: new Date(),
                },
            ],
        }));

        const afterRes = await GraphRelatedContextService.Instance.GetRelatedContext(
            { SourceEntityName: 'MJ: Inbox Threads', SourceRecordID: THR_SRC_ID, BypassCache: false },
            provider,
            alice,
        );
        expect(afterRes.Items.some((i) => i.RecordID === 'case-icf-42')).toBe(false);
        // Must NEVER duplicate a confirmed ExternalDocument (M5).
        expect(afterRes.Items.filter((i) => i.RecordID === 'drive-obj-spec-9' && i.IsConfirmed)).toHaveLength(1);

        // Revoke storage account access -> confirmed ExternalDocument MUST vanish IMMEDIATELY even on a CACHE HIT (M3)!
        accessibleStorageAccounts.clear();
        const revokedCachedRes = await GraphRelatedContextService.Instance.GetRelatedContext(
            { SourceEntityName: 'MJ: Inbox Threads', SourceRecordID: THR_SRC_ID, BypassCache: false },
            provider,
            alice,
        );
        expect(revokedCachedRes.FromCache).toBe(true);
        expect(revokedCachedRes.Items.some((i) => i.RecordID === 'drive-obj-spec-9')).toBe(false);

        // Restore access and dismiss the confirmed ExternalDocument with a DIFFERENT Title -> must resolve same deterministic pointer & suppress!
        accessibleStorageAccounts.add(NormalizeUUID(STORAGE_ACCT_ID));
        const dismissExt = await GraphRelatedContextService.Instance.DismissRelatedContext(
            {
                SourceEntityName: 'MJ: Inbox Threads',
                SourceRecordID: THR_SRC_ID,
                TargetEntityName: 'MJ: File Storage Accounts',
                TargetRecordID: 'drive-obj-spec-9',
                TargetKind: 'ExternalStorageFile',
                Title: 'Completely Different Title',
                StorageAccountID: STORAGE_ACCT_ID,
            },
            provider,
            alice,
        );
        expect(dismissExt.Success).toBe(true);
        expect(storedConcepts).toHaveLength(1); // Deterministic key -> zero duplicate pointer concepts!
        const afterDismissExt = await GraphRelatedContextService.Instance.GetRelatedContext(
            { SourceEntityName: 'MJ: Inbox Threads', SourceRecordID: THR_SRC_ID, BypassCache: true },
            provider,
            alice,
        );
        expect(afterDismissExt.Items.some((i) => i.RecordID === 'drive-obj-spec-9')).toBe(false);

        // Dismissing an untracked ExternalStorageFile that was NEVER confirmed must NOT create an Approved pointer concept or SourcedFrom edge!
        const conceptCountBefore = storedConcepts.length;
        const dismissNeverConfirmed = await GraphRelatedContextService.Instance.DismissRelatedContext(
            {
                SourceEntityName: 'MJ: Inbox Threads',
                SourceRecordID: THR_SRC_ID,
                TargetEntityName: 'MJ: File Storage Accounts',
                TargetRecordID: 'drive-obj-never-confirmed',
                TargetKind: 'ExternalStorageFile',
                StorageAccountID: STORAGE_ACCT_ID,
            },
            provider,
            alice,
        );
        expect(dismissNeverConfirmed.Success).toBe(true);
        expect(storedConcepts).toHaveLength(conceptCountBefore);
    });

    it('handles Stage 2 classifier failures without misreporting Noise or caching degraded output, and validates RecordContext/ContributorKey inputs', async () => {
        GraphRelatedContextService.Instance.SetSearchExecutorForTesting(async () => ({
            Success: true,
            TotalCount: 1,
            ElapsedMs: 5,
            SourceCounts: { Entity: 1 },
            Providers: [],
            Results: [
                {
                    ID: 'case-icf-42',
                    EntityName: 'Support: Cases',
                    RecordID: 'case-icf-42',
                    SourceType: 'entity',
                    ResultType: 'entity-record',
                    Title: 'Case #42',
                    Snippet: 'Portal timeout',
                    Score: 0.9,
                    ScoreBreakdown: { Entity: 0.9 },
                    Tags: [],
                    MatchedAt: new Date(),
                },
            ],
        }));
        GraphRelatedContextService.Instance.SetDecisionExecutorForTesting(async () => {
            throw new Error('Gemini Decision 2 transient 503');
        });

        const failedRes = await GraphRelatedContextService.Instance.GetRelatedContext(
            { SourceEntityName: 'MJ: Inbox Threads', SourceRecordID: THR_SRC_ID },
            provider,
            alice,
        );
        expect(failedRes.Success).toBe(false);
        expect(failedRes.FilteredNoiseCount).toBe(0);
        expect(failedRes.ErrorMessage).toContain('503');

        // Confirm degraded output was NOT cached: recovering classifier succeeds on next call without BypassCache!
        GraphRelatedContextService.Instance.SetDecisionExecutorForTesting(async ({ Candidates }) => {
            const verdicts = new Map<string, RelatedContextDecisionVerdict>();
            for (const c of Candidates) {
                verdicts.set(BuildRelatedContextCandidateKey(c), {
                    CandidateKey: BuildRelatedContextCandidateKey(c),
                    RelationType: 'SimilarIssue',
                    Confidence: 0.93,
                });
            }
            return { ModelUsed: 'gemini-decision-2', Verdicts: verdicts };
        });
        const recovered = await GraphRelatedContextService.Instance.GetRelatedContext(
            { SourceEntityName: 'MJ: Inbox Threads', SourceRecordID: THR_SRC_ID },
            provider,
            alice,
        );
        expect(recovered.Success).toBe(true);
        expect(recovered.FromCache).toBe(false);
        expect(recovered.Items).toHaveLength(1);

        // Mismatched ContributorKey for SourceEntityName must fail closed (M7)
        const mismatchRes = await GraphRelatedContextService.Instance.GetRelatedContext(
            { SourceEntityName: 'Support: Cases', SourceRecordID: 'case-icf-42', ContributorKey: 'TestInbox' },
            provider,
            alice,
        );
        expect(mismatchRes.Success).toBe(false);

        // RecordContext rejects target-only source-less edges and Status: 'Rejected' (M8)
        const sourceLess = await GraphRelatedContextService.Instance.RecordContext(
            { TargetEntityName: 'Support: Cases', TargetRecordID: 'case-icf-42' },
            provider,
            alice,
        );
        expect(sourceLess.Success).toBe(false);

        const rejectedStatus = await GraphRelatedContextService.Instance.RecordContext(
            {
                SourceEntityName: 'MJ: Inbox Threads',
                SourceRecordID: THR_SRC_ID,
                TargetEntityName: 'Support: Cases',
                TargetRecordID: 'case-icf-42',
                Status: 'Rejected',
            },
            provider,
            alice,
        );
        expect(rejectedStatus.Success).toBe(false);

        // Confirm without StorageObjectID falls back to TargetRecordID and STILL honors live revocation (H1)
        const confirmNoObjId = await GraphRelatedContextService.Instance.ConfirmRelatedContext(
            {
                SourceEntityName: 'MJ: Inbox Threads',
                SourceRecordID: THR_SRC_ID,
                TargetEntityName: 'MJ: File Storage Accounts',
                TargetRecordID: 'drive-obj-fallback-7',
                TargetKind: 'ExternalStorageFile',
                StorageAccountID: STORAGE_ACCT_ID,
                EdgeTypeName: 'Noise' as unknown as 'ReferencedDocument',
            },
            provider,
            alice,
        );
        expect(confirmNoObjId.Success).toBe(true);
        // 'Noise' rejected by CONFIRMABLE_EDGE_TYPES -> falls back to ExternalDocument!
        expect(confirmNoObjId.EdgeTypeName).toBe('ExternalDocument');
        accessibleStorageAccounts.clear();
        GraphRelatedContextService.Instance.SetSearchExecutorForTesting(async () => ({
            Success: true,
            TotalCount: 0,
            ElapsedMs: 1,
            SourceCounts: {},
            Providers: [],
            Results: [],
        }));
        const afterRevokeFallback = await GraphRelatedContextService.Instance.GetRelatedContext(
            { SourceEntityName: 'MJ: Inbox Threads', SourceRecordID: THR_SRC_ID, BypassCache: true },
            provider,
            alice,
        );
        expect(afterRevokeFallback.Items.some((i) => i.RecordID === 'drive-obj-fallback-7')).toBe(false);
    });

    it('enforces unbound agent fail-closed guard and cross-user isolation on Confirm and GetRelatedContext', async () => {
        // Bob cannot confirm a target Alice owns / Bob cannot read!
        const bobConfirm = await GraphRelatedContextService.Instance.ConfirmRelatedContext(
            {
                SourceEntityName: 'MJ: Inbox Threads',
                SourceRecordID: THR_SRC_ID,
                TargetEntityName: 'Support: Cases',
                TargetRecordID: 'case-icf-42',
                TargetKind: 'EntityRecord',
            },
            provider,
            bob,
        );
        expect(bobConfirm.Success).toBe(false);

        // Unbound agent inside AgentExecutionContext fails closed on read & write!
        RegisterPersonalGraphAgentBindingEvaluator(async () => ({
            Allowed: false,
            ErrorCode: 'AGENT_PERSONAL_GRAPH_NOT_BOUND',
            Reason: 'Unbound agent refused.',
        }));
        await AgentExecutionContext.Instance.Run({ AgentID: 'agent-x', AgentName: 'Unbound', ContextUser: alice }, async () => {
            const r = await GraphRelatedContextService.Instance.GetRelatedContext(
                { SourceEntityName: 'MJ: Inbox Threads', SourceRecordID: THR_SRC_ID },
                provider,
                alice,
            );
            expect(r.Success).toBe(false);
            expect(r.ErrorMessage).toContain('Unbound agent refused');

            const w = await GraphRelatedContextService.Instance.RecordContext(
                { ConceptName: 'Private note' },
                provider,
                alice,
            );
            expect(w.Success).toBe(false);
        });
    });
});
