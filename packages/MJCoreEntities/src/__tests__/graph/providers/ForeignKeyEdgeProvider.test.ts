import { describe, it, expect } from 'vitest';
import { ForeignKeyEdgeProvider, type ForeignKeyEdgeProviderConfig } from '../../../graph/providers/ForeignKeyEdgeProvider';
import { FakeGraphProvider, MakeUser, StandardEntitySpecs, type FakeEntitySpec } from '../graphTestFixtures';
import { Caller, Ctx } from './providerTestContext';

const CONTENT_ITEMS_ENTITY_ID = '99999999-1111-4111-8111-111111111101';
const CONTENT_CHUNKS_ENTITY_ID = '99999999-1111-4111-8111-111111111102';
const SOURCE_A = 'AAAA0001-0000-4000-8000-000000000001';
const SOURCE_B = 'BBBB0002-0000-4000-8000-000000000002';
const SOURCE_C = 'CCCC0003-0000-4000-8000-000000000003';
const ITEM_A = '1111AAAA-0000-4000-8000-000000000001';
const ITEM_B = '2222BBBB-0000-4000-8000-000000000002';
const ITEM_C = '3333CCCC-0000-4000-8000-000000000003';

function makeContentEntitySpecs(contentItemsReadRoles: string[] | 'all' = 'all'): FakeEntitySpec[] {
    return [
        ...StandardEntitySpecs(),
        {
            ID: CONTENT_ITEMS_ENTITY_ID,
            Name: 'MJ: Content Items',
            NameField: 'Name',
            Fields: [{ ID: 'f-ci-src', Name: 'ContentSourceID' }],
            Rule: { ReadRoles: contentItemsReadRoles },
        },
        {
            ID: CONTENT_CHUNKS_ENTITY_ID,
            Name: 'MJ: Content Item Chunks',
            NameField: 'SegmentTitle',
            Fields: [
                {
                    ID: 'f-cic-item',
                    Name: 'ContentItemID',
                    RelatedEntityID: CONTENT_ITEMS_ENTITY_ID,
                    RelatedEntity: 'MJ: Content Items',
                },
                {
                    ID: 'f-cic-parent',
                    Name: 'ParentChunkID',
                    RelatedEntityID: CONTENT_CHUNKS_ENTITY_ID,
                    RelatedEntity: 'MJ: Content Item Chunks',
                },
                { ID: 'f-cic-del', Name: 'DeleteStatus' },
            ],
        },
    ];
}

describe('ForeignKeyEdgeProvider', () => {
    const config = { SourceEntity: 'Invoices', ForeignKeyField: 'AccountID', TargetEntity: 'Accounts', EdgeTypeName: 'Billed To', Weight: 0.9 };

    it('derives one edge per row across the FK in a single ordered, capped read as the caller', async () => {
        const provider = new FakeGraphProvider();
        provider.Rows = { Invoices: [{ ID: 'inv-1', AccountID: 'acc-100' }, { ID: 'inv-2', AccountID: 'acc-200' }] };
        const edges = await new ForeignKeyEdgeProvider().GetEdges({ Nodes: [{ EntityName: 'Invoices', RecordID: 'inv-1' }], Direction: 'Out' }, Ctx(provider, config));
        expect(edges.map((e) => [e.Source.RecordID, e.Target.RecordID])).toEqual([['inv-1', 'acc-100'], ['inv-2', 'acc-200']]);
        expect(edges[0].TypeName).toBe('Billed To');
        expect(edges[0].Weight).toBe(0.9);
        const reads = provider.ReadsOf('Invoices');
        expect(reads).toHaveLength(1);
        expect(reads[0].UserID).toBe(Caller.ID);
        expect(reads[0].OrderBy).toBe('[AccountID], [ID]');
        expect(reads[0].MaxRows).toBe(200);
    });

    it('clamps MaxRowsPerStep to 1000', async () => {
        const provider = new FakeGraphProvider();
        provider.Rows = { Invoices: [] };
        await new ForeignKeyEdgeProvider().GetEdges({ Nodes: [{ EntityName: 'Invoices', RecordID: 'inv-1' }], Direction: 'Out' }, Ctx(provider, { ...config, MaxRowsPerStep: 50_000 }));
        expect(provider.ReadsOf('Invoices')[0].MaxRows).toBe(1000);
    });

    it('returns nothing for an empty frontier or an unknown FK field', async () => {
        const provider = new FakeGraphProvider();
        expect(await new ForeignKeyEdgeProvider().GetEdges({ Nodes: [], Direction: 'Out' }, Ctx(provider, config))).toEqual([]);
        expect(await new ForeignKeyEdgeProvider().GetEdges({ Nodes: [{ EntityName: 'Invoices', RecordID: 'inv-1' }], Direction: 'Out' }, Ctx(provider, { ...config, ForeignKeyField: 'Nope' }))).toEqual([]);
        expect(provider.ReadLog).toHaveLength(0);
    });

    it('ANDs a configured ExtraFilter onto the read', async () => {
        const provider = new FakeGraphProvider();
        provider.Rows = { Invoices: [] };
        await new ForeignKeyEdgeProvider().GetEdges(
            { Nodes: [{ EntityName: 'Invoices', RecordID: 'inv-1' }], Direction: 'Out' },
            Ctx(provider, { ...config, ExtraFilter: ' [DeleteStatus] IS NULL ' }),
        );
        expect(provider.ReadsOf('Invoices')[0].Filter).toMatch(/\) AND \(\[DeleteStatus\] IS NULL\)$/);
    });

    it('reads parent-to-child when Reverse is set: an account Contains its invoices', async () => {
        const provider = new FakeGraphProvider();
        provider.Rows = { Invoices: [{ ID: 'inv-1', AccountID: 'acc-100' }] };
        const edges = await new ForeignKeyEdgeProvider().GetEdges(
            { Nodes: [{ EntityName: 'Accounts', RecordID: 'acc-100' }], Direction: 'Out' },
            Ctx(provider, { ...config, EdgeTypeName: 'Contains', Reverse: true }),
        );
        expect(provider.ReadsOf('Invoices')[0].Filter).toContain("[AccountID] IN ('acc-100')");
        expect(edges.map((e) => [e.Source.RecordID, e.TypeName, e.Target.RecordID])).toEqual([['acc-100', 'Contains', 'inv-1']]);
    });

    describe('ScopeFilter (parent-entity scoping)', () => {
        const sectionsConfig: ForeignKeyEdgeProviderConfig = {
            SourceEntity: 'MJ: Content Item Chunks',
            ForeignKeyField: 'ContentItemID',
            TargetEntity: 'MJ: Content Items',
            EdgeType: 'Contains',
            Reverse: true,
            Weight: 1,
            ScopeFilter: {
                ForeignKeyField: 'ContentItemID',
                Field: 'ContentSourceID',
                Value: SOURCE_A,
            },
        };

        const subsectionsConfig: ForeignKeyEdgeProviderConfig = {
            SourceEntity: 'MJ: Content Item Chunks',
            ForeignKeyField: 'ParentChunkID',
            TargetEntity: 'MJ: Content Item Chunks',
            EdgeType: 'Contains',
            Reverse: true,
            Weight: 1,
            ScopeFilter: {
                ForeignKeyField: 'ContentItemID',
                Field: 'ContentSourceID',
                Value: SOURCE_A,
            },
        };

        it('pre-filters targetNodeIds when ScopeFilter.ForeignKeyField matches ForeignKeyField and skips chunk query for out-of-scope items', async () => {
            const provider = new FakeGraphProvider(makeContentEntitySpecs());
            provider.Rows = {
                'MJ: Content Items': [
                    { ID: ITEM_A, ContentSourceID: SOURCE_A },
                    { ID: ITEM_B, ContentSourceID: SOURCE_B },
                ],
                'MJ: Content Item Chunks': [
                    { ID: 'chunk-a1', ContentItemID: ITEM_A, ParentChunkID: null },
                    { ID: 'chunk-b1', ContentItemID: ITEM_B, ParentChunkID: null },
                ],
            };

            const outOfScopeEdges = await new ForeignKeyEdgeProvider().GetEdges(
                { Nodes: [{ EntityName: 'MJ: Content Items', RecordID: ITEM_B }], Direction: 'Out' },
                Ctx(provider, sectionsConfig),
            );
            expect(outOfScopeEdges).toEqual([]);
            expect(provider.ReadsOf('MJ: Content Items')).toHaveLength(1);
            expect(provider.ReadsOf('MJ: Content Items')[0].UserID).toBe(Caller.ID);
            expect(provider.ReadsOf('MJ: Content Item Chunks')).toHaveLength(0);

            const mixedEdges = await new ForeignKeyEdgeProvider().GetEdges(
                {
                    Nodes: [
                        { EntityName: 'MJ: Content Items', RecordID: ITEM_A },
                        { EntityName: 'MJ: Content Items', RecordID: ITEM_B },
                    ],
                    Direction: 'Out',
                },
                Ctx(provider, sectionsConfig),
            );
            expect(mixedEdges.map((e) => [e.Source.RecordID, e.Target.RecordID])).toEqual([[ITEM_A, 'chunk-a1']]);
            expect(provider.ReadsOf('MJ: Content Item Chunks')).toHaveLength(1);
            expect(provider.ReadsOf('MJ: Content Item Chunks')[0].Filter).toContain(`[ContentItemID] IN ('${ITEM_A}')`);
            expect(provider.ReadsOf('MJ: Content Item Chunks')[0].Filter).not.toContain(ITEM_B);
        });

        it('post-filters rows in one batched parent read when ScopeFilter.ForeignKeyField differs from ForeignKeyField (Subsections)', async () => {
            const provider = new FakeGraphProvider(makeContentEntitySpecs());
            // Use lowercase UUID on parent row and uppercase on chunk row to verify cross-dialect UUID matching.
            provider.Rows = {
                'MJ: Content Items': [
                    { ID: ITEM_A.toLowerCase(), ContentSourceID: SOURCE_A.toLowerCase() },
                    { ID: ITEM_B.toLowerCase(), ContentSourceID: SOURCE_B.toLowerCase() },
                ],
                'MJ: Content Item Chunks': [
                    { ID: 'sub-a1', ContentItemID: ITEM_A.toUpperCase(), ParentChunkID: 'sec-a1' },
                    { ID: 'sub-b1', ContentItemID: ITEM_B.toUpperCase(), ParentChunkID: 'sec-b1' },
                ],
            };

            const edges = await new ForeignKeyEdgeProvider().GetEdges(
                {
                    Nodes: [
                        { EntityName: 'MJ: Content Item Chunks', RecordID: 'sec-a1' },
                        { EntityName: 'MJ: Content Item Chunks', RecordID: 'sec-b1' },
                    ],
                    Direction: 'Out',
                },
                Ctx(provider, subsectionsConfig),
            );
            expect(edges.map((e) => [e.Source.RecordID, e.Target.RecordID])).toEqual([['sec-a1', 'sub-a1']]);
            expect(provider.ReadsOf('MJ: Content Item Chunks')).toHaveLength(1);
            expect(provider.ReadsOf('MJ: Content Items')).toHaveLength(1);
            expect(provider.ReadsOf('MJ: Content Items')[0].UserID).toBe(Caller.ID);
        });

        it('supports multi-value ScopeFilter.Value arrays for multi-source (e.g. per-org) graphs', async () => {
            const provider = new FakeGraphProvider(makeContentEntitySpecs());
            provider.Rows = {
                'MJ: Content Items': [
                    { ID: ITEM_A, ContentSourceID: SOURCE_A },
                    { ID: ITEM_B, ContentSourceID: SOURCE_B },
                    { ID: ITEM_C, ContentSourceID: SOURCE_C },
                ],
                'MJ: Content Item Chunks': [
                    { ID: 'chunk-a1', ContentItemID: ITEM_A, ParentChunkID: null },
                    { ID: 'chunk-b1', ContentItemID: ITEM_B, ParentChunkID: null },
                    { ID: 'chunk-c1', ContentItemID: ITEM_C, ParentChunkID: null },
                ],
            };

            const multiSourceConfig: ForeignKeyEdgeProviderConfig = {
                ...sectionsConfig,
                ScopeFilter: {
                    ForeignKeyField: 'ContentItemID',
                    Field: 'ContentSourceID',
                    Value: [SOURCE_A, SOURCE_B],
                },
            };

            const edges = await new ForeignKeyEdgeProvider().GetEdges(
                {
                    Nodes: [
                        { EntityName: 'MJ: Content Items', RecordID: ITEM_A },
                        { EntityName: 'MJ: Content Items', RecordID: ITEM_B },
                        { EntityName: 'MJ: Content Items', RecordID: ITEM_C },
                    ],
                    Direction: 'Out',
                },
                Ctx(provider, multiSourceConfig),
            );
            expect(edges.map((e) => [e.Source.RecordID, e.Target.RecordID])).toEqual([
                [ITEM_A, 'chunk-a1'],
                [ITEM_B, 'chunk-b1'],
            ]);
        });

        it('fails closed when ScopeFilter is misconfigured or when caller lacks read access / RLS hides the scoping parent', async () => {
            const provider = new FakeGraphProvider(makeContentEntitySpecs());
            provider.Rows = {
                'MJ: Content Items': [{ ID: ITEM_A, ContentSourceID: SOURCE_A }],
                'MJ: Content Item Chunks': [{ ID: 'chunk-a1', ContentItemID: ITEM_A, ParentChunkID: null }],
            };

            const badConfigs: ForeignKeyEdgeProviderConfig[] = [
                { ...sectionsConfig, ScopeFilter: { ForeignKeyField: 'NoSuchFK', Field: 'ContentSourceID', Value: SOURCE_A } },
                { ...sectionsConfig, ScopeFilter: { ForeignKeyField: 'ContentItemID', EntityName: 'No Such Entity', Field: 'ContentSourceID', Value: SOURCE_A } },
                { ...sectionsConfig, ScopeFilter: { ForeignKeyField: 'ContentItemID', Field: 'NoSuchField', Value: SOURCE_A } },
                { ...sectionsConfig, ScopeFilter: { ForeignKeyField: 'ContentItemID', Field: 'ContentSourceID', Value: [] } },
                { ...sectionsConfig, ScopeFilter: { ForeignKeyField: 'ContentItemID', Field: 'ContentSourceID', Value: '   ' } },
            ];

            for (const bad of badConfigs) {
                const edges = await new ForeignKeyEdgeProvider().GetEdges(
                    { Nodes: [{ EntityName: 'MJ: Content Items', RecordID: ITEM_A }], Direction: 'Out' },
                    Ctx(provider, bad),
                );
                expect(edges).toEqual([]);
            }
            expect(provider.ReadLog).toHaveLength(0);

            // Caller cannot read MJ: Content Items -> fail closed.
            const restrictedProvider = new FakeGraphProvider(makeContentEntitySpecs(['AdminOnly']));
            restrictedProvider.Rows = provider.Rows;
            const restrictedEdges = await new ForeignKeyEdgeProvider().GetEdges(
                { Nodes: [{ EntityName: 'MJ: Content Items', RecordID: ITEM_A }], Direction: 'Out' },
                { ...Ctx(restrictedProvider, sectionsConfig), User: MakeUser('u-limited', ['Analyst']) },
            );
            expect(restrictedEdges).toEqual([]);

            // RLS hides ITEM_A from Caller -> fail closed.
            provider.HiddenFor[Caller.ID] = [`MJ: Content Items|${ITEM_A}`];
            const rlsEdges = await new ForeignKeyEdgeProvider().GetEdges(
                { Nodes: [{ EntityName: 'MJ: Content Items', RecordID: ITEM_A }], Direction: 'Out' },
                Ctx(provider, sectionsConfig),
            );
            expect(rlsEdges).toEqual([]);
        });
    });
});
