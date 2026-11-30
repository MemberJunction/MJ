import { describe, expect, it, vi } from 'vitest';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import {
    AddCardGridUserWidget,
    ApplyCardGridPlacementOverride,
    ApplyCardGridReorderOrder,
    CardGridLayoutConfig,
    CardGridUserOverrides,
    CardGridValidationContext,
    ClearCardGridUserOverrides,
    ComputeReorderedPlacementIds,
    FormatColSpanLabel,
    LoadCardGridUserOverrides,
    RemoveCardGridUserWidget,
    ResetCardGridToDefault,
    ResolveLayeredCardGridLayout,
    ResolvePlacementSizeClass,
    SaveCardGridUserOverrides,
    SnapColSpanFromRatio,
    StepColSpanPreset,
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

describe('Montessori direct-manipulation & frameless helpers', () => {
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

    it('snaps colSpan ratios cleanly across 1/3, 1/2, 2/3, Full and steps via keyboard', () => {
        expect(SnapColSpanFromRatio(0.28, 12)).toBe(4);
        expect(SnapColSpanFromRatio(0.51, 12)).toBe(6);
        expect(SnapColSpanFromRatio(0.68, 12)).toBe(8);
        expect(SnapColSpanFromRatio(0.92, 12)).toBe(12);

        expect(StepColSpanPreset(4, 1, 12)).toBe(6);
        expect(StepColSpanPreset(6, 1, 12)).toBe(8);
        expect(StepColSpanPreset(8, 1, 12)).toBe(12);
        expect(StepColSpanPreset(12, 1, 12)).toBe(12);
        expect(StepColSpanPreset(12, -1, 12)).toBe(8);
        expect(StepColSpanPreset(4, -1, 12)).toBe(4);

        expect(FormatColSpanLabel(4, 12)).toBe('1/3');
        expect(FormatColSpanLabel(6, 12)).toBe('1/2');
        expect(FormatColSpanLabel(8, 12)).toBe('2/3');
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
    });
});
