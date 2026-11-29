import { describe, expect, it, vi } from 'vitest';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import {
    ApplyCardGridPlacementOverride,
    CardGridLayoutConfig,
    CardGridValidationContext,
    ClearCardGridUserOverrides,
    LoadCardGridUserOverrides,
    ResetCardGridToDefault,
    ResolveLayeredCardGridLayout,
    ResolvePlacementSizeClass,
    SaveCardGridUserOverrides,
    ValidateCardGridLayout,
} from '../card-grid-layout';
import { ResolveDashboardLayoutMode } from '../dashboard-types';
import { WidgetUserSettingsStore } from '../widget-discovery';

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
