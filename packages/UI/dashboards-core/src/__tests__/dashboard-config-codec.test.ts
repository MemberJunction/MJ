import { describe, it, expect } from 'vitest';
import {
    ARTIFACT_PART_TYPE_ID,
    BUILT_IN_DASHBOARD_PART_TYPES,
    BuildDashboardConfig,
    COMPONENT_PART_TYPE_ID,
    DashboardPartTypeRegistry,
    IsBuiltInDataViewPartType,
    KindFromPartType,
    ParseDashboardConfig,
    PartTypeIdForKind,
    PartTypeNameForKind,
    QUERY_PART_TYPE_ID,
    ReadDashboardPanelSpecs,
    ReadDashboardQueryIDs,
    VIEW_PART_TYPE_ID,
    WEB_URL_PART_TYPE_ID,
} from '../index.js';

const ROLE_OPS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const ROLE_EXEC = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

describe('@memberjunction/dashboards-core: config codec & part-type registry', () => {
    describe('DashboardPartTypeRegistry & kind helpers', () => {
        it('recognizes all built-in part types by ID (case-insensitive) and by name', () => {
            expect(BUILT_IN_DASHBOARD_PART_TYPES.length).toBe(5);
            expect(KindFromPartType('', COMPONENT_PART_TYPE_ID.toLowerCase())).toBe('component');
            expect(KindFromPartType('', QUERY_PART_TYPE_ID.toUpperCase())).toBe('query');
            expect(KindFromPartType('', ARTIFACT_PART_TYPE_ID)).toBe('artifact');
            expect(KindFromPartType('', VIEW_PART_TYPE_ID)).toBe('view');
            expect(KindFromPartType('', WEB_URL_PART_TYPE_ID)).toBe('weburl');
            expect(KindFromPartType('Web URL')).toBe('weburl');
            expect(KindFromPartType('CustomType')).toBe('unknown');

            expect(PartTypeIdForKind('component')).toBe(COMPONENT_PART_TYPE_ID);
            expect(PartTypeNameForKind('weburl')).toBe('WebURL');
            expect(IsBuiltInDataViewPartType('Query')).toBe(true);
            expect(IsBuiltInDataViewPartType('Component')).toBe(false);
        });

        it('supports registering custom part types and resolving by UUID or name', () => {
            const registry = new DashboardPartTypeRegistry();
            registry.Register({
                Id: 'CCCCCCCC-CCCC-CCCC-CCCC-CCCCCCCCCCCC',
                Name: 'MetricsTile',
                Kind: 'component',
                DefaultIcon: 'fa-solid fa-gauge',
                IsBuiltInDataView: false,
            });
            expect(registry.FindById('cccccccc-cccc-cccc-cccc-cccccccccccc')?.Name).toBe('MetricsTile');
            expect(registry.FindByName('metricstile')?.DefaultIcon).toBe('fa-solid fa-gauge');
            expect(registry.ResolveKind('MetricsTile')).toBe('component');
            expect(registry.ListAll().length).toBe(6);
        });
    });

    describe('Golden Layout BuildDashboardConfig / ParseDashboardConfig round-trip', () => {
        it('builds and parses Golden Layout JSON with Query, Artifact, View, WebURL, and Component panels', () => {
            const json = BuildDashboardConfig([
                { QueryID: 'q-1', Title: 'Pipeline Query' },
                { ArtifactID: 'a-1', Title: 'Quarterly Brief' },
                {
                    ComponentName: 'NorthstarSummary',
                    ComponentNamespace: 'northstar',
                    ComponentVersion: '1.2.0',
                    Props: { limit: 10 },
                    PlacementID: 'summary-card',
                    Title: 'Summary',
                },
            ]);

            const parsed = ParseDashboardConfig(json);
            expect(parsed.LayoutMode).toBe('golden-layout');
            expect(parsed.Panels).toHaveLength(3);
            expect(parsed.Panels[0]).toMatchObject({ Kind: 'query', PartTypeID: QUERY_PART_TYPE_ID, Title: 'Pipeline Query' });
            expect(parsed.Panels[1]).toMatchObject({ Kind: 'artifact', PartTypeID: ARTIFACT_PART_TYPE_ID, Title: 'Quarterly Brief' });
            expect(parsed.Panels[2]).toMatchObject({
                Id: 'summary-card',
                Kind: 'component',
                PartTypeID: COMPONENT_PART_TYPE_ID,
                Title: 'Summary',
            });

            const specs = ReadDashboardPanelSpecs(json);
            expect(specs).toHaveLength(3);
            expect(specs[2]).toMatchObject({
                ComponentName: 'NorthstarSummary',
                ComponentNamespace: 'northstar',
                ComponentVersion: '1.2.0',
                PlacementID: 'summary-card',
                Props: { limit: 10 },
            });
            expect(ReadDashboardQueryIDs(json)).toEqual(specs);
        });

        it('handles malformed, empty, and non-object JSON gracefully without throwing', () => {
            expect(ParseDashboardConfig(null)).toEqual({ LayoutMode: 'golden-layout', Panels: [] });
            expect(ParseDashboardConfig('')).toEqual({ LayoutMode: 'golden-layout', Panels: [] });
            expect(ParseDashboardConfig('{bad json')).toEqual({ LayoutMode: 'golden-layout', Panels: [] });
            expect(ParseDashboardConfig('[1, 2, 3]')).toEqual({ LayoutMode: 'golden-layout', Panels: [] });
        });
    });

    describe('Card Grid BuildDashboardConfig / ParseDashboardConfig with roleLayouts & userOverrides', () => {
        it('round-trips Card Grid dashboards with role selection, tie-breaking, and user overrides', () => {
            const built = BuildDashboardConfig(
                [
                    { ComponentName: 'RevenueCard', PlacementID: 'rev', ColSpan: 6, RowSpan: 1, Order: 1, Title: 'Revenue' },
                    { QueryID: 'q-99', PlacementID: 'q99', ColSpan: 6, RowSpan: 2, Order: 2, Title: 'Top Accounts' },
                ],
                { LayoutMode: 'card-grid', Columns: 12, GapPx: 20, Surface: 'home' },
            );

            const parsedDefault = ParseDashboardConfig(built);
            expect(parsedDefault.LayoutMode).toBe('card-grid');
            expect(parsedDefault.CardGridColumns).toBe(12);
            expect(parsedDefault.CardGridGapPx).toBe(20);
            expect(parsedDefault.WinningScope).toBe('global');
            expect(parsedDefault.Panels.map(p => p.PlacementId)).toEqual(['rev', 'q99']);
            expect(parsedDefault.Panels[0].Kind).toBe('component');
            expect(parsedDefault.Panels[1].Kind).toBe('query');

            // Layered Card Grid with roleLayouts + locked placements + userOverrides
            const layeredJson = JSON.stringify({
                layout: null,
                layoutMode: 'card-grid',
                cardGrid: {
                    columns: 12,
                    gapPx: 16,
                    globalLayout: {
                        placements: [
                            { placementId: 'global-1', widgetRef: { componentName: 'GlobalWidget' }, colSpan: 12, rowSpan: 1, order: 1 },
                        ],
                    },
                    roleLayouts: [
                        {
                            roleId: ROLE_EXEC.toUpperCase(),
                            priority: 20,
                            placements: [
                                { placementId: 'exec-locked', widgetRef: { componentName: 'ExecBanner' }, colSpan: 12, rowSpan: 1, order: 1, locked: true },
                                { placementId: 'exec-kpi', widgetRef: { componentName: 'ExecKpi' }, colSpan: 4, rowSpan: 1, order: 2, locked: false },
                                { placementId: 'exec-hidden', widgetRef: { componentName: 'ExecHidden' }, colSpan: 4, rowSpan: 1, order: 3, locked: false },
                            ],
                        },
                        {
                            roleId: ROLE_OPS,
                            priority: 5,
                            placements: [
                                { placementId: 'ops-only', widgetRef: { componentName: 'OpsWidget' }, colSpan: 6, rowSpan: 1, order: 1 },
                            ],
                        },
                    ],
                },
            });

            const parsedForExec = ParseDashboardConfig(layeredJson, {
                UserRoleIds: [ROLE_OPS, ROLE_EXEC.toLowerCase()],
                UserOverrides: {
                    placements: {
                        'exec-locked': { placementId: 'exec-locked', hidden: true, colSpan: 3 },
                        'exec-kpi': { placementId: 'exec-kpi', colSpan: 8, order: 0 },
                        'exec-hidden': { placementId: 'exec-hidden', hidden: true },
                    },
                },
            });

            expect(parsedForExec.WinningScope).toBe('role');
            expect(parsedForExec.WinningRoleId).toBe(ROLE_EXEC);
            expect(parsedForExec.Panels.map(p => p.PlacementId)).toEqual(['exec-kpi', 'exec-locked']);
            expect(parsedForExec.Panels[0].ColSpan).toBe(8);
            expect(parsedForExec.Panels[1].ColSpan).toBe(12); // locked preserved
        });

        it('preserves MobileApp ReadDashboardQueryIDs filtering, override titles, addedPlacements-only overrides, and explicit UserOverrides: null', () => {
            const glWithWebUrlAndView = JSON.stringify({
                layout: {
                    root: {
                        type: 'column',
                        content: [
                            { type: 'component', componentState: { title: 'A web page', config: { type: 'WebURL', url: 'https://example.com' } } },
                            { type: 'component', componentState: { title: 'Entity Grid', config: { type: 'View', viewId: 'V-1' } } },
                            { type: 'component', componentState: { title: 'Runs', config: { type: 'Query', queryId: 'Q-9' } } },
                        ],
                    },
                },
            });
            expect(ReadDashboardQueryIDs(glWithWebUrlAndView)).toEqual([{ QueryID: 'Q-9', Title: 'Runs' }]);
            expect(ReadDashboardPanelSpecs(glWithWebUrlAndView)).toEqual([
                { Url: 'https://example.com', Title: 'A web page' },
                { ViewID: 'V-1', Title: 'Entity Grid' },
                { QueryID: 'Q-9', Title: 'Runs' },
            ]);

            const cgJson = JSON.stringify({
                layout: null,
                layoutMode: 'card-grid',
                cardGrid: {
                    columns: 12,
                    surface: 'home',
                    globalLayout: {
                        placements: [
                            {
                                placementId: 'p1',
                                title: 'Base Title',
                                widgetRef: { componentName: 'KpiCard' },
                                colSpan: 4,
                                rowSpan: 2,
                                order: 1,
                                locked: false,
                            },
                        ],
                    },
                    userOverrides: {
                        placements: { p1: { placementId: 'p1', hidden: true } },
                    },
                },
            });

            // Explicit UserOverrides: null must suppress embedded userOverrides
            const withoutOverrides = ParseDashboardConfig(cgJson, { UserOverrides: null });
            expect(withoutOverrides.Panels).toHaveLength(1);
            expect(withoutOverrides.Panels[0]?.Title).toBe('Base Title');

            // Override title/icon/heightPx/startNewRow/layoutWidth must survive ParseDashboardConfig
            const withTitleOverride = ParseDashboardConfig(cgJson, {
                UserOverrides: {
                    layoutWidth: 'full',
                    placements: {
                        p1: {
                            placementId: 'p1',
                            title: 'Renamed KPI',
                            icon: 'fa-solid fa-star',
                            heightPx: 288,
                            startNewRow: true,
                        },
                    },
                },
            });
            expect(withTitleOverride.Panels[0]?.Title).toBe('Renamed KPI');

            // addedPlacements-only payload (without placements key) must survive ParseDashboardConfig
            const withAddedOnly = ParseDashboardConfig(cgJson, {
                UserOverrides: {
                    addedPlacements: [
                        {
                            placementId: 'user-p2',
                            title: 'User Added Card',
                            widgetRef: { componentName: 'CustomTile' },
                            colSpan: 6,
                            rowSpan: 1,
                            order: 2,
                        },
                    ],
                },
            });
            expect(withAddedOnly.Panels.map(p => p.PlacementId)).toEqual(['p1', 'user-p2']);
            expect(withAddedOnly.Panels[1]?.Title).toBe('User Added Card');

            // ReadDashboardPanelSpecs preserves Card Grid geometry/placement metadata across part types
            const cardGridAllParts = BuildDashboardConfig(
                [
                    { QueryID: 'q-1', PlacementID: 'cg-q1', ColSpan: 6, RowSpan: 2, Order: 1, Locked: true, Surface: 'home', Title: 'Pipeline' },
                    { ViewID: 'v-1', PlacementID: 'cg-v1', ColSpan: 6, RowSpan: 1, Order: 2, Locked: false, Surface: 'home', Title: 'Accounts' },
                    { Url: 'https://example.com', PlacementID: 'cg-w1', ColSpan: 12, RowSpan: 2, Order: 3, Locked: false, Surface: 'home', Title: 'Docs' },
                ],
                { LayoutMode: 'card-grid', Columns: 12, Surface: 'home' },
            );
            expect(ReadDashboardPanelSpecs(cardGridAllParts)).toEqual([
                { QueryID: 'q-1', PlacementID: 'cg-q1', ColSpan: 6, RowSpan: 2, Order: 1, Locked: true, Surface: 'home', Title: 'Pipeline' },
                { ViewID: 'v-1', PlacementID: 'cg-v1', ColSpan: 6, RowSpan: 1, Order: 2, Locked: false, Surface: 'home', Title: 'Accounts' },
                { Url: 'https://example.com', PlacementID: 'cg-w1', ColSpan: 12, RowSpan: 2, Order: 3, Locked: false, Surface: 'home', Title: 'Docs' },
            ]);
            expect(ReadDashboardQueryIDs(cardGridAllParts)).toEqual([
                { QueryID: 'q-1', Title: 'Pipeline' },
            ]);
        });
    });
});
