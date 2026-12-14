/**
 * GraphEvidenceRetractor: deleting a chunk retracts only what the pipeline inferred from it.
 * `Inferred` edges touching the chunk go (inside the retraction scope, so an `Approved` one can be
 * removed without `Graph: Approve Edges`); `Declared` edges stay; a concept that lost its last
 * source goes when it is `Inferred`, has no children and no `Declared` edge, and is not `Approved` in a
 * Canon graph.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EntityPermissionType, ServerOperationScopeManager, WellKnownUserSource, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import * as CoreModule from '@memberjunction/core';
import {
    AGENT_REQUESTS_ENTITY,
    GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION,
    GRAPH_PROPOSAL_WITHDRAW_OPERATION,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
} from '@memberjunction/core-entities';
import { GraphEvidenceRetractor } from '../GraphEvidenceRetractor.js';

const CHUNKS = 'e0000000-0000-4000-8000-0000000000c1';
const CONCEPTS = 'e0000000-0000-4000-8000-0000000000c2';
const OTHER = 'e0000000-0000-4000-8000-0000000000c3';
const ITEMS = 'e0000000-0000-4000-8000-0000000000c4';
const KNOWLEDGE_GRAPH = 'g0000000-0000-4000-8000-000000000001';
const CANON_GRAPH = 'g0000000-0000-4000-8000-000000000002';
const user = { ID: 'u0000000-0000-4000-8000-000000000001', Name: 'Pipeline', UserRoles: [] } as unknown as UserInfo;

beforeEach(() => {
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(user);
});

afterEach(() => {
    vi.restoreAllMocks();
});

interface EdgeRow {
    ID: string;
    EdgeType: string;
    SourceEntityID: string;
    SourceRecordID: string;
    TargetEntityID: string;
    TargetRecordID: string;
    Origin: 'Declared' | 'Inferred';
    Status: 'Approved' | 'Proposed';
}

interface ConceptRow {
    ID: string;
    GraphID: string;
    Name: string;
    Origin: 'Declared' | 'Inferred';
    Status: 'Approved' | 'Proposed' | 'Provisional' | 'Deprecated' | 'Draft';
    ParentID: string | null;
    CheckDeleteRefusal?: () => string | null;
    CheckPermissions?: (type: EntityPermissionType, throwError: boolean) => boolean;
    DeleteResult?: boolean;
}

function edge(id: string, type: string, src: [string, string], tgt: [string, string], origin: EdgeRow['Origin'] = 'Inferred', status: EdgeRow['Status'] = 'Approved'): EdgeRow {
    return { ID: id, EdgeType: type, SourceEntityID: src[0], SourceRecordID: src[1], TargetEntityID: tgt[0], TargetRecordID: tgt[1], Origin: origin, Status: status };
}

/** A world: chunk c1 is being deleted, c2 survives. */
function world() {
    const edges: EdgeRow[] = [
        edge('e-k1-c1', 'SourcedFrom', [CONCEPTS, 'k1'], [CHUNKS, 'c1']),
        edge('e-k1-k3', 'Broader Than', [CONCEPTS, 'k1'], [CONCEPTS, 'k3']),
        edge('e-k2-c1', 'SourcedFrom', [CONCEPTS, 'k2'], [CHUNKS, 'c1']),
        edge('e-k2-c2', 'SourcedFrom', [CONCEPTS, 'k2'], [CHUNKS, 'c2']),
        edge('e-c1-k2', 'Mentions', [CHUNKS, 'c1'], [CONCEPTS, 'k2']),
        edge('e-k4-c1', 'SourcedFrom', [CONCEPTS, 'k4'], [CHUNKS, 'c1']),
        edge('e-k5-c1', 'SourcedFrom', [CONCEPTS, 'k5'], [CHUNKS, 'c1']),
        edge('e-k5-x', 'Governs', [CONCEPTS, 'k5'], [OTHER, 'x1'], 'Declared'),
        edge('e-k6-c1', 'SourcedFrom', [CONCEPTS, 'k6'], [CHUNKS, 'c1']),
        edge('e-x-c1', 'Describes', [OTHER, 'x1'], [CHUNKS, 'c1'], 'Declared'),
        edge('e-k8-c1', 'SourcedFrom', [CONCEPTS, 'k8'], [CHUNKS, 'c1']),
        edge('e-i1-k8', 'Mentions', [ITEMS, 'i1'], [CONCEPTS, 'k8']),
        edge('e-i1-k2', 'Mentions', [ITEMS, 'i1'], [CONCEPTS, 'k2']),
    ];
    const concepts: ConceptRow[] = [
        { ID: 'k1', GraphID: KNOWLEDGE_GRAPH, Name: 'Only from c1', Origin: 'Inferred', Status: 'Proposed', ParentID: null },
        { ID: 'k2', GraphID: KNOWLEDGE_GRAPH, Name: 'Also from c2', Origin: 'Inferred', Status: 'Proposed', ParentID: null },
        { ID: 'k3', GraphID: KNOWLEDGE_GRAPH, Name: 'Broader', Origin: 'Declared', Status: 'Approved', ParentID: null },
        { ID: 'k4', GraphID: CANON_GRAPH, Name: 'Approved by a steward in Canon', Origin: 'Inferred', Status: 'Approved', ParentID: null },
        { ID: 'k5', GraphID: KNOWLEDGE_GRAPH, Name: 'Connected by a person', Origin: 'Inferred', Status: 'Proposed', ParentID: null },
        { ID: 'k6', GraphID: KNOWLEDGE_GRAPH, Name: 'Has a child', Origin: 'Inferred', Status: 'Proposed', ParentID: null },
        { ID: 'k7', GraphID: KNOWLEDGE_GRAPH, Name: 'Child of k6', Origin: 'Declared', Status: 'Approved', ParentID: 'k6' },
        { ID: 'k8', GraphID: KNOWLEDGE_GRAPH, Name: 'Auto-approved in Knowledge', Origin: 'Inferred', Status: 'Approved', ParentID: null },
    ];
    const deletedEdges: Array<{ ID: string; InScope: boolean }> = [];
    const deletedConcepts: string[] = [];
    const deletedConceptRecords: Array<{ ID: string; InConceptScope: boolean }> = [];
    const edgeQueries: string[] = [];
    return { edges, concepts, deletedEdges, deletedConcepts, deletedConceptRecords, edgeQueries };
}

type World = ReturnType<typeof world>;

function inValues(filter: string, field: string): string[] {
    const m = new RegExp(`(?:LOWER\\()?\\[${field}\\]\\)? IN \\(([^)]*)\\)`).exec(filter);
    return m ? Array.from(m[1].matchAll(/'([^']*)'/g)).map((x) => x[1]) : [];
}

function touches(row: EdgeRow, entityID: string, ids: string[]): boolean {
    return (row.SourceEntityID === entityID && ids.includes(row.SourceRecordID)) || (row.TargetEntityID === entityID && ids.includes(row.TargetRecordID));
}

function edgeObject(row: EdgeRow, w: World): object {
    return {
        ...row,
        LatestResult: { CompleteMessage: '' },
        Delete: async () => {
            await Promise.resolve(); // the scope must survive an await inside the delete
            const inScope = ServerOperationScopeManager.Instance.IsOperationActive([GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION], 'MJ: Graph Edges', user);
            w.deletedEdges.push({ ID: row.ID, InScope: inScope });
            w.edges.splice(w.edges.indexOf(row), 1);
            return true;
        },
    };
}

function readEdges(params: RunViewParams, w: World): object[] {
    const filter = String(params.ExtraFilter ?? '');
    w.edgeQueries.push(filter);
    if (filter.includes("[EdgeType] = 'SourcedFrom'")) {
        const ids = inValues(filter, 'SourceRecordID');
        return w.edges.filter((e) => e.EdgeType === 'SourcedFrom' && e.SourceEntityID === CONCEPTS && ids.includes(e.SourceRecordID)).map((e) => ({ ...e }));
    }
    const entityID = /\[SourceEntityID\] = '([^']+)'/.exec(filter)?.[1] ?? '';
    const ids = inValues(filter, 'SourceRecordID');
    const inferredOnly = filter.includes("[Origin] = 'Inferred'");
    return w.edges.filter((e) => touches(e, entityID, ids) && (!inferredOnly || e.Origin === 'Inferred')).map((e) => edgeObject(e, w));
}

function readConcepts(params: RunViewParams, w: World): object[] {
    const filter = String(params.ExtraFilter ?? '');
    if (filter.startsWith('[ParentID]')) {
        const ids = inValues(filter, 'ParentID');
        return w.concepts.filter((c) => c.ParentID && ids.includes(c.ParentID)).map((c) => ({ ID: c.ID, ParentID: c.ParentID }));
    }
    const ids = inValues(filter, 'ID');
    return w.concepts
        .filter((c) => ids.includes(c.ID) && c.Origin === 'Inferred')
        .map((c) => ({
            ...c,
            LatestResult: { CompleteMessage: c.DeleteResult === false ? 'Unauthorized concept delete refused' : '' },
            Delete: async () => {
                await Promise.resolve();
                if (c.DeleteResult === false) {
                    return false;
                }
                const inConceptScope = ServerOperationScopeManager.Instance.IsOperationActive(
                    [GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION],
                    'MJ: Graph Concepts',
                    user,
                );
                w.deletedConcepts.push(c.ID);
                w.deletedConceptRecords.push({ ID: c.ID, InConceptScope: inConceptScope });
                const idx = w.concepts.indexOf(c);
                if (idx >= 0) {
                    w.concepts.splice(idx, 1);
                }
                return true;
            },
        }));
}

function makeProvider(w: World): IMetadataProvider {
    const runView = async (params: RunViewParams) => {
        const rows =
            params.EntityName === 'MJ: Graph Edges'
                ? readEdges(params, w)
                : params.EntityName === 'MJ: Graph Concepts'
                  ? readConcepts(params, w)
                  : params.EntityName === 'MJ: Graphs'
                    ? [{ ID: KNOWLEDGE_GRAPH, GraphTypeID: 'type-knowledge' }, { ID: CANON_GRAPH, GraphTypeID: 'type-canon' }]
                    : params.EntityName === 'MJ: Graph Types'
                      ? [{ ID: 'type-knowledge', IsCanon: false }, { ID: 'type-canon', IsCanon: true }]
                      : [];
        return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
    };
    const provider = {
        EntityByName: (name: string) =>
            name === 'MJ: Content Item Chunks'
                ? { ID: CHUNKS, Name: name }
                : name === 'MJ: Graph Concepts'
                  ? { ID: CONCEPTS, Name: name }
                  : name === 'MJ: Content Items'
                    ? { ID: ITEMS, Name: name }
                    : undefined,
        RunView: runView,
        RunViews: async (list: RunViewParams[]) => Promise.all(list.map((p) => runView(p))),
    };
    return provider as unknown as IMetadataProvider;
}

describe('GraphEvidenceRetractor', () => {
    it('removes the inferred edges of a deleted chunk inside the retraction scope, and keeps declared ones', async () => {
        const w = world();
        await new GraphEvidenceRetractor(makeProvider(w), user).RetractChunks(['c1']);
        const chunkEdgeIDs = ['e-k1-c1', 'e-k2-c1', 'e-c1-k2', 'e-k4-c1', 'e-k5-c1', 'e-k6-c1', 'e-k8-c1'];
        expect(w.deletedEdges.filter((d) => chunkEdgeIDs.includes(d.ID)).map((d) => d.ID).sort()).toEqual([...chunkEdgeIDs].sort());
        expect(w.deletedEdges.every((d) => d.InScope)).toBe(true);
        expect(w.edges.map((e) => e.ID)).toContain('e-x-c1');
        expect(w.edges.map((e) => e.ID)).toContain('e-k2-c2');
    });

    it('removes a concept left with no source when it is Inferred, childless, not connected by a person and not Approved in Canon', async () => {
        const w = world();
        const result = await new GraphEvidenceRetractor(makeProvider(w), user).RetractChunks(['c1']);
        // k1 (Proposed) and k8 (auto-approved in a Knowledge graph) go; k4 (Approved in Canon), k5
        // (a Declared edge), k6 (a child) and k2 (still sourced from c2) stay.
        expect([...w.deletedConcepts].sort()).toEqual(['k1', 'k8']);
        // Their remaining inferred edges go with them.
        expect(w.deletedEdges.map((d) => d.ID)).toEqual(expect.arrayContaining(['e-k1-k3', 'e-i1-k8']));
        expect(w.edges.map((e) => e.ID)).toEqual(expect.arrayContaining(['e-k5-x', 'e-i1-k2']));
        expect(result).toEqual({ EdgesRemoved: 9, ConceptsRemoved: 2, ReviewRequestsRaised: 0 });
    });

    it("retracts a content item's Mentions edges, keeping a concept that is still sourced", async () => {
        const w = world();
        const result = await new GraphEvidenceRetractor(makeProvider(w), user).RetractContentItems(['i1']);
        expect(w.deletedEdges.map((d) => d.ID).sort()).toEqual(['e-i1-k2', 'e-i1-k8']);
        expect(w.deletedConcepts).toEqual([]);
        expect(result).toEqual({ EdgesRemoved: 2, ConceptsRemoved: 0, ReviewRequestsRaised: 0 });
    });

    it('does not query graph types with an empty list when the concepts\' graphs are gone', async () => {
        const w = world();
        const provider = makeProvider(w);
        const original = provider.RunView.bind(provider);
        const queried: string[] = [];
        (provider as unknown as { RunView: typeof original }).RunView = async (params, u) => {
            queried.push(params.EntityName ?? '');
            const result = await original(params, u);
            return params.EntityName === 'MJ: Graphs' ? { ...result, Results: [], RowCount: 0, TotalRowCount: 0 } : result;
        };
        await new GraphEvidenceRetractor(provider, user).RetractChunks(['c1']);
        expect(queried).toContain('MJ: Graphs');
        expect(queried).not.toContain('MJ: Graph Types');
        // With no graph to say otherwise, k4 is not Canon, so the orphan goes too.
        expect([...w.deletedConcepts].sort()).toEqual(['k1', 'k4', 'k8']);
    });

    it('is idempotent: a second retraction of the same chunk finds nothing', async () => {
        const w = world();
        const retractor = new GraphEvidenceRetractor(makeProvider(w), user);
        await retractor.RetractChunks(['c1']);
        expect(await retractor.RetractChunks(['c1'])).toEqual({ EdgesRemoved: 0, ConceptsRemoved: 0, ReviewRequestsRaised: 0 });
    });

    it('throws when an edge cannot be deleted, so the chunk stays pending', async () => {
        const w = world();
        const provider = makeProvider(w);
        const original = provider.RunView.bind(provider);
        (provider as unknown as { RunView: typeof original }).RunView = async (params, u) => {
            const result = await original(params, u);
            if (params.EntityName === 'MJ: Graph Edges' && !String(params.ExtraFilter).includes('SourcedFrom')) {
                for (const row of result.Results as Array<{ Delete: () => Promise<boolean> }>) {
                    row.Delete = async () => false;
                }
            }
            return result;
        };
        await expect(new GraphEvidenceRetractor(provider, user).RetractChunks(['c1'])).rejects.toThrow(/could not delete graph edge/);
    });

    it('deletes pipeline-approved single-source concepts inside GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION and batches orphan edge lookups', async () => {
        const w = world();
        // Add a Provisional Inferred concept backed only by c1 and mentioned by i1
        w.concepts.push({ ID: 'k9', GraphID: KNOWLEDGE_GRAPH, Name: 'Provisional from c1', Origin: 'Inferred', Status: 'Provisional', ParentID: null });
        w.edges.push(edge('e-k9-c1', 'SourcedFrom', [CONCEPTS, 'k9'], [CHUNKS, 'c1']));
        w.edges.push(edge('e-i1-k9', 'Mentions', [ITEMS, 'i1'], [CONCEPTS, 'k9']));

        const result = await new GraphEvidenceRetractor(makeProvider(w), user).RetractChunks(['c1']);
        expect(w.deletedConcepts.sort()).toEqual(['k1', 'k8', 'k9']);
        expect(w.deletedConceptRecords.every((r) => r.InConceptScope)).toBe(true);
        expect(result).toEqual({ EdgesRemoved: 11, ConceptsRemoved: 3, ReviewRequestsRaised: 0 });

        // Batch verification: only one non-SourcedFrom concept edge query for all orphans together
        const orphanEdgeQueries = w.edgeQueries.filter((f) => f.includes(`[SourceEntityID] = '${CONCEPTS}'`) && !f.includes("[EdgeType] = 'SourcedFrom'"));
        expect(orphanEdgeQueries).toHaveLength(1);
    });

    it('preserves remaining edges when an orphaned concept fails governance pre-validation (CheckDeleteRefusal or Deprecated tombstone)', async () => {
        const w = world();
        w.concepts.push(
            {
                ID: 'k-refused',
                GraphID: KNOWLEDGE_GRAPH,
                Name: 'Refused by CheckDeleteRefusal',
                Origin: 'Inferred',
                Status: 'Approved',
                ParentID: null,
                CheckDeleteRefusal: () => 'Curated guard refused deletion',
            },
            {
                ID: 'k-deprecated',
                GraphID: KNOWLEDGE_GRAPH,
                Name: 'Deprecated tombstone',
                Origin: 'Inferred',
                Status: 'Deprecated',
                ParentID: null,
            },
        );
        w.edges.push(
            edge('e-kref-c1', 'SourcedFrom', [CONCEPTS, 'k-refused'], [CHUNKS, 'c1']),
            edge('e-i1-kref', 'Mentions', [ITEMS, 'i1'], [CONCEPTS, 'k-refused']),
            edge('e-kdep-c1', 'SourcedFrom', [CONCEPTS, 'k-deprecated'], [CHUNKS, 'c1']),
            edge('e-i1-kdep', 'Mentions', [ITEMS, 'i1'], [CONCEPTS, 'k-deprecated']),
        );

        await new GraphEvidenceRetractor(makeProvider(w), user).RetractChunks(['c1']);

        expect(w.deletedConcepts).not.toContain('k-refused');
        expect(w.deletedConcepts).not.toContain('k-deprecated');
        // Their remaining Mentions edges must be preserved because pre-validation failed before edge removal
        expect(w.edges.map((e) => e.ID)).toEqual(expect.arrayContaining(['e-i1-kref', 'e-i1-kdep']));
        expect(w.deletedEdges.map((d) => d.ID)).not.toEqual(expect.arrayContaining(['e-i1-kref', 'e-i1-kdep']));
    });

    it('throws and rolls back the transaction when the caller lacks Delete permission on an orphaned concept', async () => {
        const w = world();
        w.concepts.push({
            ID: 'k-noperm',
            GraphID: KNOWLEDGE_GRAPH,
            Name: 'No Delete permission',
            Origin: 'Inferred',
            Status: 'Approved',
            ParentID: null,
            CheckPermissions: () => false,
        });
        w.edges.push(
            edge('e-knoperm-c1', 'SourcedFrom', [CONCEPTS, 'k-noperm'], [CHUNKS, 'c1']),
            edge('e-i1-knoperm', 'Mentions', [ITEMS, 'i1'], [CONCEPTS, 'k-noperm']),
        );

        let committed = 0;
        let rolledBack = 0;
        const baseProvider = makeProvider(w);
        const transactionalProvider: IMetadataProvider = Object.assign(Object.create(Object.getPrototypeOf(baseProvider)), baseProvider, {
            SupportsEntityTransactions: true,
            BeginEntityTransaction: async () => ({
                IsNested: false,
                Commit: async () => {
                    committed++;
                },
                Rollback: async () => {
                    rolledBack++;
                },
            }),
        });

        await expect(new GraphEvidenceRetractor(transactionalProvider, user).RetractChunks(['c1'])).rejects.toThrow(
            /lacks Delete permission on concept 'No Delete permission' \(k-noperm\)/,
        );
        expect(committed).toBe(0);
        expect(rolledBack).toBe(1);
        expect(w.deletedConcepts).not.toContain('k-noperm');
        expect(w.edges.map((e) => e.ID)).toContain('e-i1-knoperm');
    });

    it('throws and rolls back the entity transaction on unauthorized concept deletion rejection', async () => {
        const w = world();
        const k8 = w.concepts.find((c) => c.ID === 'k8')!;
        k8.DeleteResult = false;

        let committed = 0;
        let rolledBack = 0;
        const baseProvider = makeProvider(w);
        const transactionalProvider: IMetadataProvider = Object.assign(Object.create(Object.getPrototypeOf(baseProvider)), baseProvider, {
            SupportsEntityTransactions: true,
            BeginEntityTransaction: async () => ({
                IsNested: false,
                Commit: async () => {
                    committed++;
                },
                Rollback: async () => {
                    rolledBack++;
                },
            }),
        });

        await expect(new GraphEvidenceRetractor(transactionalProvider, user).RetractChunks(['c1'])).rejects.toThrow(/could not delete orphaned concept/);
        expect(committed).toBe(0);
        expect(rolledBack).toBe(1);
    });

    it('Finding 419 / W1B_M4: removes Proposed Inferred SourcedFrom edges and deletes the orphaned Proposed Inferred concept', async () => {
        const w = world();
        // Add a Proposed Inferred concept whose ONLY SourcedFrom edge is also Proposed
        w.concepts.push({ ID: 'k-prop', GraphID: CANON_GRAPH, Name: 'Proposed Orphan', Origin: 'Inferred', Status: 'Proposed', ParentID: null });
        w.edges.push(edge('e-kprop-c1', 'SourcedFrom', [CONCEPTS, 'k-prop'], [CHUNKS, 'c1'], 'Inferred', 'Proposed'));

        const result = await new GraphEvidenceRetractor(makeProvider(w), user).RetractChunks(['c1']);
        // Load query must NOT filter out Proposed status
        expect(w.edgeQueries.some((q) => q.includes("[Status] <> 'Proposed'"))).toBe(false);
        expect(w.deletedEdges.map((d) => d.ID)).toContain('e-kprop-c1');
        expect(w.deletedConcepts).toContain('k-prop');
        expect(result.ConceptsRemoved).toBe(3); // k1, k8, k-prop
    });

    it('D43: raises a Source Retraction proposal and non-waking review request in the same transaction when an Approved Canon concept loses its last SourcedFrom source', async () => {
        const w = world();
        const savedProposals: Array<Record<string, string | number | boolean | null>> = [];
        const savedSources: Array<Record<string, string | number | boolean | null>> = [];
        const savedRequests: Array<Record<string, string | number | boolean | null>> = [];
        let committed = 0;
        let rolledBack = 0;
        let inTransaction = false;

        const baseProvider = makeProvider(w);
        const origEntityByName = baseProvider.EntityByName.bind(baseProvider);
        const origRunView = baseProvider.RunView.bind(baseProvider);
        let txDepth = 0;
        const d43Provider: IMetadataProvider = Object.assign(Object.create(Object.getPrototypeOf(baseProvider)), baseProvider, {
            SupportsEntityTransactions: true,
            BeginEntityTransaction: async () => {
                const isNested = txDepth > 0;
                txDepth++;
                inTransaction = true;
                return {
                    IsNested: isNested,
                    Commit: async () => {
                        txDepth--;
                        if (!isNested) {
                            inTransaction = false;
                            committed++;
                        }
                    },
                    Rollback: async () => {
                        txDepth = Math.max(0, txDepth - 1);
                        if (!isNested) {
                            inTransaction = false;
                            rolledBack++;
                        }
                    },
                };
            },
            EntityByName: (name: string) =>
                name === 'MJ: AI Agent Learning Cycle Proposals'
                    ? { ID: 'e0000000-0000-4000-8000-0000000000p1', Name: name }
                    : origEntityByName(name),
            RunView: async (params: RunViewParams, u: UserInfo) => {
                if (params.EntityName === 'MJ: AI Agents') {
                    return { Success: true, Results: [{ ID: '8CC7BB7B-AA0A-4AE7-A9A0-261E4DE2A411', Name: 'Canon Reviewer' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === 'MJ: AI Agent Request Types') {
                    return { Success: true, Results: [{ ID: '2ECB140B-1350-4F25-9E16-FA58F65AB7F9', Name: 'Canon Source Retraction Review' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                    return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                return origRunView(params, u);
            },
            GetEntityObject: async (entityName: string) => {
                if (entityName === 'MJ: Graph Concepts') {
                    const conceptRec: Record<string, unknown> = {
                        ID: '',
                        GraphID: '',
                        Status: '',
                        InnerLoad: async (key: { GetValueByIndex?: (idx: number) => unknown; KeyValuePairs?: Array<{ Value: unknown }> }) => {
                            const id = String(key.GetValueByIndex ? key.GetValueByIndex(0) : key.KeyValuePairs?.[0]?.Value ?? '');
                            const found = w.concepts.find((c) => c.ID === id);
                            if (!found) {
                                return false;
                            }
                            Object.assign(conceptRec, found);
                            return true;
                        },
                    };
                    return conceptRec;
                }
                const rec: Record<string, string | number | boolean | null | (() => void) | (() => Promise<boolean>)> = {
                    ID: '',
                    NewRecord: () => undefined,
                    LatestResult: null,
                    Save: async () => {
                        expect(inTransaction).toBe(true);
                        if (entityName === 'MJ: AI Agent Learning Cycle Proposals') {
                            if (!rec.ID) {
                                rec.ID = `p-${savedProposals.length + 1}`;
                                savedProposals.push(rec as Record<string, string | number | boolean | null>);
                            }
                        } else if (entityName === 'MJ: AI Agent Learning Cycle Proposal Sources') {
                            rec.ID = `ps-${savedSources.length + 1}`;
                            savedSources.push(rec as Record<string, string | number | boolean | null>);
                        } else if (entityName === 'MJ: AI Agent Requests') {
                            rec.ID = `req-${savedRequests.length + 1}`;
                            savedRequests.push(rec as Record<string, string | number | boolean | null>);
                        }
                        return true;
                    },
                };
                return rec;
            },
        });

        const result = await new GraphEvidenceRetractor(d43Provider, user).RetractChunks(['c1']);
        expect(committed).toBe(1);
        expect(rolledBack).toBe(0);
        expect(result.ReviewRequestsRaised).toBe(1);
        // k4 (Approved in Canon) is kept, never deleted or deprecated
        expect(w.concepts.find((c) => c.ID === 'k4')?.Status).toBe('Approved');
        expect(savedProposals).toHaveLength(1);
        expect(savedProposals[0].SamplerStrategy).toBe('Source Retraction');
        expect(savedProposals[0].ProposalType).toBe('Deprecate Concept');
        expect(savedProposals[0].AppliedGraphConceptID).toBe('k4');
        expect(savedProposals[0].ApprovalRequestID).toBe('req-1');
        expect(savedSources).toHaveLength(1);
        expect(savedSources[0].SourceGraphConceptID).toBe('k4');
        expect(savedRequests).toHaveLength(1);
        expect(savedRequests[0].OriginatingAgentRunID).toBeNull();
        expect(savedRequests[0].OriginatingTaskID).toBeNull();
        expect(savedRequests[0].AgentID).toBe('8CC7BB7B-AA0A-4AE7-A9A0-261E4DE2A411');
    });

    it('Findings 459 & 460: logs resolveSystemUser errors and closes open ApprovalRequestID review requests in the same transaction when rolling back proposals', async () => {
        const w = world();
        w.concepts.push({ ID: 'k-open', GraphID: CANON_GRAPH, Name: 'Open Proposed', Origin: 'Inferred', Status: 'Proposed', ParentID: null });
        w.edges.push(edge('e-kopen-c1', 'SourcedFrom', [CONCEPTS, 'k-open'], [CHUNKS, 'c1'], 'Inferred', 'Proposed'));

        const logErrorSpy = vi.spyOn(CoreModule, 'LogError').mockImplementation(() => undefined);
        const sysUserSpy = vi
            .spyOn(WellKnownUserSource.Instance, 'GetSystemUser')
            .mockRejectedValueOnce(new Error('system user lookup timeout'))
            .mockResolvedValue(user);

        let inTx = false;
        let commits = 0;
        let proposalSavedInWithdrawScope = false;
        let requestClosedInWithdrawScope = false;
        const OPEN_REQ_ID = '99999999-9999-4999-8999-999999999999';
        const openProposal = {
            ID: '88888888-8888-4888-8888-888888888888',
            Status: 'Awaiting Approval' as string,
            AppliedGraphConceptID: 'k-open' as string | null,
            ApprovalRequestID: OPEN_REQ_ID,
            LatestResult: null as { CompleteMessage: string } | null,
            Save: async () => {
                expect(inTx).toBe(true);
                const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
                    [GRAPH_PROPOSAL_WITHDRAW_OPERATION],
                    PROPOSAL_LEDGER_ENTITY,
                );
                proposalSavedInWithdrawScope = Boolean(frame?.targetRecordId === openProposal.ID);
                return true;
            },
        };
        const openRequest = {
            ID: OPEN_REQ_ID,
            Status: 'Requested' as string,
            LatestResult: null as { CompleteMessage: string } | null,
            InnerLoad: async () => true,
            Save: async () => {
                expect(inTx).toBe(true);
                const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
                    [GRAPH_PROPOSAL_WITHDRAW_OPERATION],
                    AGENT_REQUESTS_ENTITY,
                );
                requestClosedInWithdrawScope = Boolean(frame?.targetRecordId === OPEN_REQ_ID);
                return true;
            },
        };

        const baseProvider = makeProvider(w);
        const origEntityByName = baseProvider.EntityByName.bind(baseProvider);
        const origRunView = baseProvider.RunView.bind(baseProvider);
        let txDepth = 0;
        const provider: IMetadataProvider = Object.assign(Object.create(Object.getPrototypeOf(baseProvider)), baseProvider, {
            SupportsEntityTransactions: true,
            BeginEntityTransaction: async () => {
                const isNested = txDepth > 0;
                txDepth++;
                inTx = true;
                return {
                    IsNested: isNested,
                    Commit: async () => {
                        txDepth--;
                        if (!isNested) {
                            inTx = false;
                            commits++;
                        }
                    },
                    Rollback: async () => {
                        txDepth = Math.max(0, txDepth - 1);
                        if (!isNested) inTx = false;
                    },
                };
            },
            EntityByName: (name: string) =>
                name === PROPOSAL_LEDGER_ENTITY
                    ? { ID: 'e0000000-0000-4000-8000-0000000000p1', Name: name }
                    : origEntityByName(name),
            RunView: async (params: RunViewParams, u: UserInfo) => {
                if (params.EntityName === PROPOSAL_LEDGER_ENTITY && String(params.ExtraFilter).includes("'k-open'")) {
                    return { Success: true, Results: [openProposal], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === PROPOSAL_LEDGER_ENTITY || params.EntityName === PROPOSAL_SOURCE_ENTITY) {
                    return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                return origRunView(params, u);
            },
            RunViews: async (list: RunViewParams[], u: UserInfo) =>
                Promise.all(list.map((p) => (provider as unknown as { RunView: (pp: RunViewParams, uu: UserInfo) => Promise<unknown> }).RunView(p, u))),
            GetEntityObject: async (entityName: string) => {
                if (entityName === 'MJ: Graph Concepts') {
                    const conceptRec: Record<string, unknown> = {
                        ID: '',
                        GraphID: '',
                        Status: '',
                        InnerLoad: async (key: { GetValueByIndex?: (idx: number) => unknown; KeyValuePairs?: Array<{ Value: unknown }> }) => {
                            const id = String(key.GetValueByIndex ? key.GetValueByIndex(0) : key.KeyValuePairs?.[0]?.Value ?? '');
                            const found = w.concepts.find((c) => c.ID === id);
                            if (!found) {
                                return false;
                            }
                            Object.assign(conceptRec, found);
                            return true;
                        },
                    };
                    return conceptRec;
                }
                if (entityName === AGENT_REQUESTS_ENTITY) {
                    let loadedExisting = false;
                    const reqObj: Record<string, unknown> = {
                        ID: '',
                        Status: 'Requested',
                        LatestResult: null,
                        NewRecord: () => {
                            loadedExisting = false;
                            reqObj.ID = 'd43-new-req';
                        },
                        InnerLoad: async (key: { KeyValuePairs: Array<{ Value: string }> }) => {
                            if (key.KeyValuePairs[0]?.Value === OPEN_REQ_ID) {
                                loadedExisting = true;
                                reqObj.ID = openRequest.ID;
                                reqObj.Status = openRequest.Status;
                                return true;
                            }
                            return false;
                        },
                        Save: async () => {
                            if (loadedExisting) {
                                openRequest.Status = String(reqObj.Status);
                                return openRequest.Save();
                            }
                            if (!reqObj.ID) reqObj.ID = 'd43-new-req';
                            return true;
                        },
                    };
                    return reqObj;
                }
                const rec: Record<string, unknown> = { ID: 'x', NewRecord: () => undefined, Save: async () => true, LatestResult: null };
                return rec;
            },
        });

        try {
            await new GraphEvidenceRetractor(provider, user).RetractChunks(['c1']);
            expect(commits).toBe(1);
            // Finding 459: resolveSystemUser logged the error instead of swallowing it silently
            expect(logErrorSpy).toHaveBeenCalledWith(expect.stringContaining('resolveSystemUser failed: system user lookup timeout'));
            // Finding 460: rolled-back proposal AND its linked open review request both closed in same tx
            expect(openProposal.Status).toBe('Rolled Back');
            expect(openProposal.AppliedGraphConceptID).toBeNull();
            expect(proposalSavedInWithdrawScope).toBe(true);
            expect(openRequest.Status).toBe('Canceled');
            expect(requestClosedInWithdrawScope).toBe(true);
        } finally {
            sysUserSpy.mockRestore();
            logErrorSpy.mockRestore();
        }
    });

    it('Finding 494: throws a clear error instead of calling Delete() when detaching a proposal source whose target entity metadata is unavailable', async () => {
        const w = world();
        const deleteSpy = vi.fn(async () => true);
        const orphanSource = {
            ID: 'src-orphan-1',
            ProposalID: '88888888-8888-4888-8888-888888888888',
            SourceGraphEdgeID: 'e-k1-c1',
            Save: vi.fn(async () => true),
            Delete: deleteSpy,
            LatestResult: null,
        };
        const baseProvider = makeProvider(w);
        const origEntityByName = baseProvider.EntityByName.bind(baseProvider);
        const origRunView = baseProvider.RunView.bind(baseProvider);
        const provider: IMetadataProvider = Object.assign(Object.create(Object.getPrototypeOf(baseProvider)), baseProvider, {
            // Expose PROPOSAL_LEDGER_ENTITY so detach runs, while omitting MJ: Graph Edges metadata
            EntityByName: (name: string) =>
                name === PROPOSAL_LEDGER_ENTITY
                    ? { ID: 'e0000000-0000-4000-8000-0000000000p1', Name: name }
                    : origEntityByName(name),
            RunView: async (params: RunViewParams, u: UserInfo) => {
                if (params.EntityName === PROPOSAL_SOURCE_ENTITY) {
                    return { Success: true, Results: [orphanSource], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === PROPOSAL_LEDGER_ENTITY) {
                    return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                return origRunView(params, u);
            },
            RunViews: async (list: RunViewParams[], u: UserInfo) =>
                Promise.all(list.map((p) => (provider as unknown as { RunView: (pp: RunViewParams, uu: UserInfo) => Promise<unknown> }).RunView(p, u))),
        });

        await expect(new GraphEvidenceRetractor(provider, user).RetractChunks(['c1'])).rejects.toThrow(
            /target entity metadata or source record ID is unavailable/,
        );
        expect(deleteSpy).not.toHaveBeenCalled();
    });
});
