/**
 * EntityGraphOverlayStore: the edges the Graph stage synthesizes are saved inside the
 * `GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION` server operation scope, bound to the run's user, so
 * `MJGraphEdgeEntityServer` can accept the content source's policy-approved `Inferred` edges for a run
 * user who holds no `Graph: Approve Edges` (and nothing outside the save sees the scope).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerOperationScopeManager, WellKnownUserSource, type IMetadataProvider, type RunViewParams, type RunViewResult, type UserInfo } from '@memberjunction/core';
import { GetGlobalObjectStore } from '@memberjunction/global';
import {
    CANON_REVIEWER_AGENT_ID,
    GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION,
    GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import type { SynthesizedGraphConcept, SynthesizedGraphEdge } from '@memberjunction/content-pipeline-base';
import { EntityGraphOverlayStore } from '../stages/EntityGraphOverlayStore.js';
import {
    GRAPH_FATAL_REASON_ATTRIBUTE,
    GRAPH_RETRY_COUNT_ATTRIBUTE,
    GRAPH_RETRY_DELAY_ATTRIBUTE,
    GRAPH_RETRY_NOT_BEFORE_ATTRIBUTE,
    GRAPH_SKIP_REASON_ATTRIBUTE,
    GRAPH_SOURCE_CONFIG_ATTRIBUTE,
    GRAPH_SOURCE_GRAPH_ID_ATTRIBUTE,
    GRAPH_STATE_ATTRIBUTE,
} from '../stages/GraphStageItemState.js';
import { IsConceptVectorSyncSuppressed } from '../graph/CanonVectorSyncService.js';

const GRAPH_ID = '9C1E2F00-0000-4000-8000-000000000001';
const CONCEPT_ID = '9C1E2F00-0000-4000-8000-000000000002';
const CONTENT_ITEM_ID = '9C1E2F00-0000-4000-8000-000000000003';

const runUser = { ID: '9C1E2F00-0000-4000-8000-0000000000AA', Name: 'Uploader', UserRoles: [] } as unknown as UserInfo;

beforeEach(() => {
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(runUser);
});

afterEach(() => {
    vi.restoreAllMocks();
});

/** What one edge save saw: its field values and whether the pipeline's approval scope was active for its user. */
interface SaveRecord {
    Origin: string;
    Status: string;
    InScope: boolean;
    EdgeTypeID?: string;
    InitialProvToken?: string | null;
}

/** Stand-in for the `MJ: Graph Edges` entity object `UpsertEdges` fills and saves. */
class RecordingEdge {
    public ID = '';
    public GraphID = '';
    public EdgeTypeID = '';
    public SourceEntityID = '';
    public SourceRecordID = '';
    public TargetEntityID = '';
    public TargetRecordID = '';
    public Weight = 0;
    public Confidence: number | null = null;
    public Origin = '';
    public Status = '';
    public Description: string | null = null;
    public Attributes: string | null = null;
    public LatestResult = { CompleteMessage: '' };

    public constructor(
        private readonly user: UserInfo,
        private readonly saves: SaveRecord[],
        private readonly idSeq: { n: number },
        private readonly persistedEdges?: Map<string, { ID: string; GraphID: string; Status: string }>,
    ) {}

    public async InnerLoad(key: { GetValueByIndex?: (idx: number) => unknown; KeyValuePairs?: Array<{ Value: unknown }> }): Promise<boolean> {
        const id = String(key.GetValueByIndex ? key.GetValueByIndex(0) : key.KeyValuePairs?.[0]?.Value ?? '');
        const found = this.persistedEdges?.get(id);
        if (!found) {
            return false;
        }
        this.ID = found.ID;
        this.GraphID = found.GraphID;
        this.Status = found.Status;
        return true;
    }

    public NewRecord(): boolean {
        this.ID = `9C1E2F00-0000-4000-8000-${String(++this.idSeq.n).padStart(12, '0')}`;
        return true;
    }

    public async Save(): Promise<boolean> {
        await Promise.resolve(); // the scope must survive an await inside the save
        const initFrame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
            [GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION],
            'MJ: Graph Edges',
            this.user,
        );
        if (this.ID && this.persistedEdges) {
            this.persistedEdges.set(this.ID, { ID: this.ID, GraphID: this.GraphID, Status: this.Status });
        }
        this.saves.push({
            Origin: this.Origin,
            Status: this.Status,
            InScope: ServerOperationScopeManager.Instance.IsOperationActive([GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION], 'MJ: Graph Edges', this.user),
            EdgeTypeID: this.EdgeTypeID,
            InitialProvToken: initFrame?.operationToken ?? null,
        });
        return true;
    }
}

const ENTITY_IDS = {
    Concepts: '9C1E2F00-0000-4000-8000-0000000000E1',
    Items: '9C1E2F00-0000-4000-8000-0000000000E2',
    Queries: '9C1E2F00-0000-4000-8000-0000000000E3',
    Chunks: '9C1E2F00-0000-4000-8000-0000000000E4',
    Proposals: '9C1E2F00-0000-4000-8000-0000000000E5',
    Graphs: '9C1E2F00-0000-4000-8000-0000000000E6',
} as const;
const EDGE_TYPE_IDS = {
    SourcedFrom: '9C1E2F00-0000-4000-8000-0000000000F1',
    Measures: '9C1E2F00-0000-4000-8000-0000000000F2',
    RelatedTo: '9C1E2F00-0000-4000-8000-0000000000F3',
} as const;
const QUERY_ID = '9C1E2F00-0000-4000-8000-000000000004';

/** `MJ: Graph Edge Type Endpoints` rows: Measures runs from a query to a concept. */
const MEASURES_ENDPOINTS = [
    { EdgeTypeID: EDGE_TYPE_IDS.Measures, Side: 'Source', EntityID: ENTITY_IDS.Queries },
    { EdgeTypeID: EDGE_TYPE_IDS.Measures, Side: 'Target', EntityID: ENTITY_IDS.Concepts },
];

function viewResult(rows: unknown[]): RunViewResult {
    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
}

interface LedgerCaptures {
    proposals: Array<Record<string, unknown>>;
    requests: Array<Record<string, unknown>>;
}

function makeLedgerRecord(entityName: string, idSeq: { n: number }, captures?: LedgerCaptures) {
    const rec: Record<string, unknown> = {
        ID: '',
        LatestResult: { CompleteMessage: '' },
        NewRecord: () => {
            rec.ID = `9C1E2F00-0000-4000-9000-${String(++idSeq.n).padStart(12, '0')}`;
            return true;
        },
        Save: async () => {
            if (!rec.ID) {
                rec.ID = `9C1E2F00-0000-4000-9000-${String(++idSeq.n).padStart(12, '0')}`;
            }
            if (captures) {
                if (entityName === PROPOSAL_LEDGER_ENTITY) {
                    captures.proposals.push({ ...rec });
                } else if (entityName === 'MJ: AI Agent Requests') {
                    captures.requests.push({ ...rec });
                }
            }
            return true;
        },
    };
    return rec;
}

function makeProvider(
    saves: SaveRecord[],
    endpoints: unknown[] = MEASURES_ENDPOINTS,
    existingEdgeRows: unknown[] = [],
    options?: {
        includeLedgerEntity?: boolean;
        captures?: LedgerCaptures;
        conceptsById?: ReadonlyMap<string, { GraphID: string; Status: string }>;
    },
): IMetadataProvider {
    const idSeq = { n: 100 };
    const persistedEdges = new Map<string, { ID: string; GraphID: string; Status: string }>();
    const knownConcepts =
        options?.conceptsById ??
        new Map<string, { GraphID: string; Status: string }>([
            [CONCEPT_ID, { GraphID: GRAPH_ID, Status: 'Approved' }],
        ]);
    const entities = [
        { ID: ENTITY_IDS.Concepts, Name: 'MJ: Graph Concepts' },
        { ID: '9C1E2F00-0000-4000-8000-0000000000E8', Name: 'MJ: Graph Edges' },
        { ID: ENTITY_IDS.Items, Name: 'MJ: Content Items' },
        { ID: '9C1E2F00-0000-4000-8000-0000000000E9', Name: 'MJ: Content Sources' },
        { ID: ENTITY_IDS.Chunks, Name: 'MJ: Content Item Chunks' },
        { ID: ENTITY_IDS.Queries, Name: 'MJ: Queries' },
        { ID: ENTITY_IDS.Graphs, Name: 'MJ: Graphs' },
        ...(options?.includeLedgerEntity === false ? [] : [{ ID: ENTITY_IDS.Proposals, Name: PROPOSAL_LEDGER_ENTITY }]),
    ];
    const rowsFor = (params: RunViewParams): unknown[] => {
        if (params.EntityName === 'MJ: Graph Edge Types') {
            return [
                { ID: EDGE_TYPE_IDS.SourcedFrom, Name: 'Sourced From', GraphID: null, IsDirected: true, AllowStored: true },
                { ID: EDGE_TYPE_IDS.Measures, Name: 'Measures', GraphID: null, IsDirected: true, AllowStored: true },
                { ID: EDGE_TYPE_IDS.RelatedTo, Name: 'Related To', GraphID: null, IsDirected: false, AllowStored: true },
                { ID: '9C1E2F00-0000-4000-8000-0000000000F4', Name: 'Is A', GraphID: null, IsDirected: true, AllowStored: false },
            ];
        }
        if (params.EntityName === 'MJ: Graphs') {
            return [{ ID: GRAPH_ID, ScopeEntityID: null, ScopeEntity: null, ScopeRecordID: null, LoadMode: 'Preload' }];
        }
        if (params.EntityName === 'MJ: Graph Edges') {
            return existingEdgeRows;
        }
        if (params.EntityName === 'MJ: Content Items') {
            return [{ ID: CONTENT_ITEM_ID, ContentSourceID: '9C1E2F00-0000-4000-8000-0000000000C1' }];
        }
        if (params.EntityName === 'MJ: Content Sources') {
            // Finding 707: no SourceTrustTier — proves document backing (not trust tier) qualifies the proposal for review!
            return [{ ID: '9C1E2F00-0000-4000-8000-0000000000C1', Configuration: JSON.stringify({ GraphOverlay: { Enabled: true } }) }];
        }
        return params.EntityName === 'MJ: Graph Edge Type Endpoints' ? endpoints : [];
    };
    const provider = {
        Entities: entities,
        EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
        RunView: async (params: RunViewParams): Promise<RunViewResult> => viewResult(rowsFor(params)),
        RunViews: async (params: RunViewParams[]): Promise<RunViewResult[]> => params.map((p) => viewResult(rowsFor(p))),
        GetEntityObject: async (entityName: string, user: UserInfo): Promise<MJGraphEdgeEntity> => {
            if (entityName === PROPOSAL_LEDGER_ENTITY || entityName === PROPOSAL_SOURCE_ENTITY || entityName === 'MJ: AI Agent Requests') {
                return makeLedgerRecord(entityName, idSeq, options?.captures) as unknown as MJGraphEdgeEntity;
            }
            if (entityName === 'MJ: Graph Concepts') {
                const conceptObj: Record<string, unknown> = {
                    ID: '',
                    GraphID: '',
                    Status: '',
                    InnerLoad: async (key: { GetValueByIndex?: (idx: number) => unknown; KeyValuePairs?: Array<{ Value: unknown }> }) => {
                        const id = String(key.GetValueByIndex ? key.GetValueByIndex(0) : key.KeyValuePairs?.[0]?.Value ?? '');
                        const match = knownConcepts.get(id);
                        if (!match) return false;
                        conceptObj.ID = id;
                        conceptObj.GraphID = match.GraphID;
                        conceptObj.Status = match.Status;
                        return true;
                    },
                };
                return conceptObj as unknown as MJGraphEdgeEntity;
            }
            return new RecordingEdge(user, saves, idSeq, persistedEdges) as unknown as MJGraphEdgeEntity;
        },
    };
    return provider as unknown as IMetadataProvider;
}

function measures(sourceIsConcept: boolean): SynthesizedGraphEdge {
    const concept = { Entity: 'MJ: Graph Concepts', ID: CONCEPT_ID };
    const query = { Entity: 'MJ: Queries', ID: QUERY_ID };
    const [source, target] = sourceIsConcept ? [concept, query] : [query, concept];
    return {
        EdgeTypeName: 'Measures',
        SourceEntityName: source.Entity,
        SourceRecordID: source.ID,
        TargetEntityName: target.Entity,
        TargetRecordID: target.ID,
        Weight: 0.9,
        Confidence: 0.8,
        Description: 'query measures concept',
    };
}

function sourcedFrom(): SynthesizedGraphEdge {
    return {
        EdgeTypeName: 'SourcedFrom',
        SourceEntityName: 'MJ: Graph Concepts',
        SourceRecordID: CONCEPT_ID,
        TargetEntityName: 'MJ: Content Items',
        TargetRecordID: CONTENT_ITEM_ID,
        Weight: 0.9,
        Confidence: 0.8,
        Description: 'concept sourced from item',
    };
}

describe('EntityGraphOverlayStore.UpsertEdges', () => {
    it('writes Proposed edges without entering the pipeline approval scope (Frozen Test #8) and raises unassigned neutral review request (414/416/417)', async () => {
        const saves: SaveRecord[] = [];
        const captures: LedgerCaptures = { proposals: [], requests: [] };
        const saved = await new EntityGraphOverlayStore().UpsertEdges(
            GRAPH_ID,
            CONCEPT_ID,
            [sourcedFrom()],
            'Proposed',
            runUser,
            makeProvider(saves, MEASURES_ENDPOINTS, [], { captures }),
        );
        expect(saved).toBe(1);
        expect(saves).toEqual([
            { Origin: 'Inferred', Status: 'Proposed', InScope: false, EdgeTypeID: EDGE_TYPE_IDS.SourcedFrom, InitialProvToken: null },
        ]);
        expect(ServerOperationScopeManager.Instance.IsOperationActive([GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION], 'MJ: Graph Edges', runUser)).toBe(false);
        expect(captures.proposals).toHaveLength(1);
        expect(captures.requests).toHaveLength(1);
        expect(captures.requests[0].AgentID).toBe(CANON_REVIEWER_AGENT_ID);
        expect(captures.requests[0].RequestForUserID).toBeNull();
    });

    it('Finding 420 (A36): writes ALL SourcedFrom edges FIRST before concept-to-concept or concept-to-entity edges', async () => {
        const saves: SaveRecord[] = [];
        const written = await new EntityGraphOverlayStore().UpsertEdges(
            GRAPH_ID,
            CONCEPT_ID,
            [measures(false), sourcedFrom()],
            'Proposed',
            runUser,
            makeProvider(saves),
        );
        expect(written).toBe(2);
        expect(saves.map((s) => s.EdgeTypeID)).toEqual([EDGE_TYPE_IDS.SourcedFrom, EDGE_TYPE_IDS.Measures]);
    });

    it('Finding 426: throws explicitly when proposal ledger entity metadata is missing', async () => {
        const saves: SaveRecord[] = [];
        await expect(
            new EntityGraphOverlayStore().UpsertEdges(
                GRAPH_ID,
                CONCEPT_ID,
                [sourcedFrom()],
                'Proposed',
                runUser,
                makeProvider(saves, MEASURES_ENDPOINTS, [], { includeLedgerEntity: false }),
            ),
        ).rejects.toThrow(/MJ: AI Agent Learning Cycle Proposals/);
    });

    it('Finding 426 & 707: Add Synonym proposal on concept-to-concept edge targets the matched anchor concept ID and both edge and synonym proposals raise review requests', async () => {
        const saves: SaveRecord[] = [];
        const captures: LedgerCaptures = { proposals: [], requests: [] };
        const OTHER_CONCEPT = '9C1E2F00-0000-4000-8000-000000000099';
        const edge: SynthesizedGraphEdge = {
            EdgeTypeName: 'Related To',
            SourceEntityName: 'MJ: Graph Concepts',
            SourceRecordID: OTHER_CONCEPT,
            TargetEntityName: 'MJ: Graph Concepts',
            TargetRecordID: CONCEPT_ID,
            Weight: 0.8,
            Confidence: 0.9,
            Description: 'Related concept with synonym',
            Attributes: { proposedSynonym: 'Grace Window Alias' },
            SourceContentItemID: CONTENT_ITEM_ID,
        };
        const written = await new EntityGraphOverlayStore().UpsertEdges(
            GRAPH_ID,
            CONCEPT_ID,
            [edge],
            'Proposed',
            runUser,
            makeProvider(saves, [], [], {
                captures,
                // Both endpoints still Proposed (not Approved) — proves extracting document source raises the review requests!
                conceptsById: new Map([
                    [CONCEPT_ID, { GraphID: GRAPH_ID, Status: 'Proposed' }],
                    [OTHER_CONCEPT, { GraphID: GRAPH_ID, Status: 'Proposed' }],
                ]),
            }),
        );
        expect(written).toBe(1);
        const synProposal = captures.proposals.find((p) => p.ProposalType === 'Add Synonym');
        expect(synProposal).toBeDefined();
        expect(synProposal?.AppliedGraphConceptID).toBe(CONCEPT_ID);
        expect(captures.proposals).toHaveLength(2);
        expect(captures.requests).toHaveLength(2);
        expect(captures.requests.every((r) => r.RequestForUserID === null)).toBe(true);
    });

    it('Finding 707: Measures (query -> Proposed concept) edge citing its extracting document raises an unassigned review request even without SourceTrustTier', async () => {
        const saves: SaveRecord[] = [];
        const captures: LedgerCaptures = { proposals: [], requests: [] };
        const measuresEdge: SynthesizedGraphEdge = {
            ...measures(false),
            SourceContentItemID: CONTENT_ITEM_ID,
        };
        const written = await new EntityGraphOverlayStore().UpsertEdges(
            GRAPH_ID,
            CONCEPT_ID,
            [measuresEdge],
            'Proposed',
            runUser,
            makeProvider(saves, MEASURES_ENDPOINTS, [], {
                captures,
                conceptsById: new Map([[CONCEPT_ID, { GraphID: GRAPH_ID, Status: 'Proposed' }]]),
            }),
        );
        expect(written).toBe(1);
        expect(captures.proposals).toHaveLength(1);
        expect(captures.requests).toHaveLength(1);
        expect(captures.requests[0].AgentID).toBe(CANON_REVIEWER_AGENT_ID);
        expect(captures.requests[0].RequestForUserID).toBeNull();
    });

    it('Finding 540: refuses Add Synonym proposal when target concept belongs to another graph or does not exist', async () => {
        const OTHER_GRAPH_ID = '9C1E2F00-0000-4000-8000-0000000000FF';
        const FOREIGN_CONCEPT_ID = '9C1E2F00-0000-4000-8000-000000000088';
        const MISSING_CONCEPT_ID = '9C1E2F00-0000-4000-8000-000000000077';
        const saves: SaveRecord[] = [];
        const captures: LedgerCaptures = { proposals: [], requests: [] };
        const foreignEdge: SynthesizedGraphEdge = {
            EdgeTypeName: 'Related To',
            SourceEntityName: 'MJ: Graph Concepts',
            SourceRecordID: CONCEPT_ID,
            TargetEntityName: 'MJ: Graph Concepts',
            TargetRecordID: FOREIGN_CONCEPT_ID,
            Weight: 0.8,
            Confidence: 0.9,
            Description: 'Cross-graph synonym attempt',
            Attributes: { proposedSynonym: 'Foreign Alias' },
        };
        const foreignProvider = makeProvider(saves, [], [], {
            captures,
            conceptsById: new Map([
                [CONCEPT_ID, { GraphID: GRAPH_ID, Status: 'Approved' }],
                [FOREIGN_CONCEPT_ID, { GraphID: OTHER_GRAPH_ID, Status: 'Approved' }],
            ]),
        });
        await expect(
            new EntityGraphOverlayStore().UpsertEdges(GRAPH_ID, FOREIGN_CONCEPT_ID, [foreignEdge], 'Proposed', runUser, foreignProvider),
        ).rejects.toThrow(/conflicts with target edge graph|does not match target record's authoritative graph/i);
        expect(captures.proposals.filter((p) => p.ProposalType === 'Add Synonym')).toHaveLength(0);

        const missingEdge: SynthesizedGraphEdge = {
            ...foreignEdge,
            TargetRecordID: MISSING_CONCEPT_ID,
            Attributes: { proposedSynonym: 'Missing Alias' },
        };
        await expect(
            new EntityGraphOverlayStore().UpsertEdges(GRAPH_ID, MISSING_CONCEPT_ID, [missingEdge], 'Proposed', runUser, foreignProvider),
        ).rejects.toThrow(/could not be loaded, is unscoped, or is retracted/i);
        expect(captures.proposals.filter((p) => p.ProposalType === 'Add Synonym')).toHaveLength(0);
    });

    it('refuses Approved or Provisional status on proposer writes (Frozen Test #8)', async () => {
        const saves: SaveRecord[] = [];
        await expect(
            new EntityGraphOverlayStore().UpsertEdges(GRAPH_ID, CONCEPT_ID, [sourcedFrom()], 'Approved', runUser, makeProvider(saves)),
        ).rejects.toThrow(/Frozen Test #8/);
        await expect(
            new EntityGraphOverlayStore().UpsertEdges(GRAPH_ID, CONCEPT_ID, [sourcedFrom()], 'Provisional', runUser, makeProvider(saves)),
        ).rejects.toThrow(/Frozen Test #8/);
        expect(saves).toEqual([]);
    });
});

describe('EntityGraphOverlayStore.UpsertEdges — the edge-type contract is checked before writing', () => {
    it('writes an edge whose endpoints the type allows (query -> concept for Measures)', async () => {
        const saves: SaveRecord[] = [];
        const store = new EntityGraphOverlayStore();
        expect(await store.UpsertEdges(GRAPH_ID, CONCEPT_ID, [measures(false)], 'Proposed', runUser, makeProvider(saves))).toBe(1);
        expect(saves).toHaveLength(1);
        expect(store.RejectedEdgeCount).toBe(0);
    });

    it('refuses an edge that breaks its endpoint rows and never calls Save() for it', async () => {
        const saves: SaveRecord[] = [];
        const store = new EntityGraphOverlayStore();
        const written = await store.UpsertEdges(GRAPH_ID, CONCEPT_ID, [measures(true), sourcedFrom()], 'Proposed', runUser, makeProvider(saves));
        expect(written).toBe(1); // only the SourcedFrom edge, which has no endpoint rows
        expect(saves).toHaveLength(1);
        expect(store.RejectedEdgeCount).toBe(1);
    });

    it('refuses an edge type with no seeded row instead of skipping it silently', async () => {
        const saves: SaveRecord[] = [];
        const store = new EntityGraphOverlayStore();
        const unknown: SynthesizedGraphEdge = { ...sourcedFrom(), EdgeTypeName: 'Related To Something Else' };
        expect(await store.UpsertEdges(GRAPH_ID, CONCEPT_ID, [unknown], 'Proposed', runUser, makeProvider(saves))).toBe(0);
        expect(saves).toEqual([]);
        expect(store.RejectedEdgeCount).toBe(1);
    });

    it('does not insert an edge the graph already has (finding 92)', async () => {
        const saves: SaveRecord[] = [];
        const store = new EntityGraphOverlayStore();
        const existingRow = { GraphID: GRAPH_ID, EdgeTypeID: EDGE_TYPE_IDS.SourcedFrom, SourceEntityID: ENTITY_IDS.Concepts, SourceRecordID: CONCEPT_ID.toLowerCase(), TargetEntityID: ENTITY_IDS.Items, TargetRecordID: CONTENT_ITEM_ID };
        const written = await store.UpsertEdges(GRAPH_ID, CONCEPT_ID, [sourcedFrom()], 'Proposed', runUser, makeProvider(saves, MEASURES_ENDPOINTS, [existingRow]));
        expect(written).toBe(0);
        expect(saves).toEqual([]);
    });

    it('checks every candidate edge for an existing row in one read, and writes the ones the graph lacks (finding 114)', async () => {
        const saves: SaveRecord[] = [];
        const edgeReads: RunViewParams[] = [];
        const provider = makeProvider(saves, [], [{ GraphID: GRAPH_ID, EdgeTypeID: EDGE_TYPE_IDS.Measures, SourceEntityID: ENTITY_IDS.Queries, SourceRecordID: QUERY_ID, TargetEntityID: ENTITY_IDS.Concepts, TargetRecordID: CONCEPT_ID }]);
        const runView = provider.RunView.bind(provider);
        Object.assign(provider, {
            RunView: async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Graph Edges') {
                    edgeReads.push(params);
                }
                return runView(params);
            },
        });
        const written = await new EntityGraphOverlayStore().UpsertEdges(GRAPH_ID, CONCEPT_ID, [measures(false), sourcedFrom(), measures(true)], 'Proposed', runUser, provider);
        expect(edgeReads).toHaveLength(1);
        expect(written).toBe(2); // the existing Measures edge is skipped; SourcedFrom and the reverse Measures are new
    });

    it('writes a repeated edge only once within one call (finding 92)', async () => {
        const saves: SaveRecord[] = [];
        const written = await new EntityGraphOverlayStore().UpsertEdges(GRAPH_ID, CONCEPT_ID, [sourcedFrom(), sourcedFrom()], 'Proposed', runUser, makeProvider(saves));
        expect(written).toBe(1);
        expect(saves).toHaveLength(1);
    });

    it('lets any endpoint through when the type has no endpoint rows', async () => {
        const saves: SaveRecord[] = [];
        const store = new EntityGraphOverlayStore();
        expect(await store.UpsertEdges(GRAPH_ID, CONCEPT_ID, [measures(true)], 'Proposed', runUser, makeProvider(saves, []))).toBe(1);
        expect(store.RejectedEdgeCount).toBe(0);
    });
});

interface ExistingConceptRow {
    Name: string;
    Status: MJGraphConceptEntity['Status'];
    GraphID?: string;
}

interface ConceptSaveRecord {
    Name: string;
    Status: string;
    InScope: boolean;
    VectorSyncSuppressed?: boolean;
}

class RecordingConcept {
    public ID = '';
    public GraphID = '';
    public ParentID: string | null = null;
    public Name = '';
    public ConceptTypeID = '';
    public AuthorityTierID: string | null = null;
    public Description = '';
    public Specification: string | null = null;
    public Synonyms: string | null = null;
    public Status: MJGraphConceptEntity['Status'] = 'Draft';
    public LatestResult = { CompleteMessage: '' };

    public constructor(
        private readonly user: UserInfo,
        private readonly saves: ConceptSaveRecord[],
        private readonly existingById: Map<string, ExistingConceptRow>,
    ) {}

    public async InnerLoad(key: { GetValueByIndex(idx: number): unknown }): Promise<boolean> {
        const id = String(key.GetValueByIndex(0) ?? '');
        const found = this.existingById.get(id);
        if (!found) {
            return false;
        }
        this.ID = id;
        this.Name = found.Name;
        this.Status = found.Status;
        this.GraphID = found.GraphID ?? GRAPH_ID;
        return true;
    }

    public NewRecord(): boolean {
        this.ID = CONCEPT_ID;
        return true;
    }

    public async Save(): Promise<boolean> {
        await Promise.resolve();
        if (this.ID) {
            this.existingById.set(this.ID, {
                Name: this.Name,
                Status: this.Status,
                GraphID: this.GraphID || GRAPH_ID,
            });
        }
        this.saves.push({
            Name: this.Name,
            Status: this.Status,
            InScope: ServerOperationScopeManager.Instance.IsOperationActive([GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION], 'MJ: Graph Concepts', this.user),
            VectorSyncSuppressed: IsConceptVectorSyncSuppressed(),
        });
        return true;
    }
}

function makeConceptProvider(
    saves: ConceptSaveRecord[],
    existingById: ReadonlyMap<string, ExistingConceptRow> = new Map(),
    options?: {
        includeLedgerEntity?: boolean;
        captures?: LedgerCaptures;
        edgeSaves?: SaveRecord[];
        failSourcedFromEdge?: boolean;
        txEvents?: { commits: number; rollbacks: number };
        graphPermissions?: Array<{ GraphID: string; UserID: string | null; RoleID: string | null; PermissionLevel: 'None' | 'Read' | 'Use' | 'Approve' }>;
    },
): IMetadataProvider {
    const idSeq = { n: 200 };
    const persistedConcepts = new Map<string, ExistingConceptRow>(existingById);
    const persistedEdges = new Map<string, { ID: string; GraphID: string; Status: string }>();
    const entities = [
        { ID: ENTITY_IDS.Concepts, Name: 'MJ: Graph Concepts' },
        { ID: '9C1E2F00-0000-4000-8000-0000000000E8', Name: 'MJ: Graph Edges' },
        { ID: ENTITY_IDS.Items, Name: 'MJ: Content Items' },
        { ID: '9C1E2F00-0000-4000-8000-0000000000E9', Name: 'MJ: Content Sources' },
        { ID: ENTITY_IDS.Chunks, Name: 'MJ: Content Item Chunks' },
        { ID: ENTITY_IDS.Graphs, Name: 'MJ: Graphs' },
        ...(options?.includeLedgerEntity === false ? [] : [{ ID: ENTITY_IDS.Proposals, Name: PROPOSAL_LEDGER_ENTITY }]),
        ...(options?.graphPermissions ? [{ ID: '9C1E2F00-0000-4000-8000-0000000000E7', Name: 'MJ: Graph Permissions' }] : []),
    ];
    const provider: Record<string, unknown> = {
        Entities: entities,
        EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
        RunView: async (params: RunViewParams): Promise<RunViewResult> => {
            if (params.EntityName === 'MJ: Graphs') {
                return viewResult([{ ID: GRAPH_ID, ScopeEntityID: null, ScopeEntity: null, ScopeRecordID: null, LoadMode: 'Preload' }]);
            }
            if (params.EntityName === 'MJ: Graph Permissions') {
                return viewResult(options?.graphPermissions ?? []);
            }
            if (params.EntityName === 'MJ: Graph Concept Types') {
                return {
                    Success: true,
                    Results: [{ ID: '9C1E2F00-0000-4000-8000-0000000000C1', Name: 'Policy', Description: null, Rank: 10, IconClass: null }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            if (params.EntityName === 'MJ: Graph Authority Tiers') {
                return {
                    Success: true,
                    Results: [{ ID: '9C1E2F00-0000-4000-8000-0000000000A1', Name: 'Reference', Description: null, Rank: 20, IconClass: null }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            if (params.EntityName === 'MJ: Graph Edge Types') {
                return viewResult([{ ID: EDGE_TYPE_IDS.SourcedFrom, Name: 'SourcedFrom', GraphID: null, IsDirected: true }]);
            }
            if (params.EntityName === 'MJ: Content Item Chunks') {
                return viewResult([
                    { ID: '9C1E2F00-0000-4000-8000-0000000000C9', ContentItemID: CONTENT_ITEM_ID },
                    { ID: '9C1E2F00-0000-4000-8000-0000000000C1', ContentItemID: CONTENT_ITEM_ID },
                    { ID: '9C1E2F00-0000-4000-8000-0000000000C2', ContentItemID: CONTENT_ITEM_ID },
                    { ID: '9C1E2F00-0000-4000-8000-0000000000C3', ContentItemID: CONTENT_ITEM_ID },
                ]);
            }
            if (params.EntityName === 'MJ: Content Items') {
                return viewResult([{ ID: CONTENT_ITEM_ID, ContentSourceID: '9C1E2F00-0000-4000-8000-0000000000C1' }]);
            }
            if (params.EntityName === 'MJ: Content Sources') {
                return viewResult([{ ID: '9C1E2F00-0000-4000-8000-0000000000C1', Configuration: JSON.stringify({ GraphOverlay: { Enabled: true } }) }]);
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
        },
        RunViews: async (params: RunViewParams[]): Promise<RunViewResult[]> =>
            Promise.all(params.map((p) => (provider.RunView as (q: RunViewParams) => Promise<RunViewResult>)(p))),
        GetEntityObject: async (entityName: string, user: UserInfo): Promise<MJGraphConceptEntity> => {
            if (entityName === PROPOSAL_LEDGER_ENTITY || entityName === PROPOSAL_SOURCE_ENTITY || entityName === 'MJ: AI Agent Requests') {
                return makeLedgerRecord(entityName, idSeq, options?.captures) as unknown as MJGraphConceptEntity;
            }
            if (entityName === 'MJ: Graph Edges') {
                const edgeRec = new RecordingEdge(user, options?.edgeSaves ?? [], idSeq, persistedEdges);
                if (options?.failSourcedFromEdge) {
                    edgeRec.Save = async () => {
                        edgeRec.LatestResult = { CompleteMessage: 'Source chunk unreadable' };
                        return false;
                    };
                }
                return edgeRec as unknown as MJGraphConceptEntity;
            }
            return new RecordingConcept(user, saves, persistedConcepts) as unknown as MJGraphConceptEntity;
        },
    };
    if (options?.txEvents) {
        const txEvents = options.txEvents;
        let txDepth = 0;
        provider.SupportsEntityTransactions = true;
        provider.BeginEntityTransaction = async () => {
            const isNested = txDepth > 0;
            txDepth++;
            return {
                IsNested: isNested,
                Commit: async () => {
                    txDepth--;
                    if (!isNested) {
                        txEvents.commits++;
                    }
                },
                Rollback: async () => {
                    txDepth = Math.max(0, txDepth - 1);
                    if (!isNested) {
                        txEvents.rollbacks++;
                    }
                },
            };
        };
    }
    return provider as unknown as IMetadataProvider;
}

function synthesizedConcept(existingId?: string): SynthesizedGraphConcept {
    return {
        Name: 'Grace Period',
        ConceptType: 'Policy',
        AuthorityTier: 'Reference',
        Description: 'Grace period rule.',
        Specification: '60 days.',
        Synonyms: ['Grace Window'],
        Confidence: 0.9,
        Citations: [],
        ExistingConceptID: existingId,
    };
}

describe('EntityGraphOverlayStore.UpsertConcept', () => {
    it('saves a newly created Proposed concept without entering the pipeline approval scope AND suppresses post-save vector sync to prevent double-embedding (finding 142, Frozen Test #8)', async () => {
        const saves: ConceptSaveRecord[] = [];
        expect(IsConceptVectorSyncSuppressed()).toBe(false);
        const id = await new EntityGraphOverlayStore().UpsertConcept(GRAPH_ID, synthesizedConcept(), 'Proposed', runUser, makeConceptProvider(saves));
        expect(id).toBe(CONCEPT_ID);
        expect(saves).toEqual([{ Name: 'Grace Period', Status: 'Proposed', InScope: false, VectorSyncSuppressed: true }]);
        expect(ServerOperationScopeManager.Instance.IsOperationActive([GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION], 'MJ: Graph Concepts', runUser)).toBe(false);
        expect(IsConceptVectorSyncSuppressed()).toBe(false);
    });

    it('refuses Approved or Provisional status when creating a concept (Frozen Test #8)', async () => {
        const saves: ConceptSaveRecord[] = [];
        await expect(
            new EntityGraphOverlayStore().UpsertConcept(GRAPH_ID, synthesizedConcept(), 'Approved', runUser, makeConceptProvider(saves)),
        ).rejects.toThrow(/Frozen Test #8/);
        await expect(
            new EntityGraphOverlayStore().UpsertConcept(GRAPH_ID, synthesizedConcept(), 'Provisional', runUser, makeConceptProvider(saves)),
        ).rejects.toThrow(/Frozen Test #8/);
        expect(saves).toEqual([]);
    });

    it('never changes an existing concept, whatever its status: no Save() for Draft, Proposed, Provisional, Approved or Deprecated (finding 84)', async () => {
        for (const status of ['Draft', 'Proposed', 'Provisional', 'Approved', 'Deprecated'] as const) {
            const saves: ConceptSaveRecord[] = [];
            const existing = new Map([[CONCEPT_ID, { Name: 'Grace Period', Status: status }]]);
            const id = await new EntityGraphOverlayStore().UpsertConcept(GRAPH_ID, synthesizedConcept(CONCEPT_ID), 'Proposed', runUser, makeConceptProvider(saves, existing));
            expect(id).toBe(CONCEPT_ID);
            expect(saves).toEqual([]);
        }
    });

    it('refuses to bind to an existing concept that belongs to another graph (finding 84)', async () => {
        const saves: ConceptSaveRecord[] = [];
        const existing = new Map([[CONCEPT_ID, { Name: 'Grace Period', Status: 'Proposed' as const, GraphID: '9C1E2F00-0000-4000-8000-0000000000FF' }]]);
        await expect(
            new EntityGraphOverlayStore().UpsertConcept(GRAPH_ID, synthesizedConcept(CONCEPT_ID), 'Proposed', runUser, makeConceptProvider(saves, existing)),
        ).rejects.toThrow('belongs to graph');
        expect(saves).toEqual([]);
    });

    it('binds a new concept only to the parent ID it is given, never to a graph concept found by name (finding 104)', async () => {
        const saves: ConceptSaveRecord[] = [];
        const created: RecordingConcept[] = [];
        const persisted = new Map<string, ExistingConceptRow>();
        const hiddenID = '9C1E2F00-0000-4000-8000-0000000000B1';
        const parentID = '9C1E2F00-0000-4000-8000-0000000000B2';
        const provider = makeConceptProvider(saves);
        const baseRunView = provider.RunView.bind(provider);
        const baseGetEntityObject = provider.GetEntityObject.bind(provider);
        Object.assign(provider, {
            RunView: async (params: RunViewParams): Promise<RunViewResult> =>
                params.EntityName === 'MJ: Graph Concepts'
                    ? viewResult([{ ID: hiddenID, Name: 'Secret Merger Plan', ConceptType: 'Policy', ConceptTypeID: null, Synonyms: null, AuthorityTier: null, AuthorityTierID: null, Status: 'Approved' }])
                    : baseRunView(params),
            GetEntityObject: async (entityName: string, user: UserInfo): Promise<MJGraphConceptEntity> => {
                if (entityName === 'MJ: Graph Concepts') {
                    const concept = new RecordingConcept(user, saves, persisted);
                    const origNewRecord = concept.NewRecord.bind(concept);
                    concept.NewRecord = () => {
                        created.push(concept);
                        return origNewRecord();
                    };
                    return concept as unknown as MJGraphConceptEntity;
                }
                return baseGetEntityObject(entityName, user);
            },
        });
        const store = new EntityGraphOverlayStore();
        expect((await store.LoadConceptsByIDs(GRAPH_ID, [hiddenID], runUser, provider)).map((c) => c.ConceptID)).toEqual([hiddenID]);
        expect((await store.LookupConceptsByNames(GRAPH_ID, ['Secret Merger Plan'], runUser, provider)).map((c) => c.ConceptID)).toEqual([hiddenID]);
        await store.UpsertConcept(GRAPH_ID, { ...synthesizedConcept(), ParentConceptName: 'Secret Merger Plan' }, 'Proposed', runUser, provider);
        expect(created[0].ParentID).toBeNull();
        await store.UpsertConcept(GRAPH_ID, { ...synthesizedConcept(), Name: 'Child', ParentConceptName: 'Offered Parent' }, 'Proposed', runUser, provider, parentID);
        expect(created[1].ParentID).toBe(parentID);
    });

    it('throws on a failed read of concepts by ID/name, metadata lookups, edge checks, or section hash saves (findings 109, 117, 118)', async () => {
        const provider = makeConceptProvider([]);
        Object.assign(provider, {
            RunView: async (): Promise<RunViewResult> => ({ ...viewResult([]), Success: false, ErrorMessage: 'db down' }),
            RunViews: async (params: RunViewParams[]): Promise<RunViewResult[]> =>
                params.map(() => ({ ...viewResult([]), Success: false, ErrorMessage: 'db down' })),
        });
        const store = new EntityGraphOverlayStore();
        await expect(store.LoadConceptsByIDs(GRAPH_ID, [CONCEPT_ID], runUser, provider)).rejects.toThrow('db down');
        await expect(store.LookupConceptsByNames(GRAPH_ID, ['Grace Period'], runUser, provider)).rejects.toThrow('db down');
        await expect(store.LoadGraphType(GRAPH_ID, runUser, provider)).rejects.toThrow('db down');
        await expect(store.LoadConceptTypes(runUser, provider)).rejects.toThrow('db down');
        await expect(store.LoadAuthorityTiers(runUser, provider)).rejects.toThrow('db down');
        await expect(store.LoadExtractionSectionHashes(CONTENT_ITEM_ID, GRAPH_ID, runUser, provider)).rejects.toThrow('db down');
        await expect(store.SaveExtractionSectionHashes(CONTENT_ITEM_ID, GRAPH_ID, { a: 'h' }, runUser, provider)).rejects.toThrow('db down');
        // Allow graph-scope classification to succeed so UpsertEdges reaches the failing edge-check read.
        const graphAwareRunView = async (p: RunViewParams): Promise<RunViewResult> =>
            p.EntityName === 'MJ: Graphs'
                ? viewResult([{ ID: GRAPH_ID, ScopeEntityID: null, ScopeEntity: null, ScopeRecordID: null, LoadMode: 'Preload' }])
                : { ...viewResult([]), Success: false, ErrorMessage: 'db down' };
        Object.assign(provider, {
            RunView: graphAwareRunView,
            RunViews: async (params: RunViewParams[]): Promise<RunViewResult[]> => Promise.all(params.map(graphAwareRunView)),
        });
        await expect(store.UpsertEdges(GRAPH_ID, CONCEPT_ID, [sourcedFrom()], 'Proposed', runUser, provider)).rejects.toThrow('db down');
    });

    it('fails closed when ExistingConceptID is provided but cannot be loaded', async () => {
        const saves: ConceptSaveRecord[] = [];
        await expect(
            new EntityGraphOverlayStore().UpsertConcept(GRAPH_ID, synthesizedConcept(CONCEPT_ID), 'Approved', runUser, makeConceptProvider(saves, new Map())),
        ).rejects.toThrow(`Could not load existing MJ: Graph Concepts record '${CONCEPT_ID}'`);
        expect(saves).toEqual([]);
    });

    it('Finding 418: creates concept + initial SourcedFrom edge atomically in ONE tx with shared operationToken, rolls back on SourcedFrom failure, and clears per-run tracking on ResetRunTracking()', async () => {
        const saves: ConceptSaveRecord[] = [];
        const edgeSaves: SaveRecord[] = [];
        const captures: LedgerCaptures = { proposals: [], requests: [] };
        const txEvents = { commits: 0, rollbacks: 0 };
        const conceptWithCitation: SynthesizedGraphConcept = {
            ...synthesizedConcept(),
            Citations: [{ ContentItemID: CONTENT_ITEM_ID, ChunkID: '9C1E2F00-0000-4000-8000-0000000000C9', AuthorityTier: null, Excerpt: '60 days.' }],
        };
        const store = new EntityGraphOverlayStore();
        await store.UpsertConcept(
            GRAPH_ID,
            conceptWithCitation,
            'Proposed',
            runUser,
            makeConceptProvider(saves, new Map(), { edgeSaves, captures, txEvents }),
        );
        expect(txEvents).toEqual({ commits: 1, rollbacks: 0 });
        expect(edgeSaves).toHaveLength(1);
        expect(edgeSaves[0].InitialProvToken).toBeTruthy();
        expect(captures.requests).toHaveLength(2); // 1 for initial SourcedFrom edge + 1 for concept proposal (Finding 707)
        expect(captures.requests.every((r) => r.RequestForUserID === null)).toBe(true);
        expect(captures.requests.every((r) => !String(r.Request).includes('Grace Period'))).toBe(true);

        // If SourcedFrom save fails, the entire transaction rolls back so no sourceless concept is left behind
        const failTxEvents = { commits: 0, rollbacks: 0 };
        await expect(
            store.UpsertConcept(
                GRAPH_ID,
                conceptWithCitation,
                'Proposed',
                runUser,
                makeConceptProvider([], new Map(), { failSourcedFromEdge: true, txEvents: failTxEvents }),
            ),
        ).rejects.toThrow(/Source chunk unreadable/);
        expect(failTxEvents).toEqual({ commits: 0, rollbacks: 1 });

        // ResetRunTracking clears any per-run state cleanly
        store.ResetRunTracking();
        expect(store.RejectedEdgeCount).toBe(0);
    });

    it('Finding 453 & 462: writes 3 initial SourcedFrom edges for a concept cited by 3 chunks under the SAME operationToken and expires token after tx', async () => {
        const saves: ConceptSaveRecord[] = [];
        const edgeSaves: SaveRecord[] = [];
        const txEvents = { commits: 0, rollbacks: 0 };
        const conceptWithThreeChunks: SynthesizedGraphConcept = {
            ...synthesizedConcept(),
            Citations: [
                { ContentItemID: CONTENT_ITEM_ID, ChunkID: '9C1E2F00-0000-4000-8000-0000000000C1', AuthorityTier: null, Excerpt: 'Chunk 1.' },
                { ContentItemID: CONTENT_ITEM_ID, ChunkID: '9C1E2F00-0000-4000-8000-0000000000C2', AuthorityTier: null, Excerpt: 'Chunk 2.' },
                { ContentItemID: CONTENT_ITEM_ID, ChunkID: '9C1E2F00-0000-4000-8000-0000000000C3', AuthorityTier: null, Excerpt: 'Chunk 3.' },
            ],
        };
        const store = new EntityGraphOverlayStore();
        await store.UpsertConcept(
            GRAPH_ID,
            conceptWithThreeChunks,
            'Proposed',
            runUser,
            makeConceptProvider(saves, new Map(), { edgeSaves, txEvents }),
        );
        expect(txEvents).toEqual({ commits: 1, rollbacks: 0 });
        expect(edgeSaves).toHaveLength(3);
        const tokens = new Set(edgeSaves.map((s) => s.InitialProvToken));
        expect(tokens.size).toBe(1);
        expect(edgeSaves[0].InitialProvToken).toBeTruthy();
    });

    it('Finding 493: marks first initial SourcedFrom edge saved after edgeEntity.Save() succeeds and expires tokens immediately outside RunWithTrackingScope', async () => {
        const storeObj = GetGlobalObjectStore()!;
        const markKey = '___MJ_MARK_INITIAL_PROVENANCE_FIRST_EDGE_SAVED_FN___';
        const expireKey = '___MJ_EXPIRE_INITIAL_PROVENANCE_TOKEN_FN___';
        const prevMark = storeObj[markKey];
        const prevExpire = storeObj[expireKey];
        const marked: Array<{ conceptId: string; userId: string }> = [];
        const expired: string[] = [];
        storeObj[markKey] = (conceptId: string, u: UserInfo) => {
            marked.push({ conceptId, userId: u.ID });
        };
        storeObj[expireKey] = (tok: string) => {
            expired.push(tok);
        };
        try {
            const store = new EntityGraphOverlayStore();
            const edgeSaves: SaveRecord[] = [];
            const conceptWithCitation: SynthesizedGraphConcept = {
                ...synthesizedConcept(),
                Citations: [{ ContentItemID: CONTENT_ITEM_ID, ChunkID: '9C1E2F00-0000-4000-8000-0000000000C7', AuthorityTier: null, Excerpt: 'Rule.' }],
            };
            await store.UpsertConcept(GRAPH_ID, conceptWithCitation, 'Proposed', runUser, makeConceptProvider([], new Map(), { edgeSaves }));
            expect(marked).toEqual([{ conceptId: CONCEPT_ID, userId: runUser.ID }]);
            expect(expired).toHaveLength(1);

            // Direct call OUTSIDE RunWithTrackingScope with zero citations MUST still expire its token immediately (no leak into shared state)
            expired.length = 0;
            await store.UpsertConcept(GRAPH_ID, { ...synthesizedConcept(), Citations: [] }, 'Proposed', runUser, makeConceptProvider([], new Map()));
            expect(expired).toHaveLength(1);
        } finally {
            storeObj[markKey] = prevMark;
            storeObj[expireKey] = prevExpire;
        }
    });

    it('Finding 454: concurrent items sharing one EntityGraphOverlayStore keep isolated per-run tracking so item A finishing never clobbers item B', async () => {
        const store = new EntityGraphOverlayStore();
        const savesA: ConceptSaveRecord[] = [];
        const savesB: ConceptSaveRecord[] = [];
        const edgeSavesB: SaveRecord[] = [];

        let releaseItemB!: () => void;
        const itemBGate = new Promise<void>((resolve) => {
            releaseItemB = resolve;
        });

        // Start item B (creates concept without citations -> stores InitialProvenanceToken & ConceptIDByName, then pauses)
        let itemBConceptId = '';
        const itemBWork = store.RunWithTrackingScope('item-B-run', async () => {
            itemBConceptId = await store.UpsertConcept(
                GRAPH_ID,
                { ...synthesizedConcept(), Name: 'Concurrent B Concept', Citations: [] },
                'Proposed',
                runUser,
                makeConceptProvider(savesB, new Map()),
            );
            await itemBGate;
            // After item A has already finished and cleared its own tracking bucket, item B's
            // concept placeholder resolution AND initial provenance token MUST still be intact!
            const written = await store.UpsertEdges(
                GRAPH_ID,
                itemBConceptId,
                [
                    {
                        EdgeTypeName: 'SourcedFrom',
                        SourceEntityName: 'MJ: Graph Concepts',
                        SourceRecordID: 'concept:Concurrent B Concept',
                        TargetEntityName: 'MJ: Content Items',
                        TargetRecordID: CONTENT_ITEM_ID,
                        Weight: 1.0,
                        Confidence: 0.9,
                        Description: 'B chunk 1',
                    },
                    {
                        EdgeTypeName: 'SourcedFrom',
                        SourceEntityName: 'MJ: Graph Concepts',
                        SourceRecordID: 'concept:Concurrent B Concept',
                        TargetEntityName: 'MJ: Content Item Chunks',
                        TargetRecordID: '9C1E2F00-0000-4000-8000-0000000000C8',
                        Weight: 1.0,
                        Confidence: 0.9,
                        Description: 'B chunk 2',
                    },
                ],
                'Proposed',
                runUser,
                makeProvider(edgeSavesB, []),
            );
            expect(written).toBe(2);
            expect(edgeSavesB).toHaveLength(2);
            expect(edgeSavesB[0].InitialProvToken).toBeTruthy();
            expect(edgeSavesB[1].InitialProvToken).toBe(edgeSavesB[0].InitialProvToken);
        });

        // Run item A to completion (its finally clears ONLY item-A-run) while item B is mid-flight
        await store.RunWithTrackingScope('item-A-run', async () => {
            await store.UpsertConcept(
                GRAPH_ID,
                { ...synthesizedConcept(), Name: 'Concurrent A Concept', Citations: [] },
                'Proposed',
                runUser,
                makeConceptProvider(savesA, new Map()),
            );
        });

        releaseItemB();
        await itemBWork;
    });

    it('Finding 420 (A36): refuses run user lacking Use permission on target graph with a plain message', async () => {
        const saves: ConceptSaveRecord[] = [];
        const provider = makeConceptProvider(saves, new Map(), {
            graphPermissions: [{ GraphID: GRAPH_ID, UserID: runUser.ID, RoleID: null, PermissionLevel: 'Read' }],
        });
        await expect(
            new EntityGraphOverlayStore().UpsertConcept(GRAPH_ID, synthesizedConcept(), 'Proposed', runUser, provider),
        ).rejects.toThrow(/You do not have permission to write concepts or edges to this graph/);
        expect(saves).toEqual([]);
    });
});

describe('EntityGraphOverlayStore.IsGraphReadableByAllTargetGraphReaders (Finding 124)', () => {
    const GRAPH_A = '9C1E2F00-0000-4000-8000-000000000010';
    const GRAPH_B = '9C1E2F00-0000-4000-8000-000000000020';
    const ROLE_CONTENT = '9C1E2F00-0000-4000-8000-000000000101';
    const ROLE_EXTRA = '9C1E2F00-0000-4000-8000-000000000102';
    const USER_B = '9C1E2F00-0000-4000-8000-000000000202';

    interface MockPermRow {
        GraphID: string;
        UserID: string | null;
        RoleID: string | null;
        PermissionLevel: 'None' | 'Read' | 'Use' | 'Approve';
    }

    function makePermProvider(rows: MockPermRow[], failRead = false): { provider: IMetadataProvider; readCount: () => number } {
        let count = 0;
        const itemsEntity = {
            ID: ENTITY_IDS.Items,
            Name: 'MJ: Content Items',
            Permissions: [{ RoleID: ROLE_CONTENT, CanRead: true, IsDeny: false }],
        };
        const provider = {
            Entities: [itemsEntity],
            EntityByName: (name: string) => (name === 'MJ: Content Items' ? itemsEntity : undefined),
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                count++;
                if (failRead) {
                    return { ...viewResult([]), Success: false, ErrorMessage: 'permissions db down' };
                }
                if (params.EntityName === 'MJ: Graph Permissions') {
                    return viewResult(rows);
                }
                return viewResult([]);
            },
        };
        return { provider: provider as unknown as IMetadataProvider, readCount: () => count };
    }

    it('returns true only when every content reader AND every target graph reader is covered with zero deny override, and caches the result', async () => {
        const { provider, readCount } = makePermProvider([
            { GraphID: GRAPH_A, UserID: null, RoleID: ROLE_CONTENT, PermissionLevel: 'Read' },
            { GraphID: GRAPH_B, UserID: null, RoleID: ROLE_CONTENT, PermissionLevel: 'Use' },
        ]);
        const store = new EntityGraphOverlayStore();
        expect(await store.IsGraphReadableByAllTargetGraphReaders(GRAPH_A, [GRAPH_A, GRAPH_B], runUser, provider)).toBe(true);
        expect(await store.IsGraphReadableByAllTargetGraphReaders(GRAPH_A, [GRAPH_B, GRAPH_A], runUser, provider)).toBe(true);
        expect(readCount()).toBe(1); // Cached across target orderings
    });

    it('returns false when Graph A is readable by all content readers but Graph B has a user or role grant not covered by Graph A', async () => {
        const userGrant = makePermProvider([
            { GraphID: GRAPH_A, UserID: null, RoleID: ROLE_CONTENT, PermissionLevel: 'Read' },
            { GraphID: GRAPH_B, UserID: USER_B, RoleID: null, PermissionLevel: 'Read' },
        ]);
        const store1 = new EntityGraphOverlayStore();
        expect(await store1.IsGraphReadableByEveryContentReader(GRAPH_A, runUser, userGrant.provider)).toBe(true);
        expect(await store1.IsGraphReadableByAllTargetGraphReaders(GRAPH_A, [GRAPH_A, GRAPH_B], runUser, userGrant.provider)).toBe(false);

        const roleGrant = makePermProvider([
            { GraphID: GRAPH_A, UserID: null, RoleID: ROLE_CONTENT, PermissionLevel: 'Read' },
            { GraphID: GRAPH_B, UserID: null, RoleID: ROLE_EXTRA, PermissionLevel: 'Read' },
        ]);
        expect(await new EntityGraphOverlayStore().IsGraphReadableByAllTargetGraphReaders(GRAPH_A, [GRAPH_A, GRAPH_B], runUser, roleGrant.provider)).toBe(false);
    });

    it('returns false when sourceGraphID has a user-direct None deny override or target graph has an unrestricted grant', async () => {
        const deniedSource = makePermProvider([
            { GraphID: GRAPH_A, UserID: null, RoleID: ROLE_CONTENT, PermissionLevel: 'Read' },
            { GraphID: GRAPH_A, UserID: USER_B, RoleID: null, PermissionLevel: 'None' },
            { GraphID: GRAPH_B, UserID: null, RoleID: ROLE_CONTENT, PermissionLevel: 'Read' },
        ]);
        expect(await new EntityGraphOverlayStore().IsGraphReadableByAllTargetGraphReaders(GRAPH_A, [GRAPH_A, GRAPH_B], runUser, deniedSource.provider)).toBe(false);

        const publicTarget = makePermProvider([
            { GraphID: GRAPH_A, UserID: null, RoleID: ROLE_CONTENT, PermissionLevel: 'Read' },
            { GraphID: GRAPH_B, UserID: null, RoleID: null, PermissionLevel: 'Read' },
        ]);
        expect(await new EntityGraphOverlayStore().IsGraphReadableByAllTargetGraphReaders(GRAPH_A, [GRAPH_A, GRAPH_B], runUser, publicTarget.provider)).toBe(false);
    });

    it('throws on failed MJ: Graph Permissions read so caller logs and fails closed', async () => {
        const { provider } = makePermProvider([], true);
        await expect(
            new EntityGraphOverlayStore().IsGraphReadableByAllTargetGraphReaders(GRAPH_A, [GRAPH_A, GRAPH_B], runUser, provider),
        ).rejects.toThrow('permissions db down');
    });
});

describe('EntityGraphOverlayStore item-state persistence (Findings 144, 154, 155)', () => {
    function makeAttributeProvider() {
        interface AttrRow {
            ID: string;
            ContentItemID: string;
            Name: string;
            Value: string;
        }
        const rows: AttrRow[] = [];
        let seq = 0;

        const makeEntityObj = (row?: AttrRow) => {
            const obj = {
                ID: row?.ID ?? '',
                ContentItemID: row?.ContentItemID ?? '',
                Name: row?.Name ?? '',
                Value: row?.Value ?? '',
                LatestResult: { CompleteMessage: '' },
                NewRecord: () => true,
                Save: async () => {
                    if (row) {
                        row.Value = obj.Value;
                    } else {
                        rows.push({ ID: `attr-${++seq}`, ContentItemID: obj.ContentItemID, Name: obj.Name, Value: obj.Value });
                    }
                    return true;
                },
                Delete: async () => {
                    const idx = rows.findIndex((r) => r.ID === obj.ID);
                    if (idx >= 0) rows.splice(idx, 1);
                    return true;
                },
            };
            return obj;
        };

        const provider = {
            Entities: [],
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                if (params.EntityName !== 'MJ: Content Item Attributes') {
                    return viewResult([]);
                }
                const filter = params.ExtraFilter ?? '';
                const matched = rows.filter((r) => {
                    if (!filter.includes(r.ContentItemID)) return false;
                    const nameMatch = filter.match(/Name\s*=\s*'([^']+)'/);
                    return nameMatch ? r.Name === nameMatch[1] : true;
                });
                const results = params.ResultType === 'entity_object' ? matched.map((r) => makeEntityObj(r)) : matched.map((r) => ({ ...r }));
                return viewResult(results);
            },
            GetEntityObject: async () => makeEntityObj(),
        } as unknown as IMetadataProvider;

        const map = () => new Map(rows.map((r) => [r.Name, r.Value]));
        return { provider, map };
    }

    it('SaveGraphItemRetry writes GraphOverlay:RetryNotBefore as a fixed-width ISO-8601 UTC timestamp alongside RetryCount (Finding 144)', async () => {
        const { provider, map } = makeAttributeProvider();
        const store = new EntityGraphOverlayStore();
        const before = Date.now();
        const delay = await store.SaveGraphItemRetry(CONTENT_ITEM_ID, 1, runUser, provider);
        expect(delay).toBe(60);

        const attrs = map();
        expect(attrs.get(GRAPH_STATE_ATTRIBUTE)).toBe('Retry');
        expect(attrs.get(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe('1');
        expect(attrs.get(GRAPH_RETRY_DELAY_ATTRIBUTE)).toBe('60');
        const notBefore = attrs.get(GRAPH_RETRY_NOT_BEFORE_ATTRIBUTE) ?? '';
        expect(notBefore).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
        expect(Date.parse(notBefore)).toBeGreaterThanOrEqual(before + 59_000);
    });

    it('SaveGraphItemFatal persists BOTH GraphOverlay:FatalReason and sourceSnapshot while clearing retry attributes (Finding 154)', async () => {
        const { provider, map } = makeAttributeProvider();
        const store = new EntityGraphOverlayStore();
        await store.SaveGraphItemRetry(CONTENT_ITEM_ID, 2, runUser, provider);

        const snapshot = { GraphID: GRAPH_ID, Configuration: '{"GraphOverlay":{"Enabled":true}}' };
        await store.SaveGraphItemFatal(CONTENT_ITEM_ID, runUser, provider, 'Max retries (5) exceeded: provider failed', snapshot);

        const attrs = map();
        expect(attrs.get(GRAPH_STATE_ATTRIBUTE)).toBe('Fatal');
        expect(attrs.get(GRAPH_FATAL_REASON_ATTRIBUTE)).toBe('Max retries (5) exceeded: provider failed');
        expect(attrs.get(GRAPH_SOURCE_CONFIG_ATTRIBUTE)).toBe(snapshot.Configuration);
        expect(attrs.get(GRAPH_SOURCE_GRAPH_ID_ATTRIBUTE)).toBe(GRAPH_ID.toLowerCase());
        expect(attrs.has(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe(false);
        expect(attrs.has(GRAPH_RETRY_DELAY_ATTRIBUTE)).toBe(false);
        expect(attrs.has(GRAPH_RETRY_NOT_BEFORE_ATTRIBUTE)).toBe(false);
    });

    it('SaveGraphItemSkipped persists GraphOverlay:State=Skipped, SkipReason, and sourceSnapshot while clearing retry attributes (Finding 155)', async () => {
        const { provider, map } = makeAttributeProvider();
        const store = new EntityGraphOverlayStore();
        await store.SaveGraphItemRetry(CONTENT_ITEM_ID, 1, runUser, provider);

        const snapshot = { GraphID: GRAPH_ID, Configuration: '{"GraphOverlay":{"Enabled":true}}' };
        await store.SaveGraphItemSkipped(CONTENT_ITEM_ID, 'Media type video/x-flv is unsupported by configured models', runUser, provider, snapshot);

        const attrs = map();
        expect(attrs.get(GRAPH_STATE_ATTRIBUTE)).toBe('Skipped');
        expect(attrs.get(GRAPH_SKIP_REASON_ATTRIBUTE)).toBe('Media type video/x-flv is unsupported by configured models');
        expect(attrs.get(GRAPH_SOURCE_CONFIG_ATTRIBUTE)).toBe(snapshot.Configuration);
        expect(attrs.get(GRAPH_SOURCE_GRAPH_ID_ATTRIBUTE)).toBe(GRAPH_ID.toLowerCase());
        expect(attrs.has(GRAPH_RETRY_NOT_BEFORE_ATTRIBUTE)).toBe(false);
    });

    it('IncrementGraphItemRetry increments stored RetryCount without lowering it and transitions to Fatal past maxRetries (Finding 192)', async () => {
        const { provider, map } = makeAttributeProvider();
        const store = new EntityGraphOverlayStore();

        // Starting from no row: 0 -> 1 -> 2 -> Fatal (maxRetries = 2)
        const r1 = await store.IncrementGraphItemRetry(CONTENT_ITEM_ID, 2, 'state read failed', runUser, provider);
        expect(r1.TransitionedToFatal).toBe(false);
        expect(map().get(GRAPH_STATE_ATTRIBUTE)).toBe('Retry');
        expect(map().get(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe('1');

        const r2 = await store.IncrementGraphItemRetry(CONTENT_ITEM_ID, 2, 'state read failed', runUser, provider);
        expect(r2.TransitionedToFatal).toBe(false);
        expect(map().get(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe('2');

        const r3 = await store.IncrementGraphItemRetry(CONTENT_ITEM_ID, 2, 'state read failed', runUser, provider);
        expect(r3.TransitionedToFatal).toBe(true);
        expect(r3.FatalReason).toContain('Max retries (2) exceeded');
        expect(map().get(GRAPH_STATE_ATTRIBUTE)).toBe('Fatal');
        expect(map().get(GRAPH_FATAL_REASON_ATTRIBUTE)).toContain('Max retries (2) exceeded');
        expect(map().has(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe(false);

        // Pre-existing RetryCount = 3 must increment to 4, NEVER lowered to 1
        await store.SaveGraphItemRetry(CONTENT_ITEM_ID, 3, runUser, provider);
        expect(map().get(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe('3');
        const r4 = await store.IncrementGraphItemRetry(CONTENT_ITEM_ID, 5, 'state read failed', runUser, provider);
        expect(r4.TransitionedToFatal).toBe(false);
        expect(map().get(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe('4');
    });

    it('canonicalizes undirected RelatedTo edges for deduplication across batch and DB rows, and skips self-loops', async () => {
        const CONCEPT_A = '9C1E2F00-0000-4000-8000-000000000011';
        const CONCEPT_B = '9C1E2F00-0000-4000-8000-000000000022';
        const saves: SaveRecord[] = [];
        const provider = makeProvider(saves, [], [], {
            knownConcepts: new Map([
                [CONCEPT_A, { GraphID: GRAPH_ID, Status: 'Proposed' }],
                [CONCEPT_B, { GraphID: GRAPH_ID, Status: 'Proposed' }],
            ]),
        });
        const store = new EntityGraphOverlayStore();
        // Batch contains reversed pair (B->A and A->B) plus self-loop (A->A): must write exactly 1 edge!
        const written = await store.UpsertEdges(
            GRAPH_ID,
            CONCEPT_A,
            [
                { EdgeTypeName: 'RelatedTo', SourceEntityName: 'MJ: Graph Concepts', SourceRecordID: CONCEPT_B, TargetEntityName: 'MJ: Graph Concepts', TargetRecordID: CONCEPT_A, Weight: 0.7, Confidence: 0.8, Description: 'B to A' },
                { EdgeTypeName: 'RelatedTo', SourceEntityName: 'MJ: Graph Concepts', SourceRecordID: CONCEPT_A, TargetEntityName: 'MJ: Graph Concepts', TargetRecordID: CONCEPT_B, Weight: 0.7, Confidence: 0.8, Description: 'A to B' },
                { EdgeTypeName: 'RelatedTo', SourceEntityName: 'MJ: Graph Concepts', SourceRecordID: CONCEPT_A, TargetEntityName: 'MJ: Graph Concepts', TargetRecordID: CONCEPT_A, Weight: 0.7, Confidence: 0.8, Description: 'self loop' },
            ],
            'Proposed',
            runUser,
            provider,
        );
        expect(written).toBe(1);
        expect(saves).toHaveLength(1);
        // Finding 567 (D38): self-loop refusal must be counted via rejectEdge rather than dropped silently
        expect(store.RejectedEdgeCount).toBe(1);

        // Existing canonical row (A->B) in DB must suppress reversed candidate (B->A)
        const saves2: SaveRecord[] = [];
        const providerWithExisting = makeProvider(
            saves2,
            [],
            [{ GraphID: GRAPH_ID, EdgeTypeID: EDGE_TYPE_IDS.RelatedTo, SourceEntityID: ENTITY_IDS.Concepts, SourceRecordID: CONCEPT_A, TargetEntityID: ENTITY_IDS.Concepts, TargetRecordID: CONCEPT_B }],
            {
                knownConcepts: new Map([
                    [CONCEPT_A, { GraphID: GRAPH_ID, Status: 'Proposed' }],
                    [CONCEPT_B, { GraphID: GRAPH_ID, Status: 'Proposed' }],
                ]),
            },
        );
        const written2 = await new EntityGraphOverlayStore().UpsertEdges(
            GRAPH_ID,
            CONCEPT_A,
            [{ EdgeTypeName: 'RelatedTo', SourceEntityName: 'MJ: Graph Concepts', SourceRecordID: CONCEPT_B, TargetEntityName: 'MJ: Graph Concepts', TargetRecordID: CONCEPT_A, Weight: 0.7, Confidence: 0.8, Description: 'reversed existing' }],
            'Proposed',
            runUser,
            providerWithExisting,
        );
        expect(written2).toBe(0);
        expect(saves2).toHaveLength(0);

        // Provider-only edge type (AllowStored = false, e.g. 'Is A') must be excluded from LoadEdgeTypeRules and rejected without calling Save()
        const rules = await store.LoadEdgeTypeRules(GRAPH_ID, runUser, provider);
        expect(rules.some((r) => r.EdgeTypeName === 'Is A')).toBe(false);
        expect(rules.some((r) => r.EdgeTypeName === 'Related To')).toBe(true);
        const saves3: SaveRecord[] = [];
        const written3 = await new EntityGraphOverlayStore().UpsertEdges(
            GRAPH_ID,
            CONCEPT_A,
            [{ EdgeTypeName: 'Is A', SourceEntityName: 'MJ: Graph Concepts', SourceRecordID: CONCEPT_A, TargetEntityName: 'MJ: Graph Concepts', TargetRecordID: CONCEPT_B, Weight: 0.7, Confidence: 0.8, Description: 'provider-only' }],
            'Proposed',
            runUser,
            makeProvider(saves3, [], [], { knownConcepts: new Map([[CONCEPT_A, { GraphID: GRAPH_ID, Status: 'Proposed' }], [CONCEPT_B, { GraphID: GRAPH_ID, Status: 'Proposed' }]]) }),
        );
        expect(written3).toBe(0);
        expect(saves3).toHaveLength(0);
    });
});
