import { describe, expect, it, vi } from 'vitest';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import {
    AddCardGridUserPart,
    AddCardGridUserWidget,
    ApplyCardGridPlacementOverride,
    ApplyCardGridReorderOrder,
    CARD_GRID_MAX_HEIGHT_ROWS,
    CARD_GRID_MIN_COL_SPAN,
    CARD_GRID_MIN_HEIGHT_ROWS,
    CARD_GRID_RESIZE_SNAP_SPANS,
    CardGridLayoutConfig,
    CardGridUserOverrides,
    CardGridValidationContext,
    ClearCardGridUserOverrides,
    ComputeAutoFitColSpanForBesideDrop,
    ComputeEdgeAutoScrollDelta,
    ComputeLandingZoneRenderIndex,
    ComputeMicroRowSpanFromHeightPx,
    ComputeReorderedPlacementIds,
    ComputeRowRebalanceColSpans,
    ComputeStartNewRowForDrop,
    DEFAULT_CARD_GRID_ROW_UNIT_PX,
    DEFAULT_DATA_VIEW_COL_SPAN,
    DEFAULT_DATA_VIEW_HEIGHT_PX,
    FormatColSpanLabel,
    FormatPlacementDimensionsLabel,
    GetCardGridResizeSnapSpans,
    IsBuiltInDataViewPartType,
    LoadCardGridUserOverrides,
    MAX_CARD_GRID_HEIGHT_PX,
    MIN_CARD_GRID_HEIGHT_PX,
    NormalizeCardGridHeightPx,
    RemoveCardGridUserWidget,
    ResetCardGridToDefault,
    ResolveGridDropTargetFromPoint,
    ResolveLayeredCardGridLayout,
    ResolvePlacementSizeClass,
    SaveCardGridUserOverrides,
    SetCardGridUserLayoutWidth,
    SnapColSpanFromRatio,
    SnapColSpanFromWidth,
    SnapHeightPx,
    SnapRowSpanFromHeight,
    StepColSpanPreset,
    StepHeightPx,
    StepRowSpanPreset,
    UpdateCardGridUserPlacementConfig,
    ValidateCardGridLayout,
} from '../card-grid-layout';
import { ResolveDashboardLayoutMode } from '../dashboard-types';
import { WidgetDiscoveryMetadata, WidgetUserSettingsStore } from '../widget-discovery';

const ROLE_EXEC_UPPER = '11111111-1111-4111-8111-111111111111';
const ROLE_EXEC_LOWER = '11111111-1111-4111-8111-111111111111'.toLowerCase();
const ROLE_SALES = '22222222-2222-4222-8222-222222222222';
const ROLE_ANALYST = '33333333-3333-4333-8333-333333333333';

function createMockUserInfoStore(initial: Record<string, string> = {}): WidgetUserSettingsStore {
    const map = new Map<string, string>(Object.entries(initial));
    return {
        Config: vi.fn(async () => undefined),
        GetSetting: vi.fn((key: string) => map.get(key)),
        SetSetting: vi.fn(async (key: string, value: string) => {
            map.set(key, value);
            return true;
        }),
        SetSettingDebounced: vi.fn((key: string, value: string) => {
            map.set(key, value);
        }),
        DeleteSetting: vi.fn(async (key: string) => {
            map.delete(key);
            return true;
        }),
        FlushPendingSettings: vi.fn(async () => undefined),
    };
}

describe('ResolveDashboardLayoutMode', () => {
    it('defaults to golden-layout when layoutMode is omitted and preserves card-grid when configured', () => {
        expect(ResolveDashboardLayoutMode(null)).toBe('golden-layout');
        expect(ResolveDashboardLayoutMode({ layout: null, settings: { theme: 'light', showHeaders: true, enablePopout: false, enableMaximize: true, enableDragDrop: true, enableResize: true } })).toBe('golden-layout');
        expect(ResolveDashboardLayoutMode({ layout: null, layoutMode: 'card-grid', settings: { theme: 'light', showHeaders: true, enablePopout: false, enableMaximize: true, enableDragDrop: true, enableResize: true } })).toBe('card-grid');
    });
});

describe('ResolveLayeredCardGridLayout', () => {
    const layeredConfig: CardGridLayoutConfig = {
        columns: 12,
        gapPx: 16,
        surface: 'dashboard',
        globalLayout: {
            placements: [
                {
                    placementId: 'global-1',
                    widgetRef: { componentName: 'GlobalSummary' },
                    colSpan: 6,
                    rowSpan: 2,
                    order: 1,
                },
            ],
        },
        roleLayouts: [
            {
                roleId: ROLE_SALES,
                roleName: 'Sales',
                priority: 10,
                placements: [
                    {
                        placementId: 'sales-only',
                        widgetRef: { componentName: 'SalesPipeline' },
                        colSpan: 6,
                        rowSpan: 2,
                        order: 1,
                    },
                ],
            },
            {
                roleId: ROLE_EXEC_UPPER,
                roleName: 'Executive',
                priority: 100,
                columns: 12,
                placements: [
                    {
                        placementId: 'exec-kpi',
                        widgetRef: { compiledWidgetClassName: 'ExecKpiWidget' },
                        colSpan: 4,
                        rowSpan: 1,
                        order: 1,
                        locked: true,
                        config: { props: { mode: 'strict' } },
                    },
                    {
                        placementId: 'exec-revenue',
                        widgetRef: { componentName: 'RevenueWidget' },
                        colSpan: 8,
                        rowSpan: 2,
                        order: 2,
                        locked: false,
                        config: { props: { currency: 'USD' } },
                    },
                    {
                        placementId: 'exec-pipeline',
                        widgetRef: { componentName: 'PipelineWidget' },
                        colSpan: 4,
                        rowSpan: 1,
                        order: 3,
                    },
                ],
            },
        ],
    };

    it('selects the single highest-priority matching role layout without merging lower-priority roles or global placements', () => {
        const resolved = ResolveLayeredCardGridLayout(layeredConfig, {
            userRoleIds: [ROLE_SALES, ROLE_EXEC_LOWER], // case-insensitive UUID match
        });

        expect(resolved.WinningScope).toBe('role');
        expect(resolved.WinningRoleId).toBe(ROLE_EXEC_UPPER);
        expect(resolved.Placements.map(p => p.placementId)).toEqual([
            'exec-kpi',
            'exec-revenue',
            'exec-pipeline',
        ]);
        expect(resolved.Placements.some(p => p.placementId === 'sales-only')).toBe(false);
        expect(resolved.Placements.some(p => p.placementId === 'global-1')).toBe(false);
    });

    it('breaks equal-priority role ties deterministically by normalized roleId', () => {
        const tieConfig: CardGridLayoutConfig = {
            roleLayouts: [
                { roleId: 'BBBBBBBB-0000-0000-0000-000000000000', priority: 50, placements: [{ placementId: 'b', widgetRef: { componentName: 'B' }, colSpan: 4, rowSpan: 1, order: 1 }] },
                { roleId: 'aaaaaaaa-0000-0000-0000-000000000000', priority: 50, placements: [{ placementId: 'a', widgetRef: { componentName: 'A' }, colSpan: 4, rowSpan: 1, order: 1 }] },
            ],
        };
        const resolved = ResolveLayeredCardGridLayout(tieConfig, {
            userRoleIds: ['BBBBBBBB-0000-0000-0000-000000000000', 'AAAAAAAA-0000-0000-0000-000000000000'],
        });
        expect(resolved.Placements.map(p => p.placementId)).toEqual(['a']);
    });

    it('falls back to Global/org default when no role matches', () => {
        const resolved = ResolveLayeredCardGridLayout(layeredConfig, {
            userRoleIds: [ROLE_ANALYST],
        });

        expect(resolved.WinningScope).toBe('global');
        expect(resolved.WinningRoleId).toBeNull();
        expect(resolved.Placements.map(p => p.placementId)).toEqual(['global-1']);
    });

    it('applies flat user overrides by placementId to unlocked placements and ignores locked placement overrides', () => {
        const resolved = ResolveLayeredCardGridLayout(layeredConfig, {
            userRoleIds: [ROLE_EXEC_LOWER],
            userOverrides: {
                placements: {
                    'exec-kpi': {
                        placementId: 'exec-kpi',
                        colSpan: 12,
                        order: 99,
                        hidden: true,
                        config: { props: { mode: 'tampered' } },
                    },
                    'exec-revenue': {
                        placementId: 'exec-revenue',
                        colSpan: 6,
                        order: 5,
                        config: { props: { currency: 'EUR' } },
                    },
                    'unknown-ghost': {
                        placementId: 'unknown-ghost',
                        colSpan: 4,
                        order: 0,
                    },
                },
            },
        });

        expect(resolved.IgnoredLockedOverrides).toEqual(['exec-kpi']);
        expect(resolved.Placements.map(p => p.placementId)).toEqual([
            'exec-kpi',
            'exec-pipeline',
            'exec-revenue',
        ]);

        const lockedKpi = resolved.Placements[0];
        expect(lockedKpi.locked).toBe(true);
        expect(lockedKpi.colSpan).toBe(4);
        expect(lockedKpi.order).toBe(1);
        expect(lockedKpi.config?.props).toEqual({ mode: 'strict' });
        expect(lockedKpi.hasUserOverride).toBe(false);

        const revenue = resolved.Placements[2];
        expect(revenue.colSpan).toBe(6);
        expect(revenue.order).toBe(5);
        expect(revenue.config?.props).toEqual({ currency: 'EUR' });
        expect(revenue.hasUserOverride).toBe(true);
    });

    it('refuses locked placement mutations in ApplyCardGridPlacementOverride and restores base in ResetCardGridToDefault', () => {
        const denied = ApplyCardGridPlacementOverride(
            layeredConfig,
            { placements: {} },
            { placementId: 'exec-kpi', order: 10 },
            [ROLE_EXEC_LOWER],
        );
        expect(denied.Applied).toBe(false);
        expect(denied.Reason).toContain('locked');

        const applied = ApplyCardGridPlacementOverride(
            layeredConfig,
            denied.Overrides,
            { placementId: 'exec-revenue', order: 10 },
            [ROLE_EXEC_LOWER],
        );
        expect(applied.Applied).toBe(true);
        expect(applied.Overrides.placements['exec-revenue'].order).toBe(10);

        const reset = ResetCardGridToDefault(layeredConfig, { userRoleIds: [ROLE_EXEC_LOWER] });
        expect(reset.EmptyOverrides).toEqual({ placements: {} });
        expect(reset.ClearedPlacementIds).toEqual(['exec-revenue', 'exec-pipeline']);
        expect(reset.Layout.Placements.map(p => p.placementId)).toEqual(['exec-kpi', 'exec-revenue', 'exec-pipeline']);
    });

    it('persists and cleans up Card Grid user overrides and placement state via UserInfoEngine (zero localStorage)', async () => {
        const store = createMockUserInfoStore({
            'InteractiveComponents_UserState_Root/dashboard-widget-placement/dash-1/exec-revenue': '{"view":"chart"}',
        });
        const provider = CreateFakeProvider({ currentUser: { ID: 'user-1' } });

        const saved = await SaveCardGridUserOverrides(
            'dash-1',
            { placements: { 'exec-revenue': { placementId: 'exec-revenue', order: 4 } } },
            provider,
            store,
        );
        expect(saved).toBe(true);

        const loaded = await LoadCardGridUserOverrides('dash-1', provider, store);
        expect(loaded.placements['exec-revenue'].order).toBe(4);

        const cleared = await ClearCardGridUserOverrides('dash-1', ['exec-revenue', 'exec-pipeline'], provider, store);
        expect(cleared).toBe(true);
        expect(store.GetSetting('Dashboard_CardGrid_Overrides/dash-1')).toBeUndefined();
        expect(store.GetSetting('InteractiveComponents_UserState_Root/dashboard-widget-placement/dash-1/exec-revenue')).toBeUndefined();
    });

    it('maps placement dimensions to WidgetSizeClass', () => {
        expect(ResolvePlacementSizeClass({ colSpan: 3, rowSpan: 1 }, 12)).toBe('sm');
        expect(ResolvePlacementSizeClass({ colSpan: 4, rowSpan: 1 }, 12)).toBe('md');
        expect(ResolvePlacementSizeClass({ colSpan: 6, rowSpan: 2 }, 12)).toBe('lg');
        expect(ResolvePlacementSizeClass({ colSpan: 9, rowSpan: 1 }, 12)).toBe('wide');
        expect(ResolvePlacementSizeClass({ colSpan: 4, rowSpan: 3 }, 12)).toBe('tall');
    });

    it('supports pure immutable AddCardGridUserWidget, ApplyCardGridPlacementOverride, RemoveCardGridUserWidget, and ResetCardGridToDefault for compiled & runtime widgets', async () => {
        const compiledMeta: WidgetDiscoveryMetadata = {
            WidgetId: 'TeamVelocityWidget',
            Name: 'TeamVelocityWidget',
            Title: 'Team Velocity',
            Description: 'Compiled Angular widget',
            Icon: 'fa-solid fa-gauge',
            Kind: 'compiled-angular',
            CompiledWidgetClassName: 'TeamVelocityWidget',
            SupportedSurfaces: ['home', 'dashboard'],
            DefaultColSpan: 6,
            DefaultRowSpan: 2,
        };
        const runtimeMeta: WidgetDiscoveryMetadata = {
            WidgetId: 'crm/PipelinePulse',
            Name: 'PipelinePulse',
            Namespace: 'crm',
            Version: '2.1.0',
            Title: 'Pipeline Pulse',
            Description: 'Runtime TSX widget',
            Icon: 'fa-solid fa-chart-line',
            Kind: 'runtime-spec',
            Language: 'tsx',
            SupportedSurfaces: ['home', 'dashboard'],
            DefaultColSpan: 4,
            DefaultRowSpan: 2,
        };

        const initialOverrides: CardGridUserOverrides = {
            placements: {
                'exec-revenue': { placementId: 'exec-revenue', colSpan: 6 },
            },
        };
        const initialSnapshot = JSON.stringify(initialOverrides);
        const configSnapshot = JSON.stringify(layeredConfig);

        // 1. Add compiled Angular widget and runtime TSX widget immutably
        const addCompiled = AddCardGridUserWidget(
            layeredConfig,
            initialOverrides,
            compiledMeta,
            { UserRoleIds: [ROLE_EXEC_LOWER], Surface: 'home' },
        );
        expect(addCompiled.Applied).toBe(true);
        expect(addCompiled.Placement?.locked).toBe(false);
        expect(addCompiled.Placement?.widgetRef).toEqual({ compiledWidgetClassName: 'TeamVelocityWidget' });
        expect(addCompiled.Placement?.order).toBe(4);
        expect(JSON.stringify(initialOverrides)).toBe(initialSnapshot);
        expect(JSON.stringify(layeredConfig)).toBe(configSnapshot);

        const addRuntime = AddCardGridUserWidget(
            layeredConfig,
            addCompiled.Overrides,
            runtimeMeta,
            { UserRoleIds: [ROLE_EXEC_LOWER], Surface: 'home' },
        );
        expect(addRuntime.Applied).toBe(true);
        expect(addRuntime.Placement?.widgetRef).toEqual({
            componentName: 'PipelinePulse',
            componentNamespace: 'crm',
            componentVersion: '2.1.0',
        });
        expect(addRuntime.Placement?.order).toBe(5);

        // Duplicate explicit ID and base-colliding ID are rejected immutably
        const dupReject = AddCardGridUserWidget(
            layeredConfig,
            addRuntime.Overrides,
            runtimeMeta,
            { UserRoleIds: [ROLE_EXEC_LOWER], PlacementId: 'exec-kpi' },
        );
        expect(dupReject.Applied).toBe(false);

        // 2. ApplyCardGridPlacementOverride supports resize, reorder, and hide on unlocked user-added placements
        const runtimeId = addRuntime.Placement!.placementId;
        const compiledId = addCompiled.Placement!.placementId;
        const resized = ApplyCardGridPlacementOverride(
            layeredConfig,
            addRuntime.Overrides,
            { placementId: runtimeId, colSpan: 8, order: 0 },
            [ROLE_EXEC_LOWER],
        );
        expect(resized.Applied).toBe(true);
        expect(resized.Overrides.addedPlacements).toHaveLength(2);

        const hiddenCompiled = ApplyCardGridPlacementOverride(
            layeredConfig,
            resized.Overrides,
            { placementId: compiledId, hidden: true },
            [ROLE_EXEC_LOWER],
        );
        expect(hiddenCompiled.Applied).toBe(true);

        // ResolveLayeredCardGridLayout merges, overrides, filters hidden, and sorts deterministically
        const resolved = ResolveLayeredCardGridLayout(layeredConfig, {
            userRoleIds: [ROLE_EXEC_LOWER],
            userOverrides: hiddenCompiled.Overrides,
            surface: 'home',
        });
        expect(resolved.Placements.map(p => p.placementId)).toEqual([
            runtimeId,
            'exec-kpi',
            'exec-revenue',
            'exec-pipeline',
        ]);
        expect(resolved.Placements[0].colSpan).toBe(8);
        expect(resolved.Placements[0].hasUserOverride).toBe(true);
        expect(resolved.Placements.some(p => p.placementId === compiledId)).toBe(false);

        // 3. RemoveCardGridUserWidget immutably removes user-added widget & its override entry
        const removed = RemoveCardGridUserWidget(hiddenCompiled.Overrides, runtimeId);
        expect(removed.Removed).toBe(true);
        expect(removed.Overrides.addedPlacements?.map(p => p.placementId)).toEqual([compiledId]);
        expect(removed.Overrides.placements[runtimeId]).toBeUndefined();
        expect(hiddenCompiled.Overrides.addedPlacements).toHaveLength(2);

        const removeMissing = RemoveCardGridUserWidget(removed.Overrides, 'exec-kpi');
        expect(removeMissing.Removed).toBe(false);

        // 4. Round-trip addedPlacements via UserInfoEngine
        const store = createMockUserInfoStore();
        const provider = CreateFakeProvider({ currentUser: { ID: 'user-1' } });
        await SaveCardGridUserOverrides('home', removed.Overrides, provider, store);
        const reloaded = await LoadCardGridUserOverrides('home', provider, store);
        expect(reloaded.addedPlacements).toHaveLength(1);
        expect(reloaded.addedPlacements?.[0].placementId).toBe(compiledId);

        // 5. ResetCardGridToDefault clears addedPlacements and includes them in ClearedPlacementIds
        const reset = ResetCardGridToDefault(layeredConfig, {
            userRoleIds: [ROLE_EXEC_LOWER],
            existingOverrides: reloaded,
        });
        expect(reset.EmptyOverrides).toEqual({ placements: {} });
        expect(reset.ClearedPlacementIds).toContain(compiledId);
        expect(reset.Layout.Placements.map(p => p.placementId)).toEqual(['exec-kpi', 'exec-revenue', 'exec-pipeline']);
    });

    it('slugifies widget IDs with repeated dashes and punctuation in linear time without trailing hyphens', () => {
        const dashFlood = `${'-'.repeat(5000)}Sales---Pulse___v2${'-'.repeat(5000)}`;
        const dashedMeta: WidgetDiscoveryMetadata = {
            WidgetId: dashFlood,
            Name: 'SalesPulse',
            Title: 'Sales Pulse',
            Kind: 'compiled-angular',
            CompiledWidgetClassName: 'SalesPulseWidget',
            SupportedSurfaces: ['home'],
        };
        const result = AddCardGridUserWidget(
            layeredConfig,
            { placements: {} },
            dashedMeta,
            { UserRoleIds: [ROLE_EXEC_LOWER], Surface: 'home' },
        );
        expect(result.Applied).toBe(true);
        expect(result.Placement?.placementId).toBe('user-widget-sales-pulse-v2');

        const punctuationOnlyMeta: WidgetDiscoveryMetadata = {
            ...dashedMeta,
            WidgetId: '---///---',
            Name: '---',
        };
        const fallbackResult = AddCardGridUserWidget(
            layeredConfig,
            result.Overrides,
            punctuationOnlyMeta,
            { UserRoleIds: [ROLE_EXEC_LOWER], Surface: 'home' },
        );
        expect(fallbackResult.Applied).toBe(true);
        expect(fallbackResult.Placement?.placementId).toBe('user-widget-widget');
    });
});

describe('ValidateCardGridLayout (Gate G11)', () => {
    const context: CardGridValidationContext = {
        DashboardProperties: [{ Name: 'AccountId', Type: 'uuid' }],
        ResolveWidget: (ref) => {
            if (ref.componentName === 'ValidWidget') {
                return {
                    Exists: true,
                    Spec: {
                        name: 'ValidWidget',
                        properties: [
                            { name: 'accountId', type: 'UUID', description: 'Account', required: true },
                            { name: 'limit', type: 'number | undefined', description: 'Limit', required: false, defaultValue: 10 },
                            { name: 'density', type: "'sm' | 'md' | 'lg'", description: 'Density', required: false },
                        ],
                        events: [],
                    },
                };
            }
            if (ref.compiledWidgetClassName === 'CompiledMetricCard') {
                return {
                    Exists: true,
                    CompiledMetadata: {
                        WidgetId: 'CompiledMetricCard',
                        Name: 'CompiledMetricCard',
                        Title: 'Metric Card',
                        Kind: 'compiled-angular',
                        CompiledWidgetClassName: 'CompiledMetricCard',
                        SupportedSurfaces: ['dashboard'],
                        Properties: [
                            { name: 'threshold', type: 'number', description: 'Threshold', required: true },
                        ],
                    },
                };
            }
            return { Exists: false };
        },
    };

    it('passes when all widgets exist and property mappings and static prop types match', () => {
        const result = ValidateCardGridLayout(
            {
                columns: 12,
                globalLayout: {
                    placements: [
                        {
                            placementId: 'w1',
                            widgetRef: { componentName: 'ValidWidget' },
                            colSpan: 6,
                            rowSpan: 2,
                            order: 1,
                            config: {
                                props: { limit: 25, density: 'md' },
                                inputMappings: [{ Input: 'accountId', Property: 'AccountId' }],
                            },
                        },
                        {
                            placementId: 'w2',
                            widgetRef: { compiledWidgetClassName: 'CompiledMetricCard' },
                            colSpan: 6,
                            rowSpan: 2,
                            order: 2,
                            config: { props: { threshold: 90 } },
                        },
                    ],
                },
            },
            context,
        );

        expect(result.Valid).toBe(true);
        expect(result.Errors).toEqual([]);
    });

    it('rejects non-existent widgets, duplicate placementIds, invalid bounds, and bad property types', () => {
        const result = ValidateCardGridLayout(
            {
                columns: 12,
                globalLayout: {
                    placements: [
                        {
                            placementId: 'dup',
                            widgetRef: { componentName: 'MissingWidget' },
                            colSpan: 15,
                            rowSpan: 0,
                            order: 1,
                        },
                        {
                            placementId: 'dup',
                            widgetRef: { componentName: 'ValidWidget' },
                            colSpan: 4,
                            rowSpan: 1,
                            order: 2,
                            config: {
                                props: { limit: 'not-a-number' }, // missing required accountId + wrong type for limit
                            },
                        },
                    ],
                },
            },
            context,
        );

        expect(result.Valid).toBe(false);
        const codes = result.Errors.map(e => e.Code);
        expect(codes).toContain('WIDGET_NOT_FOUND');
        expect(codes).toContain('DUPLICATE_PLACEMENT_ID');
        expect(codes).toContain('INVALID_PLACEMENT_BOUNDS');
        expect(codes).toContain('INVALID_PROP_TYPE');
        expect(codes).toContain('MISSING_REQUIRED_PROP');
    });
});

describe('Direct-manipulation canvas & frameless helpers', () => {
    it('resolves frameless placements and adopts framed chrome when resized narrower than full width', () => {
        const config: CardGridLayoutConfig = {
            columns: 12,
            gapPx: 24,
            frameless: true,
            globalLayout: {
                placements: [
                    { placementId: 'a', widgetRef: { compiledWidgetClassName: 'W1' }, colSpan: 12, rowSpan: 1, order: 1, frameless: true },
                    { placementId: 'b', widgetRef: { compiledWidgetClassName: 'W2' }, colSpan: 12, rowSpan: 1, order: 2, frameless: true },
                ],
            },
        };

        const viewDefault = ResolveLayeredCardGridLayout(config);
        expect(viewDefault.Placements[0].frameless).toBe(true);
        expect(viewDefault.Placements[1].frameless).toBe(true);

        const resized = ResolveLayeredCardGridLayout(config, {
            userOverrides: { placements: { b: { placementId: 'b', colSpan: 6 } } },
        });
        expect(resized.Placements[0].frameless).toBe(true);
        expect(resized.Placements[1].colSpan).toBe(6);
        expect(resized.Placements[1].frameless).toBe(false);
    });

    it('snaps fluid colSpan widths across every integer 3..12, formats crisp fractions, and steps via keyboard', () => {
        expect(CARD_GRID_MIN_COL_SPAN).toBe(3);
        expect(CARD_GRID_RESIZE_SNAP_SPANS).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
        expect(GetCardGridResizeSnapSpans(12)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

        expect(SnapColSpanFromRatio(0.1, 12)).toBe(3);
        expect(SnapColSpanFromRatio(0.25, 12)).toBe(3);
        expect(SnapColSpanFromRatio(0.34, 12)).toBe(4);
        expect(SnapColSpanFromRatio(0.42, 12)).toBe(5);
        expect(SnapColSpanFromRatio(0.5, 12)).toBe(6);
        expect(SnapColSpanFromRatio(0.58, 12)).toBe(7);
        expect(SnapColSpanFromRatio(0.67, 12)).toBe(8);
        expect(SnapColSpanFromRatio(0.75, 12)).toBe(9);
        expect(SnapColSpanFromRatio(0.84, 12)).toBe(10);
        expect(SnapColSpanFromRatio(0.92, 12)).toBe(11);
        expect(SnapColSpanFromRatio(0.99, 12)).toBe(12);
        expect(SnapColSpanFromWidth(300, 1200, 12)).toBe(3);
        expect(SnapColSpanFromWidth(900, 1200, 12)).toBe(9);

        expect(StepColSpanPreset(3, -1, 12)).toBe(3);
        expect(StepColSpanPreset(3, 1, 12)).toBe(4);
        expect(StepColSpanPreset(4, 1, 12)).toBe(5);
        expect(StepColSpanPreset(8, 1, 12)).toBe(9);
        expect(StepColSpanPreset(11, 1, 12)).toBe(12);
        expect(StepColSpanPreset(12, 1, 12)).toBe(12);
        expect(StepColSpanPreset(12, -1, 12)).toBe(11);

        expect(FormatColSpanLabel(3, 12)).toBe('1/4');
        expect(FormatColSpanLabel(4, 12)).toBe('1/3');
        expect(FormatColSpanLabel(5, 12)).toBe('5/12');
        expect(FormatColSpanLabel(6, 12)).toBe('1/2');
        expect(FormatColSpanLabel(7, 12)).toBe('7/12');
        expect(FormatColSpanLabel(8, 12)).toBe('2/3');
        expect(FormatColSpanLabel(9, 12)).toBe('3/4');
        expect(FormatColSpanLabel(10, 12)).toBe('10/12');
        expect(FormatColSpanLabel(11, 12)).toBe('11/12');
        expect(FormatColSpanLabel(12, 12)).toBe('Full');
    });

    it('reorders unlocked placements cleanly and persists sequential order overrides while protecting locked cards', () => {
        expect(ComputeReorderedPlacementIds(['a', 'b', 'c'], 'c', 0)).toEqual(['c', 'a', 'b']);
        expect(ComputeReorderedPlacementIds(['a', 'b', 'c'], 'a', 1)).toEqual(['b', 'a', 'c']);

        const config: CardGridLayoutConfig = {
            columns: 12,
            globalLayout: {
                placements: [
                    { placementId: 'locked-top', widgetRef: { compiledWidgetClassName: 'W0' }, colSpan: 12, rowSpan: 1, order: 1, locked: true },
                    { placementId: 'card-a', widgetRef: { compiledWidgetClassName: 'W1' }, colSpan: 12, rowSpan: 1, order: 2 },
                    { placementId: 'card-b', widgetRef: { compiledWidgetClassName: 'W2' }, colSpan: 12, rowSpan: 1, order: 3 },
                ],
            },
        };
        const res = ApplyCardGridReorderOrder(config, { placements: {} }, ['locked-top', 'card-b', 'card-a']);
        expect(res.Applied).toBe(true);
        expect(res.Overrides.placements['locked-top']).toBeUndefined();
        expect(res.Overrides.placements['card-b']?.order).toBe(2);
        expect(res.Overrides.placements['card-a']?.order).toBe(3);

        const resolved = ResolveLayeredCardGridLayout(config, { userOverrides: res.Overrides });
        expect(resolved.Placements.map(p => p.placementId)).toEqual(['locked-top', 'card-b', 'card-a']);

        // Moving an unlocked card before a locked card assigns strictly lower order so placementId sort ties never block the move
        const configAlphaLocked: CardGridLayoutConfig = {
            columns: 12,
            globalLayout: {
                placements: [
                    { placementId: 'a-locked', widgetRef: { compiledWidgetClassName: 'W0' }, colSpan: 12, rowSpan: 1, order: 1, locked: true },
                    { placementId: 'z-unlocked', widgetRef: { compiledWidgetClassName: 'W1' }, colSpan: 12, rowSpan: 1, order: 2 },
                ],
            },
        };
        const movedBeforeLocked = ApplyCardGridReorderOrder(configAlphaLocked, { placements: {} }, ['z-unlocked', 'a-locked']);
        expect(movedBeforeLocked.Applied).toBe(true);
        expect(movedBeforeLocked.Overrides.placements['a-locked']).toBeUndefined();
        expect(movedBeforeLocked.Overrides.placements['z-unlocked']?.order).toBeLessThan(1);
        const resolvedBeforeLocked = ResolveLayeredCardGridLayout(configAlphaLocked, { userOverrides: movedBeforeLocked.Overrides });
        expect(resolvedBeforeLocked.Placements.map(p => p.placementId)).toEqual(['z-unlocked', 'a-locked']);
    });

    it('computes layerOrigin accurately across global, role, user-override, and user-added placements', () => {
        const config: CardGridLayoutConfig = {
            columns: 12,
            globalLayout: {
                placements: [
                    { placementId: 'g-locked', widgetRef: { componentName: 'GLock' }, colSpan: 4, rowSpan: 1, order: 1, locked: true },
                    { placementId: 'g-base', widgetRef: { componentName: 'GBase' }, colSpan: 4, rowSpan: 1, order: 2 },
                    { placementId: 'g-mod', widgetRef: { componentName: 'GMod' }, colSpan: 4, rowSpan: 1, order: 3 },
                ],
            },
            roleLayouts: [
                {
                    roleId: ROLE_SALES,
                    priority: 50,
                    placements: [
                        { placementId: 'r-locked', widgetRef: { componentName: 'RLock' }, colSpan: 4, rowSpan: 1, order: 1, locked: true },
                        { placementId: 'r-base', widgetRef: { componentName: 'RBase' }, colSpan: 4, rowSpan: 1, order: 2 },
                        { placementId: 'r-mod', widgetRef: { componentName: 'RMod' }, colSpan: 4, rowSpan: 1, order: 3 },
                    ],
                },
            ],
        };

        const overrides: CardGridUserOverrides = {
            placements: {
                'g-mod': { placementId: 'g-mod', colSpan: 6, rowSpan: 2 },
                'r-mod': { placementId: 'r-mod', rowSpan: 3 },
                'u-added': { placementId: 'u-added', colSpan: 8 },
            },
            addedPlacements: [
                { placementId: 'u-added', widgetRef: { componentName: 'UserCard' }, colSpan: 4, rowSpan: 1, order: 4 },
            ],
        };

        const globalResolved = ResolveLayeredCardGridLayout(config, {
            userRoleIds: [ROLE_ANALYST],
            userOverrides: overrides,
        });
        expect(globalResolved.Placements.map(p => [p.placementId, p.layerOrigin])).toEqual([
            ['g-locked', 'global'],
            ['g-base', 'global'],
            ['g-mod', 'user-override'],
            ['u-added', 'user-added'],
        ]);

        const roleResolved = ResolveLayeredCardGridLayout(config, {
            userRoleIds: [ROLE_SALES],
            userOverrides: overrides,
        });
        expect(roleResolved.Placements.map(p => [p.placementId, p.layerOrigin])).toEqual([
            ['r-locked', 'role'],
            ['r-base', 'role'],
            ['r-mod', 'user-override'],
            ['u-added', 'user-added'],
        ]);
    });

    it('snaps and steps 48px micro-row heights cleanly and formats human-readable Auto / px dimension labels', () => {
        expect(DEFAULT_CARD_GRID_ROW_UNIT_PX).toBe(48);
        expect(CARD_GRID_MIN_HEIGHT_ROWS).toBe(3);
        expect(CARD_GRID_MAX_HEIGHT_ROWS).toBe(24);
        expect(MIN_CARD_GRID_HEIGHT_PX).toBe(144);
        expect(MAX_CARD_GRID_HEIGHT_PX).toBe(1152);

        expect(NormalizeCardGridHeightPx(undefined)).toBeNull();
        expect(NormalizeCardGridHeightPx(null)).toBeNull();
        expect(NormalizeCardGridHeightPx(0)).toBeNull();
        expect(NormalizeCardGridHeightPx(120)).toBe(144);
        expect(NormalizeCardGridHeightPx(470)).toBe(480);
        expect(NormalizeCardGridHeightPx(2000)).toBe(1152);

        expect(SnapHeightPx(100)).toBe(144);
        expect(SnapHeightPx(384)).toBe(384);
        expect(SnapHeightPx(480)).toBe(480);
        expect(SnapHeightPx(1400)).toBe(1152);

        expect(StepHeightPx(null, 1, 384)).toBe(432);
        expect(StepHeightPx(480, 1)).toBe(528);
        expect(StepHeightPx(480, -1)).toBe(432);
        expect(StepHeightPx(144, -1)).toBe(144);
        expect(StepHeightPx(1152, 1)).toBe(1152);

        expect(ComputeMicroRowSpanFromHeightPx(480, 16, 48)).toBe(7);
        expect(ComputeMicroRowSpanFromHeightPx(480, 32, 48)).toBe(6);

        expect(SnapRowSpanFromHeight(120, 48, 16)).toBe(3);
        expect(SnapRowSpanFromHeight(480, 48, 16)).toBe(10);
        expect(SnapRowSpanFromHeight(1500, 48, 16)).toBe(24);

        expect(StepRowSpanPreset(3, 1)).toBe(4);
        expect(StepRowSpanPreset(10, 1)).toBe(11);
        expect(StepRowSpanPreset(24, 1)).toBe(24);
        expect(StepRowSpanPreset(10, -1)).toBe(9);
        expect(StepRowSpanPreset(3, -1)).toBe(3);

        expect(FormatPlacementDimensionsLabel(4, 1, 12)).toBe('1/3 · Auto');
        expect(FormatPlacementDimensionsLabel(4, 1, 12, { heightPx: null })).toBe('1/3 · Auto');
        expect(FormatPlacementDimensionsLabel(4, 1, 12, { heightPx: 480 })).toBe('1/3 · 480px');
        expect(FormatPlacementDimensionsLabel(9, 1, 12, { heightPx: 384 })).toBe('3/4 · 384px');
        expect(FormatPlacementDimensionsLabel(12, 1, 12)).toBe('Full · Auto');
    });

    it('persists explicit heightPx and reset-to-Auto (null) alongside colSpan in ApplyCardGridPlacementOverride and UserInfoEngine round-trip', async () => {
        const config: CardGridLayoutConfig = {
            columns: 12,
            globalLayout: {
                placements: [
                    { placementId: 'card-1', widgetRef: { compiledWidgetClassName: 'W1' }, colSpan: 4, rowSpan: 1, order: 1, selfHeaded: true },
                    { placementId: 'card-2', widgetRef: { compiledWidgetClassName: 'W2' }, colSpan: 8, rowSpan: 1, heightPx: 384, order: 2 },
                ],
            },
        };
        const applied = ApplyCardGridPlacementOverride(
            config,
            { placements: {} },
            { placementId: 'card-1', colSpan: 9, rowSpan: 7, heightPx: 480 },
        );
        expect(applied.Applied).toBe(true);
        expect(applied.Overrides.placements['card-1']).toEqual({
            placementId: 'card-1',
            colSpan: 9,
            rowSpan: 7,
            heightPx: 480,
        });

        // Resetting card-2 (whose base has heightPx: 384) back to Auto persists heightPx: null
        const resetCard2 = ApplyCardGridPlacementOverride(
            config,
            applied.Overrides,
            { placementId: 'card-2', colSpan: 8, rowSpan: 1, heightPx: null },
        );
        expect(resetCard2.Applied).toBe(true);
        expect(resetCard2.Overrides.placements['card-2']?.heightPx).toBeNull();

        const store = createMockUserInfoStore();
        const provider = CreateFakeProvider({ currentUser: { ID: 'user-2d' } });
        await SaveCardGridUserOverrides('dash-2d', resetCard2.Overrides, provider, store);
        const reloaded = await LoadCardGridUserOverrides('dash-2d', provider, store);
        expect(reloaded.placements['card-1'].colSpan).toBe(9);
        expect(reloaded.placements['card-1'].heightPx).toBe(480);
        expect(reloaded.placements['card-2'].heightPx).toBeNull();

        const resolved = ResolveLayeredCardGridLayout(config, { userOverrides: reloaded });
        expect(resolved.Placements[0].colSpan).toBe(9);
        expect(resolved.Placements[0].heightPx).toBe(480);
        expect(resolved.Placements[0].selfHeaded).toBe(true);
        expect(resolved.Placements[0].layerOrigin).toBe('user-override');
        expect(resolved.Placements[1].heightPx).toBeNull();
        expect(resolved.Placements[1].selfHeaded).toBe(false);
    });

    it('resolves 2D grid drop targets and landing-zone DOM render indices for card reorder and catalog drops', () => {
        const rects = [
            { PlacementId: 'a', Left: 0, Top: 0, Width: 300, Height: 140 },
            { PlacementId: 'b', Left: 320, Top: 0, Width: 300, Height: 140 },
            { PlacementId: 'c', Left: 0, Top: 160, Width: 900, Height: 140 },
        ];

        // Multi-column card: middle 52% -> horizontal before/after with 'beside' intent
        expect(ResolveGridDropTargetFromPoint(rects, 960, 40, 70, 'c')).toEqual({
            TargetPlacementId: 'a',
            Position: 'before',
            TargetIndex: 0,
            RowIntent: 'beside',
        });
        expect(ResolveGridDropTargetFromPoint(rects, 960, 580, 70, 'c')).toEqual({
            TargetPlacementId: 'b',
            Position: 'after',
            TargetIndex: 2,
            RowIntent: 'beside',
        });

        // Multi-column card: top 24% -> 'new-row-before', bottom 24% -> 'new-row-after'
        expect(ResolveGridDropTargetFromPoint(rects, 960, 150, 15, 'c')).toEqual({
            TargetPlacementId: 'a',
            Position: 'before',
            TargetIndex: 0,
            RowIntent: 'new-row-before',
        });
        expect(ResolveGridDropTargetFromPoint(rects, 960, 450, 125, 'c')).toEqual({
            TargetPlacementId: 'b',
            Position: 'after',
            TargetIndex: 2,
            RowIntent: 'new-row-after',
        });

        // Pass 0: Above all cards (clientY < minTop) -> index 0 with 'new-row-before'
        expect(ResolveGridDropTargetFromPoint(rects, 960, 450, -10, 'c')).toEqual({
            TargetPlacementId: 'a',
            Position: 'before',
            TargetIndex: 0,
            RowIntent: 'new-row-before',
        });

        // Full-width card: top half -> before/'new-row-before', bottom half -> after/'new-row-after'
        expect(ResolveGridDropTargetFromPoint(rects, 960, 450, 180, 'a')).toEqual({
            TargetPlacementId: 'c',
            Position: 'before',
            TargetIndex: 1,
            RowIntent: 'new-row-before',
        });
        expect(ResolveGridDropTargetFromPoint(rects, 960, 450, 280, 'a')).toEqual({
            TargetPlacementId: 'c',
            Position: 'after',
            TargetIndex: 2,
            RowIntent: 'new-row-after',
        });

        // Pass 2: Immediately below all cards (clientY > maxBottom, even by 2px) -> end with 'new-row-after'
        expect(ResolveGridDropTargetFromPoint(rects, 960, 200, 302, null)).toEqual({
            TargetPlacementId: 'c',
            Position: 'after',
            TargetIndex: 3,
            RowIntent: 'new-row-after',
        });

        // ComputeStartNewRowForDrop: split onto new row above/below and re-merge side-by-side
        expect(ComputeStartNewRowForDrop(['a', 'b'], 'a', 'new-row-before', { a: false, b: false })).toEqual({
            a: true,
            b: true,
        });
        expect(ComputeStartNewRowForDrop(['a', 'b'], 'b', 'new-row-after', { a: false, b: false })).toEqual({
            a: false,
            b: true,
        });
        expect(ComputeStartNewRowForDrop(['a', 'b'], 'b', 'beside', { a: true, b: true }, 'a', 'after')).toEqual({
            a: true,
            b: false,
        });
        expect(ComputeStartNewRowForDrop(['a', 'b'], 'a', 'beside', { a: false, b: true }, 'b', 'before')).toEqual({
            a: true,
            b: false,
        });

        // Landing-zone DOM render index calculation
        expect(ComputeLandingZoneRenderIndex(['a', 'b', 'c'], 'a', 0)).toBeNull(); // no-op origin
        expect(ComputeLandingZoneRenderIndex(['a', 'b', 'c'], 'a', 1)).toBe(2); // between b and c
        expect(ComputeLandingZoneRenderIndex(['a', 'b', 'c'], 'a', 2)).toBe(3); // end after c
        expect(ComputeLandingZoneRenderIndex(['a', 'b', 'c'], 'c', 0)).toBe(0); // before a
        expect(ComputeLandingZoneRenderIndex(['a', 'b', 'c'], 'c', 1)).toBe(1); // between a and b
        expect(ComputeLandingZoneRenderIndex(['a', 'b', 'c'], 'c', 2)).toBeNull(); // no-op origin
        expect(ComputeLandingZoneRenderIndex(['a', 'b', 'c'], null, 1)).toBe(1); // catalog drop before b
        expect(ComputeLandingZoneRenderIndex(['a', 'b', 'c'], null, 3)).toBe(3); // catalog drop at end

        // Edge auto-scroll delta ramps smoothly inside 72px top/bottom zones and returns 0 in center
        expect(ComputeEdgeAutoScrollDelta(20, 0, 800, 72)).toBeLessThan(0);
        expect(ComputeEdgeAutoScrollDelta(5, 0, 800, 72)).toBeLessThan(ComputeEdgeAutoScrollDelta(50, 0, 800, 72));
        expect(ComputeEdgeAutoScrollDelta(400, 0, 800, 72)).toBe(0);
        expect(ComputeEdgeAutoScrollDelta(760, 0, 800, 72)).toBeGreaterThan(0);
        expect(ComputeEdgeAutoScrollDelta(795, 0, 800, 72)).toBeGreaterThan(ComputeEdgeAutoScrollDelta(750, 0, 800, 72));
    });

    it('persists startNewRow overrides through ApplyCardGridReorderOrder and UserInfoEngine round-trip', async () => {
        const config: CardGridLayoutConfig = {
            columns: 12,
            globalLayout: {
                placements: [
                    { placementId: 'left', widgetRef: { compiledWidgetClassName: 'W1' }, colSpan: 6, rowSpan: 1, order: 1 },
                    { placementId: 'right', widgetRef: { compiledWidgetClassName: 'W2' }, colSpan: 6, rowSpan: 1, order: 2 },
                ],
            },
        };

        const reordered = ApplyCardGridReorderOrder(
            config,
            { placements: {} },
            ['left', 'right'],
            undefined,
            { left: true, right: true },
        );
        expect(reordered.Applied).toBe(true);
        expect(reordered.Overrides.placements['left']?.startNewRow).toBe(true);
        expect(reordered.Overrides.placements['right']?.startNewRow).toBe(true);

        const store = createMockUserInfoStore();
        const provider = CreateFakeProvider({ currentUser: { ID: 'user-row-break' } });
        await SaveCardGridUserOverrides('dash-row-break', reordered.Overrides, provider, store);
        const reloaded = await LoadCardGridUserOverrides('dash-row-break', provider, store);
        const resolved = ResolveLayeredCardGridLayout(config, { userOverrides: reloaded });

        expect(resolved.Placements[0].startNewRow).toBe(true);
        expect(resolved.Placements[1].startNewRow).toBe(true);
        expect(resolved.Placements[0].hasUserOverride).toBe(true);
    });

    it('resolves empty side-space near top of tall cards, 36px capped lip, 9+3 side drops, and full-width 22% side bands as beside', () => {
        // (a) Tall 550px 6-col card on left half of 1200px grid: empty right half near top (y=40) MUST resolve 'beside' (NOT 'new-row-before')
        const tallRects = [
            { PlacementId: 'apps', Left: 0, Top: 0, Width: 580, Height: 550 },
        ];
        expect(ResolveGridDropTargetFromPoint(tallRects, 1200, 760, 40)).toEqual({
            TargetPlacementId: 'apps',
            Position: 'after',
            TargetIndex: 1,
            RowIntent: 'beside',
        });

        // Capped 36px inside-card lip on tall 550px card: y=60 (upper body) resolves 'beside', y=20 (top lip) resolves 'new-row-before'
        expect(ResolveGridDropTargetFromPoint(tallRects, 1200, 460, 60)).toEqual({
            TargetPlacementId: 'apps',
            Position: 'after',
            TargetIndex: 1,
            RowIntent: 'beside',
        });
        expect(ResolveGridDropTargetFromPoint(tallRects, 1200, 460, 20)).toEqual({
            TargetPlacementId: 'apps',
            Position: 'before',
            TargetIndex: 0,
            RowIntent: 'new-row-before',
        });

        // (b) 9-col (75% width = 900px of 1200px) allows 3-col side-by-side drop in remaining 300px empty right space
        const nineColRects = [
            { PlacementId: 'wide-9', Left: 0, Top: 0, Width: 900, Height: 400 },
        ];
        expect(ResolveGridDropTargetFromPoint(nineColRects, 1200, 1020, 50)).toEqual({
            TargetPlacementId: 'wide-9',
            Position: 'after',
            TargetIndex: 1,
            RowIntent: 'beside',
        });

        // (c) Full-width 12-col card (1200px): left 22% and right 22% middle vertical band resolve 'beside', center 56% stacks above/below
        const fullRects = [
            { PlacementId: 'full-12', Left: 0, Top: 0, Width: 1200, Height: 300 },
        ];
        expect(ResolveGridDropTargetFromPoint(fullRects, 1200, 100, 150)).toEqual({
            TargetPlacementId: 'full-12',
            Position: 'before',
            TargetIndex: 0,
            RowIntent: 'beside',
        });
        expect(ResolveGridDropTargetFromPoint(fullRects, 1200, 1120, 150)).toEqual({
            TargetPlacementId: 'full-12',
            Position: 'after',
            TargetIndex: 1,
            RowIntent: 'beside',
        });
        expect(ResolveGridDropTargetFromPoint(fullRects, 1200, 600, 100)).toEqual({
            TargetPlacementId: 'full-12',
            Position: 'before',
            TargetIndex: 0,
            RowIntent: 'new-row-before',
        });
    });

    it('rebalances row colSpans cleanly for partial and full rows ([12]->[6,6]/[8,4], [8]+6->[8,4], [6,6]->[4,4,4], [4,4,4]->[3,3,3,3]) and falls back when full or locked', () => {
        // Step A: Room already fits ([8] + 4) -> zero overrides
        expect(ComputeRowRebalanceColSpans([{ placementId: 'a', colSpan: 8 }], 'b', 4, 12)).toEqual({
            CanFit: true,
            ColSpanOverrides: {},
        });

        // Step B: Open slot >= 3 ([8] + drop 6 -> [8, 4])
        expect(ComputeAutoFitColSpanForBesideDrop(8, 6, 'beside', 12)).toBe(4);
        expect(ComputeRowRebalanceColSpans([{ placementId: 'a', colSpan: 8 }], 'b', 6, 12)).toEqual({
            CanFit: true,
            ColSpanOverrides: { b: 4 },
        });

        // Step C1: Full-width [12] + drop 12 -> [6, 6]; [12] + drop 4 -> [8, 4]
        expect(ComputeRowRebalanceColSpans([{ placementId: 'a', colSpan: 12 }], 'b', 12, 12)).toEqual({
            CanFit: true,
            ColSpanOverrides: { a: 6, b: 6 },
        });
        expect(ComputeRowRebalanceColSpans([{ placementId: 'a', colSpan: 12 }], 'b', 6, 12)).toEqual({
            CanFit: true,
            ColSpanOverrides: { a: 6 },
        });
        expect(ComputeRowRebalanceColSpans([{ placementId: 'a', colSpan: 12 }], 'b', 4, 12)).toEqual({
            CanFit: true,
            ColSpanOverrides: { a: 8 },
        });

        // Step C2: [6, 6] + drop -> [4, 4, 4]
        expect(ComputeRowRebalanceColSpans(
            [{ placementId: 'a', colSpan: 6 }, { placementId: 'b', colSpan: 6 }],
            'c',
            6,
            12,
        )).toEqual({
            CanFit: true,
            ColSpanOverrides: { a: 4, b: 4, c: 4 },
        });

        // Step C3: [4, 4, 4] + drop -> [3, 3, 3, 3]
        expect(ComputeRowRebalanceColSpans(
            [{ placementId: 'a', colSpan: 4 }, { placementId: 'b', colSpan: 4 }, { placementId: 'c', colSpan: 4 }],
            'd',
            4,
            12,
        )).toEqual({
            CanFit: true,
            ColSpanOverrides: { a: 3, b: 3, c: 3, d: 3 },
        });

        // Full 4-card row [3, 3, 3, 3] + drop -> CanFit: false (graceful new-row fallback)
        expect(ComputeRowRebalanceColSpans(
            [
                { placementId: 'a', colSpan: 3 },
                { placementId: 'b', colSpan: 3 },
                { placementId: 'c', colSpan: 3 },
                { placementId: 'd', colSpan: 3 },
            ],
            'e',
            4,
            12,
        )).toEqual({
            CanFit: false,
            ColSpanOverrides: {},
        });

        // Locked neighbor preserved untouched; fully-locked row cannot split
        expect(ComputeRowRebalanceColSpans(
            [{ placementId: 'lk', colSpan: 3, locked: true }, { placementId: 'u', colSpan: 9 }],
            'c',
            6,
            12,
        )).toEqual({
            CanFit: true,
            ColSpanOverrides: { u: 5, c: 4 },
        });
        expect(ComputeRowRebalanceColSpans(
            [{ placementId: 'lk', colSpan: 12, locked: true }],
            'c',
            6,
            12,
        )).toEqual({
            CanFit: false,
            ColSpanOverrides: {},
        });
    });

    it('keeps empty right side-space beside a tall 6-col card targeting that card even when a full-width card sits closer vertically below', () => {
        const siblings = [
            { PlacementId: 'tall-left', Left: 162, Top: 252, Width: 542, Height: 787 },
            { PlacementId: 'full-below', Left: 162, Top: 1071, Width: 1116, Height: 347 },
        ];
        // Pointer at (1166, 758): 462px right of tall-left, only 313px above full-below.
        // Because clientY (758) falls inside tall-left's vertical band (252..1039), it must resolve 'beside' tall-left.
        const res = ResolveGridDropTargetFromPoint(siblings, 1116, 1166, 758);
        expect(res).toEqual({
            TargetPlacementId: 'tall-left',
            Position: 'after',
            TargetIndex: 1,
            RowIntent: 'beside',
        });
    });
});

describe('Unified Data & Views and Part Configuration helpers on Card Grid', () => {
    it('recognizes built-in Data & Views part types cleanly', () => {
        expect(IsBuiltInDataViewPartType('View')).toBe(true);
        expect(IsBuiltInDataViewPartType('Query')).toBe(true);
        expect(IsBuiltInDataViewPartType('Artifact')).toBe(true);
        expect(IsBuiltInDataViewPartType('WebURL')).toBe(true);
        expect(IsBuiltInDataViewPartType('Component')).toBe(false);
        expect(IsBuiltInDataViewPartType(undefined)).toBe(false);
    });

    it('adds built-in Data & Views parts via AddCardGridUserPart and passes Gate G11 validation', () => {
        const config: CardGridLayoutConfig = {
            columns: 12,
            globalLayout: {
                placements: [
                    { placementId: 'base-1', title: 'Base Card', widgetRef: { compiledWidgetClassName: 'W1' }, colSpan: 6, rowSpan: 1, order: 1 },
                ],
            },
        };

        const added = AddCardGridUserPart(config, { placements: {} }, {
            PartTypeName: 'Query',
            Title: 'Top Customers',
            Icon: 'fa-solid fa-database',
            Config: {
                type: 'Query',
                queryId: 'q-123',
                inputMappings: [{ Input: 'Region', Property: 'SelectedRegion', Default: { Value: 'West' } }],
            },
        });

        expect(added.Applied).toBe(true);
        if (!added.Placement) {
            throw new Error('Expected added.Placement to be defined');
        }
        expect(added.Placement.colSpan).toBe(DEFAULT_DATA_VIEW_COL_SPAN);
        expect(added.Placement.heightPx).toBe(DEFAULT_DATA_VIEW_HEIGHT_PX);
        expect(added.Placement.widgetRef).toEqual({ partTypeName: 'Query' });
        expect(added.Placement.config).toEqual({
            type: 'Query',
            queryId: 'q-123',
            inputMappings: [{ Input: 'Region', Property: 'SelectedRegion', Default: { Value: 'West' } }],
        });

        const resolved = ResolveLayeredCardGridLayout(config, { userOverrides: added.Overrides });
        expect(resolved.Placements).toHaveLength(2);
        expect(resolved.Placements[1].title).toBe('Top Customers');
        expect(resolved.Placements[1].widgetRef.partTypeName).toBe('Query');

        // Gate G11 validation accepts built-in Data & Views placements without requiring componentName/compiledWidgetClassName
        const validation = ValidateCardGridLayout(
            {
                columns: 12,
                globalLayout: {
                    placements: [added.Placement],
                },
            },
            { ResolveWidget: () => ({ Exists: false }) },
        );
        expect(validation.Valid).toBe(true);
        expect(validation.Errors).toEqual([]);
    });

    it('updates both base placements (via overrides.placements) and user-added placements (via addedPlacements) while protecting locked cards', () => {
        const config: CardGridLayoutConfig = {
            columns: 12,
            globalLayout: {
                placements: [
                    { placementId: 'locked-1', title: 'Locked KPI', widgetRef: { compiledWidgetClassName: 'W0' }, colSpan: 6, rowSpan: 1, order: 1, locked: true },
                    {
                        placementId: 'open-1',
                        title: 'Notifications',
                        icon: 'fa-solid fa-bell',
                        widgetRef: { compiledWidgetClassName: 'W1' },
                        colSpan: 6,
                        rowSpan: 1,
                        order: 2,
                        config: {
                            type: 'Component',
                            props: { unreadOnly: false },
                            inputMappings: [{ Input: 'unreadOnly', Default: { Value: false } }],
                        },
                    },
                ],
            },
        };

        const withAdded = AddCardGridUserPart(config, { placements: {} }, {
            PartTypeName: 'WebURL',
            Title: 'Docs',
            Icon: 'fa-solid fa-globe',
            Config: { type: 'WebURL', url: 'https://example.com' },
        });
        if (!withAdded.Placement) {
            throw new Error('Expected withAdded.Placement to be defined');
        }
        const addedPlacementId = withAdded.Placement.placementId;

        // Locked placement rejects personal config override
        const lockedAttempt = UpdateCardGridUserPlacementConfig(config, withAdded.Overrides, 'locked-1', {
            Title: 'Hacked',
            Config: { type: 'Component' },
        });
        expect(lockedAttempt.Applied).toBe(false);
        expect(lockedAttempt.Reason).toContain('locked');

        // Unlocked base placement updates title, icon, props, and clears inputMappings when omitted
        const updatedBase = UpdateCardGridUserPlacementConfig(config, withAdded.Overrides, 'open-1', {
            Title: 'Unread Alerts',
            Icon: 'fa-solid fa-bell-slash',
            Config: { type: 'Component', props: { unreadOnly: true } },
        });
        expect(updatedBase.Applied).toBe(true);

        // User-added placement updates in place inside addedPlacements
        const updatedAdded = UpdateCardGridUserPlacementConfig(config, updatedBase.Overrides, addedPlacementId, {
            Title: 'API Reference',
            Icon: 'fa-solid fa-book',
            Config: { type: 'WebURL', url: 'https://docs.memberjunction.org' },
        });
        expect(updatedAdded.Applied).toBe(true);

        const resolved = ResolveLayeredCardGridLayout(config, { userOverrides: updatedAdded.Overrides });
        const openResolved = resolved.Placements.find(p => p.placementId === 'open-1');
        expect(openResolved?.title).toBe('Unread Alerts');
        expect(openResolved?.icon).toBe('fa-solid fa-bell-slash');
        expect(openResolved?.config?.props).toEqual({ unreadOnly: true });
        expect(openResolved?.config?.inputMappings).toBeUndefined();

        const addedResolved = resolved.Placements.find(p => p.placementId === addedPlacementId);
        expect(addedResolved?.title).toBe('API Reference');
        expect(addedResolved?.config?.['url']).toBe('https://docs.memberjunction.org');
    });

    it('resolves, overrides, preserves, and resets Card Grid LayoutWidth across Global, Role, and Personal layers', () => {
        const config: CardGridLayoutConfig = {
            columns: 12,
            globalLayout: {
                layoutWidth: 'standard',
                placements: [
                    { placementId: 'p-1', widgetRef: { componentName: 'A' }, colSpan: 12, rowSpan: 1, order: 1 },
                ],
            },
            roleLayouts: [
                {
                    roleId: 'role-exec',
                    roleName: 'Executives',
                    priority: 100,
                    layoutWidth: 'full',
                    placements: [
                        { placementId: 'p-1', widgetRef: { componentName: 'A' }, colSpan: 12, rowSpan: 1, order: 1 },
                    ],
                },
            ],
        };

        // Defaults to standard on global, full on winning role
        expect(ResolveLayeredCardGridLayout(config).LayoutWidth).toBe('standard');
        expect(ResolveLayeredCardGridLayout(config, { userRoleIds: ['role-exec'] }).LayoutWidth).toBe('full');

        // Personal width override wins over global base, and clears when matching base again
        const fullOverrides = SetCardGridUserLayoutWidth(config, { placements: {} }, 'full');
        expect(fullOverrides.layoutWidth).toBe('full');
        expect(ResolveLayeredCardGridLayout(config, { userOverrides: fullOverrides }).LayoutWidth).toBe('full');

        // Subsequent placement override preserves layoutWidth
        const afterResize = ApplyCardGridPlacementOverride(config, fullOverrides, { placementId: 'p-1', colSpan: 6 });
        expect(afterResize.Overrides.layoutWidth).toBe('full');

        // Setting back to 'standard' (matching global base) removes the redundant layoutWidth override
        const backToStandard = SetCardGridUserLayoutWidth(config, afterResize.Overrides, 'standard');
        expect(backToStandard.layoutWidth).toBeUndefined();

        // Reset restores winning base layer width
        const reset = ResetCardGridToDefault(config, { existingOverrides: fullOverrides });
        expect(reset.EmptyOverrides.layoutWidth).toBeUndefined();
        expect(reset.Layout.LayoutWidth).toBe('standard');
    });
});
