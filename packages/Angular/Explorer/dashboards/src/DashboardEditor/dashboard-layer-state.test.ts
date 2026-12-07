import '@angular/compiler';
import { describe, expect, it } from 'vitest';
import type { CardGridLayoutConfig, CardGridUserOverrides, WidgetDiscoveryMetadata } from '@memberjunction/ng-dashboard-viewer';
import {
    AddWidgetToBaseLayout,
    BuildDashboardRoleOptions,
    BuildDefaultCardGridConfig,
    ComputeOverrideBreakdown,
    CreateRoleLayoutFromGlobal,
    DEFAULT_ROLE_LAYOUT_PRIORITY,
    DeleteRoleLayout,
    EnsureCardGridGlobalLayout,
    HasAnyCardGridPlacements,
    ListLayerPlacements,
    RemoveBasePlacement,
    ReorderBasePlacements,
    ResizeBasePlacement,
    ResolveTargetLayerLayoutWidth,
    ResolveWinningRoleName,
    ROLE_LAYOUT_PRIORITY_STEP,
    SetBaseLayerLayoutWidth,
    ToggleBasePlacementLock,
    UpdateRoleLayoutPriority,
} from './dashboard-layer-state';

const ROLE_SALES_ID = '11111111-1111-1111-1111-111111111111';
const ROLE_EXEC_ID = '22222222-2222-2222-2222-222222222222';
const ROLE_SUPPORT_ID = '33333333-3333-3333-3333-333333333333';

function sampleCardGrid(): CardGridLayoutConfig {
    return {
        columns: 12,
        gapPx: 16,
        surface: 'dashboard',
        globalLayout: {
            columns: 12,
            gapPx: 16,
            placements: [
                {
                    placementId: 'p-kpi',
                    widgetRef: { componentName: 'KpiSummary' },
                    title: 'KPI Summary',
                    icon: 'fa-solid fa-chart-line',
                    colSpan: 6,
                    rowSpan: 1,
                    order: 1,
                    locked: false,
                },
                {
                    placementId: 'p-mandatory',
                    widgetRef: { compiledWidgetClassName: 'ComplianceBannerWidget' },
                    title: 'Compliance Notice',
                    icon: 'fa-solid fa-shield-halved',
                    colSpan: 12,
                    rowSpan: 1,
                    order: 2,
                    locked: true,
                },
                {
                    placementId: 'p-activity',
                    widgetRef: { componentName: 'RecentActivity' },
                    title: 'Recent Activity',
                    icon: 'fa-solid fa-clock',
                    colSpan: 6,
                    rowSpan: 1,
                    order: 3,
                    locked: false,
                },
            ],
        },
        roleLayouts: [
            {
                roleId: ROLE_SALES_ID,
                roleName: 'Sales',
                priority: 120,
                columns: 12,
                gapPx: 16,
                placements: [
                    {
                        placementId: 'p-pipeline',
                        widgetRef: { componentName: 'SalesPipeline' },
                        title: 'Sales Pipeline',
                        colSpan: 8,
                        rowSpan: 2,
                        order: 1,
                        locked: false,
                    },
                ],
            },
        ],
    };
}

const SAMPLE_WIDGET: WidgetDiscoveryMetadata = {
    WidgetId: 'analytics/ForecastChart',
    Name: 'ForecastChart',
    Namespace: 'analytics',
    Version: '1.0.0',
    Title: 'Forecast Chart',
    Description: 'Quarterly revenue forecast',
    Icon: 'fa-solid fa-chart-area',
    Kind: 'runtime-spec',
    Language: 'tsx',
    SupportedSurfaces: ['dashboard'],
    DefaultColSpan: 6,
    DefaultRowSpan: 2,
};

describe('dashboard-layer-state', () => {
    describe('ComputeOverrideBreakdown', () => {
        it('returns empty breakdown when there are no overrides', () => {
            const breakdown = ComputeOverrideBreakdown(sampleCardGrid(), { placements: {} });
            expect(breakdown).toEqual({
                TotalCount: 0,
                HiddenCount: 0,
                ReorderedCount: 0,
                ResizedCount: 0,
                AddedCount: 0,
                ConfiguredCount: 0,
                HasCustomizations: false,
            });
        });

        it('counts hidden, resized, reordered, and added overrides while ignoring locked placements and no-op order stamps', () => {
            const overrides: CardGridUserOverrides = {
                placements: {
                    'p-kpi': { placementId: 'p-kpi', colSpan: 8, order: 1 }, // resized only (order === base order 1)
                    'p-mandatory': { placementId: 'p-mandatory', hidden: true, colSpan: 4 }, // locked -> ignored
                    'p-activity': { placementId: 'p-activity', hidden: true }, // hidden
                },
                addedPlacements: [
                    {
                        placementId: 'user-widget-forecast',
                        widgetRef: { componentName: 'ForecastChart' },
                        title: 'Forecast',
                        colSpan: 6,
                        rowSpan: 1,
                        order: 4,
                        locked: false,
                    },
                ],
            };

            const breakdown = ComputeOverrideBreakdown(sampleCardGrid(), overrides);
            expect(breakdown.HiddenCount).toBe(1);
            expect(breakdown.ResizedCount).toBe(1);
            expect(breakdown.ReorderedCount).toBe(0);
            expect(breakdown.AddedCount).toBe(1);
            expect(breakdown.TotalCount).toBe(3);
            expect(breakdown.HasCustomizations).toBe(true);
        });

        it('evaluates overrides against the winning role base layout when user belongs to that role', () => {
            const overrides: CardGridUserOverrides = {
                placements: {
                    'p-pipeline': { placementId: 'p-pipeline', colSpan: 12, order: 2 },
                },
            };

            const breakdown = ComputeOverrideBreakdown(sampleCardGrid(), overrides, [ROLE_SALES_ID]);
            expect(breakdown.ResizedCount).toBe(1);
            expect(breakdown.ReorderedCount).toBe(1);
            expect(breakdown.TotalCount).toBe(1); // single modified placement
            expect(breakdown.HasCustomizations).toBe(true);
        });
    });

    describe('Role layout lifecycle (create, priority, delete)', () => {
        it('CreateRoleLayoutFromGlobal deep-copies globalLayout placements with incremented priority', () => {
            const base = sampleCardGrid();
            const updated = CreateRoleLayoutFromGlobal(base, ROLE_EXEC_ID, 'Executives');

            expect(updated.roleLayouts).toHaveLength(2);
            const execLayout = updated.roleLayouts?.find(rl => rl.roleId === ROLE_EXEC_ID);
            expect(execLayout).toBeDefined();
            expect(execLayout?.roleName).toBe('Executives');
            expect(execLayout?.priority).toBe(120 + ROLE_LAYOUT_PRIORITY_STEP);
            expect(execLayout?.placements).toHaveLength(3);
            // Deep copy — mutating new layout does not mutate original
            execLayout!.placements[0].title = 'Changed';
            expect(base.globalLayout?.placements[0].title).toBe('KPI Summary');
        });

        it('CreateRoleLayoutFromGlobal uses DEFAULT_ROLE_LAYOUT_PRIORITY when creating the first role layout', () => {
            const empty = BuildDefaultCardGridConfig(null);
            const updated = CreateRoleLayoutFromGlobal(empty, ROLE_EXEC_ID, 'Executives');
            expect(updated.roleLayouts?.[0].priority).toBe(DEFAULT_ROLE_LAYOUT_PRIORITY);
        });

        it('UpdateRoleLayoutPriority updates only the targeted role layout', () => {
            const updated = UpdateRoleLayoutPriority(sampleCardGrid(), ROLE_SALES_ID, 250);
            expect(updated.roleLayouts?.[0].priority).toBe(250);
        });

        it('DeleteRoleLayout removes the targeted role layout and omits empty roleLayouts array', () => {
            const updated = DeleteRoleLayout(sampleCardGrid(), ROLE_SALES_ID);
            expect(updated.roleLayouts).toBeUndefined();
        });
    });

    describe('Base placement mutations (lock, reorder, resize, add, remove)', () => {
        it('ToggleBasePlacementLock flips locked on Org Default and Role Layout independently', () => {
            const base = sampleCardGrid();
            const lockedGlobal = ToggleBasePlacementLock(base, 'global', null, 'p-kpi');
            expect(lockedGlobal.globalLayout?.placements.find(p => p.placementId === 'p-kpi')?.locked).toBe(true);
            expect(base.globalLayout?.placements.find(p => p.placementId === 'p-kpi')?.locked).toBe(false);

            const unlockedGlobal = ToggleBasePlacementLock(lockedGlobal, 'global', null, 'p-mandatory');
            expect(unlockedGlobal.globalLayout?.placements.find(p => p.placementId === 'p-mandatory')?.locked).toBe(false);

            const lockedRole = ToggleBasePlacementLock(base, 'role', ROLE_SALES_ID, 'p-pipeline');
            expect(lockedRole.roleLayouts?.[0].placements[0].locked).toBe(true);
        });

        it('ReorderBasePlacements updates order values and sorts placements deterministically', () => {
            const updated = ReorderBasePlacements(sampleCardGrid(), 'global', null, ['p-activity', 'p-kpi', 'p-mandatory']);
            expect(updated.globalLayout?.placements.map(p => [p.placementId, p.order])).toEqual([
                ['p-activity', 1],
                ['p-kpi', 2],
                ['p-mandatory', 3],
            ]);
        });

        it('ResizeBasePlacement clamps colSpan and persists optional rowSpan while preserving existing rowSpan when omitted', () => {
            const resized = ResizeBasePlacement(sampleCardGrid(), 'global', null, 'p-kpi', 99, 3);
            const kpi = resized.globalLayout?.placements.find(p => p.placementId === 'p-kpi');
            expect(kpi?.colSpan).toBe(12);
            expect(kpi?.rowSpan).toBe(3);

            // Omitting rowSpan preserves existing rowSpan
            const resizedColOnly = ResizeBasePlacement(resized, 'global', null, 'p-kpi', 8);
            const kpiAfter = resizedColOnly.globalLayout?.placements.find(p => p.placementId === 'p-kpi');
            expect(kpiAfter?.colSpan).toBe(8);
            expect(kpiAfter?.rowSpan).toBe(3);

            // Clamps invalid rowSpan (< 1) to 1 on role layout
            const resizedMin = ResizeBasePlacement(sampleCardGrid(), 'role', ROLE_SALES_ID, 'p-pipeline', 0, 0);
            expect(resizedMin.roleLayouts?.[0].placements[0].colSpan).toBe(1);
            expect(resizedMin.roleLayouts?.[0].placements[0].rowSpan).toBe(1);
        });

        it('AddWidgetToBaseLayout appends unique placement IDs and respects target role existence', () => {
            const addedGlobal = AddWidgetToBaseLayout(sampleCardGrid(), 'global', null, SAMPLE_WIDGET);
            expect(addedGlobal.Placement?.placementId).toBe('widget-analytics-forecastchart');
            expect(addedGlobal.CardGrid.globalLayout?.placements).toHaveLength(4);

            const addedSecond = AddWidgetToBaseLayout(addedGlobal.CardGrid, 'global', null, SAMPLE_WIDGET);
            expect(addedSecond.Placement?.placementId).toBe('widget-analytics-forecastchart-2');

            // Refuses adding to a role that has no custom layout yet
            const refusedRole = AddWidgetToBaseLayout(sampleCardGrid(), 'role', ROLE_SUPPORT_ID, SAMPLE_WIDGET);
            expect(refusedRole.Placement).toBeNull();
        });

        it('RemoveBasePlacement removes placement cleanly', () => {
            const updated = RemoveBasePlacement(sampleCardGrid(), 'global', null, 'p-activity');
            expect(updated.globalLayout?.placements.map(p => p.placementId)).toEqual(['p-kpi', 'p-mandatory']);
        });
    });

    describe('Role options, listing, and normalization helpers', () => {
        it('BuildDashboardRoleOptions sorts custom role layouts first by descending priority, then inheriting roles alphabetically', () => {
            const options = BuildDashboardRoleOptions(sampleCardGrid(), [
                { ID: ROLE_SUPPORT_ID, Name: 'Support' },
                { ID: ROLE_EXEC_ID, Name: 'Executives' },
                { ID: ROLE_SALES_ID, Name: 'Sales' },
            ]);
            expect(options.map(o => [o.RoleName, o.HasCustomLayout, o.Priority])).toEqual([
                ['Sales', true, 120],
                ['Executives', false, DEFAULT_ROLE_LAYOUT_PRIORITY],
                ['Support', false, DEFAULT_ROLE_LAYOUT_PRIORITY],
            ]);
        });

        it('ResolveWinningRoleName resolves from roleLayouts, then lookup rows, then ID fallback', () => {
            expect(ResolveWinningRoleName(sampleCardGrid(), ROLE_SALES_ID)).toBe('Sales');
            expect(ResolveWinningRoleName(sampleCardGrid(), ROLE_EXEC_ID, [{ ID: ROLE_EXEC_ID, Name: 'Executives' }])).toBe('Executives');
            expect(ResolveWinningRoleName(sampleCardGrid(), ROLE_SUPPORT_ID)).toBe(ROLE_SUPPORT_ID);
            expect(ResolveWinningRoleName(sampleCardGrid(), null)).toBeNull();
        });

        it('EnsureCardGridGlobalLayout migrates legacy top-level placements into globalLayout', () => {
            const legacy: CardGridLayoutConfig = {
                placements: [
                    { placementId: 'legacy-1', widgetRef: { componentName: 'CardA' }, colSpan: 6, rowSpan: 1, order: 1 },
                ],
            };
            const normalized = EnsureCardGridGlobalLayout(legacy);
            expect(normalized.globalLayout?.placements).toHaveLength(1);
            expect(normalized.globalLayout?.placements[0].placementId).toBe('legacy-1');
            expect(HasAnyCardGridPlacements(normalized)).toBe(true);
            expect(HasAnyCardGridPlacements(BuildDefaultCardGridConfig(null))).toBe(false);
        });

        it('ListLayerPlacements lists lock state for base layers and hidden/added state for personal layer', () => {
            const globalItems = ListLayerPlacements(sampleCardGrid(), 'global', null);
            expect(globalItems.map(i => [i.PlacementId, i.Locked])).toEqual([
                ['p-kpi', false],
                ['p-mandatory', true],
                ['p-activity', false],
            ]);

            const personalItems = ListLayerPlacements(sampleCardGrid(), 'personal', null, {
                placements: { 'p-activity': { placementId: 'p-activity', hidden: true } },
            });
            expect(personalItems.find(i => i.PlacementId === 'p-activity')?.Hidden).toBe(true);
            expect(personalItems.find(i => i.PlacementId === 'p-mandatory')?.Locked).toBe(true);
        });

        it('ResizeBasePlacement persists explicit 48px heightPx and resets to Auto on null, and ComputeOverrideBreakdown tracks height overrides', () => {
            const resized = ResizeBasePlacement(sampleCardGrid(), 'global', null, 'p-kpi', 9, 6, 480);
            const kpi = resized.globalLayout?.placements.find(p => p.placementId === 'p-kpi');
            expect(kpi?.colSpan).toBe(9);
            expect(kpi?.heightPx).toBe(480);

            const resetAuto = ResizeBasePlacement(resized, 'global', null, 'p-kpi', 9, 1, null);
            const kpiReset = resetAuto.globalLayout?.placements.find(p => p.placementId === 'p-kpi');
            expect(kpiReset?.heightPx).toBeUndefined();
            expect(kpiReset?.rowSpan).toBe(1);

            const breakdown = ComputeOverrideBreakdown(sampleCardGrid(), {
                placements: {
                    'p-kpi': { placementId: 'p-kpi', heightPx: 384 },
                },
            });
            expect(breakdown.ResizedCount).toBe(1);
            expect(breakdown.HasCustomizations).toBe(true);
        });

        it('SetBaseLayerLayoutWidth updates Org Default & Role layouts, ResolveTargetLayerLayoutWidth reads active layer, and ComputeOverrideBreakdown tracks width overrides', () => {
            const withGlobalFull = SetBaseLayerLayoutWidth(sampleCardGrid(), 'global', null, 'full');
            expect(withGlobalFull.layoutWidth).toBe('full');
            expect(withGlobalFull.globalLayout?.layoutWidth).toBe('full');
            expect(ResolveTargetLayerLayoutWidth(withGlobalFull, 'global', null)).toBe('full');

            const withRoleStandard = SetBaseLayerLayoutWidth(withGlobalFull, 'role', ROLE_SALES_ID, 'standard');
            expect(ResolveTargetLayerLayoutWidth(withRoleStandard, 'role', ROLE_SALES_ID)).toBe('standard');
            expect(ResolveTargetLayerLayoutWidth(withRoleStandard, 'personal', null, { placements: {} }, [ROLE_SALES_ID])).toBe('standard');

            const widthBreakdown = ComputeOverrideBreakdown(sampleCardGrid(), { placements: {}, layoutWidth: 'full' });
            expect(widthBreakdown.WidthOverridden).toBe(true);
            expect(widthBreakdown.TotalCount).toBe(1);
            expect(widthBreakdown.HasCustomizations).toBe(true);
        });
    });
});
