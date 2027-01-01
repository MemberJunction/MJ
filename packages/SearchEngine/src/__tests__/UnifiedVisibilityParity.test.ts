/**
 * Wave 3 Slice 3.1 ("Done when" / U3 / D6) parity test suite:
 * Runs the EXACT SAME fixtures through `SearchEngine`, `GraphEngine`, and core `ResolveVisibility`
 * for a single reader AND for an audience, asserting identical visibility outcomes, identical
 * allow-list redaction (Finding 353), real MJ 6970 `ArtifactPermissionEngine` evaluation
 * (Finding 355 / A25), AI Agents / AI Skills / Queries parity (Finding 350), mixed-case non-UUID
 * and composite PK key parity (Finding 354), and single consolidated `VisibilityAuditEvent` per
 * request (Finding 352).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
    ClearVisibilityAuditSinks,
    FormatVisibilityNodeKey,
    RegisterVisibilityAuditSink,
    ResolveVisibility,
    WellKnownUserSource,
    type EntityInfo,
    type IMetadataProvider,
    type IRunViewProvider,
    type QueryInfo,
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
    QueryEngine,
    type GraphNodeRef,
} from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { SearchEngine } from '../generic/SearchEngine';
import { EntitySearchProvider } from '../generic/EntitySearchProvider';
import { FullTextSearchProvider } from '../generic/FullTextSearchProvider';
import { AzureAISearchProvider } from '../providers/AzureAISearchProvider';
import type { BaseSearchProvider } from '../generic/ISearchProvider';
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
const E_AGENTS = '10000000-0000-4000-8000-000000000010';
const E_AGENT_PERMS = '10000000-0000-4000-8000-000000000011';
const E_SKILLS = '10000000-0000-4000-8000-000000000012';
const E_SKILL_PERMS = '10000000-0000-4000-8000-000000000013';
const E_QUERIES = '10000000-0000-4000-8000-000000000014';
const E_MIXED_KEYS = '10000000-0000-4000-8000-000000000015';
const E_ORDER_LINES = '10000000-0000-4000-8000-000000000016';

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

const AGENT_PUBLIC = 'a0000000-0000-4000-8000-000000000001';
const AGENT_RESTRICTED = 'a0000000-0000-4000-8000-000000000002';
const AGENT_ALICE_ONLY = 'a0000000-0000-4000-8000-000000000003';

const SKILL_PUBLIC = 'b0000000-0000-4000-8000-000000000001';
const SKILL_ALICE_ONLY = 'b0000000-0000-4000-8000-000000000002';

const QUERY_PUBLIC = 'c0000000-0000-4000-8000-000000000001';
const QUERY_ALICE_ONLY = 'c0000000-0000-4000-8000-000000000002';

const MIXED_CASE_TEXT_KEY = 'CaseKey-AbC-99';
const COMPOSITE_RECORD_KEY = 'OrderID|100||LineNo|2';

const USER_ALICE = { ID: '90000000-0000-4000-8000-000000000001', Name: 'Alice', Email: 'alice@example.com', Type: 'User', IsActive: true, UserRoles: [{ Role: 'UI', RoleID: 'r-ui' }] } as unknown as UserInfo;
const USER_BOB = { ID: '90000000-0000-4000-8000-000000000002', Name: 'Bob', Email: 'bob@example.com', Type: 'User', IsActive: true, UserRoles: [{ Role: 'UI', RoleID: 'r-ui' }] } as unknown as UserInfo;
const USER_EXEC = { ID: '90000000-0000-4000-8000-000000000003', Name: 'Exec', Email: 'exec@example.com', Type: 'Owner', IsActive: true, UserRoles: [{ Role: 'UI', RoleID: 'r-ui' }] } as unknown as UserInfo;

type Row = Record<string, string | number | boolean | null>;

function makeEntity(id: string, name: string, nameField = 'Name', pkNames: string[] = ['ID']): EntityInfo {
    const pks = pkNames.map((n) => ({ Name: n, IsPrimaryKey: true }));
    return {
        ID: id,
        Name: name,
        Status: 'Active',
        ParentID: null,
        PrimaryKeys: pks,
        FirstPrimaryKey: pks[0],
        NameField: { Name: nameField },
        Fields: [
            ...pks,
            { Name: nameField, IsNameField: true },
            { Name: 'Description' },
        ],
        GetUserPermisions: () => ({ CanRead: true, CanUpdate: false, CanDelete: false }),
        GetEffectiveDeniedReadFields: () => new Set<string>(),
        GetEffectiveRowFilterWhereClause: () => '',
        IsFieldReadableByUser: () => true,
    } as unknown as EntityInfo;
}

function makeQuery(id: string, name: string, allowedUserIds: ReadonlySet<string>): QueryInfo {
    return {
        ID: id,
        Name: name,
        Description: `Query ${name}`,
        SQL: 'SELECT 1',
        Status: 'Approved',
        UserCanRun: (user: UserInfo) => Boolean(user?.ID && allowedUserIds.has(user.ID)),
    } as unknown as QueryInfo;
}

function expandMockExtraFilter(
    filter: RunViewParams['ExtraFilter'],
    parameters?: RunViewParams['Parameters']
): string {
    const raw = typeof filter === 'string' ? filter : '';
    if (!raw || !parameters) {
        return raw;
    }
    const formatScalar = (val: unknown): string => {
        if (val === null || val === undefined) return 'NULL';
        if (typeof val === 'number') return String(val);
        if (typeof val === 'boolean') return val ? '1' : '0';
        return `'${String(val).replace(/'/g, "''")}'`;
    };
    return raw.replace(/@([A-Za-z_][A-Za-z0-9_]*)\b/g, (full, name: string) => {
        if (!Object.prototype.hasOwnProperty.call(parameters, name)) {
            return full;
        }
        const val = parameters[name];
        if (Array.isArray(val)) {
            return val.map(formatScalar).join(',');
        }
        return formatScalar(val);
    });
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
        makeEntity(E_AGENTS, 'MJ: AI Agents'),
        makeEntity(E_AGENT_PERMS, 'MJ: AI Agent Permissions'),
        makeEntity(E_SKILLS, 'MJ: AI Skills'),
        makeEntity(E_SKILL_PERMS, 'MJ: AI Skill Permissions'),
        makeEntity(E_QUERIES, 'MJ: Queries'),
        makeEntity(E_MIXED_KEYS, 'Acme: MixedKeys', 'Name', ['Code']),
        makeEntity(E_ORDER_LINES, 'Acme: OrderLines', 'Name', ['OrderID', 'LineNo']),
    ];
    const byName = new Map(entities.map((e) => [e.Name, e]));
    const byId = new Map(entities.map((e) => [e.ID, e]));

    const queries: QueryInfo[] = [
        makeQuery(QUERY_PUBLIC, 'Public Revenue Query', new Set([USER_ALICE.ID, USER_BOB.ID, USER_EXEC.ID])),
        makeQuery(QUERY_ALICE_ONLY, 'Alice Payroll Query', new Set([USER_ALICE.ID, USER_EXEC.ID])),
    ];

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
            { ID: ART_PUBLIC, Name: 'Public Project Brief', UserID: USER_EXEC.ID, Visibility: 'Private', DelegateEntityID: E_PROJECTS, DelegateRecordID: PROJ_PUBLIC },
            { ID: ART_DELEGATED_ALICE, Name: 'Alice Confidential Brief', UserID: USER_EXEC.ID, Visibility: 'Private', DelegateEntityID: E_PROJECTS, DelegateRecordID: PROJ_ALICE },
            { ID: ART_DELEGATED_BOB, Name: 'Bob Confidential Brief', UserID: USER_EXEC.ID, Visibility: 'Private', DelegateEntityID: E_PROJECTS, DelegateRecordID: PROJ_BOB },
        ],
        'MJ: Artifact Permissions': [],
        'MJ: Collection Artifacts': [],
        'MJ: Artifact Versions': [],
        'MJ: Collections': [],
        'MJ: Collection Permissions': [],
        'Acme: Projects': [
            { ID: PROJ_PUBLIC, Name: 'Public Project' },
            { ID: PROJ_ALICE, Name: 'Alice Secret Project' },
            { ID: PROJ_BOB, Name: 'Bob Secret Project' },
        ],
        'MJ: AI Agents': [
            { ID: AGENT_PUBLIC, Name: 'Public Assistant', OwnerUserID: null, BaseAgentID: null, IsRestricted: false },
            { ID: AGENT_RESTRICTED, Name: 'Restricted Security Agent', OwnerUserID: USER_EXEC.ID, BaseAgentID: null, IsRestricted: true },
            { ID: AGENT_ALICE_ONLY, Name: 'Alice Private Agent', OwnerUserID: null, BaseAgentID: null, IsRestricted: false },
        ],
        'MJ: AI Agent Permissions': [
            { ID: 'ap-alice', AgentID: AGENT_ALICE_ONLY, Type: 'User', UserID: USER_ALICE.ID, RoleID: null, CanView: true, CanRun: true, CanEdit: false, CanDelete: false },
            // Public through an explicit Everyone grant: an agent with no rows is visible to its owner only.
            { ID: 'ap-everyone', AgentID: AGENT_PUBLIC, Type: 'Everyone', UserID: null, RoleID: null, CanView: true, CanRun: true, CanEdit: false, CanDelete: false },
        ],
        'MJ: AI Skills': [
            { ID: SKILL_PUBLIC, Name: 'Public Summarizer', Status: 'Active', CreatedByUserID: null },
            { ID: SKILL_ALICE_ONLY, Name: 'Alice Payroll Skill', Status: 'Active', CreatedByUserID: null },
        ],
        'MJ: AI Skill Permissions': [
            { ID: 'sp-alice', SkillID: SKILL_ALICE_ONLY, Type: 'User', UserID: USER_ALICE.ID, RoleID: null, CanView: true, CanRun: true, CanEdit: false, CanDelete: false },
            { ID: 'sp-everyone', SkillID: SKILL_PUBLIC, Type: 'Everyone', UserID: null, RoleID: null, CanView: true, CanRun: true, CanEdit: false, CanDelete: false },
        ],
        'MJ: Queries': [
            { ID: QUERY_PUBLIC, Name: 'Public Revenue Query' },
            { ID: QUERY_ALICE_ONLY, Name: 'Alice Payroll Query' },
        ],
        'Acme: MixedKeys': [
            { Code: MIXED_CASE_TEXT_KEY, Name: 'Mixed Case Key Record' },
        ],
        'Acme: OrderLines': [
            { OrderID: '100', LineNo: '2', Name: 'Order 100 Line 2' },
        ],
    };

    const runOne = async <T = Row>(params: RunViewParams, user?: UserInfo): Promise<RunViewResult<T>> => {
        const entityName = params.EntityName ?? '';
        let rows = (tables[entityName] ?? []).slice();
        if (entityName === 'Acme: Projects' && user) {
            const hidden = hiddenProjectsByUser[user.ID] ?? new Set<string>();
            rows = rows.filter((r) => !hidden.has(String(r['ID'])));
        }
        const filter = expandMockExtraFilter(params.ExtraFilter, params.Parameters).trim();
        if (filter.length > 0) {
            // Support OR-separated tuple predicates for composite keys as well as AND / = / IN
            if (/\)\s+OR\s+\(/i.test(filter)) {
                const clauses = filter.replace(/^\(|\)$/g, '').split(/\s+OR\s+/i);
                rows = rows.filter((r) =>
                    clauses.some((clause) => {
                        const eqs = Array.from(clause.matchAll(/\[?(\w+)\]?\s*=\s*'([^']*)'/g));
                        return eqs.length > 0 && eqs.every((m) => String(r[m[1]] ?? '').toLowerCase() === m[2].toLowerCase());
                    }),
                );
            } else {
                const eqMatches = Array.from(filter.matchAll(/\[?(\w+)\]?\s*=\s*'([^']*)'/g));
                for (const m of eqMatches) {
                    rows = rows.filter((r) => String(r[m[1]] ?? '').toLowerCase() === m[2].toLowerCase());
                }
                const inMatches = Array.from(filter.matchAll(/\[?(\w+)\]?\s+IN\s*\(([^)]*)\)/gi));
                for (const m of inMatches) {
                    const vals = Array.from(m[2].matchAll(/'([^']*)'/g), (v) => v[1].toLowerCase());
                    rows = rows.filter((r) => vals.includes(String(r[m[1]] ?? '').toLowerCase()));
                }
            }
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
        Queries: queries,
        AuditLogTypes: [],
        ProviderType: 'Database',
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

function makeSearchItem(
    entityName: string,
    recordId: string,
    title: string,
    snippet = 'secret body',
    extras?: Partial<SearchResultItem>,
): SearchResultItem {
    return {
        ID: `hit-${recordId}`,
        EntityName: entityName,
        RecordID: recordId,
        SourceType: 'vector',
        ResultType: 'entity-record',
        Title: title,
        Snippet: snippet,
        Score: 0.9,
        ScoreBreakdown: { Vector: 0.9 },
        Tags: ['confidential-tag', 'secret-project'],
        RelevantSpans: [{ Start: 0, End: 11, Score: 0.95, Text: 'secret body' }],
        RawMetadata: JSON.stringify({ title, secretField: 'classified' }),
        MatchedAt: new Date(),
        ...extras,
    };
}

describe('U3 Unified Visibility Parity: SearchEngine === GraphEngine === ResolveVisibility (single reader + audience + REAL ArtifactPermissionEngine)', () => {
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
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(USER_EXEC);
        vi.spyOn(QueryEngine.Instance, 'FindQueryByID').mockImplementation((id: string) => {
            const q = (provider.Queries ?? []).find((item) => UUIDsEqual(item.ID, id));
            if (!q) return undefined;
            return {
                ID: q.ID,
                Name: q.Name,
                Description: q.Description,
                SQL: q.SQL,
                Status: 'Approved',
                ApprovedFingerprint: null,
                ApprovedAt: null,
                ApprovedByUserID: null,
                UsesTemplate: false,
                ExternalDataSourceID: null,
                UserCanRun: (u: UserInfo) => ({ canRun: Boolean(q.UserCanRun(u)), deniedEntities: [] }),
            } as unknown as ReturnType<typeof QueryEngine.Instance.FindQueryByID>;
        });
        await GraphEngine.Instance.Config(true, USER_EXEC, provider);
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

    it('Finding 355 (A25), 353 & 396: runs REAL ArtifactPermissionEngine, strips Tags/RelevantSpans/RawMetadata on Redacted SemanticGraph hits, and DROPS Redacted concept hits on vector/external-index lanes', async () => {
        const conceptRefs: GraphNodeRef[] = [
            { EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_PUBLIC },
            { EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_DELEGATED_ALICE },
            { EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_MIXED },
        ];
        // SemanticGraph traversal hits match GraphEngine parity (Redacted survives with allow-list fields)
        const graphLaneItems = [
            makeSearchItem('MJ: Graph Concepts', CONCEPT_PUBLIC, 'Public Policy', 'secret body', { SourceType: 'SemanticGraph' }),
            makeSearchItem('MJ: Graph Concepts', CONCEPT_DELEGATED_ALICE, 'Alice Secret Strategy', 'secret body', { SourceType: 'SemanticGraph' }),
            makeSearchItem('MJ: Graph Concepts', CONCEPT_MIXED, 'Mixed Strategy', 'secret body', { SourceType: 'SemanticGraph' }),
        ];

        // Bob cannot read PROJ_ALICE -> REAL ArtifactPermissionEngine denies ART_DELEGATED_ALICE ->
        // CONCEPT_PUBLIC = Allowed, CONCEPT_DELEGATED_ALICE = Hidden, CONCEPT_MIXED = Redacted
        auditEvents.length = 0;
        const graphForBob = await GraphEngine.Instance.FilterNodesForUser(conceptRefs, USER_BOB, undefined, { Provider: provider });
        expect(auditEvents).toHaveLength(1);
        const graphAudit = auditEvents[0];

        auditEvents.length = 0;
        const searchForBob = await searchEngine.RunSearchVisibility(graphLaneItems, USER_BOB);
        expect(auditEvents).toHaveLength(1);
        const searchAudit = auditEvents[0];

        const graphSummary = summarizeGraph(graphForBob);
        const searchSummary = summarizeSearch(searchForBob);

        expect(graphSummary).toEqual(searchSummary);
        expect(graphSummary.get(CONCEPT_PUBLIC)).toBe('Allowed');
        expect(graphSummary.has(CONCEPT_DELEGATED_ALICE)).toBe(false);
        expect(graphSummary.get(CONCEPT_MIXED)).toBe('Redacted');

        // Finding 353: Redacted SearchResultItem must be allow-list built (no Tags, no RelevantSpans, no RawMetadata, empty Snippet)
        const redactedHit = searchForBob.find((r) => UUIDsEqual(r.RecordID, CONCEPT_MIXED));
        expect(redactedHit).toBeDefined();
        expect(redactedHit?.Title).toBe(NeutralGraphNodeLabel('MJ: Graph Concepts', CONCEPT_MIXED));
        expect(redactedHit?.Snippet).toBe('');
        expect(redactedHit?.Tags).toEqual([]);
        expect(redactedHit?.RelevantSpans).toBeUndefined();
        expect(redactedHit?.RawMetadata).toBeUndefined();

        expect(graphAudit.AllowedCount).toBe(1);
        expect(graphAudit.RedactedCount).toBe(1);
        expect(graphAudit.HiddenCount).toBe(1);
        expect(searchAudit.AllowedCount).toBe(1);
        expect(searchAudit.RedactedCount).toBe(1);
        expect(searchAudit.HiddenCount).toBe(1);
        expect(graphAudit.Decisions.find((d) => UUIDsEqual(d.RecordID, CONCEPT_DELEGATED_ALICE))?.DecidingStep).toBe('DelegatedDocument');
        expect(searchAudit.Decisions.find((d) => UUIDsEqual(d.RecordID, CONCEPT_DELEGATED_ALICE))?.DecidingStep).toBe('DelegatedDocument');

        // Finding 396: Vector-lane hit on a Redacted concept MUST be dropped (returning it redacted confirms hidden text matched)
        const vectorItems = [
            makeSearchItem('MJ: Graph Concepts', CONCEPT_PUBLIC, 'Public Policy', 'body', { SourceType: 'vector' }),
            makeSearchItem('MJ: Graph Concepts', CONCEPT_DELEGATED_ALICE, 'Alice Secret Strategy', 'body', { SourceType: 'vector' }),
            makeSearchItem('MJ: Graph Concepts', CONCEPT_MIXED, 'Mixed Strategy', 'body', { SourceType: 'vector' }),
        ];
        const vectorForBob = await searchEngine.RunSearchVisibility(vectorItems, USER_BOB);
        expect(vectorForBob.map((r) => r.RecordID)).toEqual([CONCEPT_PUBLIC]);

        // Direct MJ: Artifacts parity through REAL ArtifactPermissionEngine (A25)
        const artRefs: GraphNodeRef[] = [
            { EntityName: 'MJ: Artifacts', RecordID: ART_PUBLIC },
            { EntityName: 'MJ: Artifacts', RecordID: ART_DELEGATED_ALICE },
        ];
        const artHits = [
            makeSearchItem('MJ: Artifacts', ART_PUBLIC, 'Public Project Brief'),
            makeSearchItem('MJ: Artifacts', ART_DELEGATED_ALICE, 'Alice Confidential Brief'),
        ];
        const graphArtsBob = await GraphEngine.Instance.FilterNodesForUser(artRefs, USER_BOB, undefined, { Provider: provider });
        const searchArtsBob = await searchEngine.RunSearchVisibility(artHits, USER_BOB);
        expect(Array.from(graphArtsBob.values()).map((v) => v.RecordID)).toEqual([ART_PUBLIC]);
        expect(searchArtsBob.map((r) => r.RecordID)).toEqual([ART_PUBLIC]);

        // Alice CAN read PROJ_ALICE -> all three concepts & both artifacts are Allowed
        const graphForAlice = await GraphEngine.Instance.FilterNodesForUser(conceptRefs, USER_ALICE, undefined, { Provider: provider });
        const searchForAlice = await searchEngine.RunSearchVisibility(vectorItems, USER_ALICE);
        expect(summarizeGraph(graphForAlice)).toEqual(summarizeSearch(searchForAlice));
        expect(graphForAlice.size).toBe(3);
    });

    it('Finding 350 & 352: Search and Graph agree on MJ: AI Agents, MJ: AI Skills, and MJ: Queries, emitting ONE consolidated audit event across a mixed-entity Search pass', async () => {
        const refs: GraphNodeRef[] = [
            { EntityName: 'MJ: AI Agents', RecordID: AGENT_PUBLIC },
            { EntityName: 'MJ: AI Agents', RecordID: AGENT_RESTRICTED },
            { EntityName: 'MJ: AI Agents', RecordID: AGENT_ALICE_ONLY },
            { EntityName: 'MJ: AI Skills', RecordID: SKILL_PUBLIC },
            { EntityName: 'MJ: AI Skills', RecordID: SKILL_ALICE_ONLY },
            { EntityName: 'MJ: Queries', RecordID: QUERY_PUBLIC },
            { EntityName: 'MJ: Queries', RecordID: QUERY_ALICE_ONLY },
        ];
        const hits: SearchResultItem[] = [
            makeSearchItem('MJ: AI Agents', AGENT_PUBLIC, 'Public Assistant'),
            makeSearchItem('MJ: AI Agents', AGENT_RESTRICTED, 'Restricted Security Agent'),
            makeSearchItem('MJ: AI Agents', AGENT_ALICE_ONLY, 'Alice Private Agent'),
            makeSearchItem('MJ: AI Skills', SKILL_PUBLIC, 'Public Summarizer'),
            makeSearchItem('MJ: AI Skills', SKILL_ALICE_ONLY, 'Alice Payroll Skill'),
            makeSearchItem('MJ: Queries', QUERY_PUBLIC, 'Public Revenue Query'),
            makeSearchItem('MJ: Queries', QUERY_ALICE_ONLY, 'Alice Payroll Query'),
        ];

        // Bob sees only public agent, public skill, public query (restricted + Alice-only hidden in BOTH!)
        auditEvents.length = 0;
        const searchBob = await searchEngine.RunSearchVisibility(hits, USER_BOB);
        expect(auditEvents).toHaveLength(1); // Finding 352: ONE consolidated audit event across 3 entities!
        const graphBob = await GraphEngine.Instance.FilterNodesForUser(refs, USER_BOB, undefined, { Provider: provider });

        expect(searchBob.map((r) => r.RecordID).sort()).toEqual([AGENT_PUBLIC, SKILL_PUBLIC, QUERY_PUBLIC].sort());
        expect(Array.from(graphBob.values()).map((v) => v.RecordID).sort()).toEqual([AGENT_PUBLIC, SKILL_PUBLIC, QUERY_PUBLIC].sort());

        // Alice sees public + Alice-only, but NEVER AGENT_RESTRICTED
        const searchAlice = await searchEngine.RunSearchVisibility(hits, USER_ALICE);
        const graphAlice = await GraphEngine.Instance.FilterNodesForUser(refs, USER_ALICE, undefined, { Provider: provider });
        const expectedAlice = [AGENT_PUBLIC, AGENT_ALICE_ONLY, SKILL_PUBLIC, SKILL_ALICE_ONLY, QUERY_PUBLIC, QUERY_ALICE_ONLY].sort();
        expect(searchAlice.map((r) => r.RecordID).sort()).toEqual(expectedAlice);
        expect(Array.from(graphAlice.values()).map((v) => v.RecordID).sort()).toEqual(expectedAlice);

        // Audience [Alice, Bob] narrows to public only in BOTH Search and Graph
        const searchAudience = await searchEngine.RunSearchVisibility(hits, USER_ALICE, [USER_BOB]);
        const graphAudience = await GraphEngine.Instance.FilterNodesForUser(refs, USER_ALICE, [USER_BOB], { Provider: provider });
        expect(searchAudience.map((r) => r.RecordID).sort()).toEqual([AGENT_PUBLIC, SKILL_PUBLIC, QUERY_PUBLIC].sort());
        expect(Array.from(graphAudience.values()).map((v) => v.RecordID).sort()).toEqual([AGENT_PUBLIC, SKILL_PUBLIC, QUERY_PUBLIC].sort());
    });

    it('Finding 354: preserves mixed-case non-UUID keys and composite primary keys identically across Search, Graph, and ResolveVisibility', async () => {
        const refs: GraphNodeRef[] = [
            { EntityName: 'Acme: MixedKeys', RecordID: MIXED_CASE_TEXT_KEY },
            { EntityName: 'Acme: OrderLines', RecordID: COMPOSITE_RECORD_KEY },
        ];
        const hits: SearchResultItem[] = [
            makeSearchItem('Acme: MixedKeys', MIXED_CASE_TEXT_KEY, 'Mixed Case Key Record'),
            makeSearchItem('Acme: OrderLines', COMPOSITE_RECORD_KEY, 'Order 100 Line 2'),
        ];

        const graphVisible = await GraphEngine.Instance.FilterNodesForUser(refs, USER_BOB, undefined, { Provider: provider });
        const searchVisible = await searchEngine.RunSearchVisibility(hits, USER_BOB);
        const directVisible = await ResolveVisibility(refs, USER_BOB, { Provider: provider });

        expect(Array.from(graphVisible.values()).map((v) => v.RecordID).sort()).toEqual([MIXED_CASE_TEXT_KEY, COMPOSITE_RECORD_KEY].sort());
        expect(searchVisible.map((r) => r.RecordID).sort()).toEqual([MIXED_CASE_TEXT_KEY, COMPOSITE_RECORD_KEY].sort());
        expect(directVisible.get(FormatVisibilityNodeKey(refs[0], provider))?.Outcome).toBe('Allowed');
        expect(directVisible.get(FormatVisibilityNodeKey(refs[1], provider))?.Outcome).toBe('Allowed');
    });

    it('gives identical answers in Search and Graph for an audience [Alice, Bob], including hiding a concept with disjoint per-reader sources', async () => {
        const conceptRefs: GraphNodeRef[] = [
            { EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_PUBLIC },
            { EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_DELEGATED_ALICE },
            { EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_MIXED },
            { EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_DISJOINT },
        ];
        const searchItems = [
            makeSearchItem('MJ: Graph Concepts', CONCEPT_PUBLIC, 'Public Policy', 'body', { SourceType: 'SemanticGraph' }),
            makeSearchItem('MJ: Graph Concepts', CONCEPT_DELEGATED_ALICE, 'Alice Secret Strategy', 'body', { SourceType: 'SemanticGraph' }),
            makeSearchItem('MJ: Graph Concepts', CONCEPT_MIXED, 'Mixed Strategy', 'body', { SourceType: 'SemanticGraph' }),
            makeSearchItem('MJ: Graph Concepts', CONCEPT_DISJOINT, 'Disjoint Room Secret', 'body', { SourceType: 'SemanticGraph' }),
        ];

        const graphAudience = await GraphEngine.Instance.FilterNodesForUser(conceptRefs, USER_ALICE, [USER_BOB], { Provider: provider });
        const searchAudience = await searchEngine.RunSearchVisibility(searchItems, USER_ALICE, [USER_BOB]);
        const directResolve = await ResolveVisibility(conceptRefs, [USER_ALICE, USER_BOB], { Provider: provider, SkipBaseRowCheck: true });

        const graphSummary = summarizeGraph(graphAudience);
        const searchSummary = summarizeSearch(searchAudience);

        expect(graphSummary).toEqual(searchSummary);
        expect(graphSummary.get(CONCEPT_PUBLIC)).toBe('Allowed');
        expect(graphSummary.has(CONCEPT_DELEGATED_ALICE)).toBe(false);
        expect(graphSummary.get(CONCEPT_MIXED)).toBe('Redacted');
        expect(graphSummary.has(CONCEPT_DISJOINT)).toBe(false);
        expect(directResolve.get(FormatVisibilityNodeKey(conceptRefs[3], provider))?.Outcome).toBe('Hidden');

        // Finding 396: in audience mode, vector-lane hit on CONCEPT_MIXED (Redacted for audience) is DROPPED
        const vectorAudienceItems = [
            makeSearchItem('MJ: Graph Concepts', CONCEPT_PUBLIC, 'Public Policy', 'body', { SourceType: 'vector' }),
            makeSearchItem('MJ: Graph Concepts', CONCEPT_MIXED, 'Mixed Strategy', 'body', { SourceType: 'vector' }),
        ];
        const vectorAudience = await searchEngine.RunSearchVisibility(vectorAudienceItems, USER_ALICE, [USER_BOB]);
        expect(vectorAudience.map((r) => r.RecordID)).toEqual([CONCEPT_PUBLIC]);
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
        expect(graphAlice.size).toBe(2);
        expect(Array.from(graphAlice.values()).map((v) => v.RecordID).sort()).toEqual([CHUNK_PUBLIC, CHUNK_ALICE].sort());
        expect(searchAlice.map((r) => r.RecordID).sort()).toEqual([CHUNK_PUBLIC, CHUNK_ALICE].sort());
    });

    it('Finding 390: restricted agent from entity lane is dropped (EnforcedByRunView=false); concept from full-text lane is trusted (EnforcedByRunView=true)', async () => {
        const NEVER_MINTED_CONCEPT_ID = '00000000-0000-4000-8000-00000000c122';
        const ENTITY_PID = 'provider-entity';
        const FULLTEXT_PID = 'provider-fulltext';
        const AZURE_PID = 'provider-azure';

        class ProviderAwareSearchEngine extends SearchEngine {
            private readonly _customProvider: IMetadataProvider;
            private readonly _map = new Map<string, BaseSearchProvider>([
                [ENTITY_PID, new EntitySearchProvider()],
                [FULLTEXT_PID, new FullTextSearchProvider()],
                [AZURE_PID, new AzureAISearchProvider()],
            ]);
            public constructor(p: IMetadataProvider) {
                super();
                this._customProvider = p;
            }
            protected override get ProviderToUse(): IMetadataProvider {
                return this._customProvider;
            }
            protected override ProviderForResult(item: SearchResultItem): BaseSearchProvider | undefined {
                return item.ProviderId ? this._map.get(item.ProviderId) : undefined;
            }
            public async Filter(items: SearchResultItem[], user: UserInfo): Promise<SearchResultItem[]> {
                return this.filterByPermissions(items, user);
            }
        }

        const engine = new ProviderAwareSearchEngine(provider);

        // 1. Restricted agent from entity lane MUST be dropped (AIAgentVisibilityRule.EnforcedByRunView === false)
        const restrictedAgentEntityHit = makeSearchItem('MJ: AI Agents', AGENT_RESTRICTED, 'Restricted Internal Agent', 'agent snippet', {
            SourceType: 'entity',
            ProviderId: ENTITY_PID,
        });
        expect(await engine.Filter([restrictedAgentEntityHit], USER_BOB)).toEqual([]);

        // 2. Public agent from entity lane survives
        const publicAgentEntityHit = makeSearchItem('MJ: AI Agents', AGENT_PUBLIC, 'Public Agent', 'agent snippet', {
            SourceType: 'entity',
            ProviderId: ENTITY_PID,
        });
        expect((await engine.Filter([publicAgentEntityHit], USER_BOB)).map((r) => r.RecordID)).toEqual([AGENT_PUBLIC]);

        // 3. Concept from full-text lane is trusted (GraphConceptVisibilityRule.EnforcedByRunView === true)
        const trustedConceptHit = makeSearchItem('MJ: Graph Concepts', NEVER_MINTED_CONCEPT_ID, 'Trusted Concept', 'concept snippet', {
            SourceType: 'fulltext',
            ProviderId: FULLTEXT_PID,
        });
        expect((await engine.Filter([trustedConceptHit], USER_BOB)).map((r) => r.RecordID)).toEqual([NEVER_MINTED_CONCEPT_ID]);

        // 4. External-index (Azure AI Search) forged concept hit is STILL verified and dropped
        const forgedAzureConceptHit = makeSearchItem('MJ: Graph Concepts', NEVER_MINTED_CONCEPT_ID, 'Forged Concept', 'concept snippet', {
            SourceType: 'fulltext',
            ProviderId: AZURE_PID,
        });
        expect(await engine.Filter([forgedAzureConceptHit], USER_BOB)).toEqual([]);

        // 5. Derived content (MJ: Content Item Chunks) ALWAYS runs origin verification even from FullTextSearchProvider
        const trustedHiddenChunkHit = makeSearchItem('MJ: Content Item Chunks', CHUNK_ALICE, 'Alice Private Chunk', 'chunk snippet', {
            SourceType: 'fulltext',
            ProviderId: FULLTEXT_PID,
        });
        expect(await engine.Filter([trustedHiddenChunkHit], USER_BOB)).toEqual([]);
    });
});
