/**
 * Tests for CanonGraphEngine.RenderCanonDocument:
 * - Full Canon document collapse (Precedence, Concepts, Alternate Base Views, Governed Queries)
 * - Artifact → concept edge direction (Defines, Measures, Describes, Implements per MJ #6842)
 * - Seeded precedence/equivalence edge types (Preferred Over, Supersedes, Same As)
 * - Question-sliced and pre-expanded Subgraph collapse
 * - ConceptTypes, EntityNames, IncludeSpecifications, IncludeProposed, and MaxChars options
 * - Row-level security, field-level security, and AudienceReaders enforcement
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { CanonGraphEngine } from '../../engines/CanonGraphEngine';
import { GraphEngine, NeutralGraphNodeLabel } from '../../graph/GraphEngine';
import {
    BaseGraphEdgeAccessPolicy,
    BaseGraphNodeAccessPolicy,
    FormatGovernedNodeLabel,
    GraphAccessPolicyRegistry,
    LoadGraphEdgeProviders,
    type GraphAccessPolicyContext,
    type GraphEdgeView,
    type GraphNodeAccessDecision,
    type GraphNodeView,
    type GraphPolicyNode,
} from '../../graph';
import { QueryEngine } from '../../engines/QueryEngine';
import { ComputeComponentFingerprintAsync } from '../../custom/approvals';
import {
    CanonMetadataRows,
    FakeGraphProvider,
    IDS,
    MakeFakeApprovedQuery,
    MakeFakeQueryDependencies,
    MakeFakeQueryEntities,
    MakeUser,
    NODE,
    StandardEntitySpecs,
    StoredEdge,
    type FakeEntitySpec,
    type FakeRow,
} from './graphTestFixtures';

/** `MJ: Record Changes` metadata, so stale members can carry their approved snapshot. */
const RECORD_CHANGES_SPEC: FakeEntitySpec = {
    ID: '22222222-2222-4222-8222-222222222290',
    Name: 'MJ: Record Changes',
    Fields: [
        { ID: 'rc-f-id', Name: 'ID' },
        { ID: 'rc-f-eid', Name: 'EntityID' },
        { ID: 'rc-f-rid', Name: 'RecordID' },
        { ID: 'rc-f-json', Name: 'FullRecordJSON' },
        { ID: 'rc-f-status', Name: 'Status' },
        { ID: 'rc-f-at', Name: 'ChangedAt' },
    ],
    Rule: { ReadRoles: 'all' },
};

const EDGE_TYPE_PREFERRED_OVER = '88888888-8888-4888-8888-888888888810';
const EDGE_TYPE_DEFINES = '88888888-8888-4888-8888-888888888811';
const EDGE_TYPE_SAME_AS = '88888888-8888-4888-8888-888888888812';
const CONCEPT_PROPOSED_ID = '77777777-7777-4777-8777-777777777799';

const analyst = MakeUser('u-analyst', ['Analyst']);
const provider = new FakeGraphProvider();

async function setup(
    extra: Record<string, FakeRow[]> = {},
    entityRules?: Parameters<typeof StandardEntitySpecs>[0],
    user: UserInfo = analyst,
    extraEntitySpecs: FakeEntitySpec[] = [],
): Promise<void> {
    const base = CanonMetadataRows();
    const extraEdgeTypes: FakeRow[] = [
        { ID: EDGE_TYPE_PREFERRED_OVER, Name: 'Preferred Over', IsDirected: true, DefaultWeight: 1.0, Status: 'Active' },
        { ID: EDGE_TYPE_DEFINES, Name: 'Defines', IsDirected: true, DefaultWeight: 1.0, Status: 'Active' },
        { ID: EDGE_TYPE_SAME_AS, Name: 'Same As', IsDirected: false, DefaultWeight: 1.0, Status: 'Active' },
    ];
    const rows: Record<string, FakeRow[]> = {
        ...base,
        ...extra,
        'MJ: Graph Edge Types': [...base['MJ: Graph Edge Types'], ...extraEdgeTypes, ...(extra['MJ: Graph Edge Types'] ?? [])],
        'MJ: Graph Concepts': [...base['MJ: Graph Concepts'], ...(extra['MJ: Graph Concepts'] ?? [])],
        'MJ: Graph Edges': [...base['MJ: Graph Edges'], ...(extra['MJ: Graph Edges'] ?? [])],
    };
    provider.Reset(rows, [...(entityRules ? StandardEntitySpecs(entityRules) : StandardEntitySpecs()), ...extraEntitySpecs]);
    await GraphEngine.Instance.Config(true, user, provider);
}

async function stubQueries(): Promise<void> {
    const all = await Promise.all([
        MakeFakeApprovedQuery({
            ID: IDS.QueryArAging,
            Name: 'AR Aging',
            CategoryPath: 'Finance/AR',
            Description: 'Governed query AR Aging',
            Status: 'Approved',
            CanRunFor: () => true,
        }),
        MakeFakeApprovedQuery({
            ID: IDS.QueryBaseInvoices,
            Name: 'Base Invoices',
            CategoryPath: 'Finance',
            Description: 'Governed query Base Invoices',
            Status: 'Approved',
            CanRunFor: () => true,
        }),
        MakeFakeApprovedQuery({
            ID: IDS.QueryRestricted,
            Name: 'Executive Revenue',
            CategoryPath: 'Executive',
            Description: 'Governed query Executive Revenue',
            Status: 'Approved',
            CanRunFor: (u) => u.ID !== 'u-intern',
        }),
    ]);
    vi.spyOn(QueryEngine.Instance, 'Queries', 'get').mockReturnValue(all);
    vi.spyOn(QueryEngine.Instance, 'FindQueryByID').mockImplementation((id: string) => all.find((x) => x.ID === id));
    const fakeQueryEntities = await MakeFakeQueryEntities([
        { QueryID: IDS.QueryArAging, EntityID: IDS.Invoices, Entity: 'Invoices', AlternateBaseView: 'Open Invoices' },
        { QueryID: IDS.QueryBaseInvoices, EntityID: IDS.Invoices, Entity: 'Invoices', AlternateBaseView: null },
        { QueryID: IDS.QueryRestricted, EntityID: IDS.Accounts, Entity: 'Accounts', AlternateBaseView: null },
    ]);
    const fakeQueryDeps = await MakeFakeQueryDependencies([
        { QueryID: IDS.QueryArAging, DependsOnQueryID: IDS.QueryBaseInvoices, DependsOnQuery: 'Base Invoices', ReferencePath: 'Finance/Base Invoices' },
    ]);
    vi.spyOn(QueryEngine.Instance, 'QueryEntities', 'get').mockReturnValue(fakeQueryEntities);
    vi.spyOn(QueryEngine.Instance, 'QueryDependencies', 'get').mockReturnValue(fakeQueryDeps);
}

describe('CanonGraphEngine.RenderCanonDocument', () => {
    beforeEach(async () => {
        LoadGraphEdgeProviders();
        await stubQueries();
    });

    it('renders full Canon Markdown with precedence rules, artifact → concept grounding, ABVs, and governed queries', async () => {
        await setup({
            'MJ: Graph Edges': [
                // Artifact → Concept edges (per MJ #6842 direction)
                StoredEdge(IDS.GraphCanon, EDGE_TYPE_DEFINES, 'Defines', NODE.Abv(IDS.InvoicesOpenAbv), NODE.Concept(IDS.ConceptOpenAr), 1.0),
                StoredEdge(IDS.GraphCanon, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(IDS.QueryArAging), NODE.Concept(IDS.ConceptOpenAr), 1.0),
                StoredEdge(IDS.GraphCanon, IDS.EdgeTypeDescribes, 'Describes', NODE.Entity(IDS.Invoices), NODE.Concept(IDS.ConceptOpenAr), 1.0),
                // Precedence edge: Preferred Over
                {
                    ...StoredEdge(IDS.GraphCanon, EDGE_TYPE_PREFERRED_OVER, 'Preferred Over', NODE.Abv(IDS.InvoicesOpenAbv), NODE.Entity(IDS.Invoices), 1.0),
                    Description: 'Use Open Invoices view for unpaid AR reporting',
                },
                // Same As edge between concepts
                StoredEdge(IDS.GraphCanon, EDGE_TYPE_SAME_AS, 'Same As', NODE.Concept(IDS.ConceptOpenAr), NODE.Concept(IDS.ConceptRevenue), 1.0),
            ],
        });

        const doc = await CanonGraphEngine.Instance.RenderCanonDocument(analyst, {
            Provider: provider,
        });

        expect(doc).toContain('# Organizational Canon & Domain Knowledge (MJ Canon)');
        expect(doc).toContain('## 1. Precedence & Deprecation Rules');
        expect(doc).toContain('**Invoices.vwInvoicesOpen** is PREFERRED OVER **Invoices** — Use Open Invoices view for unpaid AR reporting');
        expect(doc).toContain('**Open AR** is SAME AS **Net Revenue**');

        expect(doc).toContain('## 2. Domain Concepts & Definitions');
        expect(doc).toContain('### Open AR (Metric) — Authority: BoardPolicy');
        expect(doc).toContain('- **Synonyms:** Unpaid Invoices, Receivables');
        expect(doc).toContain('- **Grounded By:** Invoices.vwInvoicesOpen (Defines); Invoices (Describes); AR Aging (Measures)');

        expect(doc).toContain('## 3. Canonical Alternate Base Views');
        expect(doc).toContain('**Invoices → vwInvoicesOpen**');
        expect(doc).toContain('**Canon Role:** Defines: Open AR');

        expect(doc).toContain('## 4. Governed Ground-Truth Queries');
        expect(doc).toContain('`Finance/AR/AR Aging`');
        expect(doc).toContain('**Canon Role:** Measures: Open AR');
        expect(doc).toContain('**Reads:** `Invoices.Open Invoices`');
        expect(doc).toContain('**Composes:** `Base Invoices`');
    });

    it('slices the document by Question and by pre-expanded Subgraph', async () => {
        await setup({
            'MJ: Graph Edges': [
                StoredEdge(IDS.GraphCanon, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(IDS.QueryArAging), NODE.Concept(IDS.ConceptOpenAr), 1.0),
            ],
        });

        const questionDoc = await CanonGraphEngine.Instance.RenderCanonDocument(analyst, {
            Question: 'What is our Open AR?',
            Provider: provider,
        });
        expect(questionDoc).toContain('### Open AR (Metric)');
        expect(questionDoc).not.toContain('### Recognized Revenue');
        expect(questionDoc).toContain('`Finance/AR/AR Aging`');

        const subgraph = await GraphEngine.Instance.Subgraph(
            'MJ Canon',
            [NODE.Concept(IDS.ConceptOpenAr)],
            { Depth: 1, MaxNodes: 20 },
            analyst,
            provider,
        );
        const subgraphDoc = await CanonGraphEngine.Instance.RenderCanonDocument(analyst, {
            Subgraph: subgraph,
            Provider: provider,
        });
        expect(subgraphDoc).toContain('### Open AR (Metric)');
        expect(subgraphDoc).not.toContain('### Recognized Revenue');
    });

    it('supports ConceptTypes, IncludeSpecifications, IncludeProposed, and MaxChars options', async () => {
        const baseConcept = CanonMetadataRows()['MJ: Graph Concepts'][0];
        await setup({
            'MJ: Graph Concepts': [
                {
                    ...baseConcept,
                    ID: CONCEPT_PROPOSED_ID,
                    Name: 'Proposed Churn',
                    ConceptType: 'Policy',
                    Status: 'Proposed',
                    Specification: 'Draft policy spec',
                },
            ],
        });

        // Default excludes Proposed concepts
        const defaultDoc = await CanonGraphEngine.Instance.RenderCanonDocument(analyst, {
            Provider: provider,
        });
        expect(defaultDoc).not.toContain('Proposed Churn');

        // IncludeProposed includes them with [Proposed] badge; ConceptTypes filters to Policy
        const proposedPolicyDoc = await CanonGraphEngine.Instance.RenderCanonDocument(analyst, {
            IncludeProposed: true,
            ConceptTypes: ['Policy'],
            IncludeSpecifications: false,
            Provider: provider,
        });
        expect(proposedPolicyDoc).toContain('### Proposed Churn (Policy)');
        expect(proposedPolicyDoc).toContain('[Proposed]');
        expect(proposedPolicyDoc).not.toContain('Draft policy spec');
        expect(proposedPolicyDoc).not.toContain('### Open AR');

        // MaxChars truncates deterministically
        const truncated = await CanonGraphEngine.Instance.RenderCanonDocument(analyst, {
            MaxChars: 80,
            Provider: provider,
        });
        expect(truncated).toContain('...[truncated to 80 chars]');
    });

    it('enforces row-level security, field-level security, and AudienceReaders', async () => {
        const intern = MakeUser('u-intern', ['Intern']);
        await setup(
            {},
            {
                'MJ: Graph Concepts': {
                    ReadRoles: 'all',
                    DeniedReadFieldsByRole: { Intern: ['Specification', 'Synonyms'] },
                },
            },
            analyst,
        );

        // Hide ConceptHidden from intern
        provider.HiddenFor[intern.ID] = [`MJ: Graph Concepts|${IDS.ConceptHidden}`];

        // When rendering for analyst with intern in AudienceReaders:
        // - ConceptHidden is excluded
        // - Synonyms and Specification are omitted (denied to Intern)
        // - QueryRestricted is omitted (Intern cannot run it)
        const sharedDoc = await CanonGraphEngine.Instance.RenderCanonDocument(analyst, {
            AudienceReaders: [intern],
            Provider: provider,
        });
        expect(sharedDoc).toContain('### Open AR');
        expect(sharedDoc).not.toContain('Executive Bonus Pool');
        expect(sharedDoc).not.toContain('Unpaid Invoices');
        expect(sharedDoc).not.toContain('Executive Revenue');
    });

    it('honors GraphAccessPolicy Redacted concept decisions, edge access policies, and edge Description FLS', async () => {
        const intern = MakeUser('u-intern', ['Intern']);
        const baseConcept = CanonMetadataRows()['MJ: Graph Concepts'][0];
        await setup(
            {
                'MJ: Graph Concepts': [
                    {
                        ...baseConcept,
                        ID: CONCEPT_PROPOSED_ID,
                        Name: 'Secret Draft Metric',
                        ConceptType: 'Metric',
                        Description: 'Quotes private board memo',
                        Specification: 'SELECT SecretColumn FROM PrivateBoardTable',
                        Synonyms: '["BoardSecret"]',
                        Status: 'Proposed',
                    },
                ],
                'MJ: Graph Edges': [
                    {
                        ...StoredEdge(IDS.GraphCanon, EDGE_TYPE_PREFERRED_OVER, 'Preferred Over', NODE.Abv(IDS.InvoicesOpenAbv), NODE.Entity(IDS.Invoices), 1.0),
                        Description: 'Internal audit rationale',
                    },
                    StoredEdge(IDS.GraphCanon, EDGE_TYPE_SAME_AS, 'Same As', NODE.Concept(IDS.ConceptOpenAr), NODE.Concept(IDS.ConceptRevenue), 1.0),
                ],
            },
            {
                'MJ: Graph Edges': {
                    ReadRoles: 'all',
                    DeniedReadFieldsByRole: { Intern: ['Description'] },
                },
            },
            analyst,
        );

        class RedactProposedPolicy extends BaseGraphNodeAccessPolicy {
            public async FilterNodes(
                nodes: readonly GraphPolicyNode[],
                _ctx: GraphAccessPolicyContext,
            ): Promise<Map<string, GraphNodeAccessDecision>> {
                const decisions = new Map<string, GraphNodeAccessDecision>();
                for (const n of nodes) {
                    decisions.set(n.Key, n.Ref.RecordID === CONCEPT_PROPOSED_ID ? 'Redacted' : 'Visible');
                }
                return decisions;
            }
        }

        class HideSameAsEdgePolicy extends BaseGraphEdgeAccessPolicy {
            public async FilterEdges(
                _edges: readonly GraphEdgeView[],
                _ctx: GraphAccessPolicyContext,
            ): Promise<Set<string>> {
                return new Set<string>();
            }
        }

        const nodeSpy = vi.spyOn(GraphAccessPolicyRegistry, 'GetNodePolicy').mockImplementation((entityName: string) =>
            entityName === 'MJ: Graph Concepts' ? new RedactProposedPolicy() : null,
        );
        const edgeSpy = vi.spyOn(GraphAccessPolicyRegistry, 'GetEdgePolicy').mockImplementation((edgeTypeName: string) =>
            edgeTypeName === 'Same As' ? new HideSameAsEdgePolicy() : null,
        );

        try {
            const doc = await CanonGraphEngine.Instance.RenderCanonDocument(analyst, {
                IncludeProposed: true,
                AudienceReaders: [intern],
                Provider: provider,
            });

            // Redacted concept keeps neutral label and strips Name, Description, Specification, Synonyms, AuthorityTier
            expect(doc).toContain(NeutralGraphNodeLabel('MJ: Graph Concepts', CONCEPT_PROPOSED_ID));
            expect(doc).not.toContain('Secret Draft Metric');
            expect(doc).not.toContain('Quotes private board memo');
            expect(doc).not.toContain('PrivateBoardTable');
            expect(doc).not.toContain('BoardSecret');

            // Edge Description FLS hides description when denied to AudienceReaders
            expect(doc).toContain('**Invoices.vwInvoicesOpen** is PREFERRED OVER **Invoices**');
            expect(doc).not.toContain('Internal audit rationale');

            // BaseGraphEdgeAccessPolicy hides Same As edge
            expect(doc).not.toContain('is SAME AS');
        } finally {
            nodeSpy.mockRestore();
            edgeSpy.mockRestore();
        }
    });

    it('hides an approved query whose SQL was edited after approval by default, restores it on re-approval, and warns under Show With Warning (Finding 46)', async () => {
        const editedQuery = await MakeFakeApprovedQuery({
            ID: IDS.QueryArAging,
            Name: 'AR Aging',
            CategoryPath: 'Finance/AR',
            Description: 'Approved AR Aging description',
            Status: 'Approved',
            SQL: 'SELECT * FROM vwInvoicesOpen WHERE Balance > 0',
            CanRunFor: () => true,
        });
        const cleanQuery = await MakeFakeApprovedQuery({
            ID: IDS.QueryBaseInvoices,
            Name: 'Base Invoices',
            CategoryPath: 'Finance',
            Description: 'Clean base query',
            Status: 'Approved',
            SQL: 'SELECT * FROM vwInvoices',
            CanRunFor: () => true,
        });
        const approvedSnapshotJson = JSON.stringify({
            ID: editedQuery.ID,
            Name: editedQuery.Name,
            Description: 'Approved AR Aging description',
            Status: 'Approved',
            SQL: editedQuery.SQL,
            UsesTemplate: false,
            ExternalDataSourceID: null,
            ApprovedFingerprint: editedQuery.ApprovedFingerprint,
            ApprovedAt: editedQuery.ApprovedAt,
            ApprovedByUserID: editedQuery.ApprovedByUserID,
        });

        // Mutate SQL & Description after approval without re-stamping ApprovedFingerprint -> Stale
        editedQuery.SQL = 'SELECT * FROM vwInvoicesOpen WHERE Balance > 999999 -- UNRATIFIED EDIT';
        editedQuery.Description = 'UNRATIFIED EDITED DESCRIPTION';
        // Finding 69b: the edit also renames the query, so the snapshot's name is what must be printed.
        editedQuery.Name = 'UNRATIFIED RENAMED QUERY';

        const queries = [editedQuery, cleanQuery];
        vi.spyOn(QueryEngine.Instance, 'Queries', 'get').mockReturnValue(queries);
        vi.spyOn(QueryEngine.Instance, 'FindQueryByID').mockImplementation((id: string) => queries.find((x) => x.ID === id));

        await setup({
            'MJ: Graph Edges': [
                StoredEdge(IDS.GraphCanon, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(IDS.QueryArAging), NODE.Concept(IDS.ConceptOpenAr), 1.0),
            ],
            'MJ: Queries': [
                {
                    ID: editedQuery.ID,
                    Name: editedQuery.Name,
                    Description: editedQuery.Description,
                    Status: 'Approved',
                    SQL: editedQuery.SQL,
                    UsesTemplate: false,
                    ExternalDataSourceID: null,
                    ApprovedFingerprint: editedQuery.ApprovedFingerprint,
                    ApprovedAt: editedQuery.ApprovedAt,
                    ApprovedByUserID: editedQuery.ApprovedByUserID,
                },
            ],
            'MJ: Record Changes': [
                {
                    ID: 'rc-approved-ar-aging',
                    EntityID: IDS.QueryMeta,
                    RecordID: editedQuery.ID,
                    Status: 'Complete',
                    ChangedAt: '2026-11-01T12:00:00.000Z',
                    FullRecordJSON: approvedSnapshotJson,
                },
            ],
        });

        // 1. Default graph StaleMemberPolicy ('Hide'): stale query MUST be hidden from Governed Ground-Truth Queries
        const hiddenDoc = await CanonGraphEngine.Instance.RenderCanonDocument(analyst, { Provider: provider });
        expect(hiddenDoc).toContain('`Finance/Base Invoices`');
        expect(hiddenDoc).not.toContain('`Finance/AR/AR Aging`');
        expect(hiddenDoc).not.toContain('UNRATIFIED EDITED DESCRIPTION');

        // 2. Caller cannot loosen a graph whose ceiling is 'Hide'
        const attemptedLoosenDoc = await CanonGraphEngine.Instance.RenderCanonDocument(analyst, {
            StaleMemberPolicy: 'Show With Warning',
            Provider: provider,
        });
        expect(attemptedLoosenDoc).not.toContain('`Finance/AR/AR Aging`');

        // 3. Graph configured with StaleMemberPolicy='Show With Warning': marks stale & never renders unratified edited description
        await setup(
            {
                'MJ: Graphs': CanonMetadataRows()['MJ: Graphs'].map((g) =>
                    g['ID'] === IDS.GraphCanon ? { ...g, StaleMemberPolicy: 'Show With Warning' } : g,
                ),
                'MJ: Graph Edges': [
                    StoredEdge(IDS.GraphCanon, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(IDS.QueryArAging), NODE.Concept(IDS.ConceptOpenAr), 1.0),
                ],
                'MJ: Queries': [
                    {
                        ID: editedQuery.ID,
                        Name: editedQuery.Name,
                        Description: editedQuery.Description,
                        Status: 'Approved',
                        SQL: editedQuery.SQL,
                        UsesTemplate: false,
                        ExternalDataSourceID: null,
                        ApprovedFingerprint: editedQuery.ApprovedFingerprint,
                        ApprovedAt: editedQuery.ApprovedAt,
                        ApprovedByUserID: editedQuery.ApprovedByUserID,
                    },
                ],
                'MJ: Record Changes': [
                    {
                        ID: 'rc-approved-ar-aging',
                        EntityID: IDS.QueryMeta,
                        RecordID: editedQuery.ID,
                        Status: 'Complete',
                        ChangedAt: '2026-11-01T12:00:00.000Z',
                        FullRecordJSON: approvedSnapshotJson,
                    },
                ],
            },
            {
                'MJ: Queries': { ReadRoles: 'all' },
                'MJ: Record Changes': { ReadRoles: 'all' },
            },
            analyst,
            [RECORD_CHANGES_SPEC],
        );
        const warnedDoc = await CanonGraphEngine.Instance.RenderCanonDocument(analyst, { Provider: provider });
        // Finding 57: a stale entry carries the marker, the approved snapshot's name and description, and none of the
        // edited query's path, Reads: or Composes: lines.
        expect(warnedDoc).toContain('`AR Aging`** [Stale — update pending review] — Approved AR Aging description');
        expect(warnedDoc).not.toContain('UNRATIFIED RENAMED QUERY');
        expect(warnedDoc).not.toContain('`Finance/AR/AR Aging`** [Stale');
        expect(warnedDoc).not.toContain('UNRATIFIED EDITED DESCRIPTION');

        // 4. Caller can tighten 'Show With Warning' back down to 'Hide'
        const tightenedDoc = await CanonGraphEngine.Instance.RenderCanonDocument(analyst, {
            StaleMemberPolicy: 'Hide',
            Provider: provider,
        });
        expect(tightenedDoc).not.toContain('`Finance/AR/AR Aging`');

        // 5. Re-approving with updated fingerprint restores query cleanly under default 'Hide'
        const reapproved = await MakeFakeApprovedQuery({
            ID: IDS.QueryArAging,
            Name: 'AR Aging',
            CategoryPath: 'Finance/AR',
            Description: 'Re-approved AR Aging description',
            Status: 'Approved',
            SQL: editedQuery.SQL,
            CanRunFor: () => true,
        });
        vi.spyOn(QueryEngine.Instance, 'Queries', 'get').mockReturnValue([reapproved, cleanQuery]);
        await setup({
            'MJ: Graph Edges': [
                StoredEdge(IDS.GraphCanon, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(IDS.QueryArAging), NODE.Concept(IDS.ConceptOpenAr), 1.0),
            ],
        });
        const restoredDoc = await CanonGraphEngine.Instance.RenderCanonDocument(analyst, { Provider: provider });
        expect(restoredDoc).toContain('`Finance/AR/AR Aging`** — Re-approved AR Aging description');
        expect(restoredDoc).not.toContain('[Stale');
    });

    it('Finding 69a: a stale component grounding a concept is rendered under its approved snapshot name with the marker, never its edited name', async () => {
        const componentMetaID = '22222222-2222-4222-8222-222222222291';
        const componentID = '77777777-7777-4777-8777-777777770691';
        const specV1 = JSON.stringify({ name: 'ArCard', template: '<div>v1</div>' });
        const specV2 = JSON.stringify({ name: 'ArCard', template: '<div>UNRATIFIED</div>' });
        const fp1 = await ComputeComponentFingerprintAsync({ Specification: specV1, Version: '1.0.0' });
        const componentSpec: FakeEntitySpec = {
            ID: componentMetaID,
            Name: 'MJ: Components',
            NameField: 'Name',
            Fields: [
                { ID: 'c-id', Name: 'ID' },
                { ID: 'c-name', Name: 'Name' },
                { ID: 'c-title', Name: 'Title' },
                { ID: 'c-status', Name: 'Status' },
                { ID: 'c-app', Name: 'ApprovalStatus' },
                { ID: 'c-fp', Name: 'ApprovedFingerprint' },
                { ID: 'c-at', Name: 'ApprovedAt' },
                { ID: 'c-by', Name: 'ApprovedByUserID' },
                { ID: 'c-spec', Name: 'Specification' },
                { ID: 'c-ver', Name: 'Version' },
            ],
            Rule: { ReadRoles: 'all' },
        };
        const approvedRow: FakeRow = {
            ID: componentID,
            Name: 'AR Card',
            Title: null,
            Status: 'Published',
            ApprovalStatus: 'Approved',
            ApprovedFingerprint: fp1,
            ApprovedAt: '2026-11-01T00:00:00.000Z',
            ApprovedByUserID: 'u-steward',
            Specification: specV1,
            Version: '1.0.0',
        };
        const editedRow: FakeRow = { ...approvedRow, Name: 'UNRATIFIED RENAMED CARD', Specification: specV2 };
        await setup(
            {
                'MJ: Graphs': CanonMetadataRows()['MJ: Graphs'].map((g) =>
                    g['ID'] === IDS.GraphCanon ? { ...g, StaleMemberPolicy: 'Show With Warning' } : g,
                ),
                'MJ: Graph Edges': [
                    StoredEdge(
                        IDS.GraphCanon,
                        IDS.EdgeTypeDescribes,
                        'Describes',
                        { EntityID: componentMetaID, EntityName: 'MJ: Components', RecordID: componentID },
                        NODE.Concept(IDS.ConceptOpenAr),
                        0.9,
                    ),
                ],
                'MJ: Components': [editedRow],
                'MJ: Record Changes': [
                    {
                        ID: 'rc-approved-ar-card',
                        EntityID: componentMetaID,
                        RecordID: componentID,
                        Status: 'Complete',
                        ChangedAt: '2026-11-01T12:00:00.000Z',
                        FullRecordJSON: JSON.stringify(approvedRow),
                    },
                ],
            },
            { 'MJ: Record Changes': { ReadRoles: 'all' } },
            analyst,
            [RECORD_CHANGES_SPEC, componentSpec],
        );
        const doc = await CanonGraphEngine.Instance.RenderCanonDocument(analyst, { Provider: provider });
        expect(doc).toContain('**Grounded By:** AR Card [Stale — update pending review] (Describes)');
        expect(doc).not.toContain('UNRATIFIED RENAMED CARD');
    });
});

describe('FormatGovernedNodeLabel (Finding 57)', () => {
    it('prints a stale non-query member (a component) under its approved snapshot name with the stale marker, never its edited label', () => {
        const staleComponent: GraphNodeView = {
            Key: 'mj: components:comp-1',
            EntityName: 'MJ: Components',
            RecordID: 'comp-1',
            Label: 'UNRATIFIED EDITED COMPONENT NAME',
            Icon: null,
            Description: null,
            CanonState: 'Stale',
            ApprovedSnapshot: { ID: 'comp-1', Name: 'Revenue Chart' },
        };
        expect(FormatGovernedNodeLabel(staleComponent)).toBe('Revenue Chart [Stale — update pending review]');
        expect(FormatGovernedNodeLabel(staleComponent)).not.toContain('UNRATIFIED');
    });

    it('falls back to the neutral label when no snapshot name is readable, and leaves current members unchanged', () => {
        const staleView: GraphNodeView = {
            Key: 'mj: user views:view-1',
            EntityName: 'MJ: User Views',
            RecordID: 'view-1',
            Label: 'Edited View Name',
            Icon: null,
            Description: null,
            CanonState: 'Stale',
            ApprovedSnapshot: null,
        };
        expect(FormatGovernedNodeLabel(staleView)).toBe(`${NeutralGraphNodeLabel('MJ: User Views', 'view-1')} [Stale — update pending review]`);
        expect(FormatGovernedNodeLabel({ ...staleView, CanonState: 'Approved' })).toBe('Edited View Name');
    });
});
