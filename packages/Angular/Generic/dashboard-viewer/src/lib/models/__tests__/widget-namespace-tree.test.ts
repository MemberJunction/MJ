import { describe, expect, it, vi } from 'vitest';
import type { EntitySearchResult, IMetadataProvider, SearchEntityParams } from '@memberjunction/core';
import type { WidgetDiscoveryMetadata } from '@memberjunction/dashboards-core';
import {
    BuildNamespaceBreadcrumbs,
    BuildWidgetBrowserEntries,
    BuildWidgetNamespaceTree,
    CollectNamespaceTreeEntries,
    DEFAULT_HYBRID_MIN_SEMANTIC_SCORE,
    FilterEntriesLocally,
    FindNamespaceTreeNode,
    FlattenVisibleTreeNodes,
    FormatNamespaceSegmentLabel,
    MergeHybridWidgetSearchResults,
    ParseComponentNamespacePath,
    RunHybridWidgetSearch,
    StripWidgetDescriptionMarkdown,
    WIDGET_NAMESPACE_ALL_KEY,
    WIDGET_NAMESPACE_CUSTOM_KEY,
    WIDGET_NAMESPACE_DATA_VIEWS_KEY,
    type WidgetBrowserDataViewItem,
    type WidgetNamespaceApplicationMeta,
} from '../widget-namespace-tree';

function makeWidget(overrides: Partial<WidgetDiscoveryMetadata> = {}): WidgetDiscoveryMetadata {
    return {
        ComponentID: '11111111-2222-3333-4444-555555555555',
        WidgetId: 'TestWidget',
        Name: 'TestWidget',
        Namespace: 'MJ/Home',
        Version: '1.0.0',
        Title: 'Test Widget',
        Description: 'Sample widget description',
        Icon: 'fa-solid fa-cubes',
        Kind: 'compiled-angular',
        SupportedSurfaces: ['dashboard', 'home'],
        DefaultColSpan: 6,
        DefaultRowSpan: 2,
        ...overrides,
    };
}

const SAMPLE_DATA_VIEWS: WidgetBrowserDataViewItem[] = [
    {
        PartTypeName: 'View',
        Key: 'builtin:view',
        Title: 'Entity View',
        Description: 'Display a saved entity view.',
        Icon: 'fa-solid fa-table',
        Category: 'Data',
        AppKey: '__data_views__',
        AppLabel: 'Data & Views',
        AppIcon: 'fa-solid fa-table-columns',
    },
    {
        PartTypeName: 'Query',
        Key: 'builtin:query',
        Title: 'Saved Query',
        Description: 'Run a saved SQL query.',
        Icon: 'fa-solid fa-database',
        Category: 'Data',
        AppKey: '__data_views__',
        AppLabel: 'Data & Views',
        AppIcon: 'fa-solid fa-table-columns',
    },
];

describe('widget-namespace-tree', () => {
    describe('FormatNamespaceSegmentLabel & StripWidgetDescriptionMarkdown', () => {
        it('preserves mixed-case identifiers and formats lowercase/kebab-case segments with acronym awareness', () => {
            expect(FormatNamespaceSegmentLabel('MJ')).toBe('MJ');
            expect(FormatNamespaceSegmentLabel('WebStudio')).toBe('WebStudio');
            expect(FormatNamespaceSegmentLabel('FP&A')).toBe('FP&A');
            expect(FormatNamespaceSegmentLabel('analytics')).toBe('Analytics');
            expect(FormatNamespaceSegmentLabel('kpi-cards')).toBe('KPI Cards');
            expect(FormatNamespaceSegmentLabel('ai')).toBe('AI');
            expect(FormatNamespaceSegmentLabel('crm')).toBe('CRM');
        });

        it('strips lightweight inline Markdown from descriptions cleanly', () => {
            expect(StripWidgetDescriptionMarkdown('**Live** `pipeline` [details](https://example.com)')).toBe('Live pipeline details');
            expect(StripWidgetDescriptionMarkdown('See [one](https://a.example) and [two](https://b.example) plus [unclosed')).toBe('See one and two plus [unclosed');
            expect(StripWidgetDescriptionMarkdown('['.repeat(2000) + '[\\'.repeat(2000))).toContain('[[');
            expect(StripWidgetDescriptionMarkdown(null)).toBe('');
        });
    });

    describe('ParseComponentNamespacePath', () => {
        it('splits multi-level namespaces and folds redundant trailing /Widgets by default without mutating RawNamespace', () => {
            const parsed = ParseComponentNamespacePath('Orders/Widgets');
            expect(parsed.RawNamespace).toBe('Orders/Widgets');
            expect(parsed.Segments).toEqual(['Orders']);
            expect(parsed.Keys).toEqual(['orders']);
            expect(parsed.FoldedTrailingWidgets).toBe(true);
            expect(parsed.UsedFallback).toBe('none');
        });

        it('retains trailing /Widgets when FoldTrailingWidgets is false', () => {
            const parsed = ParseComponentNamespacePath('Orders/Widgets', { FoldTrailingWidgets: false });
            expect(parsed.Segments).toEqual(['Orders', 'Widgets']);
            expect(parsed.Keys).toEqual(['orders', 'widgets']);
            expect(parsed.FoldedTrailingWidgets).toBe(false);
        });

        it('does not fold single-segment Widgets namespace', () => {
            const parsed = ParseComponentNamespacePath('Widgets');
            expect(parsed.Segments).toEqual(['Widgets']);
            expect(parsed.FoldedTrailingWidgets).toBe(false);
        });

        it('parses 4-level lowercase/kebab namespaces into canonical display labels', () => {
            const parsed = ParseComponentNamespacePath('  analytics / charts / finance / kpi-cards / ');
            expect(parsed.Segments).toEqual(['Analytics', 'Charts', 'Finance', 'KPI Cards']);
            expect(parsed.Keys).toEqual(['analytics', 'charts', 'finance', 'kpi-cards']);
        });

        it('falls back cleanly when Namespace is blank or null', () => {
            const withAppAndCat = ParseComponentNamespacePath(null, {
                FallbackApplicationName: 'CRM',
                FallbackCategory: 'Sales',
            });
            expect(withAppAndCat.Segments).toEqual(['CRM', 'Sales']);
            expect(withAppAndCat.UsedFallback).toBe('application');

            const withCatOnly = ParseComponentNamespacePath('   ', { FallbackCategory: 'reports' });
            expect(withCatOnly.Segments).toEqual(['Custom', 'Reports']);
            expect(withCatOnly.Keys).toEqual([WIDGET_NAMESPACE_CUSTOM_KEY, 'reports']);
            expect(withCatOnly.UsedFallback).toBe('category');

            const withNothing = ParseComponentNamespacePath('');
            expect(withNothing.Segments).toEqual(['Custom']);
            expect(withNothing.Keys).toEqual([WIDGET_NAMESPACE_CUSTOM_KEY]);
            expect(withNothing.UsedFallback).toBe('custom');

            const dataView = ParseComponentNamespacePath(null, { IsBuiltInDataView: true });
            expect(dataView.Segments).toEqual(['Data & Views']);
            expect(dataView.Keys).toEqual([WIDGET_NAMESPACE_DATA_VIEWS_KEY]);
            expect(dataView.UsedFallback).toBe('data-views');
        });
    });

    describe('BuildWidgetNamespaceTree', () => {
        const applications: WidgetNamespaceApplicationMeta[] = [
            {
                ID: 'AAAA1111-0000-0000-0000-000000000001',
                Name: 'Orders',
                Icon: 'fa-solid fa-cart-shopping',
                Color: '#0076B6',
                Description: 'Order management and fulfillment tracking',
            },
            {
                ID: 'AAAA1111-0000-0000-0000-000000000002',
                Name: 'Tasks',
                Icon: 'fa-solid fa-list-check',
                Color: '#10B981',
                Description: 'Task lists, assignments, and GitHub sync',
            },
            {
                ID: 'AAAA1111-0000-0000-0000-000000000003',
                Name: 'Contact Center',
                Icon: 'fa-solid fa-headset',
                Color: '#8B5CF6',
                Description: 'Support queues and call handling',
            },
        ];

        const widgets: WidgetDiscoveryMetadata[] = [
            makeWidget({
                ComponentID: 'C0000001-0000-0000-0000-000000000001',
                WidgetId: 'HomePinned',
                Name: 'HomePinned',
                Title: 'Pinned Shortcuts',
                Namespace: 'MJ/Home',
                ApplicationName: 'Home',
            }),
            makeWidget({
                ComponentID: 'C0000001-0000-0000-0000-000000000002',
                WidgetId: 'OrdersPipeline',
                Name: 'OrdersPipeline',
                Title: 'Orders Pipeline',
                Namespace: 'Orders/Widgets',
                ApplicationID: 'aaaa1111-0000-0000-0000-000000000001', // lowercase UUID to verify case-insensitive match
                ApplicationName: 'Orders',
            }),
            makeWidget({
                ComponentID: 'C0000001-0000-0000-0000-000000000003',
                WidgetId: 'MyDay',
                Name: 'MyDay',
                Title: 'My Day',
                Namespace: 'Tasks/Widgets',
                ApplicationID: 'AAAA1111-0000-0000-0000-000000000002',
                ApplicationName: 'Tasks',
            }),
            makeWidget({
                ComponentID: 'C0000001-0000-0000-0000-000000000004',
                WidgetId: 'GitHubSyncHealth',
                Name: 'GitHubSyncHealth',
                Title: 'GitHub Sync Health',
                Namespace: 'TasksGitHub/Widgets',
                ApplicationID: 'AAAA1111-0000-0000-0000-000000000002',
                ApplicationName: 'Tasks',
            }),
            makeWidget({
                ComponentID: 'C0000001-0000-0000-0000-000000000005',
                WidgetId: 'QueueDepth',
                Name: 'QueueDepth',
                Title: 'Queue Depth',
                Namespace: 'ContactCenter/Widgets',
                ApplicationID: 'AAAA1111-0000-0000-0000-000000000003',
                ApplicationName: 'Contact Center',
            }),
            makeWidget({
                ComponentID: 'C0000001-0000-0000-0000-000000000006',
                WidgetId: 'analytics/charts/RevenueTrend',
                Name: 'RevenueTrend',
                Title: 'Revenue Trend',
                Namespace: 'analytics/charts',
                Kind: 'runtime-spec',
                ApplicationID: null,
                ApplicationName: null,
            }),
            makeWidget({
                ComponentID: 'C0000001-0000-0000-0000-000000000007',
                WidgetId: 'Analytics/Dashboards/ExecKpi',
                Name: 'ExecKpi',
                Title: 'Executive KPI',
                Namespace: 'Analytics/Dashboards',
                Kind: 'runtime-spec',
                ApplicationID: null,
                ApplicationName: null,
            }),
            makeWidget({
                ComponentID: 'C0000001-0000-0000-0000-000000000008',
                WidgetId: 'OrphanCustom',
                Name: 'OrphanCustom',
                Title: 'Orphan Custom',
                Namespace: null,
                Kind: 'runtime-spec',
                ApplicationID: null,
                ApplicationName: null,
            }),
        ];

        it('builds sorted By Namespace tree with rollup counts, case-insensitive sibling merging, and MJ: Applications root enrichment', () => {
            const entries = BuildWidgetBrowserEntries(widgets, SAMPLE_DATA_VIEWS);
            const tree = BuildWidgetNamespaceTree(entries, {
                GroupBy: 'namespace',
                FoldTrailingWidgets: true,
                Applications: applications,
            });

            expect(tree.Key).toBe(WIDGET_NAMESPACE_ALL_KEY);
            expect(tree.TotalCount).toBe(10);

            // Ordering: Data & Views first, MJ second, alphabetical roots, Custom last
            const topLabels = tree.Children.map(c => c.Label);
            expect(topLabels[0]).toBe('Data & Views');
            expect(topLabels[1]).toBe('MJ');
            expect(topLabels[topLabels.length - 1]).toBe('Custom');

            // Orders root enriched from MJ: Applications (Icon, Color, Description)
            const ordersNode = FindNamespaceTreeNode(tree, 'orders');
            expect(ordersNode).not.toBeNull();
            expect(ordersNode?.Icon).toBe('fa-solid fa-cart-shopping');
            expect(ordersNode?.Color).toBe('#0076B6');
            expect(ordersNode?.Description).toBe('Order management and fulfillment tracking');
            expect(ordersNode?.TotalCount).toBe(1);

            // ContactCenter/Widgets matches "Contact Center" application metadata
            const ccNode = FindNamespaceTreeNode(tree, 'contactcenter');
            expect(ccNode?.Label).toBe('Contact Center');
            expect(ccNode?.Icon).toBe('fa-solid fa-headset');
            expect(ccNode?.Color).toBe('#8B5CF6');

            // Case-insensitive merge: analytics/charts + Analytics/Dashboards merge under single Analytics node
            const analyticsNode = FindNamespaceTreeNode(tree, 'analytics');
            expect(analyticsNode?.Label).toBe('Analytics');
            expect(analyticsNode?.Icon).toBe('fa-solid fa-chart-line');
            expect(analyticsNode?.TotalCount).toBe(2);
            expect(analyticsNode?.Children.map(c => c.Label)).toEqual(['Charts', 'Dashboards']);
            expect(analyticsNode?.Children[0].Icon).toBe('fa-solid fa-chart-column');
            expect(analyticsNode?.Children[1].Icon).toBe('fa-solid fa-gauge-high');

            // Collect & breadcrumbs
            expect(CollectNamespaceTreeEntries(analyticsNode!).map(e => e.Name)).toEqual(['RevenueTrend', 'ExecKpi']);
            const crumbs = BuildNamespaceBreadcrumbs(tree, 'analytics/charts');
            expect(crumbs.map(c => c.Label)).toEqual(['All Parts', 'Analytics', 'Charts']);

            // Flatten visible nodes for roving focus
            const flatCollapsed = FlattenVisibleTreeNodes(tree, new Set());
            expect(flatCollapsed.some(n => n.Key === 'analytics/charts')).toBe(false);
            const flatExpanded = FlattenVisibleTreeNodes(tree, new Set(['analytics']));
            expect(flatExpanded.some(n => n.Key === 'analytics/charts')).toBe(true);
        });

        it('builds By App tree collapsing redundant App/App nesting while preserving multi-root sub-namespaces (Tasks -> TasksGitHub)', () => {
            const entries = BuildWidgetBrowserEntries(widgets, SAMPLE_DATA_VIEWS);
            const tree = BuildWidgetNamespaceTree(entries, {
                GroupBy: 'app',
                FoldTrailingWidgets: true,
                Applications: applications,
            });

            const tasksNode = FindNamespaceTreeNode(tree, 'tasks');
            expect(tasksNode).not.toBeNull();
            expect(tasksNode?.TotalCount).toBe(2);
            expect(tasksNode?.Icon).toBe('fa-solid fa-list-check');
            // MyDay (Tasks/Widgets) sits directly on Tasks; GitHubSyncHealth (TasksGitHub/Widgets) nests under TasksGitHub
            expect(tasksNode?.DirectItems.map(i => i.Name)).toEqual(['MyDay']);
            expect(tasksNode?.Children.map(c => c.Label)).toEqual(['TasksGitHub']);
            expect(tasksNode?.Children[0].DirectItems.map(i => i.Name)).toEqual(['GitHubSyncHealth']);

            // Runtime widgets with no ApplicationID group under Custom -> Analytics -> Charts / Dashboards
            const customNode = FindNamespaceTreeNode(tree, WIDGET_NAMESPACE_CUSTOM_KEY);
            expect(customNode?.TotalCount).toBe(3);
            expect(customNode?.DirectItems.map(i => i.Name)).toEqual(['OrphanCustom']);
            expect(customNode?.Children.map(c => c.Label)).toEqual(['Analytics']);
        });
    });

    describe('Hybrid Semantic Search & Access-Filtering Intersection', () => {
        const discoveredEntries = BuildWidgetBrowserEntries(
            [
                makeWidget({
                    ComponentID: '10000000-0000-0000-0000-000000000001',
                    WidgetId: 'SalesPipelineWidget',
                    Name: 'SalesPipelineWidget',
                    Title: 'Sales Pipeline',
                    Namespace: 'Sales/Widgets',
                    Description: 'Tracks open opportunities and forecasted revenue by stage.',
                    ApplicationName: 'Sales',
                }),
                makeWidget({
                    ComponentID: '10000000-0000-0000-0000-000000000002',
                    WidgetId: 'ContractsPendingWidget',
                    Name: 'ContractsPendingWidget',
                    Title: 'Pending Signatures',
                    Namespace: 'Contracts/Widgets',
                    Description: 'Contracts awaiting legal review or countersignature.',
                    ApplicationName: 'Contracts',
                }),
                makeWidget({
                    ComponentID: null, // ClassFactory-only compiled widget (no DB ComponentID)
                    WidgetId: 'LocalOnlyWidget',
                    Name: 'LocalOnlyWidget',
                    Title: 'Local Deals Counter',
                    Namespace: 'MJ/Home',
                    Description: 'Counts active deals locally.',
                    ApplicationName: 'Home',
                }),
            ],
            SAMPLE_DATA_VIEWS,
        );

        it('intersects SearchEntity recordIds against authorized discovered entries (excluding unauthorized/unpublished IDs) and applies semantic cosine floor', () => {
            const remoteResults: EntitySearchResult[] = [
                // Matches SalesPipelineWidget (lowercase UUID vs uppercase ComponentID) semantically with strong cosine
                {
                    entityRecordDocumentId: 'erd-1',
                    recordId: '10000000-0000-0000-0000-000000000001',
                    score: 0.024, // RRF score (~1/rrfK), intentionally much smaller than cosine floor
                    matchType: 'semantic',
                    components: { semantic: 0.78 },
                },
                // Matches ContractsPendingWidget below cosine floor -> should be filtered out!
                {
                    entityRecordDocumentId: 'erd-2',
                    recordId: '10000000-0000-0000-0000-000000000002',
                    score: 0.012,
                    matchType: 'semantic',
                    components: { semantic: 0.21 },
                },
                // Unauthorized / Draft / Wrong-surface Component ID returned by SearchEntity -> MUST be excluded!
                {
                    entityRecordDocumentId: 'erd-secret',
                    recordId: '99999999-9999-9999-9999-999999999999',
                    score: 0.05,
                    matchType: 'hybrid',
                    components: { lexical: 0.9, semantic: 0.92 },
                },
            ];

            const merged = MergeHybridWidgetSearchResults(
                discoveredEntries,
                'deals closing this month',
                remoteResults,
                DEFAULT_HYBRID_MIN_SEMANTIC_SCORE,
            );

            // Local lexical finds 0 for "deals closing this month" (all tokens required),
            // semantic rescues SalesPipelineWidget, drops below-floor ContractsPendingWidget, and drops unauthorized 9999...
            expect(merged.UsedRemoteSemantic).toBe(true);
            expect(merged.Entries.map(e => e.Id)).toEqual(['SalesPipelineWidget']);
            expect(merged.SemanticHitCount).toBe(1);
            expect(merged.MatchMap.get('SalesPipelineWidget')?.MatchType).toBe('semantic');
            expect(merged.MatchMap.get('SalesPipelineWidget')?.SemanticScore).toBe(0.78);
        });

        it('ranks hybrid matches (lexical + semantic) above single-signal matches and preserves ClassFactory-only local hits', () => {
            const remoteResults: EntitySearchResult[] = [
                {
                    entityRecordDocumentId: 'erd-1',
                    recordId: '10000000-0000-0000-0000-000000000001',
                    score: 0.03,
                    matchType: 'hybrid',
                    components: { lexical: 0.8, semantic: 0.82 },
                },
            ];

            const merged = MergeHybridWidgetSearchResults(discoveredEntries, 'deals', remoteResults, 0.35);
            // SalesPipelineWidget gets hybrid boost; LocalOnlyWidget stays via local lexical
            expect(merged.Entries.map(e => e.Id)).toEqual(['SalesPipelineWidget', 'LocalOnlyWidget']);
            expect(merged.MatchMap.get('SalesPipelineWidget')?.MatchType).toBe('hybrid');
            expect(merged.MatchMap.get('LocalOnlyWidget')?.MatchType).toBe('lexical');
        });

        it('passes minScore: 0 in hybrid mode to Provider.SearchEntity and falls back cleanly on error or offline provider', async () => {
            const capturedParams: SearchEntityParams[] = [];
            const mockProvider = {
                SearchEntity: vi.fn(async (params: SearchEntityParams): Promise<EntitySearchResult[]> => {
                    capturedParams.push(params);
                    return [
                        {
                            entityRecordDocumentId: 'erd-1',
                            recordId: '10000000-0000-0000-0000-000000000001',
                            score: 0.025,
                            matchType: 'semantic',
                            components: { semantic: 0.74 },
                        },
                    ];
                }),
            } as unknown as IMetadataProvider;

            const result = await RunHybridWidgetSearch(discoveredEntries, 'forecasted opportunities', {
                Provider: mockProvider,
                TopK: 40,
            });
            expect(capturedParams).toHaveLength(1);
            expect(capturedParams[0].entityName).toBe('MJ: Components');
            expect(capturedParams[0].options?.mode).toBe('hybrid');
            expect(capturedParams[0].options?.minScore).toBe(0);
            expect(capturedParams[0].options?.topK).toBe(40);
            expect(result.Entries.map(e => e.Id)).toEqual(['SalesPipelineWidget']);
            expect(result.FallbackReason).toBe('none');

            // Offline / error fallback -> instant local lexical still works without throwing
            const failingProvider = {
                SearchEntity: vi.fn(async () => {
                    throw new Error('Network offline');
                }),
            } as unknown as IMetadataProvider;

            const fallbackRes = await RunHybridWidgetSearch(discoveredEntries, 'Local Deals', {
                Provider: failingProvider,
            });
            expect(fallbackRes.FallbackReason).toBe('provider-error');
            expect(fallbackRes.UsedRemoteSemantic).toBe(false);
            expect(fallbackRes.Entries.map(e => e.Id)).toEqual(['LocalOnlyWidget']);

            // Disabled semantic mode -> never calls SearchEntity
            const disabledSpy = vi.fn();
            const disabledRes = await RunHybridWidgetSearch(discoveredEntries, 'Entity View', {
                Provider: { SearchEntity: disabledSpy } as unknown as IMetadataProvider,
                EnableSemantic: false,
            });
            expect(disabledSpy).not.toHaveBeenCalled();
            expect(disabledRes.FallbackReason).toBe('disabled');
            expect(disabledRes.Entries.map(e => e.Id)).toEqual(['builtin:view']);
        });

        it('instant FilterEntriesLocally supports multi-token queries across title, namespace, app, and description', () => {
            const local = FilterEntriesLocally(discoveredEntries, 'contracts legal');
            expect(local.Entries.map(e => e.Id)).toEqual(['ContractsPendingWidget']);
        });
    });
});
