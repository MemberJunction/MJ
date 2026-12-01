/**
 * Wave 3 Slice 3.1 ("Done when" / U3 / D6) parity test suite:
 * Runs the EXACT SAME fixtures through `SearchEngine`, `GraphEngine`, and core `ResolveVisibility`
 * for a single reader AND for an audience, asserting identical visibility outcomes, identical
 * redaction, MJ 6970 delegated document enforcement (`MJ: Artifacts` with `DelegateEntityID` /
 * `DelegateRecordID`), and matching batched `VisibilityAuditEvent`s.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
    ClearVisibilityAuditSinks,
    FormatVisibilityNodeKey,
    RegisterVisibilityAuditSink,
    ResolveVisibility,
    type EntityInfo,
    type IMetadataProvider,
    type IRunViewProvider,
    type RunViewParams,
    type RunViewResult,
    type UserInfo,
    type VisibilityAuditEvent,
} from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    GraphEngine,
    LoadCoreVisibilityRules,
    NeutralGraphNodeLabel,
    type GraphNodeRef,
} from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { SearchEngine } from '../generic/SearchEngine';
import type { SearchParams, SearchResultItem } from '../generic/search.types';

const E_GRAPH_TYPES = '10000000-0000-4000-8000-000000000001';
const E_GRAPHS = '10000000-0000-4000-8000-000000000002';
const E_CONCEPTS = '10000000-0000-4000-8000-000000000003';
const E_EDGES = '10000000-0000-4000-8000-000000000004';
const E_CHUNKS = '10000000-0000-4000-8000-000000000005';
const E_ITEMS = '10000000-0000-4000-8000-000000000006';
const E_ERDS = '10000000-0000-4000-8000-000000000007';
const E_ARTIFACTS = '10000000-0000-4000-8000-000000000008';
const E_PROJECTS = '10000000-0000-4000-8000-000000000009';

const GRAPH_KNOWLEDGE = '20000000-0000-4000-8000-000000000001';
const GRAPH_TYPE_KNOWLEDGE = '20000000-0000-4000-8000-000000000002';

const PROJ_PUBLIC = '30000000-0000-4000-8000-000000000001';
const PROJ_ALICE = '30000000-0000-4000-8000-000000000002';
const PROJ_BOB = '30000000-0000-4000-8000-000000000003';

const ART_PUBLIC = '40000000-0000-4000-8000-000000000001';
const ART_DELEGATED_ALICE = '40000000-0000-4000-8000-000000000002';
const ART_DELEGATED_BOB = '40000000-0000-4000-8000-000000000003';

const ERD_PUBLIC = '50000000-0000-4000-8000-000000000001';
const ERD_ALICE = '50000000-0000-4000-8000-000000000002';
const ERD_BOB = '50000000-0000-4000-8000-000000000003';

const ITEM_PUBLIC = '60000000-0000-4000-8000-000000000001';
const ITEM_ALICE = '60000000-0000-4000-8000-000000000002';
const ITEM_BOB = '60000000-0000-4000-8000-000000000003';

const CHUNK_PUBLIC = '70000000-0000-4000-8000-000000000001';
const CHUNK_ALICE = '70000000-0000-4000-8000-000000000002';
const CHUNK_BOB = '70000000-0000-4000-8000-000000000003';

const CONCEPT_PUBLIC = '80000000-0000-4000-8000-000000000001';
const CONCEPT_DELEGATED_ALICE = '80000000-0000-4000-8000-000000000002';
const CONCEPT_MIXED = '80000000-0000-4000-8000-000000000003';
const CONCEPT_DISJOINT = '80000000-0000-4000-8000-000000000004';

const USER_ALICE = { ID: '90000000-0000-4000-8000-000000000001', Name: 'Alice', Email: 'alice@example.com', IsActive: true, UserRoles: [{ Role: 'UI', RoleID: 'r-ui' }] } as unknown as UserInfo;
const USER_BOB = { ID: '90000000-0000-4000-8000-000000000002', Name: 'Bob', Email: 'bob@example.com', IsActive: true, UserRoles: [{ Role: 'UI', RoleID: 'r-ui' }] } as unknown as UserInfo;
const USER_EXEC = { ID: '90000000-0000-4000-8000-000000000003', Name: 'Exec', Email: 'exec@example.com', IsActive: true, UserRoles: [{ Role: 'UI', RoleID: 'r-ui' }] } as unknown as UserInfo;

type Row = Record<string, string | number | boolean | null>;

function makeEntity(id: string, name: string, nameField = 'Name'): EntityInfo {
    const pk = { Name: 'ID' };
    return {
        ID: id,
        Name: name,
        Status: 'Active',
        ParentID: null,
        PrimaryKeys: [pk],
        FirstPrimaryKey: pk,
        NameField: { Name: nameField },
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: nameField, IsNameField: true },
            { Name: 'Description' },
        ],
        GetUserPermisions: () => ({ CanRead: true }),
        GetDeniedReadFields: () => new Set<string>(),
        GetEffectiveRowFilterWhereClause: () => '',
        IsFieldReadableByUser: () => true,
    } as unknown as EntityInfo;
}

function buildSharedFixtureProvider(): IMetadataProvider & IRunViewProvider {
    const entities: EntityInfo[] = [
        makeEntity(E_GRAPH_TYPES, 'MJ: Graph Types'),
        makeEntity(E_GRAPHS, 'MJ: Graphs'),
        makeEntity(E_CONCEPTS, 'MJ: Graph Concepts'),
        makeEntity(E_EDGES, 'MJ: Graph Edges'),
        makeEntity(E_CHUNKS, 'MJ: Content Item Chunks'),
        makeEntity(E_ITEMS, 'MJ: Content Items'),
        makeEntity(E_ERDS, 'MJ: Entity Record Documents'),
        makeEntity(E_ARTIFACTS, 'MJ: Artifacts'),
        makeEntity(E_PROJECTS, 'Acme: Projects'),
    ];
    const byName = new Map(entities.map((e) => [e.Name, e]));
    const byId = new Map(entities.map((e) => [e.ID, e]));

    // Visibility matrix on Acme: Projects:
    // - PROJ_PUBLIC: Alice, Bob, Exec
    // - PROJ_ALICE:  Alice, Exec (hidden from Bob)
    // - PROJ_BOB:    Bob, Exec   (hidden from Alice)
    const hiddenProjectsByUser: Record<string, Set<string>> = {
        [USER_ALICE.ID]: new Set([PROJ_BOB]),
        [USER_BOB.ID]: new Set([PROJ_ALICE]),
        [USER_EXEC.ID]: new Set(),
    };

    const tables: Record<string, Row[]> = {
        'MJ: Graph Types': [{ ID: GRAPH_TYPE_KNOWLEDGE, Name: 'Knowledge', IsCanon: false, Status: 'Active' }],
        'MJ: Graphs': [{ ID: GRAPH_KNOWLEDGE, Name: 'Project Knowledge', GraphTypeID: GRAPH_TYPE_KNOWLEDGE, Status: 'Active', LoadMode: 'OnDemand', PublishNonHumanApprovals: false }],
        'MJ: Graph Concept Types': [],
        'MJ: Graph Authority Tiers': [],
        'MJ: Graph Edge Types': [],
        'MJ: Graph Edge Type Endpoints': [],
        'MJ: Graph Edge Providers': [],
        'MJ: Graph Concepts': [
            { ID: CONCEPT_PUBLIC, GraphID: GRAPH_KNOWLEDGE, Name: 'Public Policy', Description: 'Visible to everyone', Status: 'Approved', Origin: 'Inferred', ApprovalMode: null },
            { ID: CONCEPT_DELEGATED_ALICE, GraphID: GRAPH_KNOWLEDGE, Name: 'Alice Secret Strategy', Description: 'From Alice project artifact', Status: 'Approved', Origin: 'Inferred', ApprovalMode: null },
            { ID: CONCEPT_MIXED, GraphID: GRAPH_KNOWLEDGE, Name: 'Mixed Strategy', Description: 'Blends public + Alice doc', Status: 'Approved', Origin: 'Inferred', ApprovalMode: null },
            { ID: CONCEPT_DISJOINT, GraphID: GRAPH_KNOWLEDGE, Name: 'Disjoint Room Secret', Description: 'Blends Alice doc + Bob doc', Status: 'Approved', Origin: 'Inferred', ApprovalMode: null },
        ],
        'MJ: Graph Edges': [
            { ID: 'e-1', GraphID: GRAPH_KNOWLEDGE, EdgeType: 'SourcedFrom', SourceEntityID: E_CONCEPTS, SourceRecordID: CONCEPT_PUBLIC, TargetEntityID: E_CHUNKS, TargetRecordID: CHUNK_PUBLIC, Status: 'Approved' },
            { ID: 'e-2', GraphID: GRAPH_KNOWLEDGE, EdgeType: 'SourcedFrom', SourceEntityID: E_CONCEPTS, SourceRecordID: CONCEPT_DELEGATED_ALICE, TargetEntityID: E_CHUNKS, TargetRecordID: CHUNK_ALICE, Status: 'Approved' },
            { ID: 'e-3', GraphID: GRAPH_KNOWLEDGE, EdgeType: 'SourcedFrom', SourceEntityID: E_CONCEPTS, SourceRecordID: CONCEPT_MIXED, TargetEntityID: E_CHUNKS, TargetRecordID: CHUNK_PUBLIC, Status: 'Approved' },
            { ID: 'e-4', GraphID: GRAPH_KNOWLEDGE, EdgeType: 'SourcedFrom', SourceEntityID: E_CONCEPTS, SourceRecordID: CONCEPT_MIXED, TargetEntityID: E_CHUNKS, TargetRecordID: CHUNK_ALICE, Status: 'Approved' },
            { ID: 'e-5', GraphID: GRAPH_KNOWLEDGE, EdgeType: 'SourcedFrom', SourceEntityID: E_CONCEPTS, SourceRecordID: CONCEPT_DISJOINT, TargetEntityID: E_CHUNKS, TargetRecordID: CHUNK_ALICE, Status: 'Approved' },
            { ID: 'e-6', GraphID: GRAPH_KNOWLEDGE, EdgeType: 'SourcedFrom', SourceEntityID: E_CONCEPTS, SourceRecordID: CONCEPT_DISJOINT, TargetEntityID: E_CHUNKS, TargetRecordID: CHUNK_BOB, Status: 'Approved' },
        ],
        'MJ: Content Item Chunks': [
            { ID: CHUNK_PUBLIC, ContentItemID: ITEM_PUBLIC, Name: 'Public Chunk' },
            { ID: CHUNK_ALICE, ContentItemID: ITEM_ALICE, Name: 'Alice Delegated Chunk' },
            { ID: CHUNK_BOB, ContentItemID: ITEM_BOB, Name: 'Bob Delegated Chunk' },
        ],
        'MJ: Content Items': [
            { ID: ITEM_PUBLIC, Name: 'Public Artifact Item', ParentID: null, RootParentID: ITEM_PUBLIC, EntityRecordDocumentID: ERD_PUBLIC },
            { ID: ITEM_ALICE, Name: 'Alice Artifact Item', ParentID: null, RootParentID: ITEM_ALICE, EntityRecordDocumentID: ERD_ALICE },
            { ID: ITEM_BOB, Name: 'Bob Artifact Item', ParentID: null, RootParentID: ITEM_BOB, EntityRecordDocumentID: ERD_BOB },
        ],
        'MJ: Entity Record Documents': [
            { ID: ERD_PUBLIC, EntityID: E_ARTIFACTS, Entity: 'MJ: Artifacts', RecordID: ART_PUBLIC },
            { ID: ERD_ALICE, EntityID: E_ARTIFACTS, Entity: 'MJ: Artifacts', RecordID: ART_DELEGATED_ALICE },
            { ID: ERD_BOB, EntityID: E_ARTIFACTS, Entity: 'MJ: Artifacts', RecordID: ART_DELEGATED_BOB },
        ],
        // MJ 6970 delegated documents: owned by Exec, attached to Acme: Projects via DelegateEntityID/DelegateRecordID
        'MJ: Artifacts': [
            { ID: ART_PUBLIC, Name: 'Public Project Brief', UserID: USER_EXEC.ID, DelegateEntityID: E_PROJECTS, DelegateRecordID: PROJ_PUBLIC },
            { ID: ART_DELEGATED_ALICE, Name: 'Alice Confidential Brief', UserID: USER_EXEC.ID, DelegateEntityID: E_PROJECTS, DelegateRecordID: PROJ_ALICE },
            { ID: ART_DELEGATED_BOB, Name: 'Bob Confidential Brief', UserID: USER_EXEC.ID, DelegateEntityID: E_PROJECTS, DelegateRecordID: PROJ_BOB },
        ],
        'MJ: Artifact Permissions': [],
        'MJ: Collection Artifacts': [],
        'MJ: Artifact Versions': [],
        'Acme: Projects': [
            { ID: PROJ_PUBLIC, Name: 'Public Project' },
            { ID: PROJ_ALICE, Name: 'Alice Secret Project' },
            { ID: PROJ_BOB, Name: 'Bob Secret Project' },
        ],
    };

    const runOne = async <T = Row>(params: RunViewParams, user?: UserInfo): Promise<RunViewResult<T>> => {
        const entityName = params.EntityName ?? '';
        let rows = (tables[entityName] ?? []).slice();
        if (entityName === 'Acme: Projects' && user) {
            const hidden = hiddenProjectsByUser[user.ID] ?? new Set<string>();
            rows = rows.filter((r) => !hidden.has(String(r['ID'])));
        }
        const filter = String(params.ExtraFilter ?? '');
        const eqMatches = Array.from(filter.matchAll(/\[?(\w+)\]?\s*=\s*'([^']*)'/g));
        for (const m of eqMatches) {
            rows = rows.filter((r) => String(r[m[1]] ?? '').toLowerCase() === m[2].toLowerCase());
        }
        const inMatches = Array.from(filter.matchAll(/\[?(\w+)\]?\s+IN\s*\(([^)]*)\)/gi));
        for (const m of inMatches) {
            const vals = Array.from(m[2].matchAll(/'([^']*)'/g), (v) => v[1].toLowerCase());
            rows = rows.filter((r) => vals.includes(String(r[m[1]] ?? '').toLowerCase()));
        }
        return {
            Success: true,
            Results: rows as T[],
            RowCount: rows.length,
            TotalRowCount: rows.length,
            ExecutionTime: 1,
            ErrorMessage: '',
            UserViewRunID: '',
        };
    };

    return {
        EntityByName: (name: string) => byName.get(name),
        EntityByID: (id: string) => byId.get(id),
        Entities: entities,
        Queries: [],
        AuditLogTypes: [],
        ProviderType: 'Network',
        CurrentUser: USER_EXEC,
        RunView: runOne,
        RunViews: async <T = Row>(list: RunViewParams[], user?: UserInfo) => Promise.all(list.map((p) => runOne<T>(p, user))),
        RunQuery: async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' }),
        GetEntityObject: async () => null,
    } as unknown as IMetadataProvider & IRunViewProvider;
}

class ParitySearchEngine extends SearchEngine {
    private readonly _provider: IMetadataProvider & IRunViewProvider;
    public constructor(provider: IMetadataProvider & IRunViewProvider) {
        super();
        this._provider = provider;
    }
    protected override get ProviderToUse(): IMetadataProvider {
        return this._provider;
    }
    public async RunSearchVisibility(items: SearchResultItem[], user: UserInfo, audience?: UserInfo[]): Promise<SearchResultItem[]> {
        const filtered = await this.filterByPermissions(items, user);
        if (!audience || audience.length === 0) {
            return filtered;
        }
        const params: SearchParams = {
            Query: 'parity-check',
            Audience: { Readers: audience },
        };
        return this.FilterForAudience(filtered, params, user);
    }
}

function makeSearchItem(entityName: string, recordId: string, title: string, snippet = 'secret body'): SearchResultItem {
    return {
        ID: `hit-${recordId}`,
        EntityName: entityName,
        RecordID: recordId,
        SourceType: 'vector',
        ResultType: 'entity-record',
        Title: title,
        Snippet: snippet,
        Score: 0.9,
        ScoreBreakdown: {},
        Tags: [],
        MatchedAt: new Date(),
    };
}

describe('U3 Unified Visibility Parity: SearchEngine === GraphEngine === ResolveVisibility (single reader + audience + MJ 6970 delegated docs)', () => {
    let provider: IMetadataProvider & IRunViewProvider;
    let searchEngine: ParitySearchEngine;
    const auditEvents: VisibilityAuditEvent[] = [];

    beforeEach(async () => {
        LoadCoreVisibilityRules();
        ClearVisibilityAuditSinks();
        auditEvents.length = 0;
        RegisterVisibilityAuditSink((ev) => {
            auditEvents.push(ev);
        });
        provider = buildSharedFixtureProvider();
        searchEngine = new ParitySearchEngine(provider);
        await GraphEngine.Instance.Config(true, USER_EXEC, provider);

        // Wire ArtifactPermissionEngine to resolve MJ 6970 DelegateEntityID/DelegateRecordID against our fixture provider
        vi.spyOn(ArtifactPermissionEngine.Instance, 'FilterReadableArtifactIDsBatch').mockImplementation(
            async (prov, ids, user) => {
                const allowed: string[] = [];
                const denied: string[] = [];
                const map = new Map();
                const rvProv = prov as unknown as IRunViewProvider;
                const artRes = await rvProv.RunView<Row>({ EntityName: 'MJ: Artifacts', ResultType: 'simple' }, user);
                const projRes = await rvProv.RunView<Row>({ EntityName: 'Acme: Projects', ResultType: 'simple' }, user);
                const readableProjectIds = new Set((projRes.Results ?? []).map((p) => NormalizeUUID(String(p['ID']))));
                for (const id of ids) {
                    const art = (artRes.Results ?? []).find((a) => UUIDsEqual(String(a['ID']), id));
                    const canRead = Boolean(art?.['DelegateRecordID'] && readableProjectIds.has(NormalizeUUID(String(art['DelegateRecordID']))));
                    if (canRead) allowed.push(id);
                    else denied.push(id);
                    map.set(id, {
                        ArtifactID: id,
                        CanRead: canRead,
                        CanEdit: false,
                        CanDelete: false,
                        CanShare: false,
                        Source: 'Delegate',
                        Reason: canRead ? 'Delegated host project readable' : 'Delegated host project denied',
                    });
                }
                return { AllowedIDs: allowed, DeniedIDs: denied, PermissionsByArtifactID: map };
            },
        );
    });

    afterEach(() => {
        ClearVisibilityAuditSinks();
        vi.restoreAllMocks();
    });

    function summarizeSearch(items: SearchResultItem[]): Map<string, 'Allowed' | 'Redacted'> {
        const map = new Map<string, 'Allowed' | 'Redacted'>();
        for (const item of items) {
            const isRedacted = item.Title === NeutralGraphNodeLabel(item.EntityName, item.RecordID) && item.Snippet === '';
            map.set(NormalizeUUID(item.RecordID), isRedacted ? 'Redacted' : 'Allowed');
        }
        return map;
    }

    function summarizeGraph(visible: Map<string, { EntityName: string; RecordID: string; Label: string; Description: string | null }>): Map<string, 'Allowed' | 'Redacted'> {
        const map = new Map<string, 'Allowed' | 'Redacted'>();
        for (const view of visible.values()) {
            const isRedacted = view.Label === NeutralGraphNodeLabel(view.EntityName, view.RecordID) && view.Description === null;
            map.set(NormalizeUUID(view.RecordID), isRedacted ? 'Redacted' : 'Allowed');
        }
        return map;
    }

    it('gives identical answers in Search and Graph for a single reader across public, MJ 6970 delegated-hidden, and partial-source redacted fixtures', async () => {
        const conceptRefs: GraphNodeRef[] = [
            { EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_PUBLIC },
            { EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_DELEGATED_ALICE },
            { EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_MIXED },
        ];
        const searchItems = [
            makeSearchItem('MJ: Graph Concepts', CONCEPT_PUBLIC, 'Public Policy'),
            makeSearchItem('MJ: Graph Concepts', CONCEPT_DELEGATED_ALICE, 'Alice Secret Strategy'),
            makeSearchItem('MJ: Graph Concepts', CONCEPT_MIXED, 'Mixed Strategy'),
        ];

        // Bob cannot read PROJ_ALICE -> ART_DELEGATED_ALICE is denied by MJ 6970 delegate ->
        // CONCEPT_PUBLIC = Allowed, CONCEPT_DELEGATED_ALICE = Hidden, CONCEPT_MIXED = Redacted
        auditEvents.length = 0;
        const graphForBob = await GraphEngine.Instance.FilterNodesForUser(conceptRefs, USER_BOB, undefined, { Provider: provider });
        const graphAudit = auditEvents.find((e) => e.Caller === 'GraphEngine');

        auditEvents.length = 0;
        const searchForBob = await searchEngine.RunSearchVisibility(searchItems, USER_BOB);
        const searchAudit = auditEvents.find((e) => e.Caller === 'SearchEngine.VerifyOriginRecords');

        const graphSummary = summarizeGraph(graphForBob);
        const searchSummary = summarizeSearch(searchForBob);

        expect(graphSummary).toEqual(searchSummary);
        expect(graphSummary.get(CONCEPT_PUBLIC)).toBe('Allowed');
        expect(graphSummary.has(CONCEPT_DELEGATED_ALICE)).toBe(false); // Hidden (MJ 6970 delegated doc!)
        expect(graphSummary.get(CONCEPT_MIXED)).toBe('Redacted');

        // Both Search and Graph emit matching batched VisibilityAuditEvents with DelegatedDocument step
        expect(graphAudit).toBeDefined();
        expect(searchAudit).toBeDefined();
        expect(graphAudit?.AllowedCount).toBe(1);
        expect(graphAudit?.RedactedCount).toBe(1);
        expect(graphAudit?.HiddenCount).toBe(1);
        expect(searchAudit?.AllowedCount).toBe(1);
        expect(searchAudit?.RedactedCount).toBe(1);
        expect(searchAudit?.HiddenCount).toBe(1);
        expect(graphAudit?.Decisions.find((d) => UUIDsEqual(d.RecordID, CONCEPT_DELEGATED_ALICE))?.DecidingStep).toBe('DelegatedDocument');
        expect(searchAudit?.Decisions.find((d) => UUIDsEqual(d.RecordID, CONCEPT_DELEGATED_ALICE))?.DecidingStep).toBe('DelegatedDocument');

        // Alice CAN read PROJ_ALICE -> all three are Allowed on both Search and Graph!
        const graphForAlice = await GraphEngine.Instance.FilterNodesForUser(conceptRefs, USER_ALICE, undefined, { Provider: provider });
        const searchForAlice = await searchEngine.RunSearchVisibility(searchItems, USER_ALICE);
        expect(summarizeGraph(graphForAlice)).toEqual(summarizeSearch(searchForAlice));
        expect(graphForAlice.size).toBe(3);
    });

    it('gives identical answers in Search and Graph for an audience [Alice, Bob], including hiding a concept with disjoint per-reader sources', async () => {
        const conceptRefs: GraphNodeRef[] = [
            { EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_PUBLIC },
            { EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_DELEGATED_ALICE },
            { EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_MIXED },
            { EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_DISJOINT },
        ];
        const searchItems = [
            makeSearchItem('MJ: Graph Concepts', CONCEPT_PUBLIC, 'Public Policy'),
            makeSearchItem('MJ: Graph Concepts', CONCEPT_DELEGATED_ALICE, 'Alice Secret Strategy'),
            makeSearchItem('MJ: Graph Concepts', CONCEPT_MIXED, 'Mixed Strategy'),
            makeSearchItem('MJ: Graph Concepts', CONCEPT_DISJOINT, 'Disjoint Room Secret'),
        ];

        // Audience [Alice, Bob]:
        // - CONCEPT_PUBLIC (shared source)       -> Allowed
        // - CONCEPT_DELEGATED_ALICE (Alice only) -> Hidden
        // - CONCEPT_MIXED (Public + Alice)       -> Redacted (1 shared source of 2)
        // - CONCEPT_DISJOINT (Alice + Bob)       -> Hidden (0 shared sources visible to BOTH!)
        const graphAudience = await GraphEngine.Instance.FilterNodesForUser(conceptRefs, USER_ALICE, [USER_BOB], { Provider: provider });
        const searchAudience = await searchEngine.RunSearchVisibility(searchItems, USER_ALICE, [USER_BOB]);
        const directResolve = await ResolveVisibility(conceptRefs, [USER_ALICE, USER_BOB], { Provider: provider, SkipBaseRowCheck: true });

        const graphSummary = summarizeGraph(graphAudience);
        const searchSummary = summarizeSearch(searchAudience);

        expect(graphSummary).toEqual(searchSummary);
        expect(graphSummary.get(CONCEPT_PUBLIC)).toBe('Allowed');
        expect(graphSummary.has(CONCEPT_DELEGATED_ALICE)).toBe(false);
        expect(graphSummary.get(CONCEPT_MIXED)).toBe('Redacted');
        expect(graphSummary.has(CONCEPT_DISJOINT)).toBe(false); // Zero shared sources -> Hidden in both!
        expect(directResolve.get(FormatVisibilityNodeKey(conceptRefs[3], provider))?.Outcome).toBe('Hidden');
    });

    it('enforces MJ 6970 delegated document permissions identically on content chunks in Search and Graph', async () => {
        const chunkRefs: GraphNodeRef[] = [
            { EntityName: 'MJ: Content Item Chunks', RecordID: CHUNK_PUBLIC },
            { EntityName: 'MJ: Content Item Chunks', RecordID: CHUNK_ALICE },
        ];
        const chunkHits = [
            makeSearchItem('MJ: Content Item Chunks', CHUNK_PUBLIC, 'Public Chunk'),
            makeSearchItem('MJ: Content Item Chunks', CHUNK_ALICE, 'Alice Delegated Chunk'),
        ];

        const graphBob = await GraphEngine.Instance.FilterNodesForUser(chunkRefs, USER_BOB, undefined, { Provider: provider });
        const searchBob = await searchEngine.RunSearchVisibility(chunkHits, USER_BOB);
        expect(Array.from(graphBob.values()).map((v) => v.RecordID)).toEqual([CHUNK_PUBLIC]);
        expect(searchBob.map((r) => r.RecordID)).toEqual([CHUNK_PUBLIC]);

        const graphAlice = await GraphEngine.Instance.FilterNodesForUser(chunkRefs, USER_ALICE, undefined, { Provider: provider });
        const searchAlice = await searchEngine.RunSearchVisibility(chunkHits, USER_ALICE);
        expect(Array.from(graphAlice.values()).map((v) => v.RecordID).sort()).toEqual([CHUNK_PUBLIC, CHUNK_ALICE].sort());
        expect(searchAlice.map((r) => r.RecordID).sort()).toEqual([CHUNK_PUBLIC, CHUNK_ALICE].sort());
    });
});
