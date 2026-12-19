import { describe, expect, it, vi, afterEach } from 'vitest';
import { EventEmitter } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject } from 'rxjs';
import { CompositeKey, RunView, UserRoleInfo } from '@memberjunction/core';
import type { EngineDataChangeEvent, IMetadataProvider } from '@memberjunction/core';
import { DashboardEngine, UserInfoEngine } from '@memberjunction/core-entities';
import type {
    DashboardUserPermissions,
    MJDashboardCategoryEntity,
    MJDashboardEntity,
    MJDashboardPartTypeEntity,
    MJDashboardUserStateEntity,
} from '@memberjunction/core-entities';
import { DashboardFavoritesService, HomeAppPinService } from '@memberjunction/ng-shared';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
    MJButtonDirective,
    MJConfirmService,
    MJDialogActionsComponent,
    MJDialogComponent,
    MJEmptyStateComponent,
    MJStatBadgeComponent,
} from '@memberjunction/ng-ui-components';
import {
    BaseDashboardPart,
    DashboardPartDialogComponent,
    DashboardPropertiesDialogComponent,
    PropertyDefaultEditorComponent,
    WidgetNamespaceBrowserComponent,
} from '@memberjunction/ng-dashboard-viewer';
import type {
    CardGridLayoutConfig,
    CardGridUserOverrides,
    DashboardConfig,
    DashboardConfigChangedEvent,
    DashboardNavRequestEvent,
    DashboardPanel,
    DashboardProperty,
    DashboardWire,
    PanelInteractionEvent,
    WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
import { MJGlobal } from '@memberjunction/global';
import {
    RenderComponentFixture,
    CreateFakeProvider,
    Attr,
    Click,
    Query,
    QueryAll,
    StubLoadingComponent,
    Text,
} from '@memberjunction/ng-test-utils';
import { IsDashboardSectionVisible } from './dashboard-section-access';
import { DashboardEditorComponent } from './dashboard-editor.component';
import { DashboardLayerBarComponent } from './dashboard-layer-bar.component';
import { DashboardViewerFactory } from './dashboard-viewer-factory';
import { GLOBAL_LAYER_PREVIEW_SENTINEL_ROLE_ID } from './dashboard-layer-state';
import {
    DASHBOARD_USER_STATES_ENTITY_NAME,
    MergeCardGridUserStateJson,
    ParseCardGridUserStateJson,
    ParseLastRenderThumbnailJson,
} from './dashboard-user-state-storage';

const USER_ID = 'user-1';
const DASHBOARD_ID = 'dash-card-grid-1';
const ROLE_SALES_ID = '11111111-1111-1111-1111-111111111111';
const ROLE_EXEC_ID = '22222222-2222-2222-2222-222222222222';

const SAMPLE_COMPILED_WIDGET: WidgetDiscoveryMetadata = {
    WidgetId: 'RevenueMetricsWidget',
    Name: 'RevenueMetricsWidget',
    Title: 'Revenue Metrics',
    Description: 'Live ARR and pipeline KPIs',
    Icon: 'fa-solid fa-chart-line',
    Kind: 'compiled-angular',
    CompiledWidgetClassName: 'RevenueMetricsWidget',
    SupportedSurfaces: ['dashboard', 'home'],
    DefaultColSpan: 6,
    DefaultRowSpan: 2,
};

interface FakeDashboardUserState {
    ID: string;
    DashboardID: string;
    UserID: string;
    UserState: string | null;
    Save: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
}

function createFakeUserState(
    dashboardId: string,
    userId: string,
    userState: string | null = null,
    id = 'state-1',
): FakeDashboardUserState {
    return {
        ID: id,
        DashboardID: dashboardId,
        UserID: userId,
        UserState: userState,
        Save: vi.fn(async () => true),
    };
}

function createCardGridConfig(): DashboardConfig {
    const cardGrid: CardGridLayoutConfig = {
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
                        icon: 'fa-solid fa-funnel-dollar',
                        colSpan: 8,
                        rowSpan: 2,
                        order: 1,
                        locked: false,
                    },
                    {
                        placementId: 'p-quota',
                        widgetRef: { componentName: 'QuotaProgress' },
                        title: 'Quota Progress',
                        icon: 'fa-solid fa-bullseye',
                        colSpan: 4,
                        rowSpan: 2,
                        order: 2,
                        locked: false,
                    },
                ],
            },
        ],
    };
    return {
        layout: null,
        layoutMode: 'card-grid',
        cardGrid,
        settings: {
            theme: 'light',
            showHeaders: true,
            enablePopout: false,
            enableMaximize: true,
            enableDragDrop: true,
            enableResize: true,
        },
    };
}

function createGoldenLayoutConfig(): DashboardConfig {
    return {
        layout: null,
        layoutMode: 'golden-layout',
        settings: {
            theme: 'light',
            showHeaders: true,
            enablePopout: false,
            enableMaximize: true,
            enableDragDrop: true,
            enableResize: true,
        },
    };
}

function createDashboardDouble(config: DashboardConfig, id = DASHBOARD_ID, name = 'Executive Hub') {
    let savedJson = JSON.stringify(config);
    const dashboard = {
        ID: id,
        PrimaryKey: CompositeKey.FromID(id),
        Type: 'Config',
        CategoryID: null,
        Name: name,
        Description: 'Company KPIs',
        UIConfigDetails: savedJson,
        Thumbnail: null as string | null,
        __mj_UpdatedAt: new Date('2026-11-30T10:00:00.000Z'),
        LatestResult: null as { Success: boolean; CompleteMessage: string } | null,
        IsSaving: false,
        Save: vi.fn(async (): Promise<boolean> => {
            savedJson = dashboard.UIConfigDetails;
            return true;
        }),
        Revert: vi.fn((): boolean => {
            dashboard.UIConfigDetails = savedJson;
            return true;
        }),
    };
    return dashboard;
}

function createCardGridViewerDouble() {
    let currentConfig: DashboardConfig | null = null;
    let currentDashboard: ReturnType<typeof createDashboardDouble> | null = null;
    let userOverrides: CardGridUserOverrides | null = null;

    const viewer = {
        Provider: null as IMetadataProvider | null,
        get Dashboard() { return currentDashboard; },
        set Dashboard(val: ReturnType<typeof createDashboardDouble> | null) {
            currentDashboard = val;
            currentConfig = val?.UIConfigDetails ? (JSON.parse(val.UIConfigDetails) as DashboardConfig) : null;
        },
        IsEditing: false,
        AutoSave: false,
        isLoading: false,
        CanEdit: false,
        ShowToolbar: true,
        ShowBreadcrumb: true,
        ShowOpenInTabButton: false,
        ShowEditButton: true,
        Categories: [] as MJDashboardCategoryEntity[],
        UserRoleIds: [] as string[],
        get UserOverrides(): CardGridUserOverrides | null { return userOverrides; },
        set UserOverrides(value: CardGridUserOverrides | null) { userOverrides = value; },
        ShowCardGridFloatingBar: true,
        ShowCardGridPropertiesButton: false,
        CardGridHasOverrides: null as boolean | null,
        CardGridHiddenCount: 0,
        CardGridCatalogOpen: false,
        Properties: [] as DashboardProperty[],
        Wires: [] as DashboardWire[],
        NavigationRequested: new EventEmitter<DashboardNavRequestEvent>(),
        DashboardSaved: new EventEmitter<MJDashboardEntity>(),
        error: new EventEmitter<{ message: string; error?: Error }>(),
        configChanged: new EventEmitter<DashboardConfigChangedEvent>(),
        PanelInteraction: new EventEmitter<PanelInteractionEvent>(),
        CardGridPlacementReordered: new EventEmitter<{
            placementId: string;
            targetIndex: number;
            orderedIds: string[];
            startNewRowOverrides?: Record<string, boolean>;
        }>(),
        CardGridPlacementResized: new EventEmitter<{ placementId: string; colSpan: number; rowSpan?: number }>(),
        CardGridAddWidgetRequested: new EventEmitter<void>(),
        CardGridResetRequested: new EventEmitter<void>(),
        CardGridDoneCustomizing: new EventEmitter<void>(),
        CardGridPropertiesRequested: new EventEmitter<void>(),
        CardGridWidgetDropped: new EventEmitter<{ widgetId: string; targetIndex: number }>(),
        WaitForLayoutReady: async (): Promise<void> => undefined,
        HasUnsavedChanges: false,
        LastSaveError: null as string | null,
        getConfig: (): DashboardConfig | null => currentConfig,
        GetAllPanels: (): DashboardPanel[] => {
            const effectiveRoles = viewer.UserRoleIds.length > 0
                ? viewer.UserRoleIds
                : (viewer.Provider?.CurrentUser?.UserRoles?.map(r => r.RoleID) ?? []);
            const roleLayout = currentConfig?.cardGrid?.roleLayouts?.find(rl =>
                effectiveRoles.some(rid => rid.toLowerCase() === rl.roleId.toLowerCase()),
            );
            const placements = roleLayout?.placements ?? currentConfig?.cardGrid?.globalLayout?.placements ?? [];
            const added = userOverrides?.addedPlacements ?? [];
            return [...placements, ...added].map(p => ({
                id: p.placementId,
                title: p.title || p.placementId,
                icon: p.icon,
                partTypeId: '',
                config: {
                    type: p.widgetRef.partTypeName ?? 'Component',
                    ...(p.widgetRef.compiledWidgetClassName ? { compiledWidgetClassName: p.widgetRef.compiledWidgetClassName } : {}),
                    ...(p.widgetRef.componentName ? { componentName: p.widgetRef.componentName } : {}),
                    ...(p.config ?? {}),
                },
            }));
        },
        GetPanel: (panelId: string): DashboardPanel | null => viewer.GetAllPanels().find(p => p.id === panelId) ?? null,
        GetPartTypes: (): MJDashboardPartTypeEntity[] => [],
        GetDashboardProperties: (): DashboardProperty[] => viewer.Properties,
        GetWires: (): DashboardWire[] => viewer.Wires,
        SetPropertiesAndWires: vi.fn(async (properties: DashboardProperty[], wires: DashboardWire[]): Promise<void> => {
            viewer.Properties = properties;
            viewer.Wires = wires;
            if (currentConfig) {
                currentConfig = { ...currentConfig, Properties: properties, Wires: wires };
            }
        }),
        HasNewerSavedLayout: vi.fn((): boolean => false),
        UseSavedCopy: vi.fn((): boolean => false),
        ReloadFromSaved: vi.fn(async (d?: ReturnType<typeof createDashboardDouble> | null): Promise<void> => {
            const target = d ?? currentDashboard;
            if (target) {
                currentDashboard = target;
                currentConfig = JSON.parse(target.UIConfigDetails) as DashboardConfig;
            }
        }),
        save: vi.fn(async (): Promise<boolean> => {
            if (!currentDashboard || !currentConfig) return false;
            currentDashboard.UIConfigDetails = JSON.stringify(currentConfig);
            const saved = await currentDashboard.Save();
            if (saved) {
                viewer.HasUnsavedChanges = false;
                viewer.DashboardSaved.emit(currentDashboard as unknown as MJDashboardEntity);
            }
            return saved;
        }),
    };
    return viewer;
}

function createUserSettingsStoreDouble(initial: Record<string, string> = {}) {
    const map = new Map<string, string>(Object.entries(initial));
    return {
        map,
        Config: vi.fn(async () => undefined),
        GetSetting: vi.fn((key: string): string | undefined => map.get(key)),
        SetSetting: vi.fn(async (key: string, value: string): Promise<boolean> => {
            map.set(key, value);
            return true;
        }),
        SetSettingDebounced: vi.fn((key: string, value: string): void => {
            map.set(key, value);
        }),
        DeleteSetting: vi.fn(async (key: string): Promise<boolean> => {
            map.delete(key);
            return true;
        }),
        FlushPendingSettings: vi.fn(async () => undefined),
    };
}

async function flushMicrotasks(): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 0));
}

describe('DashboardEditorComponent Card Grid & Override Layer UX (DOM)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    async function setupEditor(options: {
        config?: DashboardConfig;
        canEdit?: boolean;
        userRoleIds?: string[];
        initialOverrides?: CardGridUserOverrides;
        captureThumbnailDataUrl?: string;
    } = {}) {
        const dashboard = createDashboardDouble(options.config ?? createCardGridConfig());
        const viewer = createCardGridViewerDouble();
        const userStates: FakeDashboardUserState[] = [];
        if (options.initialOverrides) {
            userStates.push(createFakeUserState(
                dashboard.ID,
                USER_ID,
                MergeCardGridUserStateJson(null, {
                    overlay: options.initialOverrides,
                    versions: [],
                    activeVersionId: null,
                    updatedAt: '2026-11-30T11:00:00.000Z',
                }),
            ));
        }

        const settingsStore = createUserSettingsStoreDouble();
        vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(settingsStore as unknown as UserInfoEngine);
        vi.spyOn(UserInfoEngine, 'GetProviderInstance').mockReturnValue(settingsStore as unknown as UserInfoEngine);

        const permissions: DashboardUserPermissions = {
            DashboardID: dashboard.ID,
            CanRead: true,
            CanEdit: options.canEdit ?? true,
            CanDelete: options.canEdit ?? true,
            CanShare: options.canEdit ?? true,
            IsOwner: options.canEdit ?? true,
            PermissionSource: options.canEdit === false ? 'direct' : 'owner',
        };

        const engine = {
            get ProviderToUse() { return baseProvider; },
            Config: vi.fn(async () => undefined),
            Dashboards: [dashboard],
            DashboardCategories: [],
            DashboardPartTypes: [],
            DashboardUserStates: userStates as unknown as MJDashboardUserStateEntity[],
            GetDashboardPermissions: vi.fn(() => permissions),
            DataChange$: new Subject<EngineDataChangeEvent>(),
        };
        vi.spyOn(DashboardEngine, 'Instance', 'get').mockReturnValue(engine as unknown as DashboardEngine);

        const notifications = { CreateSimpleNotification: vi.fn() };
        vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue(notifications as unknown as MJNotificationService);

        const runViewSpy = vi.fn(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: Roles') {
                return {
                    Success: true,
                    Results: [
                        { ID: ROLE_SALES_ID, Name: 'Sales' },
                        { ID: ROLE_EXEC_ID, Name: 'Executives' },
                    ],
                };
            }
            return { Success: true, Results: [] };
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewSpy } as unknown as RunView);

        vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetAllRegistrations').mockImplementation(baseClass => {
            if (baseClass === BaseDashboardPart) {
                return [{
                    Key: SAMPLE_COMPILED_WIDGET.CompiledWidgetClassName!,
                    BaseClass: BaseDashboardPart,
                    RootClass: BaseDashboardPart,
                    SubClass: class FakeCompiledWidget {},
                    Priority: 0,
                    Metadata: { widgetDiscovery: SAMPLE_COMPILED_WIDGET },
                }];
            }
            return [];
        });

        const baseProvider = CreateFakeProvider({
            currentUser: {
                ID: USER_ID,
                Name: 'Amith',
                Email: 'amith@example.com',
                UserRoles: (options.userRoleIds ?? []).map(
                    roleId => new UserRoleInfo({ UserID: USER_ID, RoleID: roleId, Role: roleId }),
                ),
            },
        });
        const getEntityObjectSpy = vi.fn(async <T>(entityName: string): Promise<T> => {
            if (entityName === DASHBOARD_USER_STATES_ENTITY_NAME) {
                return createFakeUserState('', '', null, `created-${userStates.length + 1}`) as T;
            }
            throw new Error(`Unexpected entity requested: ${entityName}`);
        });
        Object.assign(baseProvider, { GetEntityObject: getEntityObjectSpy });

        const captureThumbnailSpy = vi.fn(async () => options.captureThumbnailDataUrl);
        const confirm = {
            Confirm: vi.fn(async () => true),
            ConfirmDelete: vi.fn(async () => true),
        };
        const favorites = {
            IsFavorite: vi.fn(() => false),
            Toggle: vi.fn(async () => true),
            Changed$: new Subject<void>(),
        };

        const fixture = RenderComponentFixture(DashboardEditorComponent, {
            imports: [
                CommonModule,
                FormsModule,
                MJButtonDirective,
                MJStatBadgeComponent,
                MJDialogComponent,
                MJDialogActionsComponent,
                MJEmptyStateComponent,
                StubLoadingComponent,
                DashboardLayerBarComponent,
                WidgetNamespaceBrowserComponent,
            ],
            declarations: [
                DashboardEditorComponent,
                DashboardPartDialogComponent,
                DashboardPropertiesDialogComponent,
                PropertyDefaultEditorComponent,
            ],
            providers: [
                {
                    provide: DashboardViewerFactory,
                    useValue: {
                        Create: vi.fn(() => ({
                            instance: viewer,
                            location: { nativeElement: document.createElement('div') },
                            destroy: vi.fn(),
                        })),
                    },
                },
                { provide: DashboardFavoritesService, useValue: favorites },
                { provide: HomeAppPinService, useValue: { CaptureThumbnail: captureThumbnailSpy } },
                { provide: MJConfirmService, useValue: confirm },
            ],
            inputs: {
                Provider: baseProvider,
                DashboardId: dashboard.ID,
            },
        });

        await flushMicrotasks();
        fixture.detectChanges();
        await flushMicrotasks();
        fixture.detectChanges();

        return {
            fixture,
            editor: fixture.componentInstance,
            engine,
            dashboard,
            viewer,
            userStates,
            settingsStore,
            notifications,
            runViewSpy,
            captureThumbnailSpy,
        };
    }

    describe('SectionToolHost', () => {
        it('denies discovery and editing without edit permission, including personal customization', async () => {
            const { editor, viewer, runViewSpy } = await setupEditor({ canEdit: false });
            const host = editor.SectionToolHost;
            expect(host.Read()).toBeNull();
            expect(host.BeginEdit()).toBe(false);
            runViewSpy.mockClear();
            expect(await host.Catalog()).toEqual([]);
            expect(runViewSpy).not.toHaveBeenCalled();
            editor.TogglePersonalCustomizeMode();
            expect(host.Read()).toBeNull();
            expect(() => host.Commit({})).toThrow();
            expect(viewer.HasUnsavedChanges).toBe(false);
        });

        it('enters Org Default without changing the layout and updates only the in-memory draft on commit', async () => {
            const { editor, dashboard, viewer, userStates } = await setupEditor({ userRoleIds: [ROLE_SALES_ID] });
            const host = editor.SectionToolHost;
            const saved = dashboard.UIConfigDetails;
            const original = structuredClone(viewer.getConfig()?.cardGrid);
            expect(host.Read()).toMatchObject({ DashboardID: DASHBOARD_ID, Target: 'global', RoleID: null, Editing: false });
            expect(await host.Catalog()).toContainEqual(expect.objectContaining({ WidgetId: SAMPLE_COMPILED_WIDGET.WidgetId }));
            expect(() => host.Commit({})).toThrow();
            expect(host.BeginEdit()).toBe(true);
            const snapshot = host.Read();
            if (!snapshot?.CardGrid.globalLayout) throw new Error('Expected global layout');
            snapshot.CardGrid.globalLayout.placements.pop();
            expect(viewer.getConfig()?.cardGrid).toEqual(original);
            expect(viewer.HasUnsavedChanges).toBe(false);
            const changed = vi.fn();
            editor.ConfigChanged.subscribe(changed);
            host.Commit(snapshot.CardGrid);
            expect(changed).toHaveBeenCalledOnce();
            expect(viewer.HasUnsavedChanges).toBe(true);
            expect(viewer.getConfig()?.cardGrid?.globalLayout?.placements).toHaveLength(2);
            expect(dashboard.UIConfigDetails).toBe(saved);
            expect(dashboard.Save).not.toHaveBeenCalled();
            expect(userStates).toHaveLength(0);
        });

        it('rechecks both permissions after entry and ignores stale cached editor rights', async () => {
            const { editor, engine, viewer } = await setupEditor();
            const host = editor.SectionToolHost;
            expect(host.BeginEdit()).toBe(true);
            for (const permission of ['CanRead', 'CanEdit'] as const) {
                engine.GetDashboardPermissions.mockReturnValue({ ...editor.Permissions, [permission]: false });
                expect(host.Read()).toBeNull();
                expect(host.BeginEdit()).toBe(false);
                expect(() => host.Commit({})).toThrow();
            }
            expect(engine.GetDashboardPermissions).toHaveBeenCalledWith(DASHBOARD_ID, USER_ID);
            expect(viewer.HasUnsavedChanges).toBe(false);
        });

        it('refuses a replaced provider, changed viewer or conflicting saved layout', async () => {
            const { editor, viewer } = await setupEditor();
            const host = editor.SectionToolHost;
            const original = editor.Provider;
            editor.Provider = CreateFakeProvider();
            expect(host.Read()).toBeNull();
            editor.Provider = original;
            viewer.HasNewerSavedLayout.mockReturnValue(true);
            expect(host.BeginEdit()).toBe(false);
            viewer.HasNewerSavedLayout.mockReturnValue(false);
            viewer.Dashboard = createDashboardDouble(createCardGridConfig(), 'another-dashboard');
            expect(host.Read()).toBeNull();
        });

        it('withholds the catalog if rights are lost during discovery', async () => {
            const { editor, engine } = await setupEditor();
            const pending = editor.SectionToolHost.Catalog();
            engine.GetDashboardPermissions.mockReturnValue({ ...editor.Permissions, CanRead: false });
            expect(await pending).toEqual([]);
        });

        it('does not expose a mounted editor through a hidden ancestor', async () => {
            const { editor } = await setupEditor();
            const body = editor.BodyElement;
            const container = body.parentElement;
            if (!container) throw new Error('Expected a mounted editor');
            expect(IsDashboardSectionVisible(body)).toBe(true);
            container.style.display = 'none';
            expect(IsDashboardSectionVisible(body)).toBe(false);
            expect(editor.SectionToolHost.Read()).toBeNull();
        });

        it('excludes loading, autosave, saving, hidden and detached editors', async () => {
            const { editor, viewer } = await setupEditor();
            const host = editor.SectionToolHost;
            viewer.isLoading = true;
            expect(host.Read()).toBeNull();
            viewer.isLoading = false;
            viewer.AutoSave = true;
            expect(host.BeginEdit()).toBe(false);
            viewer.AutoSave = false;
            editor.IsSaving = true;
            expect(host.Read()).toBeNull();
            editor.IsSaving = false;
            editor.BodyElement.hidden = true;
            expect(host.BeginEdit()).toBe(false);
            editor.BodyElement.hidden = false;
            expect(host.BeginEdit()).toBe(true);
            editor.BodyElement.remove();
            expect(host.Read()).toBeNull();
            expect(() => host.Commit({})).toThrow();
        });

        it('allows an existing role without replacing another layer or entering personal edits', async () => {
            const { editor, viewer } = await setupEditor();
            const host = editor.SectionToolHost;
            expect(host.BeginEdit()).toBe(true);
            await flushMicrotasks();
            editor.OnEditTargetChange('role');
            editor.OnRoleSelected(ROLE_EXEC_ID);
            expect(host.Read()).toBeNull();
            editor.OnRoleSelected(ROLE_SALES_ID);
            const state = host.Read();
            expect(state).toMatchObject({ Target: 'role', RoleID: ROLE_SALES_ID, Editing: true });
            if (!state?.CardGrid.roleLayouts?.length) throw new Error('Expected role layout');
            state.CardGrid.roleLayouts[0].placements.pop();
            state.CardGrid.globalLayout = undefined;
            host.Commit(state.CardGrid);
            expect(viewer.getConfig()?.cardGrid?.roleLayouts?.[0].placements).toHaveLength(1);
            expect(viewer.getConfig()?.cardGrid?.globalLayout?.placements).toHaveLength(3);
            editor.OnEditTargetChange('personal');
            expect(host.Read()).toBeNull();
            expect(() => host.Commit(state.CardGrid)).toThrow();
        });
    });

    it('switches a Golden Layout dashboard into Card Grid Canvas mode, scaffolds globalLayout, saves, and switches back non-destructively', async () => {
        const { fixture, editor, dashboard, viewer } = await setupEditor({
            config: createGoldenLayoutConfig(),
            canEdit: true,
        });

        expect(editor.IsCardGridMode).toBe(false);
        expect(Query(fixture, 'mj-dashboard-layer-bar')).toBeNull();

        // Enter Edit mode -> Layout Mode switcher appears
        Click(fixture, '.dashboard-editor-edit');
        fixture.detectChanges();
        expect(Query(fixture, '.mode-bar-btn[data-layout-mode="golden-layout"].is-active')).not.toBeNull();

        // Switch to Card Grid Canvas
        Click(fixture, '.mode-bar-btn[data-layout-mode="card-grid"]');
        await flushMicrotasks();
        fixture.detectChanges();

        expect(editor.IsCardGridMode).toBe(true);
        expect(editor.EditTarget).toBe('global');
        expect(editor.HasUnsavedChanges).toBe(true);
        expect(Query(fixture, 'mj-dashboard-layer-bar')).not.toBeNull();
        expect(Text(fixture, '.layer-banner--global')).toContain('Editing Org Default');
        expect(viewer.getConfig()?.layoutMode).toBe('card-grid');
        expect(viewer.getConfig()?.cardGrid?.globalLayout?.placements).toEqual([]);

        // Save persists layoutMode: 'card-grid' and globalLayout to MJ: Dashboards.UIConfigDetails
        await editor.SaveDashboard();
        fixture.detectChanges();
        const savedCfg = JSON.parse(dashboard.UIConfigDetails) as DashboardConfig;
        expect(savedCfg.layoutMode).toBe('card-grid');
        expect(savedCfg.cardGrid?.globalLayout).toBeDefined();

        // Re-enter edit and switch back to Golden Layout (preserving cardGrid)
        Click(fixture, '.dashboard-editor-edit');
        fixture.detectChanges();
        Click(fixture, '.mode-bar-btn[data-layout-mode="golden-layout"]');
        await flushMicrotasks();
        fixture.detectChanges();
        expect(editor.IsCardGridMode).toBe(false);
        expect(viewer.getConfig()?.layoutMode).toBe('golden-layout');
        expect(viewer.getConfig()?.cardGrid).toBeDefined();
    });

    it('keeps View Mode quiet with a subtle Customize indicator, persists personal overrides & versions to MJ: Dashboard User States, and supports Confirm Reset with auto-snapshot + Restore', async () => {
        const { fixture, editor, dashboard, viewer, userStates, settingsStore } = await setupEditor({
            config: createCardGridConfig(),
            canEdit: false,
            userRoleIds: [ROLE_SALES_ID],
        });

        // Quiet View Mode: shows Customize (no Edit), hides layer bar completely
        expect(Query(fixture, '.dashboard-editor-edit')).toBeNull();
        expect(Query(fixture, '.dashboard-editor-customize')).not.toBeNull();
        expect(Query(fixture, 'mj-dashboard-layer-bar')).toBeNull();
        expect(Query(fixture, '.customize-active-dot')).toBeNull();

        // Enter personal Customize mode -> layer bar reveals Role base + Your Layer
        Click(fixture, '.dashboard-editor-customize');
        fixture.detectChanges();
        expect(editor.IsCustomizingPersonal).toBe(true);
        expect(viewer.IsEditing).toBe(true);
        expect(Query(fixture, '.layer-target-switcher')).toBeNull(); // non-admins don't see admin switcher
        expect(Text(fixture, '.layer-pill--base')).toBe('Base: Role — Sales');
        expect(Text(fixture, '.layer-pill--personal')).toBe('Your Layer: Unmodified');

        // 2D resize (colSpan + rowSpan) -> persists to MJ: Dashboard User States, NOT UserInfoEngine, NOT MJ: Dashboards
        viewer.CardGridPlacementResized.emit({ placementId: 'p-pipeline', colSpan: 12, rowSpan: 3 });
        await flushMicrotasks();
        fixture.detectChanges();
        expect(userStates).toHaveLength(1);
        expect(userStates[0].Save).toHaveBeenCalled();
        expect(settingsStore.SetSetting).not.toHaveBeenCalled();
        expect(dashboard.Save).not.toHaveBeenCalled();
        const storedAfterResize = ParseCardGridUserStateJson(userStates[0].UserState);
        expect(storedAfterResize.overlay.placements['p-pipeline']?.colSpan).toBe(12);
        expect(storedAfterResize.overlay.placements['p-pipeline']?.rowSpan).toBe(3);
        expect(Text(fixture, '.layer-pill--personal')).toBe('Your Layer: +1 customization');

        // Reorder with 2D row-break override (startNewRowOverrides)
        viewer.CardGridPlacementReordered.emit({
            placementId: 'p-quota',
            targetIndex: 0,
            orderedIds: ['p-quota', 'p-pipeline'],
            startNewRowOverrides: { 'p-pipeline': true },
        });
        await flushMicrotasks();
        fixture.detectChanges();
        const storedAfterReorder = ParseCardGridUserStateJson(userStates[0].UserState);
        expect((storedAfterReorder.overlay.placements['p-pipeline'] as { startNewRow?: boolean }).startNewRow).toBe(true);

        // Open Part Gallery modal via viewer floating bar event & add part
        viewer.CardGridAddWidgetRequested.emit();
        await flushMicrotasks();
        fixture.detectChanges();
        const galleryModal = Query(fixture, '.dashboard-editor-gallery');
        expect(galleryModal).not.toBeNull();
        const galleryDialog = Query(fixture, '.dashboard-editor-gallery [role="dialog"]');
        expect(galleryDialog).not.toBeNull();
        expect(galleryDialog?.getAttribute('aria-modal')).toBe('true');
        expect(galleryDialog?.getAttribute('aria-label')).toBe('Part Gallery');
        expect(Query(fixture, '.wnb-title')?.textContent).toContain('Part Gallery');
        expect(Query(fixture, '.gallery-modal-backdrop')).not.toBeNull();
        expect(Query(fixture, '[role="tree"]')).not.toBeNull();
        // 4 built-in Data & Views parts + 1 discovered app widget = 5 cards in the Namespace-aware Part Gallery
        expect(QueryAll(fixture, 'article.wnb-card[data-part-kind="data-view"]')).toHaveLength(4);
        expect(QueryAll(fixture, 'article.wnb-card[data-widget-id]')).toHaveLength(1);
        expect(QueryAll(fixture, 'article.wnb-card')).toHaveLength(5);

        // Filter by execution mode dropdown (All / Compiled / Runtime / Data & Views)
        const modeSelect = Query(fixture, 'select[data-testid="wnb-kind-filter"]') as HTMLSelectElement;
        expect(modeSelect).not.toBeNull();
        modeSelect.value = 'compiled-angular';
        modeSelect.dispatchEvent(new Event('change'));
        fixture.detectChanges();
        expect(QueryAll(fixture, 'article.wnb-card')).toHaveLength(1);
        modeSelect.value = 'all';
        modeSelect.dispatchEvent(new Event('change'));
        fixture.detectChanges();

        Click(fixture, 'article.wnb-card[data-widget-id] .wnb-add-btn');
        await flushMicrotasks();
        fixture.detectChanges();
        expect(editor.OverrideBreakdown.AddedCount).toBe(1);
        expect(Text(fixture, '.wnb-added-btn')).toContain('Added');

        // Pressing Escape closes the Widget Gallery modal cleanly
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await flushMicrotasks();
        fixture.detectChanges();
        expect(Query(fixture, '.dashboard-editor-gallery')).toBeNull();

        // Open the collapsible Dashboard Studio left-rail Parts Palette and verify click-to-add & collapse
        Click(fixture, 'button.dashboard-editor-palette-toggle');
        await flushMicrotasks();
        fixture.detectChanges();
        expect(Query(fixture, 'aside.dashboard-editor-palette')).not.toBeNull();
        expect(Query(fixture, '[data-testid="wnb-palette"]')).not.toBeNull();
        Click(fixture, '.wnb-palette-collapse-btn');
        fixture.detectChanges();
        expect(Query(fixture, 'aside.dashboard-editor-palette')).toBeNull();

        // Drop another widget directly onto canvas via CardGridWidgetDropped
        viewer.CardGridWidgetDropped.emit({ widgetId: SAMPLE_COMPILED_WIDGET.WidgetId, targetIndex: 2 });
        await flushMicrotasks();
        fixture.detectChanges();
        expect(editor.OverrideBreakdown.AddedCount).toBe(2);

        // Save a named version via Versions popover
        Click(fixture, '.layer-versions-btn');
        fixture.detectChanges();
        const versionInput = Query(fixture, '.versions-name-input') as HTMLInputElement;
        versionInput.value = 'Sales Q4 Focus';
        versionInput.dispatchEvent(new Event('input'));
        fixture.detectChanges();
        Click(fixture, '.versions-save-btn');
        await flushMicrotasks();
        fixture.detectChanges();
        expect(editor.SavedVersions).toHaveLength(1);
        expect(editor.SavedVersions[0].name).toBe('Sales Q4 Focus');

        // Exit Customize mode -> Quiet View Mode now shows subtle dot + count pill + tooltip on Customize button
        viewer.CardGridDoneCustomizing.emit();
        fixture.detectChanges();
        expect(editor.IsCustomizingPersonal).toBe(false);
        expect(Query(fixture, 'mj-dashboard-layer-bar')).toBeNull();
        expect(Query(fixture, '.customize-active-dot')).not.toBeNull();
        expect(Text(fixture, '.customize-count-pill')).toBe(String(editor.OverrideBreakdown.TotalCount));
        expect(Attr(fixture, '.dashboard-editor-customize', 'title')).toContain('Personal layout active');

        // Re-enter Customize mode -> Reset opens Confirm Reset dialog (checked-by-default auto-snapshot)
        Click(fixture, '.dashboard-editor-customize');
        fixture.detectChanges();
        Click(fixture, '.layer-reset-btn');
        fixture.detectChanges();
        expect(Query(fixture, 'mj-dashboard-layer-bar .mj-dialog-container[role="alertdialog"]')).not.toBeNull();

        Click(fixture, '.layer-reset-confirm-btn');
        await flushMicrotasks();
        fixture.detectChanges();

        expect(editor.OverrideBreakdown.HasCustomizations).toBe(false);
        expect(dashboard.Save).not.toHaveBeenCalled();
        // Auto-snapshot before reset + earlier named version = 2 saved versions persisted
        expect(editor.SavedVersions).toHaveLength(2);
        expect(editor.SavedVersions[0].autoSaved).toBe(true);

        // Restore the auto-saved snapshot via Versions popover
        Click(fixture, '.layer-versions-btn');
        fixture.detectChanges();
        const autoVersionId = editor.SavedVersions[0].id;
        Click(fixture, `.version-row[data-version-id="${autoVersionId}"] .version-restore-btn`);
        await flushMicrotasks();
        fixture.detectChanges();
        expect(editor.OverrideBreakdown.AddedCount).toBe(2);
    });

    it('captures View-Mode last-render thumbnail into MJ: Dashboard User States and refreshes missing shared Dashboard.Thumbnail', async () => {
        const thumbDataUrl = 'data:image/jpeg;base64,CLEANVIEWTHUMB';
        const { editor, dashboard, userStates, captureThumbnailSpy } = await setupEditor({
            config: createCardGridConfig(),
            canEdit: true,
            captureThumbnailDataUrl: thumbDataUrl,
        });

        // Give body element realistic dimensions (jsdom defaults to 0x0)
        vi.spyOn(editor.BodyElement, 'getBoundingClientRect').mockReturnValue({
            width: 1200,
            height: 800,
            top: 0,
            left: 0,
            bottom: 800,
            right: 1200,
            x: 0,
            y: 0,
            toJSON: () => ({}),
        });

        const captured = await editor.CaptureViewModeThumbnail();
        expect(captured).toBe(thumbDataUrl);
        expect(captureThumbnailSpy).toHaveBeenCalledTimes(1);
        expect(userStates).toHaveLength(1);
        expect(ParseLastRenderThumbnailJson(userStates[0].UserState)?.dataUrl).toBe(thumbDataUrl);
        // Owner with no personal overrides and missing Thumbnail also refreshes MJ: Dashboards.Thumbnail
        expect(dashboard.Thumbnail).toBe(thumbDataUrl);
        expect(dashboard.Save).toHaveBeenCalledTimes(1);
    });

    it('lets admins edit Org Default with Lock/Unlock controls and persist directly to MJ: Dashboards.UIConfigDetails', async () => {
        const { fixture, editor, dashboard, viewer } = await setupEditor({
            config: createCardGridConfig(),
            canEdit: true,
            userRoleIds: [ROLE_SALES_ID], // admin belongs to Sales, yet editing Org Default previews Global!
        });

        Click(fixture, '.dashboard-editor-edit');
        await flushMicrotasks();
        fixture.detectChanges();

        expect(editor.EditTarget).toBe('global');
        expect(viewer.UserRoleIds).toEqual([GLOBAL_LAYER_PREVIEW_SENTINEL_ROLE_ID]);
        expect(Text(fixture, '.layer-banner--global')).toContain(
            'Editing Org Default — changes apply to all users without a role layout.',
        );

        // 2D resize (colSpan + rowSpan) p-kpi in Org Default
        viewer.CardGridPlacementResized.emit({ placementId: 'p-kpi', colSpan: 8, rowSpan: 3 });
        await flushMicrotasks();
        fixture.detectChanges();

        // Open Placement Locks panel and lock p-kpi
        Click(fixture, '.layer-locks-toggle-btn');
        fixture.detectChanges();
        Click(fixture, '.layer-lock-row[data-placement-id="p-kpi"] .layer-lock-toggle');
        fixture.detectChanges();
        expect(Attr(fixture, '.layer-lock-row[data-placement-id="p-kpi"] .layer-lock-toggle', 'aria-pressed')).toBe('true');

        // Save persists changes to MJ: Dashboards.UIConfigDetails
        await editor.SaveDashboard();
        fixture.detectChanges();

        expect(dashboard.Save).toHaveBeenCalledTimes(1);
        const saved = JSON.parse(dashboard.UIConfigDetails) as DashboardConfig;
        const savedKpi = saved.cardGrid?.globalLayout?.placements.find(p => p.placementId === 'p-kpi');
        expect(savedKpi?.colSpan).toBe(8);
        expect(savedKpi?.rowSpan).toBe(3);
        expect(savedKpi?.locked).toBe(true);
    });

    it('lets admins create, configure priority, lock, and delete Role Layouts from MJ: Roles', async () => {
        const { fixture, editor, dashboard, viewer, runViewSpy } = await setupEditor({
            config: createCardGridConfig(),
            canEdit: true,
        });

        Click(fixture, '.dashboard-editor-edit');
        await flushMicrotasks();
        fixture.detectChanges();

        // Switch Editing Target to Role Layout
        Click(fixture, '.layer-target-btn[data-target="role"]');
        await flushMicrotasks();
        fixture.detectChanges();

        expect(runViewSpy).toHaveBeenCalledWith(
            expect.objectContaining({ EntityName: 'MJ: Roles', ResultType: 'simple' }),
            expect.anything(),
        );
        expect(editor.SelectedRoleId).toBe(ROLE_SALES_ID);
        expect(viewer.UserRoleIds).toEqual([ROLE_SALES_ID]);
        expect(Text(fixture, '.layer-banner--role')).toContain(
            'Editing Role Layout: Sales — overrides Org Default for members of this role.',
        );

        // Select Executives (currently inheriting Org Default) -> Create role layout (copies Org Default)
        const roleSelect = Query(fixture, '.layer-role-select') as HTMLSelectElement;
        roleSelect.value = ROLE_EXEC_ID;
        roleSelect.dispatchEvent(new Event('change'));
        fixture.detectChanges();

        expect(editor.SelectedRoleHasLayout).toBe(false);
        Click(fixture, '.layer-create-role-btn');
        fixture.detectChanges();

        expect(editor.SelectedRoleHasLayout).toBe(true);
        expect(viewer.UserRoleIds).toEqual([ROLE_EXEC_ID]);
        expect(Text(fixture, '.layer-banner--role')).toContain(
            'Editing Role Layout: Executives — overrides Org Default for members of this role.',
        );

        // Change Executives priority to 200, 2D resize p-kpi (colSpan + rowSpan), and save
        const priorityInput = Query(fixture, '.layer-priority-input') as HTMLInputElement;
        priorityInput.value = '200';
        priorityInput.dispatchEvent(new Event('change'));
        fixture.detectChanges();

        viewer.CardGridPlacementResized.emit({ placementId: 'p-kpi', colSpan: 12, rowSpan: 2 });
        await flushMicrotasks();
        fixture.detectChanges();

        await editor.SaveDashboard();
        fixture.detectChanges();

        const savedAfterCreate = JSON.parse(dashboard.UIConfigDetails) as DashboardConfig;
        const execRoleLayout = savedAfterCreate.cardGrid?.roleLayouts?.find(rl => rl.roleId === ROLE_EXEC_ID);
        expect(execRoleLayout).toBeDefined();
        expect(execRoleLayout?.priority).toBe(200);
        expect(execRoleLayout?.placements).toHaveLength(3); // copied from Org Default
        const execKpi = execRoleLayout?.placements.find(p => p.placementId === 'p-kpi');
        expect(execKpi?.colSpan).toBe(12);
        expect(execKpi?.rowSpan).toBe(2);

        // Re-enter edit, switch to Role Layout -> Executives -> Delete Role Layout -> Save
        Click(fixture, '.dashboard-editor-edit');
        await flushMicrotasks();
        fixture.detectChanges();
        Click(fixture, '.layer-target-btn[data-target="role"]');
        await flushMicrotasks();
        fixture.detectChanges();
        editor.OnRoleSelected(ROLE_EXEC_ID);
        fixture.detectChanges();
        Click(fixture, '.layer-delete-role-btn');
        fixture.detectChanges();

        expect(editor.SelectedRoleHasLayout).toBe(false);
        await editor.SaveDashboard();
        fixture.detectChanges();

        const savedAfterDelete = JSON.parse(dashboard.UIConfigDetails) as DashboardConfig;
        expect(savedAfterDelete.cardGrid?.roleLayouts?.some(rl => rl.roleId === ROLE_EXEC_ID)).toBe(false);
    });

    it('configures a Card Grid placement via <mj-dashboard-part-dialog Mode="edit"> and edits Properties & Wires via <mj-dashboard-properties-dialog>, persisting to MJ: Dashboard User States', async () => {
        const { fixture, editor, dashboard, viewer, userStates } = await setupEditor({
            config: createCardGridConfig(),
            canEdit: false,
            userRoleIds: [ROLE_SALES_ID],
        });

        // Enter personal Customize mode
        Click(fixture, '.dashboard-editor-customize');
        fixture.detectChanges();

        // 1. Viewer emits configure-part-requested -> opens unified <mj-dashboard-part-dialog Mode="edit">
        viewer.PanelInteraction.emit({
            panelId: 'p-pipeline',
            interactionType: 'custom',
            payload: { action: 'configure-part-requested' },
        });
        await flushMicrotasks();
        fixture.detectChanges();

        expect(editor.PartDialogMode).toBe('edit');
        expect(editor.EditPartPanel?.id).toBe('p-pipeline');
        expect(Query(fixture, 'mj-dashboard-part-dialog')).not.toBeNull();

        // Save updated title + config from the part dialog -> persists to personal MJ: Dashboard User States
        await editor.OnPartDialogSaved({
            PartType: { ID: 'pt-comp', Name: 'Component', Icon: 'fa-solid fa-cube' } as unknown as MJDashboardPartTypeEntity,
            Title: 'Enterprise Pipeline',
            Icon: 'fa-solid fa-chart-line',
            Config: { type: 'Component', componentName: 'SalesPipeline', props: { stage: 'Negotiation' } },
        });
        await flushMicrotasks();
        fixture.detectChanges();

        expect(Query(fixture, 'mj-dashboard-part-dialog')).toBeNull();
        expect(dashboard.Save).not.toHaveBeenCalled();
        expect(userStates).toHaveLength(1);
        const stateAfterConfig = ParseCardGridUserStateJson(userStates[0].UserState);
        expect(stateAfterConfig.overlay.placements['p-pipeline']?.title).toBe('Enterprise Pipeline');
        expect(stateAfterConfig.overlay.placements['p-pipeline']?.config?.props).toEqual({ stage: 'Negotiation' });

        // 2. Click Properties button in Customize header -> opens unified <mj-dashboard-properties-dialog>
        Click(fixture, '.dashboard-editor-properties');
        await flushMicrotasks();
        fixture.detectChanges();
        expect(editor.PropertiesDialogOpen).toBe(true);
        expect(Query(fixture, 'mj-dashboard-properties-dialog')).not.toBeNull();

        // Save dashboard properties & wires -> updates live viewer and persists to MJ: Dashboard User States
        await editor.OnPropertiesDialogSaved({
            Properties: [{ Name: 'Region', Type: 'string', Default: { Value: 'NA' } }],
            Wires: [{ Panel: 'p-pipeline', Event: 'RegionSelected', Value: 'region', Property: 'Region' }],
        });
        await flushMicrotasks();
        fixture.detectChanges();

        expect(Query(fixture, 'mj-dashboard-properties-dialog')).toBeNull();
        expect(viewer.SetPropertiesAndWires).toHaveBeenCalledWith(
            [{ Name: 'Region', Type: 'string', Default: { Value: 'NA' } }],
            [{ Panel: 'p-pipeline', Event: 'RegionSelected', Value: 'region', Property: 'Region' }],
        );
        const stateAfterProps = ParseCardGridUserStateJson(userStates[0].UserState);
        expect(stateAfterProps.properties).toEqual([{ Name: 'Region', Type: 'string', Default: { Value: 'NA' } }]);
        expect(stateAfterProps.wires).toEqual([{ Panel: 'p-pipeline', Event: 'RegionSelected', Value: 'region', Property: 'Region' }]);
    });

    it('toggles Standard vs Full Width in Personal Customize mode and persists to MJ: Dashboard User States', async () => {
        const personalCtx = await setupEditor({
            config: createCardGridConfig(),
            canEdit: false,
        });

        Click(personalCtx.fixture, '.dashboard-editor-customize');
        personalCtx.fixture.detectChanges();
        expect(personalCtx.editor.ActiveLayoutWidth).toBe('standard');

        Click(personalCtx.fixture, '.layer-width-btn[data-layout-width="full"]');
        await flushMicrotasks();
        personalCtx.fixture.detectChanges();

        expect(personalCtx.editor.ActiveLayoutWidth).toBe('full');
        expect(personalCtx.viewer.UserOverrides?.layoutWidth).toBe('full');
        expect(personalCtx.userStates).toHaveLength(1);
        expect(ParseCardGridUserStateJson(personalCtx.userStates[0].UserState).overlay.layoutWidth).toBe('full');
        expect(personalCtx.dashboard.Save).not.toHaveBeenCalled();
    });

    it('toggles Standard vs Full Width in Admin Org Default mode and saves to UIConfigDetails', async () => {
        const adminCtx = await setupEditor({
            config: createCardGridConfig(),
            canEdit: true,
        });

        Click(adminCtx.fixture, '.dashboard-editor-edit');
        adminCtx.fixture.detectChanges();
        expect(adminCtx.editor.EditTarget).toBe('global');
        expect(adminCtx.editor.ActiveLayoutWidth).toBe('standard');

        Click(adminCtx.fixture, '.layer-width-btn[data-layout-width="full"]');
        await flushMicrotasks();
        adminCtx.fixture.detectChanges();

        expect(adminCtx.editor.ActiveLayoutWidth).toBe('full');
        expect(adminCtx.editor.HasUnsavedChanges).toBe(true);
        await adminCtx.editor.SaveDashboard();
        const savedCfg = JSON.parse(adminCtx.dashboard.UIConfigDetails) as DashboardConfig;
        expect(savedCfg.cardGrid?.layoutWidth).toBe('full');
        expect(savedCfg.cardGrid?.globalLayout?.layoutWidth).toBe('full');
    });
});
