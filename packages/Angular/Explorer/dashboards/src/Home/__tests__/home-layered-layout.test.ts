import '@angular/compiler';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { type IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    BuildWidgetPlacementStorageKey,
    CardGridLayoutConfig,
    CardGridUserOverrides,
} from '@memberjunction/ng-dashboard-viewer';
import {
    ApplyHomeCardGridOverride,
    BuildDefaultHomeCardGridConfig,
    BuildDefaultHomeDashboardConfig,
    CORE_HOME_DASHBOARD_SCOPE_ID,
    HOME_CARD_GRID_ENABLED_SETTING,
    HOME_CARD_GRID_USER_OVERLAY_SETTING,
    HOME_NOTIFICATIONS_SUMMARY_WIDGET_CLASS,
    HOME_PINNED_SHORTCUTS_WIDGET_CLASS,
    HOME_QUICK_ACCESS_WIDGET_CLASS,
    HasHomeCardGridOverrides,
    HomeCardGridSettingsStore,
    IsHomeCardGridSettingEnabled,
    ListHomeCustomizablePlacements,
    LoadHomeCardGridUserOverlay,
    ParseHomeCardGridOverlayJson,
    ReorderHomeCardGridPlacement,
    ResetHomeCardGridToDefault,
    ResizeHomeCardGridPlacement,
    ResolveHomeWidgetDescriptor,
    ResolveValidatedHomeCardGridLayout,
    SaveHomeCardGridUserOverlay,
    StripMarkdownPreview,
    ToggleHomeCardGridPlacementHidden,
} from '../home-layered-layout';
import { LoadHomeNotificationsSummaryWidget } from '../home-notifications-summary-widget.component';
import { LoadHomePinnedShortcutsWidget } from '../home-pinned-shortcuts-widget.component';
import { LoadHomeQuickAccessWidget } from '../home-quick-access-widget.component';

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

function createFakeProvider(userId = 'USER-1'): IMetadataProvider {
    const user = new UserInfo(undefined, { ID: userId, Name: 'Test User', Email: 'test@example.com' });
    const providerPartial: Partial<IMetadataProvider> = {
        CurrentUser: user,
        EntityByName: () => undefined,
        Entities: [],
    };
    return providerPartial as IMetadataProvider;
}

describe('home-layered-layout', () => {
    beforeEach(() => {
        LoadHomeQuickAccessWidget();
        LoadHomePinnedShortcutsWidget();
        LoadHomeNotificationsSummaryWidget();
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
            // Analyst & Global placements must NOT be merged in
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
                'home-notifications-summary',
            ]);
        });

        it('builds a valid DashboardConfig wrapper for card-grid mode', () => {
            const cfg = BuildDefaultHomeDashboardConfig();
            expect(cfg.layoutMode).toBe('card-grid');
            expect(cfg.layout).toBeNull();
            expect(cfg.cardGrid?.globalLayout?.placements).toHaveLength(3);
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

    describe('UserInfoEngine HomeApp.CardGridUserOverlay persistence & Reset to default', () => {
        it('loads, validates, and persists overrides under HomeApp.CardGridUserOverlay via SetSettingDebounced', () => {
            const store = createMemoryStore({
                [HOME_CARD_GRID_ENABLED_SETTING]: 'true',
                [HOME_CARD_GRID_USER_OVERLAY_SETTING]: JSON.stringify({
                    placements: {
                        'home-quick-access': { placementId: 'home-quick-access', colSpan: 12, order: 1 },
                    },
                }),
            });
            const provider = createFakeProvider();

            expect(IsHomeCardGridSettingEnabled(provider, store)).toBe(true);
            const loaded = LoadHomeCardGridUserOverlay(provider, store);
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
            const saved = SaveHomeCardGridUserOverlay(next, provider, store);
            expect(saved).toBe(true);
            expect(store.SetSettingDebounced).toHaveBeenCalledWith(
                HOME_CARD_GRID_USER_OVERLAY_SETTING,
                JSON.stringify(next),
                provider.CurrentUser,
            );
        });

        it('safely handles malformed JSON in HomeApp.CardGridUserOverlay', () => {
            expect(ParseHomeCardGridOverlayJson('not-json')).toEqual({ placements: {} });
            expect(ParseHomeCardGridOverlayJson('{"placements": "bad"}')).toEqual({ placements: {} });

            const store = createMemoryStore({
                [HOME_CARD_GRID_USER_OVERLAY_SETTING]: '{invalid',
            });
            expect(LoadHomeCardGridUserOverlay(createFakeProvider(), store)).toEqual({ placements: {} });
        });

        it('supports resize, hide/restore, and reorder while refusing locked placements', () => {
            const store = createMemoryStore();
            const provider = createFakeProvider();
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

            // Locked placement refuses overrides
            const lockedAttempt = ApplyHomeCardGridOverride(
                config,
                { placements: {} },
                { placementId: 'locked-card', colSpan: 12, hidden: true },
                { Provider: provider, Store: store },
            );
            expect(lockedAttempt.Applied).toBe(false);

            // Resize unlocked placement
            const resized = ResizeHomeCardGridPlacement(
                config,
                { placements: {} },
                'qa-card',
                12,
                undefined,
                { Provider: provider, Store: store },
            );
            expect(resized.Applied).toBe(true);
            expect(resized.Overrides.placements['qa-card'].colSpan).toBe(12);

            // Reorder notif-card up past qa-card (but blocked across locked-card)
            const reordered = ReorderHomeCardGridPlacement(
                config,
                resized.Overrides,
                'notif-card',
                'up',
                { Provider: provider, Store: store },
            );
            expect(reordered.Applied).toBe(true);
            const list = ListHomeCustomizablePlacements(config, reordered.Overrides);
            expect(list.map(i => i.PlacementId)).toEqual(['locked-card', 'notif-card', 'qa-card']);

            const blockedAcrossLock = ReorderHomeCardGridPlacement(
                config,
                reordered.Overrides,
                'notif-card',
                'up',
                { Provider: provider, Store: store },
            );
            expect(blockedAcrossLock.Applied).toBe(false);

            // Hide and show unlocked card
            const hiddenRes = ToggleHomeCardGridPlacementHidden(
                config,
                reordered.Overrides,
                'qa-card',
                true,
                { Provider: provider, Store: store },
            );
            expect(hiddenRes.Applied).toBe(true);
            expect(ListHomeCustomizablePlacements(config, hiddenRes.Overrides).find(i => i.PlacementId === 'qa-card')?.Hidden).toBe(true);
        });

        it('ResetHomeCardGridToDefault clears HomeApp.CardGridUserOverlay and per-placement widget settings', async () => {
            const defaultConfig = BuildDefaultHomeCardGridConfig();
            const qaStateKey = BuildWidgetPlacementStorageKey('home-quick-access', CORE_HOME_DASHBOARD_SCOPE_ID)!;
            const pinsStateKey = BuildWidgetPlacementStorageKey('home-pinned-shortcuts', CORE_HOME_DASHBOARD_SCOPE_ID)!;
            const notifsStateKey = BuildWidgetPlacementStorageKey('home-notifications-summary', CORE_HOME_DASHBOARD_SCOPE_ID)!;

            const store = createMemoryStore({
                [HOME_CARD_GRID_USER_OVERLAY_SETTING]: JSON.stringify({
                    placements: {
                        'home-quick-access': { placementId: 'home-quick-access', colSpan: 12, order: 1 },
                    },
                }),
                [qaStateKey]: JSON.stringify({ showRecents: false }),
                [pinsStateKey]: JSON.stringify({ filterKind: 'dashboards' }),
                [notifsStateKey]: JSON.stringify({ unreadOnly: true }),
            });
            const provider = createFakeProvider();

            const resetResult = await ResetHomeCardGridToDefault(defaultConfig, {
                Provider: provider,
                Store: store,
                DashboardScopeId: CORE_HOME_DASHBOARD_SCOPE_ID,
            });

            expect(resetResult.EmptyOverrides).toEqual({ placements: {} });
            expect(resetResult.ClearedPlacementIds).toEqual([
                'home-pinned-shortcuts',
                'home-quick-access',
                'home-notifications-summary',
            ]);
            expect(store.FlushPendingSettings).toHaveBeenCalled();
            expect(store.DeleteSetting).toHaveBeenCalledWith(HOME_CARD_GRID_USER_OVERLAY_SETTING);
            expect(store.DeleteSetting).toHaveBeenCalledWith(qaStateKey);
            expect(store.DeleteSetting).toHaveBeenCalledWith(pinsStateKey);
            expect(store.DeleteSetting).toHaveBeenCalledWith(notifsStateKey);
            expect(store.Entries.has(HOME_CARD_GRID_USER_OVERLAY_SETTING)).toBe(false);
            expect(store.Entries.has(qaStateKey)).toBe(false);
        });
    });

    describe('StripMarkdownPreview', () => {
        it('strips headings, emphasis, links, and code fences cleanly', () => {
            const raw = '### Weekly **Digest** — [Open `Report`](https://example.com) and _review_';
            expect(StripMarkdownPreview(raw)).toBe('Weekly Digest — Open Report and review');
        });
    });
});
