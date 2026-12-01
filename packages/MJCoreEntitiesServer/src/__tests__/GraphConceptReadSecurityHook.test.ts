/**
 * Wave 3 Slice 3.3 unit tests:
 * Server-side read rule on `MJ: Graph Concepts` (`GraphConceptReadSecurityHook` + `InnerLoad` — D7 / 5c / MJ #6724)
 * and D31 `PublishNonHumanApprovals` + D43 enforcement.
 */
import { describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    EntityFieldInfo,
    EntityInfo,
    FormatVisibilityNodeKey,
    RunView,
    UserInfo,
    UserRoleInfo,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import { NeutralGraphNodeLabel, type MJGraphConceptEntity } from '@memberjunction/core-entities';
import {
    EnforceGraphConceptDirectLoadVisibility,
    GraphConceptPostRunViewHook,
    GraphConceptPreRunViewHook,
} from '../custom/GraphConceptReadSecurityHook';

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
        { ID: CONCEPT_HIDDEN_ID, GraphID: GRAPH_KNOWLEDGE_ID, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null },
        { ID: CONCEPT_REDACTED_ID, GraphID: GRAPH_KNOWLEDGE_ID, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null },
        { ID: CONCEPT_ALLOWED_ID, GraphID: GRAPH_KNOWLEDGE_ID, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null },
        { ID: CONCEPT_D31_POLICY_ID, GraphID: GRAPH_CANON_ID, Status: 'Approved', Origin: 'Inferred', ApprovalMode: 'Policy' },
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

    const runView = async (params: RunViewParams): Promise<RunViewResult> => {
        const filter = (params.ExtraFilter ?? '').toLowerCase();
        let rows: unknown[] = [];
        switch (params.EntityName) {
            case 'MJ: Graph Concepts':
                rows = concepts.filter((c) => !filter.includes(' in ') || filter.includes(c.ID.toLowerCase()));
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
            const fields = new Map<string, { Value: unknown; ResetOldValue: ReturnType<typeof vi.fn> }>();
            for (const name of ['Name', 'Synonyms', 'Description', 'Specification', 'EffectiveFrom', 'EffectiveTo']) {
                fields.set(name, { Value: `initial-${name}`, ResetOldValue: vi.fn() });
            }
            const newRecordSpy = vi.fn();
            const concept = Object.create(BaseEntity.prototype) as MJGraphConceptEntity;
            Object.defineProperty(concept, 'ID', { get: () => id, configurable: true });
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

        // Redacted -> returns true, neutralizes Name, nulls sensitive fields, and resets OldValue
        const redacted = makeMockConcept(CONCEPT_REDACTED_ID);
        expect(await EnforceGraphConceptDirectLoadVisibility(redacted.concept, reader, provider)).toBe(true);
        expect(redacted.newRecordSpy).not.toHaveBeenCalled();
        expect(redacted.fields.get('Name')!.Value).toBe(NeutralGraphNodeLabel('MJ: Graph Concepts', CONCEPT_REDACTED_ID));
        expect(redacted.fields.get('Name')!.ResetOldValue).toHaveBeenCalledTimes(1);
        expect(redacted.fields.get('Synonyms')!.Value).toBeNull();
        expect(redacted.fields.get('Description')!.Value).toBeNull();
        expect(redacted.fields.get('Specification')!.Value).toBeNull();

        // Allowed -> returns true untouched
        const allowed = makeMockConcept(CONCEPT_ALLOWED_ID);
        expect(await EnforceGraphConceptDirectLoadVisibility(allowed.concept, reader, provider)).toBe(true);
        expect(allowed.fields.get('Name')!.Value).toBe('initial-Name');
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
    });
});
