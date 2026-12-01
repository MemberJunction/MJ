import '@angular/compiler';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import {
    DashboardEngine,
    type MJDashboardEntity,
    type MJDashboardUserStateEntity,
} from '@memberjunction/core-entities';
import { NormalizeUUID } from '@memberjunction/global';
import type { CardGridUserOverrides } from '@memberjunction/ng-dashboard-viewer';
import {
    AppendLayoutVersion,
    ApplyStartNewRowOverridesToUserOverrides,
    BuildDashboardThumbnailOverridesMap,
    BuildDefaultSnapshotName,
    CARD_GRID_USER_STATE_KEY,
    DASHBOARD_USER_STATES_ENTITY_NAME,
    EmptyDashboardCardGridUserState,
    FindLayoutVersion,
    FormatVersionChangeSummary,
    HOME_DASHBOARD_FALLBACK_ID,
    LAST_RENDER_THUMBNAIL_KEY,
    MAX_SAVED_CARD_GRID_VERSIONS,
    MergeCardGridUserStateJson,
    MergeLastRenderThumbnailJson,
    ParseCardGridUserStateJson,
    ParseLastRenderThumbnailJson,
    ReadCachedDashboardCardGridUserState,
    ReadCachedDashboardLastRenderThumbnail,
    RemoveLayoutVersion,
    ResolveHomeDashboardId,
    SaveDashboardCardGridUserState,
    SaveDashboardLastRenderThumbnail,
    type DashboardLayoutVersion,
} from './dashboard-user-state-storage';
import type { DashboardOverrideBreakdown } from './dashboard-layer-state';

const USER_A = 'AAAAAAAA-1111-4000-8000-000000000001';
const USER_B = 'BBBBBBBB-2222-4000-8000-000000000002';
const DASH_1 = 'DDDDDDDD-1111-4000-8000-000000000001';
const DASH_2 = 'DDDDDDDD-2222-4000-8000-000000000002';

interface FakeUserStateEntity {
    ID: string;
    DashboardID: string;
    UserID: string;
    UserState: string | null;
    Save: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
}

function createFakeUserStateRow(
    dashboardId: string,
    userId: string,
    userState: string | null = null,
    id = 'state-row-1',
): FakeUserStateEntity {
    return {
        ID: id,
        DashboardID: dashboardId,
        UserID: userId,
        UserState: userState,
        Save: vi.fn(async () => true),
    };
}

function createProviderWithUserStateFactory(
    userId: string,
    createdRows: FakeUserStateEntity[],
    delayMs = 0,
): IMetadataProvider {
    const currentUser = new UserInfo(undefined, { ID: userId, Name: 'Test User', Email: 'test@example.com' });
    const partial: Partial<IMetadataProvider> = {
        CurrentUser: currentUser,
        GetEntityObject: vi.fn(async <T>(entityName: string): Promise<T> => {
            expect(entityName).toBe(DASHBOARD_USER_STATES_ENTITY_NAME);
            const row = createFakeUserStateRow('', '', null, `created-${createdRows.length + 1}`);
            if (delayMs > 0) {
                row.Save = vi.fn(async () => {
                    await new Promise(resolve => setTimeout(resolve, delayMs));
                    return true;
                });
            }
            createdRows.push(row);
            return row as T;
        }) as IMetadataProvider['GetEntityObject'],
    };
    return partial as IMetadataProvider;
}

describe('dashboard-user-state-storage', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('JSON parsing & merging (preserves sibling keys and startNewRow)', () => {
        it('returns empty state for missing or malformed JSON', () => {
            expect(ParseCardGridUserStateJson(null)).toEqual(EmptyDashboardCardGridUserState());
            expect(ParseCardGridUserStateJson('')).toEqual(EmptyDashboardCardGridUserState());
            expect(ParseCardGridUserStateJson('{invalid')).toEqual(EmptyDashboardCardGridUserState());
            expect(ParseCardGridUserStateJson('[]')).toEqual(EmptyDashboardCardGridUserState());
        });

        it('round-trips overlay, versions, activeVersionId, and startNewRow while preserving sibling keys', () => {
            const existingRaw = JSON.stringify({
                existingFilter: 'open-deals',
                [LAST_RENDER_THUMBNAIL_KEY]: {
                    dataUrl: 'data:image/png;base64,ABC123',
                    capturedAt: '2026-11-30T10:00:00.000Z',
                },
            });

            const baseOverlay = ApplyStartNewRowOverridesToUserOverrides(
                {
                    placements: {
                        'p-kpi': { placementId: 'p-kpi', colSpan: 8, rowSpan: 2, order: 1 },
                        'p-alerts': { placementId: 'p-alerts', hidden: true },
                    },
                    addedPlacements: [
                        {
                            placementId: 'u-custom-1',
                            widgetRef: { compiledWidgetClassName: 'VelocityWidget' },
                            title: 'Velocity',
                            colSpan: 6,
                            rowSpan: 2,
                            order: 3,
                            config: {
                                type: 'component',
                                props: { period: 'Q4' },
                                inputMappings: [{ Input: 'region', Property: 'RegionFilter' }],
                            },
                        },
                    ],
                },
                { 'p-kpi': true },
            );

            const versions = AppendLayoutVersion([], {
                name: 'Executive Q4',
                autoSaved: false,
                summary: '1 resized · 1 hidden · 1 added',
                overlay: baseOverlay,
            });

            const mergedJson = MergeCardGridUserStateJson(existingRaw, {
                overlay: baseOverlay,
                versions,
                activeVersionId: versions[0].id,
                updatedAt: '2026-11-30T12:00:00.000Z',
            });

            const rawParsed = JSON.parse(mergedJson) as Record<string, unknown>;
            expect(rawParsed['existingFilter']).toBe('open-deals');
            expect(rawParsed[LAST_RENDER_THUMBNAIL_KEY]).toEqual({
                dataUrl: 'data:image/png;base64,ABC123',
                capturedAt: '2026-11-30T10:00:00.000Z',
            });
            expect(rawParsed[CARD_GRID_USER_STATE_KEY]).toBeDefined();

            const restored = ParseCardGridUserStateJson(mergedJson);
            expect(restored.activeVersionId).toBe(versions[0].id);
            expect(restored.versions).toHaveLength(1);
            expect(restored.versions[0].name).toBe('Executive Q4');
            expect(restored.overlay.placements['p-kpi'].colSpan).toBe(8);
            expect(restored.overlay.placements['p-kpi'].rowSpan).toBe(2);
            expect((restored.overlay.placements['p-kpi'] as { startNewRow?: boolean }).startNewRow).toBe(true);
            expect(restored.overlay.placements['p-alerts'].hidden).toBe(true);
            expect(restored.overlay.addedPlacements).toHaveLength(1);
            expect(restored.overlay.addedPlacements?.[0].config?.inputMappings).toEqual([
                { Input: 'region', Property: 'RegionFilter' },
            ]);
        });

        it('preserves cardGridLayout when merging lastRenderThumbnail', () => {
            const initial = MergeCardGridUserStateJson(null, {
                overlay: { placements: { 'p-1': { placementId: 'p-1', colSpan: 12 } } },
                versions: [],
                activeVersionId: null,
                updatedAt: '2026-11-30T12:00:00.000Z',
            });

            const withThumb = MergeLastRenderThumbnailJson(initial, {
                dataUrl: 'data:image/jpeg;base64,THUMB999',
                capturedAt: '2026-11-30T12:05:00.000Z',
            });

            expect(ParseLastRenderThumbnailJson(withThumb)).toEqual({
                dataUrl: 'data:image/jpeg;base64,THUMB999',
                capturedAt: '2026-11-30T12:05:00.000Z',
            });
            expect(ParseCardGridUserStateJson(withThumb).overlay.placements['p-1'].colSpan).toBe(12);
        });
    });

    describe('Saved versions cap & eviction policy', () => {
        it('caps saved versions at MAX_SAVED_LAYOUT_VERSIONS and evicts oldest auto-saved snapshots before named ones', () => {
            let versions: DashboardLayoutVersion[] = [];
            const emptyOverlay: CardGridUserOverrides = { placements: {} };

            // Add 5 user-named versions first (oldest)
            for (let i = 1; i <= 5; i++) {
                versions = AppendLayoutVersion(versions, {
                    name: `Named ${i}`,
                    autoSaved: false,
                    summary: '1 resized',
                    overlay: emptyOverlay,
                });
            }
            // Add 15 auto-saved versions -> total 20 (at cap)
            for (let i = 1; i <= 15; i++) {
                versions = AppendLayoutVersion(versions, {
                    name: `Auto ${i}`,
                    autoSaved: true,
                    summary: '1 hidden',
                    overlay: emptyOverlay,
                });
            }
            expect(versions).toHaveLength(MAX_SAVED_CARD_GRID_VERSIONS);

            // Adding a 21st version must evict Auto 1 (oldest auto-saved), keeping all 5 Named versions intact
            versions = AppendLayoutVersion(versions, {
                name: 'Brand New Named',
                autoSaved: false,
                summary: '2 added',
                overlay: emptyOverlay,
            });
            expect(versions).toHaveLength(MAX_SAVED_CARD_GRID_VERSIONS);
            expect(versions[0].name).toBe('Brand New Named');
            expect(versions.some(v => v.name === 'Auto 1')).toBe(false);
            for (let i = 1; i <= 5; i++) {
                expect(versions.some(v => v.name === `Named ${i}`)).toBe(true);
            }

            // Find and remove work cleanly
            const found = FindLayoutVersion(versions, versions[0].id);
            expect(found?.name).toBe('Brand New Named');
            const afterRemove = RemoveLayoutVersion(versions, versions[0].id);
            expect(afterRemove).toHaveLength(MAX_SAVED_CARD_GRID_VERSIONS - 1);
            expect(FindLayoutVersion(afterRemove, versions[0].id)).toBeNull();
        });

        it('formats human-readable version summaries and default snapshot names', () => {
            const breakdown: DashboardOverrideBreakdown = {
                TotalCount: 4,
                AddedCount: 1,
                HiddenCount: 1,
                ResizedCount: 1,
                ReorderedCount: 1,
                ConfiguredCount: 0,
                HasCustomizations: true,
            };
            expect(FormatVersionChangeSummary(breakdown)).toBe('4 changes (1 added, 1 hidden, 1 resized, 1 reordered)');
            expect(FormatVersionChangeSummary({
                TotalCount: 0,
                AddedCount: 0,
                HiddenCount: 0,
                ResizedCount: 0,
                ReorderedCount: 0,
                ConfiguredCount: 0,
                HasCustomizations: false,
            })).toBe('Default layout');
            expect(BuildDefaultSnapshotName(true)).toMatch(/^Auto-saved before reset/);
            expect(BuildDefaultSnapshotName(false)).toMatch(/^Snapshot/);
        });
    });

    describe('DashboardEngine integration, Home ID resolution, thumbnail map & serialized saves', () => {
        it('resolves Home Dashboard ID from DashboardEngine.Dashboards or falls back to seeded default', () => {
            const engineDouble = {
                Dashboards: [
                    { ID: 'CUSTOM-HOME-ID', DriverClass: 'HomeDashboard' } as MJDashboardEntity,
                ],
                DashboardUserStates: [] as MJDashboardUserStateEntity[],
            };
            vi.spyOn(DashboardEngine, 'Instance', 'get').mockReturnValue(engineDouble as unknown as DashboardEngine);
            expect(ResolveHomeDashboardId()).toBe('CUSTOM-HOME-ID');

            engineDouble.Dashboards = [];
            expect(ResolveHomeDashboardId()).toBe(HOME_DASHBOARD_FALLBACK_ID);
        });

        it('builds normalized per-user thumbnail override map filtered to current user', () => {
            const rows: Pick<MJDashboardUserStateEntity, 'DashboardID' | 'UserID' | 'UserState'>[] = [
                {
                    DashboardID: DASH_1.toUpperCase(),
                    UserID: USER_A.toLowerCase(),
                    UserState: MergeLastRenderThumbnailJson(null, {
                        dataUrl: 'data:image/png;base64,USER_A_DASH_1',
                        capturedAt: '2026-11-30T12:00:00.000Z',
                    }),
                },
                {
                    DashboardID: DASH_2,
                    UserID: USER_B,
                    UserState: MergeLastRenderThumbnailJson(null, {
                        dataUrl: 'data:image/png;base64,USER_B_DASH_2',
                        capturedAt: '2026-11-30T12:00:00.000Z',
                    }),
                },
            ];

            const map = BuildDashboardThumbnailOverridesMap(USER_A, rows);
            expect(map.size).toBe(1);
            expect(map.get(NormalizeUUID(DASH_1))).toBe('data:image/png;base64,USER_A_DASH_1');
            expect(map.has(NormalizeUUID(DASH_2))).toBe(false);
        });

        it('serializes concurrent saves for the same (dashboardId, userId) so only one row is created', async () => {
            const cachedStates: FakeUserStateEntity[] = [];
            const engineDouble = {
                Dashboards: [] as MJDashboardEntity[],
                DashboardUserStates: cachedStates as unknown as MJDashboardUserStateEntity[],
                Config: vi.fn(async () => undefined),
            };
            vi.spyOn(DashboardEngine, 'Instance', 'get').mockReturnValue(engineDouble as unknown as DashboardEngine);

            const createdRows: FakeUserStateEntity[] = [];
            const provider = createProviderWithUserStateFactory(USER_A, createdRows, 10);

            const firstSave = SaveDashboardCardGridUserState(
                DASH_1,
                {
                    overlay: { placements: { 'p-1': { placementId: 'p-1', colSpan: 8 } } },
                    versions: [],
                    activeVersionId: null,
                    updatedAt: '2026-11-30T12:00:00.000Z',
                },
                provider,
            );
            const secondSave = SaveDashboardLastRenderThumbnail(
                DASH_1,
                'data:image/png;base64,LIVE_THUMB',
                provider,
            );

            const [ok1, ok2] = await Promise.all([firstSave, secondSave]);
            expect(ok1).toBe(true);
            expect(ok2).toBe(true);
            // Serialized queue ensures second save reuses the row pushed by first save instead of creating a duplicate
            expect(createdRows).toHaveLength(1);
            expect(cachedStates).toHaveLength(1);
            expect(createdRows[0].Save).toHaveBeenCalledTimes(2);

            const cachedState = ReadCachedDashboardCardGridUserState(DASH_1, provider);
            expect(cachedState.overlay.placements['p-1'].colSpan).toBe(8);
            const cachedThumb = ReadCachedDashboardLastRenderThumbnail(DASH_1, USER_A);
            expect(cachedThumb?.dataUrl).toBe('data:image/png;base64,LIVE_THUMB');
        });

        it('round-trips explicit heightPx and null reset-to-Auto cleanly through MergeCardGridUserStateJson and ParseCardGridUserStateJson', () => {
            const raw = MergeCardGridUserStateJson(null, {
                overlay: {
                    placements: {
                        'p-tall': { placementId: 'p-tall', colSpan: 4, rowSpan: 6, heightPx: 480 },
                        'p-reset': { placementId: 'p-reset', colSpan: 8, rowSpan: 1, heightPx: null },
                    },
                },
                versions: [],
                activeVersionId: null,
                updatedAt: '2026-11-30T12:00:00.000Z',
            });
            const parsed = ParseCardGridUserStateJson(raw);
            expect(parsed.overlay.placements['p-tall']).toEqual({
                placementId: 'p-tall',
                colSpan: 4,
                rowSpan: 6,
                heightPx: 480,
            });
            expect(parsed.overlay.placements['p-reset']).toEqual({
                placementId: 'p-reset',
                colSpan: 8,
                rowSpan: 1,
                heightPx: null,
            });
        });

        it('round-trips Data & Views placements, inputMappings defaults, placement title/icon overrides, and personal properties/wires', () => {
            const raw = MergeCardGridUserStateJson(null, {
                overlay: {
                    placements: {
                        'p-base': {
                            placementId: 'p-base',
                            title: 'Unread Alerts',
                            icon: 'fa-solid fa-bell-slash',
                            config: {
                                type: 'Component',
                                props: { unreadOnly: true },
                                inputMappings: [{ Input: 'unreadOnly', Default: { Value: true } }],
                            },
                        },
                    },
                    addedPlacements: [
                        {
                            placementId: 'user-part-1',
                            widgetRef: { partTypeName: 'Query' },
                            title: 'Top Deals Query',
                            icon: 'fa-solid fa-database',
                            colSpan: 6,
                            rowSpan: 1,
                            heightPx: 384,
                            order: 4,
                            config: {
                                type: 'Query',
                                queryId: 'q-999',
                                inputMappings: [{ Input: 'Region', Property: 'ActiveRegion', Default: { Value: 'West' } }],
                            },
                        },
                    ],
                },
                versions: [],
                activeVersionId: null,
                updatedAt: '2026-11-30T14:00:00.000Z',
                properties: [{ Name: 'ActiveRegion', Type: 'string', Default: { Value: 'EMEA' } }],
                wires: [{ Panel: 'p-base', Event: 'RegionChanged', Value: 'region', Property: 'ActiveRegion' }],
            });

            const parsed = ParseCardGridUserStateJson(raw);
            expect(parsed.overlay.placements['p-base']?.title).toBe('Unread Alerts');
            expect(parsed.overlay.placements['p-base']?.icon).toBe('fa-solid fa-bell-slash');
            expect(parsed.overlay.placements['p-base']?.config?.props).toEqual({ unreadOnly: true });
            expect(parsed.overlay.placements['p-base']?.config?.inputMappings).toEqual([{ Input: 'unreadOnly', Default: { Value: true } }]);

            expect(parsed.overlay.addedPlacements).toHaveLength(1);
            expect(parsed.overlay.addedPlacements?.[0].widgetRef).toEqual({ partTypeName: 'Query' });
            expect(parsed.overlay.addedPlacements?.[0].config).toEqual({
                type: 'Query',
                queryId: 'q-999',
                inputMappings: [{ Input: 'Region', Property: 'ActiveRegion', Default: { Value: 'West' } }],
            });
            expect(parsed.properties).toEqual([{ Name: 'ActiveRegion', Type: 'string', Default: { Value: 'EMEA' } }]);
            expect(parsed.wires).toEqual([{ Panel: 'p-base', Event: 'RegionChanged', Value: 'region', Property: 'ActiveRegion' }]);
        });

        it('round-trips overlay.layoutWidth inside MJ: Dashboard User States JSON and saved versions', () => {
            const raw = MergeCardGridUserStateJson(null, {
                overlay: { placements: {}, layoutWidth: 'full' },
                versions: [
                    {
                        id: 'v-wide',
                        name: 'Ultrawide Layout',
                        createdAt: '2026-12-01T00:00:00.000Z',
                        autoSaved: false,
                        summary: '1 change (width)',
                        overlay: { placements: {}, layoutWidth: 'full' },
                    },
                ],
                activeVersionId: 'v-wide',
                updatedAt: '2026-12-01T00:00:00.000Z',
            });

            const parsed = ParseCardGridUserStateJson(raw);
            expect(parsed.overlay.layoutWidth).toBe('full');
            expect(parsed.versions[0]?.overlay.layoutWidth).toBe('full');
        });
    });
});
