/**
 * Wave 3 Slice 3.3 unit tests:
 * Server-side read rule on `MJ: Graph Concepts` (`GraphConceptReadSecurityHook` + `InnerLoad` — D7 / 5c / MJ #6724)
 * and D31 `PublishNonHumanApprovals` + D43 enforcement.
 */
import { describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    CompositeFilter,
    EntityFieldInfo,
    EntityInfo,
    FormatVisibilityNodeKey,
    IsCompositeFilter,
    IsResolveVisibilityBaseRowCheckParams,
    IsSimpleFilter,
    ResolveVisibility,
    RunView,
    UserInfo,
    UserRoleInfo,
    type CompositeFilterDescriptor,
    type FilterDescriptor,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import { NeutralGraphNodeLabel, type MJGraphConceptEntity } from '@memberjunction/core-entities';
import {
    DoesConceptQueryProbeRedactedColumns,
    EnforceGraphConceptDirectLoadVisibility,
    GraphConceptPostRunViewHook,
    GraphConceptPreRunViewHook,
    IsRedactedConceptEntity,
    REDACTED_CONCEPT_WRITE_DENIED_MESSAGE,
} from '../custom/GraphConceptReadSecurityHook';
import { MJGraphConceptEntityServer } from '../custom/MJGraphConceptEntityServer.server';

const ENT_CONCEPTS_ID = '22222222-2222-4000-8000-000000000001';
const ENT_EDGES_ID = '22222222-2222-4000-8000-000000000002';
const ENT_CHUNKS_ID = '22222222-2222-4000-8000-000000000003';
const ENT_ITEMS_ID = '22222222-2222-4000-8000-000000000007';
const ENT_GRAPHS_ID = '22222222-2222-4000-8000-000000000004';
const ENT_GRAPH_TYPES_ID = '22222222-2222-4000-8000-000000000005';
const ENT_PERMS_ID = '22222222-2222-4000-8000-000000000006';
const GRAPH_KNOWLEDGE_ID = '11111111-1111-4000-8000-000000000001';
const GRAPH_CANON_ID = '11111111-1111-4000-8000-000000000002';
const GRAPH_TYPE_KNOWLEDGE_ID = '11111111-1111-4000-8000-000000000011';
const GRAPH_TYPE_CANON_ID = '11111111-1111-4000-8000-000000000012';
const CONCEPT_HIDDEN_ID = '33333333-3333-4000-8000-000000000001';
const CONCEPT_REDACTED_ID = '33333333-3333-4000-8000-000000000002';
const CONCEPT_ALLOWED_ID = '33333333-3333-4000-8000-000000000003';
const CONCEPT_D31_POLICY_ID = '33333333-3333-4000-8000-000000000004';
const CHUNK_SECRET_ID = '44444444-4444-4000-8000-000000000001';
const CHUNK_PUBLIC_ID = '44444444-4444-4000-8000-000000000002';
const ITEM_PUBLIC_ID = '44444444-4444-4000-8000-000000000012';
const ROLE_UI_ID = '55555555-5555-4000-8000-000000000001';

class ReadableEntityInfo extends EntityInfo {
    public override GetUserPermisions(): ReturnType<EntityInfo['GetUserPermisions']> {
        return {
            Entity: this,
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
            ReadRLSFilter: null,
            CreateRLSFilter: null,
            UpdateRLSFilter: null,
            DeleteRLSFilter: null,
        } as unknown as ReturnType<EntityInfo['GetUserPermisions']>;
    }
}

function makeEntity(id: string, name: string, extraFields: string[] = []): EntityInfo {
    return new ReadableEntityInfo({
        ID: id,
        Name: name,
        BaseTable: name.replace(/[^A-Za-z0-9]/g, ''),
        BaseView: `vw${name.replace(/[^A-Za-z0-9]/g, '')}`,
        EntityFields: ['ID', ...extraFields].map((fname, i) => ({
            ID: `${id.slice(0, 8)}-0000-4000-8000-00000000000${i + 1}`,
            EntityID: id,
            Name: fname,
            IsPrimaryKey: fname === 'ID',
            Sequence: i + 1,
        })),
    });
}

function makeUser(id: string): UserInfo {
    return new UserInfo(null, {
        ID: id,
        Name: id,
        Email: `${id}@example.com`,
        Type: 'User',
        IsActive: true,
        UserRoles: [new UserRoleInfo({ UserID: id, RoleID: ROLE_UI_ID, Role: 'UI' })],
    });
}

function makeFixtureProvider(publishNonHumanApprovals: boolean): IMetadataProvider {
    const entities = [
        makeEntity(ENT_CONCEPTS_ID, 'MJ: Graph Concepts', ['GraphID', 'Name', 'Synonyms', 'Description', 'Specification', 'Status', 'Origin', 'ApprovalMode', 'EffectiveFrom', 'EffectiveTo']),
        makeEntity(ENT_EDGES_ID, 'MJ: Graph Edges', ['SourceEntityID', 'SourceRecordID', 'TargetEntityID', 'TargetRecordID', 'EdgeType']),
        makeEntity(ENT_CHUNKS_ID, 'MJ: Content Item Chunks', ['ContentItemID']),
        makeEntity(ENT_ITEMS_ID, 'MJ: Content Items', ['ParentID', 'RootParentID', 'EntityRecordDocumentID']),
        makeEntity(ENT_GRAPHS_ID, 'MJ: Graphs', ['Status', 'GraphTypeID', 'PublishNonHumanApprovals']),
        makeEntity(ENT_GRAPH_TYPES_ID, 'MJ: Graph Types', ['IsCanon']),
        makeEntity(ENT_PERMS_ID, 'MJ: Graph Permissions', ['GraphID', 'UserID', 'RoleID', 'PermissionLevel']),
    ];
    const byId = new Map(entities.map((e) => [e.ID.toLowerCase(), e]));
    const byName = new Map(entities.map((e) => [e.Name.toLowerCase(), e]));

    const concepts = [
        { ID: CONCEPT_HIDDEN_ID, GraphID: GRAPH_KNOWLEDGE_ID, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null, Description: 'Hidden secret doc' },
        { ID: CONCEPT_REDACTED_ID, GraphID: GRAPH_KNOWLEDGE_ID, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null, Description: 'Derived from secret + public' },
        { ID: CONCEPT_ALLOWED_ID, GraphID: GRAPH_KNOWLEDGE_ID, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null, Description: 'Public doc concept' },
        { ID: CONCEPT_D31_POLICY_ID, GraphID: GRAPH_CANON_ID, Status: 'Approved', Origin: 'Inferred', ApprovalMode: 'Policy', Description: 'Policy secret' },
    ];
    const edges = [
        { ID: 'e-1', SourceEntityID: ENT_CONCEPTS_ID, SourceRecordID: CONCEPT_HIDDEN_ID, TargetEntityID: ENT_CHUNKS_ID, TargetRecordID: CHUNK_SECRET_ID, EdgeType: 'SourcedFrom' },
        { ID: 'e-2', SourceEntityID: ENT_CONCEPTS_ID, SourceRecordID: CONCEPT_REDACTED_ID, TargetEntityID: ENT_CHUNKS_ID, TargetRecordID: CHUNK_SECRET_ID, EdgeType: 'SourcedFrom' },
        { ID: 'e-3', SourceEntityID: ENT_CONCEPTS_ID, SourceRecordID: CONCEPT_REDACTED_ID, TargetEntityID: ENT_CHUNKS_ID, TargetRecordID: CHUNK_PUBLIC_ID, EdgeType: 'SourcedFrom' },
        { ID: 'e-4', SourceEntityID: ENT_CONCEPTS_ID, SourceRecordID: CONCEPT_ALLOWED_ID, TargetEntityID: ENT_CHUNKS_ID, TargetRecordID: CHUNK_PUBLIC_ID, EdgeType: 'SourcedFrom' },
        { ID: 'e-5', SourceEntityID: ENT_CONCEPTS_ID, SourceRecordID: CONCEPT_D31_POLICY_ID, TargetEntityID: ENT_CHUNKS_ID, TargetRecordID: CHUNK_SECRET_ID, EdgeType: 'SourcedFrom' },
    ];
    const graphs = [
        { ID: GRAPH_KNOWLEDGE_ID, Status: 'Active', GraphTypeID: GRAPH_TYPE_KNOWLEDGE_ID, PublishNonHumanApprovals: false },
        { ID: GRAPH_CANON_ID, Status: 'Active', GraphTypeID: GRAPH_TYPE_CANON_ID, PublishNonHumanApprovals: publishNonHumanApprovals },
    ];
    const graphTypes = [
        { ID: GRAPH_TYPE_KNOWLEDGE_ID, IsCanon: false },
        { ID: GRAPH_TYPE_CANON_ID, IsCanon: true },
    ];

    const matchesStructuredFilter = (
        row: Record<string, unknown>,
        filterSpec: CompositeFilterDescriptor | CompositeFilter | FilterDescriptor | undefined,
    ): boolean => {
        if (!filterSpec) {
            return true;
        }
        const node = filterSpec instanceof CompositeFilter ? filterSpec.ToDescriptor() : filterSpec;
        if (IsSimpleFilter(node)) {
            const actual = row[node.field];
            const actualStr = actual == null ? '' : String(actual).toLowerCase();
            const targetStr = node.value == null ? '' : String(node.value).toLowerCase();
            if (node.operator === 'eq') {
                return actualStr === targetStr;
            }
            if (node.operator === 'contains') {
                return actualStr.includes(targetStr);
            }
            return false;
        }
        if (IsCompositeFilter(node)) {
            return node.logic === 'or'
                ? node.filters.some((f) => matchesStructuredFilter(row, f))
                : node.filters.every((f) => matchesStructuredFilter(row, f));
        }
        return false;
    };

    const runView = async (params: RunViewParams): Promise<RunViewResult> => {
        const filter = (params.ExtraFilter ?? '').toLowerCase();
        let rows: unknown[] = [];
        switch (params.EntityName) {
            case 'MJ: Graph Concepts':
                rows = concepts.filter(
                    (c) => (!filter.includes(' in ') || filter.includes(c.ID.toLowerCase())) && matchesStructuredFilter(c, params.Filter),
                );
                break;
            case 'MJ: Graph Edges':
                rows = edges.filter((e) => !filter.includes(' in ') || filter.includes(e.SourceRecordID.toLowerCase()));
                break;
            case 'MJ: Content Item Chunks':
                // Only CHUNK_PUBLIC_ID is readable by the restricted caller; CHUNK_SECRET_ID is hidden by RLS
                rows = filter.includes(CHUNK_PUBLIC_ID.toLowerCase()) ? [{ ID: CHUNK_PUBLIC_ID, ContentItemID: ITEM_PUBLIC_ID }] : [];
                break;
            case 'MJ: Content Items':
                rows = filter.includes(ITEM_PUBLIC_ID.toLowerCase())
                    ? [{ ID: ITEM_PUBLIC_ID, ParentID: null, RootParentID: ITEM_PUBLIC_ID, EntityRecordDocumentID: null }]
                    : [];
                break;
            case 'MJ: Graphs':
                rows = graphs.filter((g) => !filter.includes(' in ') || filter.includes(g.ID.toLowerCase()));
                break;
            case 'MJ: Graph Types':
                rows = graphTypes;
                break;
            case 'MJ: Graph Permissions':
                rows = [];
                break;
            default:
                rows = [];
        }
        if (params.ResultType === 'count_only') {
            return {
                Success: true,
                Results: [],
                RowCount: 0,
                TotalRowCount: rows.length,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
        }
        return {
            Success: true,
            Results: rows,
            RowCount: rows.length,
            TotalRowCount: rows.length,
            ExecutionTime: 0,
            ErrorMessage: '',
            UserViewRunID: '',
        };
    };

    return {
        ProviderType: 'Database',
        Entities: entities,
        Authorizations: [],
        Roles: [],
        EntityByID: (id: string) => byId.get(id.toLowerCase()),
        EntityByName: (name: string) => byName.get(name.toLowerCase()),
        RunView: runView,
        RunViews: async (list: RunViewParams[]) => Promise.all(list.map((p) => runView(p))),
    } as unknown as IMetadataProvider;
}

describe('GraphConceptReadSecurityHook & D31 PublishNonHumanApprovals (D7 / 5c / Frozen Tests #1, #2, #10)', () => {
    const reader = makeUser('66666666-6666-4000-8000-000000000001');

    it('hides hidden-source concepts, redacts partial-source concepts without mutating frozen rows, keeps full-source concepts, and strips synthetic ID', async () => {
        const provider = makeFixtureProvider(false);
        const params: RunViewParams = {
            EntityName: 'MJ: Graph Concepts',
            Fields: ['Name', 'Synonyms', 'Description', 'Specification'],
            ResultType: 'simple',
        };
        await GraphConceptPreRunViewHook(params, reader, provider);
        expect(params.Fields).toContain('ID');

        const rawRows = [
            {
                ID: CONCEPT_HIDDEN_ID,
                Name: 'Top Secret Escalation',
                Synonyms: '["CodeRed"]',
                Description: 'Secret SOP details',
                Specification: 'Never leak this spec',
            },
            {
                ID: CONCEPT_REDACTED_ID,
                Name: 'Mixed Source Concept',
                Synonyms: '["HalfSecret"]',
                Description: 'Derived from secret + public',
                Specification: 'Mixed spec text',
            },
            {
                ID: CONCEPT_ALLOWED_ID,
                Name: 'Public Billing Term',
                Synonyms: '["Invoice"]',
                Description: 'Public doc concept',
                Specification: 'Public spec text',
            },
            {
                ID: CONCEPT_D31_POLICY_ID,
                Name: 'Policy Approved Secret Concept',
                Synonyms: '["AutoPolicy"]',
                Description: 'Approved by Policy while PublishNonHumanApprovals=false',
                Specification: 'Must stay hidden under D31',
            },
        ];
        const frozenInput: RunViewResult = {
            Success: true,
            Results: Object.freeze(rawRows.map((r) => Object.freeze({ ...r }))) as unknown[],
            RowCount: rawRows.length,
            TotalRowCount: rawRows.length,
            ExecutionTime: 1,
            ErrorMessage: '',
            UserViewRunID: '',
        };

        const out = await GraphConceptPostRunViewHook(params, frozenInput, reader, provider);
        const rows = out.Results as Array<Record<string, unknown>>;
        expect(rows).toHaveLength(2); // HIDDEN and D31_POLICY removed; REDACTED and ALLOWED kept
        expect(out.RowCount).toBe(2);
        expect(out.TotalRowCount).toBe(2);

        // Synthetic ID must be stripped back to caller's requested fields
        for (const r of rows) {
            expect(Object.keys(r).sort()).toEqual(['Description', 'Name', 'Specification', 'Synonyms']);
        }

        // Redacted row has neutral label and null sensitive fields
        expect(rows[0]).toEqual({
            Name: NeutralGraphNodeLabel('MJ: Graph Concepts', CONCEPT_REDACTED_ID),
            Synonyms: null,
            Description: null,
            Specification: null,
        });

        // Allowed row stays intact
        expect(rows[1]).toEqual({
            Name: 'Public Billing Term',
            Synonyms: '["Invoice"]',
            Description: 'Public doc concept',
            Specification: 'Public spec text',
        });

        // Serialized output contains ZERO secret text from hidden, redacted, or D31-unpublished concepts
        const serialized = JSON.stringify(rows);
        expect(serialized).not.toContain('Top Secret Escalation');
        expect(serialized).not.toContain('CodeRed');
        expect(serialized).not.toContain('Never leak this spec');
        expect(serialized).not.toContain('Mixed Source Concept');
        expect(serialized).not.toContain('HalfSecret');
        expect(serialized).not.toContain('Policy Approved Secret Concept');
    });

    it('publishes Policy-approved Canon concept once PublishNonHumanApprovals=true (D31)', async () => {
        const provider = makeFixtureProvider(true);
        const params: RunViewParams = { EntityName: 'MJ: Graph Concepts', ResultType: 'simple' };
        const input: RunViewResult = {
            Success: true,
            Results: [
                {
                    ID: CONCEPT_D31_POLICY_ID,
                    Name: 'Policy Approved Published Concept',
                    Synonyms: '["AutoPublished"]',
                    Description: 'Published when graph opts in',
                    Specification: 'Now visible',
                },
            ],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
            UserViewRunID: '',
        };
        const out = await GraphConceptPostRunViewHook(params, input, reader, provider);
        expect(out.Results).toHaveLength(1);
        expect((out.Results[0] as Record<string, unknown>)['Name']).toBe('Policy Approved Published Concept');
    });

    it('adjusts count_only TotalRowCount to exclude hidden concepts while counting redacted + allowed', async () => {
        const provider = makeFixtureProvider(false);
        const res = await GraphConceptPostRunViewHook(
            { EntityName: 'MJ: Graph Concepts', ResultType: 'count_only' },
            { Success: true, Results: [], RowCount: 0, TotalRowCount: 4, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            reader,
            provider,
        );
        expect(res.TotalRowCount).toBe(2);
    });

    it('enforces direct-load visibility in InnerLoad: returns false & resets on Hidden, redacts cleanly on Redacted', async () => {
        const provider = makeFixtureProvider(false);

        const makeMockConcept = (id: string) => {
            const fields = new Map<string, { Name: string; Value: unknown; ResetOldValue: ReturnType<typeof vi.fn> }>();
            for (const name of ['ID', 'GraphID', 'Status', 'Name', 'Synonyms', 'Description', 'Specification', 'EffectiveFrom', 'EffectiveTo', 'FutureSecretNotes']) {
                fields.set(name, { Name: name, Value: name === 'ID' ? id : `initial-${name}`, ResetOldValue: vi.fn() });
            }
            const newRecordSpy = vi.fn();
            const concept = Object.create(BaseEntity.prototype) as MJGraphConceptEntity;
            Object.defineProperty(concept, 'ID', { get: () => id, configurable: true });
            Object.defineProperty(concept, 'Fields', { get: () => Array.from(fields.values()), configurable: true });
            Object.defineProperty(concept, 'NewRecord', { value: newRecordSpy, configurable: true });
            Object.defineProperty(concept, 'GetFieldByName', {
                value: (n: string) => fields.get(n),
                configurable: true,
            });
            return { concept, fields, newRecordSpy };
        };

        // Hidden -> returns false and resets entity via NewRecord()
        const hidden = makeMockConcept(CONCEPT_HIDDEN_ID);
        expect(await EnforceGraphConceptDirectLoadVisibility(hidden.concept, reader, provider)).toBe(false);
        expect(hidden.newRecordSpy).toHaveBeenCalledTimes(1);

        // Redacted -> returns true, neutralizes Name, nulls all non-allow-listed fields (incl. future columns!), marks redacted
        const redacted = makeMockConcept(CONCEPT_REDACTED_ID);
        expect(await EnforceGraphConceptDirectLoadVisibility(redacted.concept, reader, provider)).toBe(true);
        expect(redacted.newRecordSpy).not.toHaveBeenCalled();
        expect(IsRedactedConceptEntity(redacted.concept)).toBe(true);
        expect(redacted.fields.get('Name')!.Value).toBe(NeutralGraphNodeLabel('MJ: Graph Concepts', CONCEPT_REDACTED_ID));
        expect(redacted.fields.get('Name')!.ResetOldValue).toHaveBeenCalledTimes(1);
        expect(redacted.fields.get('Synonyms')!.Value).toBeNull();
        expect(redacted.fields.get('Description')!.Value).toBeNull();
        expect(redacted.fields.get('Specification')!.Value).toBeNull();
        expect(redacted.fields.get('FutureSecretNotes')!.Value).toBeNull();
        expect(redacted.fields.get('Status')!.Value).toBe('initial-Status');

        // Allowed -> returns true untouched
        const allowed = makeMockConcept(CONCEPT_ALLOWED_ID);
        expect(await EnforceGraphConceptDirectLoadVisibility(allowed.concept, reader, provider)).toBe(true);
        expect(IsRedactedConceptEntity(allowed.concept)).toBe(false);
        expect(allowed.fields.get('Name')!.Value).toBe('initial-Name');
    });

    it('Finding 391 (376a): default-refuses Redacted rows on any non-allow-listed ExtraFilter, OrderBy, UserSearchString, ViewID, or ViewName', async () => {
        const provider = makeFixtureProvider(false);

        // Allowed forms ONLY: empty, anchored UUID-only ID/GraphID = or IN (...), and single allow-listed OrderBy column
        expect(DoesConceptQueryProbeRedactedColumns({ EntityName: 'MJ: Graph Concepts' })).toBe(false);
        expect(DoesConceptQueryProbeRedactedColumns({ EntityName: 'MJ: Graph Concepts', ExtraFilter: `ID = '${CONCEPT_REDACTED_ID}'` })).toBe(false);
        expect(DoesConceptQueryProbeRedactedColumns({ EntityName: 'MJ: Graph Concepts', ExtraFilter: `[ID] = '${CONCEPT_REDACTED_ID}'` })).toBe(false);
        expect(DoesConceptQueryProbeRedactedColumns({ EntityName: 'MJ: Graph Concepts', ExtraFilter: `GraphID = '${GRAPH_KNOWLEDGE_ID}'` })).toBe(false);
        expect(DoesConceptQueryProbeRedactedColumns({ EntityName: 'MJ: Graph Concepts', ExtraFilter: `[GraphID] = '${GRAPH_KNOWLEDGE_ID}'`, OrderBy: 'Confidence DESC' })).toBe(false);
        expect(DoesConceptQueryProbeRedactedColumns({ EntityName: 'MJ: Graph Concepts', ExtraFilter: `[ID] IN ('${CONCEPT_REDACTED_ID}', '${CONCEPT_ALLOWED_ID}')`, OrderBy: '[Status] ASC' })).toBe(false);
        expect(DoesConceptQueryProbeRedactedColumns({ EntityName: 'MJ: Graph Concepts', ExtraFilter: `GraphID IN ('${GRAPH_KNOWLEDGE_ID}')` })).toBe(false);

        // Default-refuse cases (Finding 391): attack string, ViewID, ViewName, LEN(Description), ORDER BY Description, compound filters
        const attackFilter = `EXISTS (SELECT 1 AS [ID']) AND ASCII(SUBSTRING(Description,1,1))=83 AND EXISTS (SELECT 1 AS ['])`;
        expect(DoesConceptQueryProbeRedactedColumns({ EntityName: 'MJ: Graph Concepts', ExtraFilter: attackFilter })).toBe(true);
        expect(DoesConceptQueryProbeRedactedColumns({ EntityName: 'MJ: Graph Concepts', ViewID: '11111111-1111-4000-8000-000000000099' })).toBe(true);
        expect(DoesConceptQueryProbeRedactedColumns({ EntityName: 'MJ: Graph Concepts', ViewName: 'All Concepts' })).toBe(true);
        expect(DoesConceptQueryProbeRedactedColumns({ EntityName: 'MJ: Graph Concepts', ExtraFilter: 'LEN(Description) > 5' })).toBe(true);
        expect(DoesConceptQueryProbeRedactedColumns({ EntityName: 'MJ: Graph Concepts', OrderBy: 'Description' })).toBe(true);
        expect(DoesConceptQueryProbeRedactedColumns({ EntityName: 'MJ: Graph Concepts', UserSearchString: 'Mixed' })).toBe(true);
        expect(DoesConceptQueryProbeRedactedColumns({ EntityName: 'MJ: Graph Concepts', ExtraFilter: `GraphID = '${GRAPH_KNOWLEDGE_ID}' AND Status = 'Proposed'` })).toBe(true);

        const rawRows = [
            { ID: CONCEPT_REDACTED_ID, Name: 'Mixed Source Concept', Description: 'Derived from secret + public' },
            { ID: CONCEPT_ALLOWED_ID, Name: 'Public Billing Term', Description: 'Public doc concept' },
        ];
        // Attack string MUST drop Redacted rows from both results AND count
        const attackOut = await GraphConceptPostRunViewHook(
            { EntityName: 'MJ: Graph Concepts', ExtraFilter: attackFilter, ResultType: 'simple' },
            { Success: true, Results: rawRows, RowCount: 2, TotalRowCount: 2, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            reader,
            provider,
        );
        expect((attackOut.Results as Array<{ ID: string }>).map((r) => r.ID)).toEqual([CONCEPT_ALLOWED_ID]);
        expect(attackOut.RowCount).toBe(1);
        expect(attackOut.TotalRowCount).toBe(1);

        // ViewID MUST drop Redacted rows from results and count_only
        const viewIdOut = await GraphConceptPostRunViewHook(
            { EntityName: 'MJ: Graph Concepts', ViewID: '11111111-1111-4000-8000-000000000099', ResultType: 'simple' },
            { Success: true, Results: rawRows, RowCount: 2, TotalRowCount: 2, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            reader,
            provider,
        );
        expect((viewIdOut.Results as Array<{ ID: string }>).map((r) => r.ID)).toEqual([CONCEPT_ALLOWED_ID]);

        const countOut = await GraphConceptPostRunViewHook(
            { EntityName: 'MJ: Graph Concepts', ExtraFilter: attackFilter, ResultType: 'count_only' },
            { Success: true, Results: [], RowCount: 0, TotalRowCount: 4, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            reader,
            provider,
        );
        expect(countOut.TotalRowCount).toBe(1); // Only CONCEPT_ALLOWED_ID survives
    });

    it('Finding 376b: computes exact visible TotalRowCount for paged queries and empty pages past StartRow', async () => {
        const provider = makeFixtureProvider(false);

        // Paged query with MaxRows: 1 (DB returned 1 visible row out of 4 total rows -> exact visible count is 2: REDACTED + ALLOWED)
        const pagedOut = await GraphConceptPostRunViewHook(
            { EntityName: 'MJ: Graph Concepts', MaxRows: 1, StartRow: 0, ResultType: 'simple' },
            {
                Success: true,
                Results: [{ ID: CONCEPT_ALLOWED_ID, Name: 'Public Billing Term' }],
                RowCount: 1,
                TotalRowCount: 4,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            },
            reader,
            provider,
        );
        expect(pagedOut.TotalRowCount).toBe(2);

        // Empty page (StartRow past end) with DB TotalRowCount: 4 -> exact visible count is STILL 2, not 4!
        const emptyPageOut = await GraphConceptPostRunViewHook(
            { EntityName: 'MJ: Graph Concepts', MaxRows: 10, StartRow: 100, ResultType: 'simple' },
            {
                Success: true,
                Results: [],
                RowCount: 0,
                TotalRowCount: 4,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            },
            reader,
            provider,
        );
        expect(emptyPageOut.TotalRowCount).toBe(2);
    });

    it('Finding 377: allow-list blanks future text columns on Redacted rows and blanks virtual Parent when parent is Hidden or Redacted', async () => {
        const provider = makeFixtureProvider(false);
        const params: RunViewParams = {
            EntityName: 'MJ: Graph Concepts',
            Fields: ['Name', 'Parent', 'Status', 'FutureSecretNotes'],
            ResultType: 'simple',
        };
        await GraphConceptPreRunViewHook(params, reader, provider);
        expect(params.Fields).toContain('ID');
        expect(params.Fields).toContain('ParentID');

        const rawRows = [
            // Allowed child pointing at Hidden parent -> Parent MUST be blanked to null
            { ID: CONCEPT_ALLOWED_ID, ParentID: CONCEPT_HIDDEN_ID, Parent: 'Top Secret Parent Name', Name: 'Public Child 1', Status: 'Proposed', FutureSecretNotes: 'kept on allowed' },
            // Allowed child pointing at Redacted parent -> Parent MUST be blanked to null
            { ID: CONCEPT_ALLOWED_ID, ParentID: CONCEPT_REDACTED_ID, Parent: 'Mixed Secret Parent Name', Name: 'Public Child 2', Status: 'Proposed', FutureSecretNotes: 'kept on allowed' },
            // Allowed child pointing at Allowed parent -> Parent preserved
            { ID: CONCEPT_ALLOWED_ID, ParentID: CONCEPT_ALLOWED_ID, Parent: 'Public Parent Name', Name: 'Public Child 3', Status: 'Proposed', FutureSecretNotes: 'kept on allowed' },
            // Redacted row with unknown future column -> unknown column blanked, Status kept
            { ID: CONCEPT_REDACTED_ID, ParentID: CONCEPT_ALLOWED_ID, Parent: 'Public Parent Name', Name: 'Mixed Concept', Status: 'Proposed', FutureSecretNotes: 'FUTURE_SECRET_LEAK' },
        ];
        const out = await GraphConceptPostRunViewHook(
            params,
            {
                Success: true,
                Results: Object.freeze(rawRows.map((r) => Object.freeze({ ...r }))) as unknown[],
                RowCount: rawRows.length,
                TotalRowCount: rawRows.length,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            },
            reader,
            provider,
        );
        const rows = out.Results as Array<Record<string, unknown>>;
        expect(rows).toHaveLength(4);
        expect(rows[0]['Parent']).toBeNull();
        expect(rows[1]['Parent']).toBeNull();
        expect(rows[2]['Parent']).toBe('Public Parent Name');
        expect(rows[3]['FutureSecretNotes']).toBeNull();
        expect(rows[3]['Parent']).toBeNull();
        expect(rows[3]['Status']).toBe('Proposed');

        // Review 3 non-blocking: when ParentID IS requested, Hidden parent blanks BOTH Parent and ParentID,
        // while Redacted parent blanks Parent only and keeps ParentID.
        const outWithParentId = await GraphConceptPostRunViewHook(
            { EntityName: 'MJ: Graph Concepts', ResultType: 'simple' },
            {
                Success: true,
                Results: Object.freeze(rawRows.map((r) => Object.freeze({ ...r }))) as unknown[],
                RowCount: rawRows.length,
                TotalRowCount: rawRows.length,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            },
            reader,
            provider,
        );
        const rowsWithPid = outWithParentId.Results as Array<Record<string, unknown>>;
        expect(rowsWithPid[0]['Parent']).toBeNull();
        expect(rowsWithPid[0]['ParentID']).toBeNull();
        expect(rowsWithPid[1]['Parent']).toBeNull();
        expect(rowsWithPid[1]['ParentID']).toBe(CONCEPT_REDACTED_ID);
        expect(rowsWithPid[2]['Parent']).toBe('Public Parent Name');
        expect(rowsWithPid[2]['ParentID']).toBe(CONCEPT_ALLOWED_ID);
        const serialized = JSON.stringify(rows);
        expect(serialized).not.toContain('Top Secret Parent Name');
        expect(serialized).not.toContain('Mixed Secret Parent Name');
        expect(serialized).not.toContain('FUTURE_SECRET_LEAK');
    });

    it('Finding 379: redacted MJGraphConceptEntityServer refuses ValidateAsync, Save (incl. SkipAsyncValidation), and Delete; NewRecord clears flag', async () => {
        const provider = makeFixtureProvider(false);
        const conceptEntity = new EntityInfo({
            ID: ENT_CONCEPTS_ID,
            Name: 'MJ: Graph Concepts',
            Fields: [
                new EntityFieldInfo({ ID: 'fc-1', EntityID: ENT_CONCEPTS_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowUpdateAPI: true, Sequence: 1 }),
                new EntityFieldInfo({ ID: 'fc-2', EntityID: ENT_CONCEPTS_ID, Name: 'GraphID', Type: 'uniqueidentifier', AllowUpdateAPI: true, Sequence: 2 }),
                new EntityFieldInfo({ ID: 'fc-3', EntityID: ENT_CONCEPTS_ID, Name: 'Name', Type: 'nvarchar', AllowUpdateAPI: true, Sequence: 3 }),
                new EntityFieldInfo({ ID: 'fc-4', EntityID: ENT_CONCEPTS_ID, Name: 'Description', Type: 'nvarchar', AllowUpdateAPI: true, Sequence: 4 }),
                new EntityFieldInfo({ ID: 'fc-5', EntityID: ENT_CONCEPTS_ID, Name: 'Status', Type: 'nvarchar', AllowUpdateAPI: true, Sequence: 5 }),
            ],
        });
        const concept = new MJGraphConceptEntityServer(conceptEntity);
        concept.ContextCurrentUser = reader;
        Object.defineProperty(concept, 'ProviderToUse', { get: () => provider, configurable: true });
        await concept.LoadFromData({
            ID: CONCEPT_REDACTED_ID,
            GraphID: GRAPH_KNOWLEDGE_ID,
            Name: 'Mixed Source Concept',
            Description: 'Secret text',
            Status: 'Proposed',
        });

        expect(await EnforceGraphConceptDirectLoadVisibility(concept, reader, provider)).toBe(true);
        expect(IsRedactedConceptEntity(concept)).toBe(true);

        const val = await concept.ValidateAsync();
        expect(val.Success).toBe(false);
        expect(val.Errors[0]?.Message).toBe(REDACTED_CONCEPT_WRITE_DENIED_MESSAGE);

        expect(await concept.Save()).toBe(false);
        expect(concept.LatestResult?.Message).toContain(REDACTED_CONCEPT_WRITE_DENIED_MESSAGE);

        expect(await concept.Save({ SkipAsyncValidation: true })).toBe(false);
        expect(concept.LatestResult?.Message).toContain(REDACTED_CONCEPT_WRITE_DENIED_MESSAGE);

        expect(await concept.Delete()).toBe(false);
        expect(concept.LatestResult?.Message).toContain(REDACTED_CONCEPT_WRITE_DENIED_MESSAGE);

        concept.NewRecord();
        expect(IsRedactedConceptEntity(concept)).toBe(false);
    });

    it('Finding 1337: ResolveVisibility Step 1 with Read RLS filter does not cause GraphConceptReadSecurityHook to drop Redacted concepts, while forged external compound filters still drop Redacted rows', async () => {
        const baseProvider = makeFixtureProvider(false);
        const rlsConceptsEntity = new ReadableEntityInfo({
            ID: ENT_CONCEPTS_ID,
            Name: 'MJ: Graph Concepts',
            BaseTable: 'GraphConcept',
            BaseView: 'vwGraphConcepts',
            EntityFields: ['ID', 'GraphID', 'Name', 'Synonyms', 'Description', 'Specification', 'Status', 'Origin', 'ApprovalMode'].map((fname, i) => ({
                ID: `${ENT_CONCEPTS_ID.slice(0, 8)}-0000-4000-8000-00000000001${i + 1}`,
                EntityID: ENT_CONCEPTS_ID,
                Name: fname,
                IsPrimaryKey: fname === 'ID',
                Sequence: i + 1,
            })),
        });
        Object.defineProperty(rlsConceptsEntity, 'GetEffectiveRowFilterWhereClause', {
            value: () => `[GraphID] IN ('${GRAPH_KNOWLEDGE_ID}', '${GRAPH_CANON_ID}')`,
            configurable: true,
        });
        const rlsEntities = baseProvider.Entities.map((e) => (e.Name === 'MJ: Graph Concepts' ? rlsConceptsEntity : e));
        const rlsRunView = async (params: RunViewParams, user?: UserInfo): Promise<RunViewResult> => {
            await GraphConceptPreRunViewHook(params, user, rlsProvider);
            const rawRes = await baseProvider.RunView!(params, user);
            return GraphConceptPostRunViewHook(params, rawRes, user, rlsProvider);
        };
        const rlsProvider = {
            ...baseProvider,
            Entities: rlsEntities,
            EntityByID: (id: string) => rlsEntities.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
            EntityByName: (name: string) => rlsEntities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            RunView: rlsRunView,
            RunViews: async (list: RunViewParams[], user?: UserInfo) => Promise.all(list.map((p) => rlsRunView(p, user))),
        } as unknown as IMetadataProvider;

        const ref = { EntityName: 'MJ: Graph Concepts', EntityID: ENT_CONCEPTS_ID, RecordID: CONCEPT_REDACTED_ID };
        const decisions = await ResolveVisibility([ref], reader, { Provider: rlsProvider, Caller: 'Finding1337RlsTest' });
        expect(decisions.get(FormatVisibilityNodeKey(ref, rlsProvider))?.Outcome).toBe('Redacted');

        // An external RunView query carrying the same (ID IN (...)) AND (GraphID IN (...)) shape WITHOUT the internal Symbol still drops Redacted rows.
        const forgedParams: RunViewParams = {
            EntityName: 'MJ: Graph Concepts',
            ExtraFilter: `(ID IN ('${CONCEPT_REDACTED_ID}','${CONCEPT_ALLOWED_ID}')) AND ([GraphID] IN ('${GRAPH_KNOWLEDGE_ID}'))`,
            ResultType: 'simple',
        };
        const forgedOut = await rlsRunView(forgedParams, reader);
        expect((forgedOut.Results as Array<{ ID: string }>).map((r) => r.ID)).toEqual([CONCEPT_ALLOWED_ID]);

        // Finding 1337 / Audit Must-Fix #1: structured Filter (CompositeFilter), Aggregates, OverrideExcludeFilter, Properties, ServerProperties, and PlatformSQL ExtraFilter all drop Redacted concepts across rows and count_only.
        expect(
            DoesConceptQueryProbeRedactedColumns({
                EntityName: 'MJ: Graph Concepts',
                Filter: { logic: 'and', filters: [{ field: 'Description', operator: 'contains', value: 'secret' }] },
            }),
        ).toBe(true);
        expect(
            DoesConceptQueryProbeRedactedColumns({
                EntityName: 'MJ: Graph Concepts',
                Filter: { logic: 'and', filters: [{ field: 'ID', operator: 'eq', value: CONCEPT_REDACTED_ID }] },
            }),
        ).toBe(false);
        expect(
            DoesConceptQueryProbeRedactedColumns({
                EntityName: 'MJ: Graph Concepts',
                Aggregates: [{ expression: 'COUNT(*)', alias: 'c' }],
            }),
        ).toBe(true);
        expect(
            DoesConceptQueryProbeRedactedColumns({
                EntityName: 'MJ: Graph Concepts',
                OverrideExcludeFilter: { default: "Description LIKE '%secret%'", postgresql: `"Description" LIKE '%secret%'` },
            }),
        ).toBe(true);
        expect(
            DoesConceptQueryProbeRedactedColumns({
                EntityName: 'MJ: Graph Concepts',
                Properties: { Extra: 'Description' },
            }),
        ).toBe(true);
        expect(
            DoesConceptQueryProbeRedactedColumns({
                EntityName: 'MJ: Graph Concepts',
                ServerProperties: { Extra: 'Description' },
            }),
        ).toBe(true);
        expect(
            DoesConceptQueryProbeRedactedColumns({
                EntityName: 'MJ: Graph Concepts',
                ExtraFilter: { default: `ID = '${CONCEPT_REDACTED_ID}'`, postgresql: `"Description" LIKE '%secret%'` },
            }),
        ).toBe(true);

        // Blocker 3 regression: Filter matching ONLY Hidden/Redacted concepts returns [] and TotalRowCount: 0 (no Filter count oracle!), matching NOT_PRESENT -> 0.
        expect(
            DoesConceptQueryProbeRedactedColumns({
                EntityName: 'MJ: Graph Concepts',
                ExtraFilter: "/* /* */ [Description] LIKE '%secret%' AND '*/' <> ''",
            }),
        ).toBe(true);

        const compositeFilterOut = await rlsRunView(
            {
                EntityName: 'MJ: Graph Concepts',
                Filter: { logic: 'and', filters: [{ field: 'Description', operator: 'contains', value: 'secret' }] },
                ResultType: 'simple',
            },
            reader,
        );
        expect((compositeFilterOut.Results as Array<{ ID: string }>).map((r) => r.ID)).toEqual([]);

        const compositeCountOut = await rlsRunView(
            {
                EntityName: 'MJ: Graph Concepts',
                Filter: { logic: 'and', filters: [{ field: 'Description', operator: 'contains', value: 'secret' }] },
                ExtraFilter: '',
                ResultType: 'count_only',
            },
            reader,
        );
        expect(compositeCountOut.TotalRowCount).toBe(0);

        const missingFilterCountOut = await rlsRunView(
            {
                EntityName: 'MJ: Graph Concepts',
                Filter: { logic: 'and', filters: [{ field: 'Description', operator: 'contains', value: 'NOT_PRESENT' }] },
                ExtraFilter: '',
                ResultType: 'count_only',
            },
            reader,
        );
        expect(missingFilterCountOut.TotalRowCount).toBe(0);

        const publicFilterCountOut = await rlsRunView(
            {
                EntityName: 'MJ: Graph Concepts',
                Filter: { logic: 'and', filters: [{ field: 'Description', operator: 'contains', value: 'Public doc' }] },
                ExtraFilter: '',
                ResultType: 'count_only',
            },
            reader,
        );
        expect(publicFilterCountOut.TotalRowCount).toBe(1);
    });

    it('keeps FormatVisibilityNodeKey aligned between hook and core', () => {
        const provider = makeFixtureProvider(false);
        expect(
            FormatVisibilityNodeKey(
                { EntityName: 'MJ: Graph Concepts', EntityID: ENT_CONCEPTS_ID, RecordID: CONCEPT_ALLOWED_ID },
                provider,
            ),
        ).toContain(CONCEPT_ALLOWED_ID.toLowerCase());
        expect(typeof RunView).toBe('function');

        // Should-fix #3: Symbol.for(...) cannot forge ResolveVisibility's module-private internal marker
        const forgedParams = {
            EntityName: 'MJ: Graph Concepts',
            [Symbol.for('__MJ_RESOLVE_VISIBILITY_BASE_ROW_CHECK__')]: true,
        } as unknown as RunViewParams;
        expect(IsResolveVisibilityBaseRowCheckParams(forgedParams)).toBe(false);
    });
});
