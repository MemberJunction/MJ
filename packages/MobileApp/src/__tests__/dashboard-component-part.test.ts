import { describe, expect, it, vi, beforeEach } from 'vitest';
import { UUIDsEqual } from '@memberjunction/global';

const explorerState = vi.hoisted(() => ({
    dashboard: null as {
        ID: string;
        Name: string;
        Description: string | null;
        UIConfigDetails: string;
        Load: () => Promise<boolean>;
    } | null,
    partTypeRows: [] as Array<{ ID: string; Name: string }>,
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const original = await importOriginal<typeof import('@memberjunction/core')>();
    class Metadata {
        CurrentUser = { ID: 'user-mob-1' };
        get Entities() {
            return [];
        }
        EntityByName() {
            return undefined;
        }
        async GetEntityObject() {
            return explorerState.dashboard;
        }
    }
    class RunView {
        async RunView(params: { EntityName: string }) {
            if (params.EntityName === 'MJ: Dashboard Part Types') {
                return { Success: true, Results: explorerState.partTypeRows };
            }
            return { Success: true, Results: [] };
        }
    }
    class RunQuery {}
    return {
        ...original,
        Metadata,
        RunView,
        RunQuery,
    };
});

vi.mock('@memberjunction/core-entities', () => ({
    QueryEngine: {
        Instance: {
            Queries: [],
            ApprovedQueries: [],
        },
    },
}));

import {
    COMPONENT_PART_TYPE_ID,
    QUERY_PART_TYPE_ID,
} from '@memberjunction/dashboards-core';
import {
    BuildDashboardConfig,
    DeriveWidgetSizeClass,
    ParseDashboardConfig,
    ReadDashboardQueryIDs,
} from '@/dashboards/dashboard-config';
import { KindFromTypeName, kindFromTypeName, LoadDashboard } from '@/data/services/explorer';

describe('Dashboard Component Part & Card Grid Compatibility (AC-MOB-1)', () => {
    beforeEach(() => {
        explorerState.dashboard = null;
        explorerState.partTypeRows = [];
    });

    it('uses the canonical MJ Dashboard Part Type ID for Component parts', () => {
        expect(UUIDsEqual(COMPONENT_PART_TYPE_ID, 'd853c60e-b179-4b80-bff3-b3baf7a6559f')).toBe(true);
    });

    it('recognizes COMPONENT_PART_TYPE_ID and Component type name in KindFromTypeName / kindFromTypeName', () => {
        expect(KindFromTypeName('Component')).toBe('component');
        expect(kindFromTypeName('component')).toBe('component');
        expect(kindFromTypeName('Custom', COMPONENT_PART_TYPE_ID)).toBe('component');
        expect(kindFromTypeName('', COMPONENT_PART_TYPE_ID.toLowerCase())).toBe('component');
        expect(kindFromTypeName('SomethingElse')).toBe('unknown');
    });

    it('BuildDashboardConfig and ParseDashboardConfig round-trip Golden Layout Component panels', () => {
        const json = BuildDashboardConfig([
            { QueryID: 'q-100', Title: 'Pipeline Query' },
            {
                ComponentName: 'RevenuePulseWidget',
                ComponentNamespace: 'Sales',
                ComponentVersion: '1.2.0',
                PlacementID: 'place-rev-1',
                Props: { currency: 'USD', limit: 10 },
                Title: 'Revenue Pulse',
            },
        ]);

        const parsed = ParseDashboardConfig(json);
        expect(parsed.LayoutMode).toBe('golden-layout');
        expect(parsed.Panels).toHaveLength(2);
        expect(parsed.Panels[0]).toMatchObject({
            Kind: 'query',
            PartTypeID: QUERY_PART_TYPE_ID,
            Title: 'Pipeline Query',
        });
        expect(parsed.Panels[1]).toMatchObject({
            Id: 'place-rev-1',
            Kind: 'component',
            TypeName: 'Component',
            PartTypeID: COMPONENT_PART_TYPE_ID,
            Title: 'Revenue Pulse',
            Config: {
                type: 'Component',
                componentName: 'RevenuePulseWidget',
                componentNamespace: 'Sales',
                componentVersion: '1.2.0',
                props: { currency: 'USD', limit: 10 },
            },
        });

        const roundTripped = ReadDashboardQueryIDs(json);
        expect(roundTripped).toHaveLength(2);
        expect(roundTripped[1]).toMatchObject({
            Title: 'Revenue Pulse',
            ComponentName: 'RevenuePulseWidget',
            ComponentNamespace: 'Sales',
            ComponentVersion: '1.2.0',
            PlacementID: 'place-rev-1',
        });
    });

    it('BuildDashboardConfig emits Card Grid layout metadata and ParseDashboardConfig selects winning role + overrides', () => {
        const builtCardGrid = BuildDashboardConfig(
            [
                {
                    ComponentName: 'DealsTile',
                    PlacementID: 'p-deals',
                    ColSpan: 6,
                    RowSpan: 2,
                    Order: 1,
                    Title: 'Open Deals',
                },
            ],
            { LayoutMode: 'card-grid', Columns: 12, GapPx: 16, Surface: 'home' },
        );

        const parsedSimple = ParseDashboardConfig(builtCardGrid);
        expect(parsedSimple.LayoutMode).toBe('card-grid');
        expect(parsedSimple.CardGridColumns).toBe(12);
        expect(parsedSimple.Panels[0]).toMatchObject({
            Kind: 'component',
            PlacementId: 'p-deals',
            ColSpan: 6,
            RowSpan: 2,
            Surface: 'home',
        });

        // Multi-layer Card Grid with roleLayouts, locked placement, and user overrides
        const layeredConfig = JSON.stringify({
            layout: null,
            layoutMode: 'card-grid',
            cardGrid: {
                columns: 12,
                gapPx: 16,
                surface: 'dashboard',
                globalLayout: {
                    placements: [
                        {
                            placementId: 'global-1',
                            widgetRef: { componentName: 'GlobalSummary' },
                            colSpan: 4,
                            rowSpan: 1,
                            order: 0,
                        },
                    ],
                },
                roleLayouts: [
                    {
                        roleId: 'AAAA-1111',
                        priority: 10,
                        placements: [
                            {
                                placementId: 'exec-kpi',
                                title: 'Executive KPIs',
                                widgetRef: { compiledWidgetClassName: 'ExecKpiWidget' },
                                colSpan: 8,
                                rowSpan: 2,
                                order: 1,
                                locked: true,
                            },
                            {
                                placementId: 'exec-pipeline',
                                title: 'Pipeline Health',
                                widgetRef: { componentName: 'PipelineHealth', componentNamespace: 'CRM' },
                                colSpan: 4,
                                rowSpan: 1,
                                order: 2,
                            },
                            {
                                placementId: 'exec-hidden',
                                title: 'Hidden Widget',
                                widgetRef: { componentName: 'HiddenWidget' },
                                colSpan: 4,
                                rowSpan: 1,
                                order: 3,
                            },
                        ],
                    },
                ],
                userOverrides: {
                    placements: {
                        'exec-kpi': { placementId: 'exec-kpi', hidden: true, colSpan: 2 },
                        'exec-pipeline': { placementId: 'exec-pipeline', colSpan: 12, order: 0 },
                        'exec-hidden': { placementId: 'exec-hidden', hidden: false },
                    },
                },
            },
        });

        const parsedLayered = ParseDashboardConfig(layeredConfig, {
            UserRoleIds: ['aaaa-1111'], // Lowercase UUID vs uppercase in config
        });
        expect(parsedLayered.LayoutMode).toBe('card-grid');
        expect(parsedLayered.WinningScope).toBe('role');
        expect(parsedLayered.Panels).toHaveLength(3);
        // exec-pipeline moved to order 0 with colSpan 12; locked exec-kpi ignored hidden/resize override!
        expect(parsedLayered.Panels[0]).toMatchObject({
            PlacementId: 'exec-pipeline',
            ColSpan: 12,
            Kind: 'component',
        });
        expect(parsedLayered.Panels[1]).toMatchObject({
            PlacementId: 'exec-kpi',
            ColSpan: 8,
            RowSpan: 2,
            Locked: true,
            Kind: 'component',
            Config: { compiledWidgetClassName: 'ExecKpiWidget' },
        });
    });

    it('LoadDashboard maps COMPONENT_PART_TYPE_ID panels to component kind even without lookup rows and excludes from DesktopOnlyCount', async () => {
        explorerState.partTypeRows = [{ ID: QUERY_PART_TYPE_ID, Name: 'Query' }];
        explorerState.dashboard = {
            ID: 'dash-comp-1',
            Name: 'Mobile Widget Dashboard',
            Description: 'Includes component part',
            UIConfigDetails: JSON.stringify({
                layout: {
                    root: {
                        type: 'row',
                        content: [
                            {
                                type: 'component',
                                componentState: {
                                    id: 'comp-panel-1',
                                    title: 'Quota Tracker',
                                    partTypeId: COMPONENT_PART_TYPE_ID.toLowerCase(),
                                    config: { componentName: 'QuotaTracker' },
                                },
                            },
                        ],
                    },
                },
            }),
            Load: async () => true,
        };

        const loaded = await LoadDashboard('dash-comp-1');
        expect(loaded).not.toBeNull();
        expect(loaded?.Parts).toHaveLength(1);
        expect(loaded?.Parts[0]).toMatchObject({
            id: 'comp-panel-1',
            title: 'Quota Tracker',
            kind: 'component',
            typeName: 'Component',
        });
        expect(loaded?.DesktopOnlyCount).toBe(0);
    });

    it('Card Grid placements lacking explicit type and component refs fall back to Custom/unknown and count toward DesktopOnlyCount', async () => {
        const cardGridUnknownConfig = JSON.stringify({
            layout: null,
            layoutMode: 'card-grid',
            cardGrid: {
                columns: 12,
                gapPx: 16,
                globalLayout: {
                    placements: [
                        {
                            placementId: 'opaque-legacy-panel',
                            title: 'Legacy Custom Widget',
                            config: { customFlag: true },
                            colSpan: 6,
                            rowSpan: 1,
                            order: 0,
                        },
                        {
                            placementId: 'implicit-query-panel',
                            title: 'Pipeline Metrics',
                            config: { queryId: 'q-pipeline-1' },
                            colSpan: 6,
                            rowSpan: 1,
                            order: 1,
                        },
                        {
                            placementId: 'component-panel',
                            title: 'Valid Component',
                            widgetRef: { componentName: 'SalesPulse' },
                            colSpan: 6,
                            rowSpan: 1,
                            order: 2,
                        },
                    ],
                },
            },
        });

        const parsed = ParseDashboardConfig(cardGridUnknownConfig);
        expect(parsed.LayoutMode).toBe('card-grid');
        expect(parsed.Panels).toHaveLength(3);
        expect(parsed.Panels[0]).toMatchObject({
            PlacementId: 'opaque-legacy-panel',
            TypeName: 'Custom',
            Kind: 'unknown',
            PartTypeID: '',
        });
        expect(parsed.Panels[1]).toMatchObject({
            PlacementId: 'implicit-query-panel',
            TypeName: 'Query',
            Kind: 'query',
            PartTypeID: QUERY_PART_TYPE_ID,
        });
        expect(parsed.Panels[2]).toMatchObject({
            PlacementId: 'component-panel',
            TypeName: 'Component',
            Kind: 'component',
            PartTypeID: COMPONENT_PART_TYPE_ID,
        });

        explorerState.dashboard = {
            ID: 'dash-cardgrid-fallback',
            Name: 'Mixed Card Grid Dashboard',
            Description: 'Contains an unknown Card Grid panel',
            UIConfigDetails: cardGridUnknownConfig,
            Load: async () => true,
        };

        const loaded = await LoadDashboard('dash-cardgrid-fallback');
        expect(loaded).not.toBeNull();
        expect(loaded?.Parts.map((p) => p.kind)).toEqual(['unknown', 'query', 'component']);
        expect(loaded?.DesktopOnlyCount).toBe(1);
    });

    it('DeriveWidgetSizeClass maps Card Grid spans to canonical WidgetSizeClass tokens', () => {
        expect(DeriveWidgetSizeClass(3, 1)).toBe('sm');
        expect(DeriveWidgetSizeClass(4, 1)).toBe('md');
        expect(DeriveWidgetSizeClass(4, 2)).toBe('tall');
        expect(DeriveWidgetSizeClass(8, 1)).toBe('wide');
        expect(DeriveWidgetSizeClass(12, 2)).toBe('lg');
    });
});
