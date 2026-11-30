import { describe, expect, it, vi, afterEach } from 'vitest';
import { EventEmitter } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject } from 'rxjs';
import { CompositeKey, RunView, UserRoleInfo } from '@memberjunction/core';
import type { EngineDataChangeEvent, IMetadataProvider } from '@memberjunction/core';
import { DashboardEngine, UserInfoEngine } from '@memberjunction/core-entities';
import type { DashboardUserPermissions, MJDashboardCategoryEntity, MJDashboardEntity, MJDashboardPartTypeEntity } from '@memberjunction/core-entities';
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
    BuildCardGridOverridesStorageKey,
    DashboardPartDialogComponent,
    DashboardPropertiesDialogComponent,
    PropertyDefaultEditorComponent,
} from '@memberjunction/ng-dashboard-viewer';
import type {
    CardGridLayoutConfig,
    CardGridUserOverrides,
    DashboardConfig,
    DashboardConfigChangedEvent,
    DashboardNavRequestEvent,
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
import { DashboardEditorComponent } from './dashboard-editor.component';
import { DashboardLayerBarComponent } from './dashboard-layer-bar.component';
import { DashboardViewerFactory } from './dashboard-viewer-factory';
import { GLOBAL_LAYER_PREVIEW_SENTINEL_ROLE_ID } from './dashboard-layer-state';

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
        CardGridHasOverrides: null as boolean | null,
        CardGridHiddenCount: 0,
        CardGridCatalogOpen: false,
        NavigationRequested: new EventEmitter<DashboardNavRequestEvent>(),
        DashboardSaved: new EventEmitter<MJDashboardEntity>(),
        error: new EventEmitter<{ message: string; error?: Error }>(),
        configChanged: new EventEmitter<DashboardConfigChangedEvent>(),
        PanelInteraction: new EventEmitter<PanelInteractionEvent>(),
        CardGridPlacementReordered: new EventEmitter<{ placementId: string; targetIndex: number; orderedIds: string[] }>(),
        CardGridPlacementResized: new EventEmitter<{ placementId: string; colSpan: number; rowSpan?: number }>(),
        CardGridAddWidgetRequested: new EventEmitter<void>(),
        CardGridResetRequested: new EventEmitter<void>(),
        CardGridDoneCustomizing: new EventEmitter<void>(),
        CardGridWidgetDropped: new EventEmitter<{ widgetId: string; targetIndex: number }>(),
        WaitForLayoutReady: async (): Promise<void> => undefined,
        HasUnsavedChanges: false,
        LastSaveError: null as string | null,
        getConfig: (): DashboardConfig | null => currentConfig,
        GetPartTypes: (): MJDashboardPartTypeEntity[] => [],
        GetDashboardProperties: (): DashboardProperty[] => [],
        GetWires: (): DashboardWire[] => [],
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
    } = {}) {
        const dashboard = createDashboardDouble(options.config ?? createCardGridConfig());
        const viewer = createCardGridViewerDouble();

        const initialSettings: Record<string, string> = {};
        if (options.initialOverrides) {
            const key = BuildCardGridOverridesStorageKey(dashboard.ID);
            if (key) initialSettings[key] = JSON.stringify(options.initialOverrides);
        }
        const settingsStore = createUserSettingsStoreDouble(initialSettings);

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
            Config: vi.fn(async () => undefined),
            Dashboards: [dashboard],
            DashboardCategories: [],
            DashboardPartTypes: [],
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
                { provide: HomeAppPinService, useValue: { CaptureThumbnail: vi.fn(async () => undefined) } },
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

        return { fixture, editor: fixture.componentInstance, dashboard, viewer, settingsStore, notifications, runViewSpy };
    }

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

    it('lets read-only users customize their personal Card Grid layer via viewer events and Widget Gallery, persisting only to UserInfoEngine, and reset without touching org/role layouts', async () => {
        const { fixture, editor, dashboard, viewer, settingsStore } = await setupEditor({
            config: createCardGridConfig(),
            canEdit: false,
            userRoleIds: [ROLE_SALES_ID],
        });

        // View mode: shows Customize (no Edit) and shows Role base pill
        expect(Query(fixture, '.dashboard-editor-edit')).toBeNull();
        expect(Query(fixture, '.dashboard-editor-customize')).not.toBeNull();
        expect(Text(fixture, '.layer-pill--base')).toBe('Base: Role — Sales');
        expect(Text(fixture, '.layer-pill--personal')).toBe('Your Layer: Unmodified');

        // Enter personal Customize mode
        Click(fixture, '.dashboard-editor-customize');
        fixture.detectChanges();
        expect(editor.IsCustomizingPersonal).toBe(true);
        expect(viewer.IsEditing).toBe(true);
        expect(Query(fixture, '.layer-target-switcher')).toBeNull(); // non-admins don't see admin switcher

        // 2D resize (colSpan + rowSpan) via viewer event -> persists to UserInfoEngine, NOT MJ: Dashboards
        viewer.CardGridPlacementResized.emit({ placementId: 'p-pipeline', colSpan: 12, rowSpan: 3 });
        await flushMicrotasks();
        fixture.detectChanges();
        expect(settingsStore.SetSetting).toHaveBeenCalled();
        expect(dashboard.Save).not.toHaveBeenCalled();
        const storageKey = BuildCardGridOverridesStorageKey(dashboard.ID)!;
        const storedPersonal = JSON.parse(settingsStore.map.get(storageKey) ?? '{}') as CardGridUserOverrides;
        expect(storedPersonal.placements['p-pipeline']?.colSpan).toBe(12);
        expect(storedPersonal.placements['p-pipeline']?.rowSpan).toBe(3);
        expect(Text(fixture, '.layer-pill--personal')).toBe('Your Layer: +1 customization');

        // Reorder via viewer event
        viewer.CardGridPlacementReordered.emit({ placementId: 'p-quota', targetIndex: 0, orderedIds: ['p-quota', 'p-pipeline'] });
        await flushMicrotasks();
        fixture.detectChanges();

        // Open Widget Gallery via viewer floating bar event & add widget
        viewer.CardGridAddWidgetRequested.emit();
        await flushMicrotasks();
        fixture.detectChanges();
        expect(Query(fixture, '.dashboard-editor-gallery')).not.toBeNull();
        expect(QueryAll(fixture, '.gallery-card')).toHaveLength(1);

        Click(fixture, '.gallery-add-btn');
        await flushMicrotasks();
        fixture.detectChanges();
        expect(editor.OverrideBreakdown.AddedCount).toBe(1);

        // Drop another widget directly onto canvas via CardGridWidgetDropped
        viewer.CardGridWidgetDropped.emit({ widgetId: SAMPLE_COMPILED_WIDGET.WidgetId, targetIndex: 2 });
        await flushMicrotasks();
        fixture.detectChanges();
        expect(editor.OverrideBreakdown.AddedCount).toBe(2);

        // Reset to Role Default via Reset button -> deletes user overrides only; dashboard untouched
        Click(fixture, '.layer-reset-btn');
        await flushMicrotasks();
        fixture.detectChanges();
        expect(settingsStore.DeleteSetting).toHaveBeenCalled();
        expect(editor.OverrideBreakdown.HasCustomizations).toBe(false);
        expect(dashboard.Save).not.toHaveBeenCalled();

        // Done via viewer floating bar exits personal Customize mode
        viewer.CardGridDoneCustomizing.emit();
        fixture.detectChanges();
        expect(editor.IsCustomizingPersonal).toBe(false);
        expect(viewer.IsEditing).toBe(false);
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
});
