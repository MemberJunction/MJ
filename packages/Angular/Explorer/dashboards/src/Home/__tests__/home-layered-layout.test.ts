import '@angular/compiler';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { type IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    DashboardEngine,
    type MJDashboardEntity,
    type MJDashboardUserStateEntity,
} from '@memberjunction/core-entities';
import {
    BuildWidgetPlacementStorageKey,
    CardGridLayoutConfig,
    CardGridUserOverrides,
    WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
import { ComputeOverrideBreakdown } from '../../DashboardEditor/dashboard-layer-state';
import {
    DASHBOARD_USER_STATES_ENTITY_NAME,
    HOME_DASHBOARD_FALLBACK_ID,
    MergeCardGridUserStateJson,
    ParseCardGridUserStateJson,
} from '../../DashboardEditor/dashboard-user-state-storage';
import {
    AddHomeCardGridWidget,
    ApplyHomeCardGridOverride,
    BuildDefaultHomeCardGridConfig,
    BuildDefaultHomeDashboardConfig,
    BuildHomeWidgetCatalogItems,
    CORE_HOME_DASHBOARD_SCOPE_ID,
    FilterHomeWidgetCatalog,
    HOME_CARD_GRID_ENABLED_SETTING,
    HOME_NOTIFICATIONS_SUMMARY_WIDGET_CLASS,
    HOME_PINNED_SHORTCUTS_WIDGET_CLASS,
    HOME_QUICK_ACCESS_WIDGET_CLASS,
    HasHomeCardGridOverrides,
    HomeCardGridSettingsStore,
    IsHomeCardGridSettingEnabled,
    ListHomeCustomizablePlacements,
    LoadHomeCardGridUserOverlay,
    ParseHomeCardGridOverlayJson,
    ReadCachedHomeCardGridUserState,
    RemoveHomeCardGridUserWidget,
    ReorderHomeCardGridPlacement,
    ResetHomeCardGridToDefault,
    ResizeHomeCardGridPlacement,
    ResolveHomeWidgetDescriptor,
    ResolveValidatedHomeCardGridLayout,
    ResolveWidgetKindBadgeLabel,
    SaveHomeCardGridUserOverlay,
    StripMarkdownPreview,
    ToggleHomeCardGridPlacementHidden,
} from '../home-layered-layout';
import { LoadHomeNotificationsSummaryWidget } from '../home-notifications-summary-widget.component';
import { LoadHomePinnedShortcutsWidget } from '../home-pinned-shortcuts-widget.component';
import { LoadHomeQuickAccessWidget } from '../home-quick-access-widget.component';

interface FakeUserStateRow {
    ID: string;
    DashboardID: string;
    UserID: string;
    UserState: string | null;
    Save: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
}

function createMemoryStore(initial: Record<string, string> = {}): HomeCardGridSettingsStore & { Entries: Map<string, string> } {
    const entries = new Map<string, string>(Object.entries(initial));
    return {
        Entries: entries,
        Config: vi.fn(async () => undefined),
        GetSetting: vi.fn((key: string) => entries.get(key)),
        SetSetting: vi.fn(async (key: string, value: string) => {
            entries.set(key, value);
            return true;
        }),
        SetSettingDebounced: vi.fn((key: string, value: string) => {
            entries.set(key, value);
        }),
        DeleteSetting: vi.fn(async (key: string) => {
            entries.delete(key);
            return true;
        }),
        FlushPendingSettings: vi.fn(async () => undefined),
    };
}

function setupUserStatesMock(userId = 'USER-1', initialOverlay?: CardGridUserOverrides) {
    const rows: FakeUserStateRow[] = [];
    if (initialOverlay) {
        rows.push({
            ID: 'home-state-1',
            DashboardID: HOME_DASHBOARD_FALLBACK_ID,
            UserID: userId,
            UserState: MergeCardGridUserStateJson(null, {
                overlay: initialOverlay,
                versions: [],
                activeVersionId: null,
                updatedAt: '2026-11-30T10:00:00.000Z',
            }),
            Save: vi.fn(async () => true),
        });
    }

    const engineDouble = {
        Dashboards: [] as MJDashboardEntity[],
        DashboardUserStates: rows as unknown as MJDashboardUserStateEntity[],
        Config: vi.fn(async () => undefined),
    };
    vi.spyOn(DashboardEngine, 'Instance', 'get').mockReturnValue(engineDouble as unknown as DashboardEngine);

    const user = new UserInfo(undefined, { ID: userId, Name: 'Test User', Email: 'test@example.com' });
    const providerPartial: Partial<IMetadataProvider> = {
        CurrentUser: user,
        EntityByName: () => undefined,
        Entities: [],
        GetEntityObject: vi.fn(async <T>(entityName: string): Promise<T> => {
            expect(entityName).toBe(DASHBOARD_USER_STATES_ENTITY_NAME);
            return {
                ID: `home-state-${rows.length + 1}`,
                DashboardID: '',
                UserID: '',
                UserState: null,
                Save: vi.fn(async () => true),
            } as T;
        }) as IMetadataProvider['GetEntityObject'],
    };

    return { provider: providerPartial as IMetadataProvider, rows };
}

async function flushMicrotasks(): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 0));
}

describe('home-layered-layout', () => {
    beforeEach(() => {
        LoadHomeQuickAccessWidget();
        LoadHomePinnedShortcutsWidget();
        LoadHomeNotificationsSummaryWidget();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('ResolveValidatedHomeCardGridLayout — single winning base & Gate G11 fallback', () => {
        const ROLE_EXEC = 'AAAAAAAA-0000-4000-8000-000000000001';
        const ROLE_ANALYST = 'BBBBBBBB-0000-4000-8000-000000000002';
        const ROLE_OTHER = 'CCCCCCCC-0000-4000-8000-000000000003';

        const layeredConfig: CardGridLayoutConfig = {
            columns: 12,
            gapPx: 16,
            surface: 'home',
            globalLayout: {
                placements: [
                    {
                        placementId: 'global-qa',
                        title: 'Global Quick Access',
                        widgetRef: { compiledWidgetClassName: HOME_QUICK_ACCESS_WIDGET_CLASS },
                        colSpan: 12,
                        rowSpan: 2,
                        order: 1,
                    },
                ],
            },
            roleLayouts: [
                {
                    roleId: ROLE_ANALYST,
                    roleName: 'Analyst',
                    priority: 50,
                    placements: [
                        {
                            placementId: 'analyst-pins',
                            title: 'Analyst Pins',
                            widgetRef: { compiledWidgetClassName: HOME_PINNED_SHORTCUTS_WIDGET_CLASS },
                            colSpan: 6,
                            rowSpan: 2,
                            order: 1,
                        },
                    ],
                },
                {
                    roleId: ROLE_EXEC,
                    roleName: 'Executive',
                    priority: 100,
                    placements: [
                        {
                            placementId: 'exec-pins-locked',
                            title: 'Executive Shortcuts',
                            widgetRef: { compiledWidgetClassName: HOME_PINNED_SHORTCUTS_WIDGET_CLASS },
                            colSpan: 6,
                            rowSpan: 2,
                            order: 1,
                            locked: true,
                        },
                        {
                            placementId: 'exec-notifs',
                            title: 'Executive Alerts',
                            widgetRef: { compiledWidgetClassName: HOME_NOTIFICATIONS_SUMMARY_WIDGET_CLASS },
                            colSpan: 6,
                            rowSpan: 2,
                            order: 2,
                            locked: false,
                        },
                    ],
                },
            ],
        };

        it('selects only the highest-priority matching Role layout without merging lower roles or global', () => {
            const result = ResolveValidatedHomeCardGridLayout(layeredConfig, {
                UserRoleIds: [ROLE_ANALYST, ROLE_EXEC.toLowerCase()],
            });

            expect(result.UsedFallback).toBe(false);
            expect(result.ValidationResult.Valid).toBe(true);
            expect(result.ResolvedLayout.WinningScope).toBe('role');
            expect(result.ResolvedLayout.WinningRoleId).toBe(ROLE_EXEC);
            expect(result.ResolvedLayout.Placements.map(p => p.placementId)).toEqual([
                'exec-pins-locked',
                'exec-notifs',
            ]);
            expect(result.ResolvedLayout.Placements.some(p => p.placementId === 'analyst-pins')).toBe(false);
            expect(result.ResolvedLayout.Placements.some(p => p.placementId === 'global-qa')).toBe(false);
        });

        it('falls back to Global layout when user has no matching role', () => {
            const result = ResolveValidatedHomeCardGridLayout(layeredConfig, {
                UserRoleIds: [ROLE_OTHER],
            });

            expect(result.UsedFallback).toBe(false);
            expect(result.ResolvedLayout.WinningScope).toBe('global');
            expect(result.ResolvedLayout.WinningRoleId).toBeNull();
            expect(result.ResolvedLayout.Placements.map(p => p.placementId)).toEqual(['global-qa']);
        });

        it('falls back cleanly to compiled Angular default layout when Gate G11 fails', () => {
            const invalidLayout: CardGridLayoutConfig = {
                columns: 12,
                globalLayout: {
                    placements: [
                        {
                            placementId: 'missing-widget',
                            widgetRef: { compiledWidgetClassName: 'NonExistentCompiledWidget' },
                            colSpan: 6,
                            rowSpan: 1,
                            order: 1,
                        },
                    ],
                },
            };

            const result = ResolveValidatedHomeCardGridLayout(invalidLayout);
            expect(result.ValidationResult.Valid).toBe(false);
            expect(result.ValidationResult.Errors.some(e => e.Code === 'WIDGET_NOT_FOUND')).toBe(true);
            expect(result.UsedFallback).toBe(true);
            expect(result.ResolvedLayout.Placements.map(p => p.placementId)).toEqual([
                'home-pinned-shortcuts',
                'home-quick-access',
            ]);
        });

        it('builds a valid DashboardConfig wrapper for card-grid mode without Notifications in the default layout while keeping it discoverable for the widget catalog', () => {
            const cfg = BuildDefaultHomeDashboardConfig();
            expect(cfg.layoutMode).toBe('card-grid');
            expect(cfg.layout).toBeNull();
            expect(cfg.cardGrid?.globalLayout?.placements).toHaveLength(2);
            expect(cfg.cardGrid?.globalLayout?.placements.map(p => p.placementId)).toEqual([
                'home-pinned-shortcuts',
                'home-quick-access',
            ]);

            const notifDescriptor = ResolveHomeWidgetDescriptor({
                compiledWidgetClassName: HOME_NOTIFICATIONS_SUMMARY_WIDGET_CLASS,
            });
            expect(notifDescriptor?.Exists).toBe(true);
            expect(notifDescriptor?.CompiledMetadata?.SupportedSurfaces).toContain('home');
        });

        it('ignores legacy saved home-notifications-summary placement overrides against the 2-widget default and allows re-adding Notifications via the catalog', () => {
            const defaultConfig = BuildDefaultHomeCardGridConfig();
            const legacyOverrides: CardGridUserOverrides = {
                placements: {
                    'home-notifications-summary': {
                        placementId: 'home-notifications-summary',
                        colSpan: 6,
                        order: 3,
                    },
                },
            };

            const resolved = ResolveValidatedHomeCardGridLayout(defaultConfig, {
                UserOverrides: legacyOverrides,
            });
            expect(resolved.UsedFallback).toBe(false);
            expect(resolved.ResolvedLayout.Placements.map(p => p.placementId)).toEqual([
                'home-pinned-shortcuts',
                'home-quick-access',
            ]);

            const breakdown = ComputeOverrideBreakdown(defaultConfig, legacyOverrides, undefined, 'home');
            expect(breakdown.TotalCount).toBe(0);
            expect(breakdown.HasCustomizations).toBe(false);

            const notifMeta = ResolveHomeWidgetDescriptor({
                compiledWidgetClassName: HOME_NOTIFICATIONS_SUMMARY_WIDGET_CLASS,
            })?.CompiledMetadata;
            expect(notifMeta).toBeDefined();

            const { provider } = setupUserStatesMock();
            const added = AddHomeCardGridWidget(defaultConfig, legacyOverrides, notifMeta!, {
                Provider: provider,
            });
            expect(added.Applied).toBe(true);
            expect(added.Placement?.widgetRef.compiledWidgetClassName).toBe(HOME_NOTIFICATIONS_SUMMARY_WIDGET_CLASS);

            const afterAdd = ResolveValidatedHomeCardGridLayout(defaultConfig, {
                UserOverrides: added.Overrides,
            });
            expect(afterAdd.ResolvedLayout.Placements).toHaveLength(3);
            expect(afterAdd.ResolvedLayout.Placements[2].widgetRef.compiledWidgetClassName).toBe(
                HOME_NOTIFICATIONS_SUMMARY_WIDGET_CLASS,
            );
        });

        it('resolves compiled Angular widget descriptors and rejects unknown runtime widgets', () => {
            const compiled = ResolveHomeWidgetDescriptor({
                compiledWidgetClassName: HOME_QUICK_ACCESS_WIDGET_CLASS,
            });
            expect(compiled?.Exists).toBe(true);
            expect(compiled?.CompiledMetadata?.CompiledWidgetClassName).toBe(HOME_QUICK_ACCESS_WIDGET_CLASS);

            const missing = ResolveHomeWidgetDescriptor({ componentName: 'UnknownSpecWidget' });
            expect(missing?.Exists).toBe(false);
        });
    });

    describe('MJ: Dashboard User States persistence & Reset to default (with optional snapshot)', () => {
        it('enables Core Home Card Grid by default when HomeApp.CardGridEnabled is unset and honors explicit false opt-out', () => {
            expect(IsHomeCardGridSettingEnabled(null, createMemoryStore({}))).toBe(true);
            expect(IsHomeCardGridSettingEnabled(null, createMemoryStore({ [HOME_CARD_GRID_ENABLED_SETTING]: 'true' }))).toBe(true);
            expect(IsHomeCardGridSettingEnabled(null, createMemoryStore({ [HOME_CARD_GRID_ENABLED_SETTING]: 'false' }))).toBe(false);
        });

        it('loads, validates, and persists overrides to MJ: Dashboard User States', async () => {
            const store = createMemoryStore({ [HOME_CARD_GRID_ENABLED_SETTING]: 'true' });
            const { provider, rows } = setupUserStatesMock('USER-1', {
                placements: {
                    'home-quick-access': { placementId: 'home-quick-access', colSpan: 12, order: 1 },
                },
            });

            expect(IsHomeCardGridSettingEnabled(provider, store)).toBe(true);
            const loaded = LoadHomeCardGridUserOverlay(provider);
            expect(HasHomeCardGridOverrides(loaded)).toBe(true);
            expect(loaded.placements['home-quick-access'].colSpan).toBe(12);

            const next: CardGridUserOverrides = {
                placements: {
                    ...loaded.placements,
                    'home-notifications-summary': {
                        placementId: 'home-notifications-summary',
                        hidden: true,
                    },
                },
            };
            const saved = await SaveHomeCardGridUserOverlay(next, provider);
            expect(saved).toBe(true);
            expect(rows).toHaveLength(1);
            expect(rows[0].Save).toHaveBeenCalledTimes(1);
            const persisted = ParseCardGridUserStateJson(rows[0].UserState);
            expect(persisted.overlay.placements['home-notifications-summary']?.hidden).toBe(true);
        });

        it('safely handles malformed JSON in overlay parsing', () => {
            expect(ParseHomeCardGridOverlayJson('not-json')).toEqual({ placements: {} });
            expect(ParseHomeCardGridOverlayJson('{"placements": "bad"}')).toEqual({ placements: {} });

            const { provider, rows } = setupUserStatesMock();
            rows.push({
                ID: 'bad-row',
                DashboardID: HOME_DASHBOARD_FALLBACK_ID,
                UserID: 'USER-1',
                UserState: '{invalid',
                Save: vi.fn(async () => true),
            });
            expect(LoadHomeCardGridUserOverlay(provider)).toEqual({ placements: {} });
        });

        it('supports resize, hide/restore, and reorder while refusing locked placements', async () => {
            const { provider, rows } = setupUserStatesMock();
            const config: CardGridLayoutConfig = {
                columns: 12,
                globalLayout: {
                    placements: [
                        {
                            placementId: 'locked-card',
                            title: 'Locked Card',
                            widgetRef: { compiledWidgetClassName: HOME_PINNED_SHORTCUTS_WIDGET_CLASS },
                            colSpan: 6,
                            rowSpan: 2,
                            order: 1,
                            locked: true,
                        },
                        {
                            placementId: 'qa-card',
                            title: 'Quick Access',
                            widgetRef: { compiledWidgetClassName: HOME_QUICK_ACCESS_WIDGET_CLASS },
                            colSpan: 6,
                            rowSpan: 2,
                            order: 2,
                        },
                        {
                            placementId: 'notif-card',
                            title: 'Notifications',
                            widgetRef: { compiledWidgetClassName: HOME_NOTIFICATIONS_SUMMARY_WIDGET_CLASS },
                            colSpan: 12,
                            rowSpan: 1,
                            order: 3,
                        },
                    ],
                },
            };

            const lockedAttempt = ApplyHomeCardGridOverride(
                config,
                { placements: {} },
                { placementId: 'locked-card', colSpan: 12, hidden: true },
                { Provider: provider },
            );
            expect(lockedAttempt.Applied).toBe(false);

            const resized = ResizeHomeCardGridPlacement(
                config,
                { placements: {} },
                'qa-card',
                12,
                undefined,
                { Provider: provider },
            );
            expect(resized.Applied).toBe(true);
            expect(resized.Overrides.placements['qa-card'].colSpan).toBe(12);

            const reordered = ReorderHomeCardGridPlacement(
                config,
                resized.Overrides,
                'notif-card',
                'up',
                { Provider: provider },
            );
            expect(reordered.Applied).toBe(true);
            const list = ListHomeCustomizablePlacements(config, reordered.Overrides);
            expect(list.map(i => i.PlacementId)).toEqual(['locked-card', 'notif-card', 'qa-card']);

            const blockedAcrossLock = ReorderHomeCardGridPlacement(
                config,
                reordered.Overrides,
                'notif-card',
                'up',
                { Provider: provider },
            );
            expect(blockedAcrossLock.Applied).toBe(false);

            const hiddenRes = ToggleHomeCardGridPlacementHidden(
                config,
                reordered.Overrides,
                'qa-card',
                true,
                { Provider: provider },
            );
            expect(hiddenRes.Applied).toBe(true);
            expect(ListHomeCustomizablePlacements(config, hiddenRes.Overrides).find(i => i.PlacementId === 'qa-card')?.Hidden).toBe(true);

            await flushMicrotasks();
            expect(rows).toHaveLength(1);
            expect(ParseCardGridUserStateJson(rows[0].UserState).overlay.placements['qa-card']?.hidden).toBe(true);
        });

        it('ResetHomeCardGridToDefault resets overlay, optionally saves an auto-snapshot, and clears per-placement widget settings', async () => {
            const defaultConfig = BuildDefaultHomeCardGridConfig();
            const qaStateKey = BuildWidgetPlacementStorageKey('home-quick-access', CORE_HOME_DASHBOARD_SCOPE_ID)!;
            const pinsStateKey = BuildWidgetPlacementStorageKey('home-pinned-shortcuts', CORE_HOME_DASHBOARD_SCOPE_ID)!;

            const existingOverrides: CardGridUserOverrides = {
                placements: {
                    'home-quick-access': { placementId: 'home-quick-access', colSpan: 12, order: 1 },
                },
            };
            const { provider, rows } = setupUserStatesMock('USER-1', existingOverrides);
            const store = createMemoryStore({
                [qaStateKey]: JSON.stringify({ showRecents: false }),
                [pinsStateKey]: JSON.stringify({ filterKind: 'dashboards' }),
            });

            const resetResult = await ResetHomeCardGridToDefault(defaultConfig, {
                Provider: provider,
                Store: store,
                DashboardScopeId: CORE_HOME_DASHBOARD_SCOPE_ID,
                ExistingOverrides: existingOverrides,
                SaveSnapshot: true,
                SnapshotName: '',
            });

            expect(resetResult.EmptyOverrides).toEqual({ placements: {} });
            expect(resetResult.Versions).toHaveLength(1);
            expect(resetResult.Versions[0].autoSaved).toBe(true);
            expect(resetResult.Versions[0].overlay.placements['home-quick-access']?.colSpan).toBe(12);
            expect(resetResult.ClearedPlacementIds).toEqual([
                'home-pinned-shortcuts',
                'home-quick-access',
            ]);
            expect(store.FlushPendingSettings).toHaveBeenCalled();
            expect(store.DeleteSetting).toHaveBeenCalledWith(qaStateKey);
            expect(store.DeleteSetting).toHaveBeenCalledWith(pinsStateKey);
            expect(store.Entries.has(qaStateKey)).toBe(false);

            const persisted = ReadCachedHomeCardGridUserState(provider);
            expect(persisted.overlay).toEqual({ placements: {} });
            expect(persisted.versions).toHaveLength(1);
            expect(rows[0].Save).toHaveBeenCalled();
        });
    });

    describe('StripMarkdownPreview', () => {
        it('strips headings, emphasis, links, and code fences cleanly', () => {
            const raw = '### Weekly **Digest** — [Open `Report`](https://example.com) and _review_';
            expect(StripMarkdownPreview(raw)).toBe('Weekly Digest — Open Report and review');
        });
    });

    describe('Pluggable Home Widget Catalog helpers & User-Added Overlay Persistence', () => {
        const compiledMeta: WidgetDiscoveryMetadata = {
            WidgetId: HOME_QUICK_ACCESS_WIDGET_CLASS,
            Name: HOME_QUICK_ACCESS_WIDGET_CLASS,
            Title: 'Quick Access',
            Description: '**Launch** accessible applications',
            Icon: 'fa-solid fa-grid-2',
            Kind: 'compiled-angular',
            CompiledWidgetClassName: HOME_QUICK_ACCESS_WIDGET_CLASS,
            SupportedSurfaces: ['home', 'dashboard'],
            DefaultColSpan: 6,
            DefaultRowSpan: 2,
        };
        const runtimeTsxMeta: WidgetDiscoveryMetadata = {
            WidgetId: 'sales/PipelineHealth',
            Name: 'PipelineHealth',
            Namespace: 'sales',
            Version: '1.2.0',
            Title: 'Pipeline Health',
            Description: '### Active Deals & Forecasts',
            Icon: 'fa-solid fa-chart-line',
            Kind: 'runtime-spec',
            Language: 'tsx',
            SupportedSurfaces: ['home', 'dashboard'],
            DefaultColSpan: 4,
            DefaultRowSpan: 2,
        };
        const runtimeJsxMeta: WidgetDiscoveryMetadata = {
            WidgetId: 'ops/AlertTicker',
            Name: 'AlertTicker',
            Namespace: 'ops',
            Version: '1.0.0',
            Title: 'Alert Ticker',
            Description: 'Live alert stream',
            Icon: 'fa-solid fa-bell',
            Kind: 'runtime-spec',
            Language: 'jsx',
            SupportedSurfaces: ['home'],
            DefaultColSpan: 4,
            DefaultRowSpan: 1,
        };

        it('builds catalog items with Angular / JSX / TSX kind labels, clean descriptions, and filter tabs', () => {
            const overrides: CardGridUserOverrides = {
                placements: {},
                addedPlacements: [
                    {
                        placementId: 'user-widget-sales-pipelinehealth',
                        widgetRef: {
                            componentName: 'PipelineHealth',
                            componentNamespace: 'sales',
                            componentVersion: '1.2.0',
                        },
                        colSpan: 4,
                        rowSpan: 2,
                        order: 4,
                        locked: false,
                        surface: 'home',
                    },
                ],
            };

            expect(ResolveWidgetKindBadgeLabel(compiledMeta)).toBe('Angular');
            expect(ResolveWidgetKindBadgeLabel(runtimeTsxMeta)).toBe('TSX');
            expect(ResolveWidgetKindBadgeLabel(runtimeJsxMeta)).toBe('JSX');

            const items = BuildHomeWidgetCatalogItems([compiledMeta, runtimeTsxMeta, runtimeJsxMeta], overrides);
            expect(items[0].CleanDescription).toBe('Launch accessible applications');
            expect(items[1].CleanDescription).toBe('Active Deals & Forecasts');
            expect(items[1].IsAdded).toBe(true);
            expect(items[1].AddedPlacementIds).toEqual(['user-widget-sales-pipelinehealth']);
            expect(items[0].IsAdded).toBe(false);

            expect(FilterHomeWidgetCatalog(items, 'all', '')).toHaveLength(3);
            expect(FilterHomeWidgetCatalog(items, 'compiled-angular', '').map(i => i.Metadata.WidgetId)).toEqual([
                HOME_QUICK_ACCESS_WIDGET_CLASS,
            ]);
            expect(FilterHomeWidgetCatalog(items, 'runtime-spec', '').map(i => i.Metadata.WidgetId)).toEqual([
                'sales/PipelineHealth',
                'ops/AlertTicker',
            ]);
            expect(FilterHomeWidgetCatalog(items, 'runtime-spec', 'forecast').map(i => i.Metadata.WidgetId)).toEqual([
                'sales/PipelineHealth',
            ]);
            expect(FilterHomeWidgetCatalog(items, 'all', 'tsx').map(i => i.Metadata.WidgetId)).toEqual([
                'sales/PipelineHealth',
            ]);
        });

        it('adds, resizes, reorders, reloads, removes, and resets user-added widgets via MJ: Dashboard User States', async () => {
            const defaultConfig = BuildDefaultHomeCardGridConfig();
            const store = createMemoryStore();
            const { provider, rows } = setupUserStatesMock();

            const addedRes = AddHomeCardGridWidget(defaultConfig, { placements: {} }, runtimeTsxMeta, {
                Provider: provider,
                Store: store,
            });
            expect(addedRes.Applied).toBe(true);
            expect(addedRes.Placement?.locked).toBe(false);
            expect(HasHomeCardGridOverrides(addedRes.Overrides)).toBe(true);

            const addedId = addedRes.Placement!.placementId;

            const resized = ResizeHomeCardGridPlacement(defaultConfig, addedRes.Overrides, addedId, 12, undefined, {
                Provider: provider,
                Store: store,
            });
            expect(resized.Applied).toBe(true);

            const reordered = ReorderHomeCardGridPlacement(defaultConfig, resized.Overrides, addedId, 'up', {
                Provider: provider,
                Store: store,
            });
            expect(reordered.Applied).toBe(true);
            await flushMicrotasks();

            const list = ListHomeCustomizablePlacements(defaultConfig, reordered.Overrides);
            const addedRow = list.find(item => item.PlacementId === addedId);
            expect(addedRow?.IsUserAdded).toBe(true);
            expect(addedRow?.ColSpan).toBe(12);
            expect(addedRow?.Order).toBe(2);

            // Simulate reload via LoadHomeCardGridUserOverlay
            const reloaded = LoadHomeCardGridUserOverlay(provider);
            expect(reloaded.addedPlacements).toHaveLength(1);
            expect(reloaded.addedPlacements?.[0].placementId).toBe(addedId);
            expect(reloaded.placements[addedId].colSpan).toBe(12);

            // Seed per-placement widget user state and remove the user-added widget
            const addedStateKey = BuildWidgetPlacementStorageKey(addedId, CORE_HOME_DASHBOARD_SCOPE_ID)!;
            await store.SetSetting(addedStateKey, JSON.stringify({ period: '30d' }), provider.CurrentUser);

            const removed = await RemoveHomeCardGridUserWidget(reloaded, addedId, {
                Provider: provider,
                Store: store,
                DashboardScopeId: CORE_HOME_DASHBOARD_SCOPE_ID,
            });
            expect(removed.Removed).toBe(true);
            expect(removed.Overrides.addedPlacements).toBeUndefined();
            expect(store.Entries.has(addedStateKey)).toBe(false);

            // Re-add and verify ResetHomeCardGridToDefault cleans up addedPlacements + widget state
            const readded = AddHomeCardGridWidget(defaultConfig, removed.Overrides, compiledMeta, {
                Provider: provider,
                Store: store,
            });
            const readdedId = readded.Placement!.placementId;
            const readdedStateKey = BuildWidgetPlacementStorageKey(readdedId, CORE_HOME_DASHBOARD_SCOPE_ID)!;
            await store.SetSetting(readdedStateKey, JSON.stringify({ compact: true }), provider.CurrentUser);

            const resetResult = await ResetHomeCardGridToDefault(defaultConfig, {
                Provider: provider,
                Store: store,
                DashboardScopeId: CORE_HOME_DASHBOARD_SCOPE_ID,
                ExistingOverrides: readded.Overrides,
            });
            expect(resetResult.EmptyOverrides).toEqual({ placements: {} });
            expect(resetResult.ClearedPlacementIds).toContain(readdedId);
            expect(HasHomeCardGridOverrides(LoadHomeCardGridUserOverlay(provider))).toBe(false);
            expect(store.Entries.has(readdedStateKey)).toBe(false);
            expect(rows).toHaveLength(1);
        });
    });
});
