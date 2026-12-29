import { describe, it, expect, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    AddCardGridUserPart,
    AddCardGridUserWidget,
    ApplyCardGridPlacementOverride,
    ApplyCardGridReorderOrder,
    ClearCardGridUserOverrides,
    ComputeRowRebalanceColSpans,
    DEFAULT_CARD_GRID_COLUMNS,
    DEFAULT_CARD_GRID_GAP_PX,
    DeriveWidgetSizeClass,
    FormatPlacementDimensionsLabel,
    LoadCardGridUserOverrides,
    RemoveCardGridUserWidget,
    ResetCardGridToDefault,
    ResolveGridDropTargetFromPoint,
    ResolveLayeredCardGridLayout,
    ResolvePlacementSizeClass,
    SaveCardGridUserOverrides,
    SelectWinningCardGridRoleLayout,
    SetCardGridUserLayoutWidth,
    SnapColSpanFromWidth,
    SnapHeightPx,
    UpdateCardGridUserPlacementConfig,
    ValidateCardGridLayout,
    type CardGridLayoutConfig,
    type CardGridUserOverrides,
    type WidgetDiscoveryMetadata,
    type WidgetUserSettingsStore,
} from '../index.js';

const ROLE_A = '11111111-1111-1111-1111-111111111111';
const ROLE_B = '22222222-2222-2222-2222-222222222222';
const ROLE_C = '33333333-3333-3333-3333-333333333333';

function sampleWidgetMetadata(overrides: Partial<WidgetDiscoveryMetadata> = {}): WidgetDiscoveryMetadata {
    return {
        WidgetId: 'northstar/RevenueKpi',
        Name: 'RevenueKpi',
        Namespace: 'northstar',
        Version: '1.0.0',
        Title: 'Revenue KPI',
        Icon: 'fa-solid fa-chart-line',
        Kind: 'runtime-spec',
        SupportedSurfaces: ['dashboard', 'home'],
        DefaultColSpan: 4,
        DefaultRowSpan: 2,
        ...overrides,
    };
}

function createLayeredConfig(): CardGridLayoutConfig {
    return {
        columns: 12,
        gapPx: 16,
        surface: 'dashboard',
        globalLayout: {
            placements: [
                {
                    placementId: 'locked-hero',
                    widgetRef: { componentName: 'HeroBanner' },
                    title: 'Org Banner',
                    colSpan: 12,
                    rowSpan: 1,
                    order: 1,
                    locked: true,
                    config: { type: 'Component', props: { tone: 'brand' } },
                },
                {
                    placementId: 'sales-kpi',
                    widgetRef: { componentName: 'SalesKpi' },
                    title: 'Sales KPI',
                    colSpan: 4,
                    rowSpan: 1,
                    order: 2,
                    locked: false,
                    config: { type: 'Component', props: { period: '30d' } },
                },
                {
                    placementId: 'open-tasks',
                    widgetRef: { componentName: 'OpenTasks' },
                    title: 'Open Tasks',
                    colSpan: 8,
                    rowSpan: 1,
                    order: 3,
                    locked: false,
                },
            ],
        },
        roleLayouts: [
            {
                roleId: ROLE_B.toUpperCase(),
                roleName: 'Operations',
                priority: 10,
                placements: [
                    {
                        placementId: 'ops-queue',
                        widgetRef: { componentName: 'OpsQueue' },
                        title: 'Ops Queue',
                        colSpan: 6,
                        rowSpan: 2,
                        order: 1,
                        locked: false,
                    },
                ],
            },
            {
                roleId: ROLE_A.toLowerCase(),
                roleName: 'Executive',
                priority: 10,
                placements: [
                    {
                        placementId: 'exec-summary',
                        widgetRef: { componentName: 'ExecSummary' },
                        title: 'Executive Summary',
                        colSpan: 12,
                        rowSpan: 2,
                        order: 1,
                        locked: true,
                    },
                ],
            },
            {
                roleId: ROLE_C,
                roleName: 'Admin',
                priority: 50,
                placements: [
                    {
                        placementId: 'admin-health',
                        widgetRef: { componentName: 'SystemHealth' },
                        title: 'System Health',
                        colSpan: 6,
                        rowSpan: 1,
                        order: 1,
                    },
                ],
            },
        ],
    };
}

describe('@memberjunction/dashboards-core: Card Grid layered layout engine', () => {
    describe('roleLayouts priority & deterministic tie-breaking', () => {
        it('falls back to global layout when user has no matching roles', () => {
            const resolved = ResolveLayeredCardGridLayout(createLayeredConfig(), {
                userRoleIds: ['99999999-9999-9999-9999-999999999999'],
            });
            expect(resolved.WinningScope).toBe('global');
            expect(resolved.WinningRoleId).toBeNull();
            expect(resolved.Placements.map(p => p.placementId)).toEqual(['locked-hero', 'sales-kpi', 'open-tasks']);
            expect(resolved.Columns).toBe(DEFAULT_CARD_GRID_COLUMNS);
            expect(resolved.GapPx).toBe(DEFAULT_CARD_GRID_GAP_PX);
        });

        it('selects the single highest-priority matching role exclusively (never merges across roles)', () => {
            const resolved = ResolveLayeredCardGridLayout(createLayeredConfig(), {
                userRoleIds: [ROLE_A, ROLE_C.toUpperCase()],
            });
            expect(resolved.WinningScope).toBe('role');
            expect(resolved.WinningRoleId).toBe(ROLE_C);
            expect(resolved.Placements.map(p => p.placementId)).toEqual(['admin-health']);
            expect(resolved.Placements[0].layerOrigin).toBe('role');
        });

        it('breaks equal-priority role ties deterministically by normalized UUID regardless of input casing/order', () => {
            const config = createLayeredConfig();
            const winner1 = SelectWinningCardGridRoleLayout(config.roleLayouts, [ROLE_B.toLowerCase(), ROLE_A.toUpperCase()]);
            const winner2 = SelectWinningCardGridRoleLayout(config.roleLayouts, [ROLE_A.toLowerCase(), ROLE_B.toUpperCase()]);
            expect(winner1?.roleId).toBe(ROLE_A.toLowerCase());
            expect(winner2?.roleId).toBe(ROLE_A.toLowerCase());
        });

        it('invokes optional resolveSelfHeaded hook for compiled widgets without Angular coupling', () => {
            const config = createLayeredConfig();
            const resolved = ResolveLayeredCardGridLayout(config, {
                resolveSelfHeaded: (ref) => ref.componentName === 'SalesKpi',
            });
            const sales = resolved.Placements.find(p => p.placementId === 'sales-kpi');
            const tasks = resolved.Placements.find(p => p.placementId === 'open-tasks');
            expect(sales?.selfHeaded).toBe(true);
            expect(tasks?.selfHeaded).toBe(false);
        });
    });

    describe('flat userOverrides merging & locked placement enforcement', () => {
        it('applies resize, reorder, hide, title, and config merges to unlocked placements while ignoring locked overrides', () => {
            const config = createLayeredConfig();
            const overrides: CardGridUserOverrides = {
                layoutWidth: 'full',
                placements: {
                    'locked-hero': { placementId: 'locked-hero', hidden: true, colSpan: 4 },
                    'sales-kpi': {
                        placementId: 'sales-kpi',
                        colSpan: 6,
                        order: 10,
                        title: 'My Sales',
                        heightPx: 384,
                        config: { props: { currency: 'USD' } },
                    },
                    'open-tasks': { placementId: 'open-tasks', hidden: true },
                },
                addedPlacements: [
                    {
                        placementId: 'user-notes',
                        widgetRef: { componentName: 'QuickNotes' },
                        title: 'Quick Notes',
                        colSpan: 6,
                        rowSpan: 1,
                        order: 5,
                        locked: true, // user-added placements are always coerced to unlocked
                    },
                ],
            };

            const resolved = ResolveLayeredCardGridLayout(config, { userOverrides: overrides });
            expect(resolved.LayoutWidth).toBe('full');
            expect(resolved.IgnoredLockedOverrides).toEqual(['locked-hero']);
            expect(resolved.Placements.map(p => p.placementId)).toEqual(['locked-hero', 'user-notes', 'sales-kpi']);

            const lockedHero = resolved.Placements[0];
            expect(lockedHero.colSpan).toBe(12);
            expect(lockedHero.hasUserOverride).toBe(false);

            const added = resolved.Placements[1];
            expect(added.locked).toBe(false);
            expect(added.layerOrigin).toBe('user-added');

            const sales = resolved.Placements[2];
            expect(sales.colSpan).toBe(6);
            expect(sales.heightPx).toBe(384);
            expect(sales.title).toBe('My Sales');
            expect(sales.hasUserOverride).toBe(true);
            expect(sales.layerOrigin).toBe('user-override');
            expect(sales.config?.props).toEqual({ period: '30d', currency: 'USD' });
        });

        it('rejects overrides targeting locked or missing placements without mutating input', () => {
            const config = createLayeredConfig();
            const current: CardGridUserOverrides = { placements: {} };

            const lockedRes = ApplyCardGridPlacementOverride(config, current, {
                placementId: 'locked-hero',
                colSpan: 6,
            });
            expect(lockedRes.Applied).toBe(false);
            expect(lockedRes.Reason).toContain('locked');

            const missingRes = ApplyCardGridPlacementOverride(config, current, {
                placementId: 'does-not-exist',
                colSpan: 6,
            });
            expect(missingRes.Applied).toBe(false);
            expect(missingRes.Reason).toContain('does not exist');
        });

        it('supports adding, updating, removing user widgets/parts and resetting to default', () => {
            const config = createLayeredConfig();
            const addedWidget = AddCardGridUserWidget(config, null, sampleWidgetMetadata());
            expect(addedWidget.Applied).toBe(true);
            expect(addedWidget.Placement?.placementId).toBe('user-widget-northstar-revenuekpi');

            const addedPart = AddCardGridUserPart(config, addedWidget.Overrides, {
                PartTypeName: 'Query',
                Title: 'Monthly Pipeline',
                Config: { type: 'Query', queryId: 'q-123' },
            });
            expect(addedPart.Applied).toBe(true);
            expect(addedPart.Placement?.colSpan).toBe(6);
            expect(addedPart.Placement?.heightPx).toBe(384);

            const updated = UpdateCardGridUserPlacementConfig(
                config,
                addedPart.Overrides,
                addedPart.Placement!.placementId,
                { Title: 'Quarterly Pipeline', Config: { type: 'Query', queryId: 'q-456' } },
            );
            expect(updated.Applied).toBe(true);

            const reset = ResetCardGridToDefault(config, { existingOverrides: updated.Overrides });
            expect(reset.ClearedPlacementIds).toContain('sales-kpi');
            expect(reset.ClearedPlacementIds).toContain('open-tasks');
            expect(reset.ClearedPlacementIds).toContain(addedPart.Placement!.placementId);
            expect(reset.ClearedPlacementIds).not.toContain('locked-hero');

            const removed = RemoveCardGridUserWidget(updated.Overrides, addedPart.Placement!.placementId);
            expect(removed.Removed).toBe(true);
        });

        it('sets and clears user layoutWidth override relative to base width', () => {
            const config = createLayeredConfig();
            const full = SetCardGridUserLayoutWidth(config, null, 'full');
            expect(full.layoutWidth).toBe('full');
            const backToStandard = SetCardGridUserLayoutWidth(config, full, 'standard');
            expect(backToStandard.layoutWidth).toBeUndefined();
        });

        it('reorders placements while keeping locked placement orders fixed', () => {
            const config = createLayeredConfig();
            const reordered = ApplyCardGridReorderOrder(config, null, ['open-tasks', 'locked-hero', 'sales-kpi']);
            expect(reordered.Applied).toBe(true);
            const resolved = ResolveLayeredCardGridLayout(config, { userOverrides: reordered.Overrides });
            expect(resolved.Placements.map(p => p.placementId)).toEqual(['open-tasks', 'locked-hero', 'sales-kpi']);
        });
    });

    describe('Gate G11 ValidateCardGridLayout', () => {
        it('validates bounds, duplicates, widget existence, and required/typed props', () => {
            const config: CardGridLayoutConfig = {
                columns: 12,
                globalLayout: {
                    placements: [
                        {
                            placementId: 'p1',
                            widgetRef: { componentName: 'MissingWidget' },
                            colSpan: 15,
                            rowSpan: 0,
                            order: 1,
                        },
                        {
                            placementId: 'p2',
                            widgetRef: { componentName: 'MetricCard' },
                            colSpan: 4,
                            rowSpan: 1,
                            order: 2,
                            config: { type: 'Component', props: { count: 'not-a-number' } },
                        },
                        {
                            placementId: 'p3',
                            widgetRef: { partTypeName: 'Query' },
                            colSpan: 6,
                            rowSpan: 1,
                            order: 3,
                            config: { type: 'Query', queryId: 'q-1' },
                        },
                    ],
                },
            };

            const res = ValidateCardGridLayout(config, {
                ResolveWidget: (ref) => {
                    if (ref.componentName === 'MetricCard') {
                        return {
                            Exists: true,
                            Spec: {
                                name: 'MetricCard',
                                properties: [
                                    { name: 'count', type: 'number', description: '', required: true },
                                    { name: 'title', type: 'string', description: '', required: true },
                                ],
                                events: [],
                            },
                        };
                    }
                    return { Exists: false };
                },
            });

            expect(res.Valid).toBe(false);
            const codes = res.Errors.map(e => e.Code);
            expect(codes).toContain('INVALID_PLACEMENT_BOUNDS');
            expect(codes).toContain('WIDGET_NOT_FOUND');
            expect(codes).toContain('INVALID_PROP_TYPE');
            expect(codes).toContain('MISSING_REQUIRED_PROP');
        });
    });

    describe('Geometry, size-class, and UserInfoEngine persistence helpers', () => {
        it('computes size classes, fluid snap spans, hit testing, and row rebalancing', () => {
            expect(ResolvePlacementSizeClass({ colSpan: 9, rowSpan: 1 }, 12)).toBe('wide');
            expect(ResolvePlacementSizeClass({ colSpan: 3, rowSpan: 1 }, 12)).toBe('sm');
            expect(DeriveWidgetSizeClass(3, 1)).toBe('sm');
            expect(DeriveWidgetSizeClass(8, 2)).toBe('lg');
            expect(DeriveWidgetSizeClass(8, 1)).toBe('wide');
            expect(DeriveWidgetSizeClass(4, 2)).toBe('tall');
            expect(DeriveWidgetSizeClass(4, 1)).toBe('md');

            expect(SnapColSpanFromWidth(500, 1000, 12)).toBe(6);
            expect(SnapHeightPx(375)).toBe(384);
            expect(FormatPlacementDimensionsLabel(6, 1, 12, { heightPx: 384 })).toBe('1/2 · 384px');
            expect(FormatPlacementDimensionsLabel(12, 1, 12, { heightPx: null })).toBe('Full · Auto');

            const hit = ResolveGridDropTargetFromPoint(
                [{ PlacementId: 'a', Left: 0, Top: 100, Width: 500, Height: 200 }],
                1000,
                250,
                50,
            );
            expect(hit.RowIntent).toBe('new-row-before');

            const rebalanced = ComputeRowRebalanceColSpans(
                [{ placementId: 'a', colSpan: 12 }],
                'b',
                4,
                12,
            );
            expect(rebalanced.CanFit).toBe(true);
            expect(rebalanced.ColSpanOverrides).toEqual({ a: 8 });
        });

        it('loads, saves, and clears Card Grid overrides through UserInfoEngine store', async () => {
            const backing = new Map<string, string>();
            const store: WidgetUserSettingsStore = {
                Config: vi.fn(async () => undefined),
                GetSetting: vi.fn((k: string) => backing.get(k)),
                SetSetting: vi.fn(async (k: string, v: string) => {
                    backing.set(k, v);
                    return true;
                }),
                SetSettingDebounced: vi.fn(),
                DeleteSetting: vi.fn(async (k: string) => {
                    backing.delete(k);
                    return true;
                }),
                FlushPendingSettings: vi.fn(async () => undefined),
            };
            const provider = { CurrentUser: { ID: 'user-1' } as UserInfo } as unknown as IMetadataProvider;
            const overrides: CardGridUserOverrides = {
                layoutWidth: 'full',
                placements: { p1: { placementId: 'p1', colSpan: 6 } },
            };

            const saved = await SaveCardGridUserOverrides('dash-1', overrides, provider, store);
            expect(saved).toBe(true);

            const loaded = await LoadCardGridUserOverrides('dash-1', provider, store);
            expect(loaded.layoutWidth).toBe('full');
            expect(loaded.placements['p1']?.colSpan).toBe(6);

            const cleared = await ClearCardGridUserOverrides('dash-1', ['p1'], provider, store);
            expect(cleared).toBe(true);
            expect(await LoadCardGridUserOverrides('dash-1', provider, store)).toEqual({ placements: {} });
        });
    });
});
