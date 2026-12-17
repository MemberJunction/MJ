import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output, TemplateRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { BehaviorSubject, Subject } from 'rxjs';
import type {
    EntityInfo,
    EntityRecordNameInput,
    EntityRecordNameResult,
    IMetadataProvider,
    RunViewParams,
    UserInfo,
} from '@memberjunction/core';
import {
    DashboardEngine,
    MJDashboardCategoryEntity,
    MJDashboardEntity,
    MJDashboardPartTypeEntity,
    MJUserFavoriteEntity,
    MJUserNotificationEntity,
    QueryEngine,
    ResourceData,
    UserApplicationAccessStatus,
    UserInfoEngine,
    UserViewEngine,
} from '@memberjunction/core-entities';
import type { ComponentSpec, WidgetSurface } from '@memberjunction/interactive-component-types';
import { ActionEngineBase } from '@memberjunction/actions-base';
import { ApplicationManager, BaseApplication } from '@memberjunction/ng-base-application';
import {
    CardGridLayoutConfig,
    CardGridUserOverrides,
    DashboardConfigChangedEvent,
    DashboardNameDialogComponent,
    DashboardNavRequestEvent,
    DashboardPanel,
    DashboardPartDialogComponent,
    DashboardPropertiesDialogComponent,
    DashboardProperty,
    DashboardWire,
    PanelInteractionEvent,
    PropertyDefaultEditorComponent,
    ResolvedCardGridLayout,
    ResolveLayeredCardGridLayout,
} from '@memberjunction/ng-dashboard-viewer';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
    HomeAppPinnedItem,
    HomeAppPinService,
    NavigationService,
    RecentAccessItem,
    RecentAccessService,
} from '@memberjunction/ng-shared';
import {
    MJAccordionModule,
    MJButtonDirective,
    MJClickableDirective,
    MJConfirmService,
    MJDialogActionsComponent,
    MJDialogComponent,
    MJPageBodyComponent,
    MJPageHeaderComponent,
    MJPageLayoutComponent,
    MJPageSearchComponent,
} from '@memberjunction/ng-ui-components';
import {
    MJBadgeComponent,
    MJCardComponent,
    MJRowComponent,
    MJRowContentDirective,
    MJRowLeadingDirective,
    MJRowTrailingDirective,
    MJStatTileComponent,
    MJSurfaceComponent,
} from '@memberjunction/ui-primitives-core/angular';
import {
    Click,
    Query,
    QueryAll,
    RenderComponentFixture,
    StubEmptyStateComponent,
    StubLoadingComponent,
    TypeInto,
    UseFakeGlobalProvider,
} from '@memberjunction/ng-test-utils';
import { AutoInstallDashboardsApp } from '../shared/dashboards-app.helpers';
import { ActionPinConfigResult } from './action-pin-config-dialog.component';
import { ActionPinRunResult } from './action-pin-runner-dialog.component';
import { HomeDashboardComponent } from './home-dashboard.component';
import { DashboardLayerBarComponent } from '../DashboardEditor/dashboard-layer-bar.component';
import { HomeDashboardSwitcherComponent } from './home-dashboard-switcher.component';
import {
    BuildDefaultHomeCardGridConfig,
    HOME_PINNED_SHORTCUTS_WIDGET_CLASS,
    HOME_QUICK_ACCESS_WIDGET_CLASS,
} from './home-layered-layout';
import {
    DASHBOARD_USER_STATES_ENTITY_NAME,
    ParseCardGridUserStateJson,
} from '../DashboardEditor/dashboard-user-state-storage';
import type { MJDashboardUserStateEntity } from '@memberjunction/core-entities';

vi.mock('../shared/dashboards-app.helpers', async importOriginal => ({
    ...(await importOriginal<typeof import('../shared/dashboards-app.helpers')>()),
    AutoInstallDashboardsApp: vi.fn(),
}));

@Component({ standalone: true, selector: 'mj-action-pin-config-dialog', template: '' })
class CatalogTestActionPinConfigDialogStub {
    @Input() Visible = false;
    @Input() ActionID: string | null = null;
    @Input() ActionName: string | null = null;
    @Input() ActionDescription: string | null = null;
    @Output() Result = new EventEmitter<ActionPinConfigResult>();
}

@Component({ standalone: true, selector: 'mj-action-pin-runner-dialog', template: '' })
class CatalogTestActionPinRunnerDialogStub {
    @Input() Visible = false;
    @Input() Pin: HomeAppPinnedItem | null = null;
    @Output() Result = new EventEmitter<ActionPinRunResult>();
}

@Component({ standalone: true, selector: 'mj-user-app-config', template: '' })
class CatalogTestUserAppConfigStub {
    @Input() ShowDialog = false;
    @Output() ShowDialogChange = new EventEmitter<boolean>();
    @Output() ConfigSaved = new EventEmitter<void>();
}

@Component({ standalone: true, selector: 'mj-dashboard-editor', template: '' })
class CatalogTestDashboardEditorStub {
    @Input() Provider: IMetadataProvider | null = null;
    @Input() DashboardId: string | null = null;
    @Input() StartInEditMode = false;
    @Output() StartInEditModeChange = new EventEmitter<boolean>();
    @Input() TitleTemplate: TemplateRef<object> | null = null;
    @Input() ShowOpenInDashboards = false;
    @Input() BodyStyle: 'fill' | 'card' = 'fill';
    @Output() Loaded = new EventEmitter<MJDashboardEntity>();
    @Output() EditingChange = new EventEmitter<boolean>();
    @Output() Saved = new EventEmitter<MJDashboardEntity>();
    @Output() NameChanged = new EventEmitter<string>();
    @Output() LoadFailed = new EventEmitter<{ DashboardId: string; Message: string }>();
    @Output() OpenInDashboardsRequested = new EventEmitter<MJDashboardEntity>();
    @Output() NavigationRequested = new EventEmitter<DashboardNavRequestEvent>();
    public HasUnsavedChanges = false;
    public CancelEdit = vi.fn();
}

@Component({
    standalone: true,
    selector: 'mj-dashboard-viewer',
    template: `
        @if (ResolvedLayout) {
          <div class="card-grid-container" [attr.data-winning-scope]="ResolvedLayout.WinningScope">
            @for (p of ResolvedLayout.Placements; track p.placementId) {
              <div class="card-grid-item"
                   [attr.data-placement-id]="p.placementId"
                   [attr.data-col-span]="p.colSpan"
                   [attr.data-locked]="p.locked"
                   [attr.data-compiled-widget]="p.widgetRef.compiledWidgetClassName ?? ''"
                   [attr.data-component-name]="p.widgetRef.componentName ?? ''">
                {{ p.title || p.widgetRef.compiledWidgetClassName || p.widgetRef.componentName || p.placementId }}
              </div>
            }
          </div>
        }
    `,
})
class CatalogTestDashboardViewerStub {
    private _dashboard: MJDashboardEntity | null = null;
    private _userRoleIds: string[] = [];
    private _userOverrides: CardGridUserOverrides | null = null;

    @Input() Provider: IMetadataProvider | null = null;
    @Input()
    set Dashboard(value: MJDashboardEntity | null) {
        this._dashboard = value;
        this.recompute();
    }
    get Dashboard(): MJDashboardEntity | null {
        return this._dashboard;
    }
    @Input()
    set UserRoleIds(value: string[]) {
        this._userRoleIds = value ?? [];
        this.recompute();
    }
    get UserRoleIds(): string[] {
        return this._userRoleIds;
    }
    @Input()
    set UserOverrides(value: CardGridUserOverrides | null) {
        this._userOverrides = value;
        this.recompute();
    }
    get UserOverrides(): CardGridUserOverrides | null {
        return this._userOverrides;
    }
    @Input() WidgetSurface: WidgetSurface = 'home';
    @Input() EditingLayerScope: 'user' | 'global' | 'role' = 'user';
    @Input() IsEditing = false;
    @Input() CanEdit = false;
    @Input() ShowToolbar = false;
    @Input() ShowBreadcrumb = false;
    @Input() ShowEditButton = false;
    @Input() HideFloatingBarOnMobile = false;
    @Input() ShowCardGridPropertiesButton = false;
    @Output() DashboardSaved = new EventEmitter<MJDashboardEntity>();
    @Output() NavigationRequested = new EventEmitter<DashboardNavRequestEvent>();
    @Output() PanelInteraction = new EventEmitter<PanelInteractionEvent>();
    @Output() configChanged = new EventEmitter<DashboardConfigChangedEvent>();
    @Output() CardGridPlacementReordered = new EventEmitter<{ placementId: string; targetIndex: number; orderedIds: string[] }>();
    @Output() CardGridPlacementResized = new EventEmitter<{ placementId: string; colSpan: number; rowSpan?: number }>();
    @Output() CardGridAddWidgetRequested = new EventEmitter<void>();
    @Output() CardGridResetRequested = new EventEmitter<void>();
    @Output() CardGridDoneCustomizing = new EventEmitter<void>();
    @Output() CardGridPropertiesRequested = new EventEmitter<void>();
    @Output() CardGridWidgetDropped = new EventEmitter<{ widgetId: string; targetIndex: number }>();

    public ResolvedLayout: ResolvedCardGridLayout | null = null;
    public Properties: DashboardProperty[] = [];
    public Wires: DashboardWire[] = [];

    public GetPartTypes(): MJDashboardPartTypeEntity[] {
        return DashboardEngine.Instance.DashboardPartTypes ?? [];
    }

    public GetAllPanels(): DashboardPanel[] {
        return (this.ResolvedLayout?.Placements ?? []).map(p => ({
            id: p.placementId,
            title: p.title || p.placementId,
            icon: p.icon,
            partTypeId: '',
            config: {
                type: p.widgetRef.partTypeName ?? 'Component',
                ...(p.config ?? {}),
            },
        }));
    }

    public GetDashboardProperties(): DashboardProperty[] {
        return this.Properties;
    }

    public GetWires(): DashboardWire[] {
        return this.Wires;
    }

    public async SetPropertiesAndWires(properties: DashboardProperty[], wires: DashboardWire[]): Promise<void> {
        this.Properties = properties;
        this.Wires = wires;
    }

    public async ResetToDefault(): Promise<void> {
        this._userOverrides = { placements: {} };
        this.recompute();
    }

    private recompute(): void {
        if (!this._dashboard?.UIConfigDetails) {
            this.ResolvedLayout = null;
            return;
        }
        const parsed = JSON.parse(this._dashboard.UIConfigDetails) as { cardGrid?: CardGridLayoutConfig };
        this.ResolvedLayout = ResolveLayeredCardGridLayout(parsed.cardGrid, {
            userRoleIds: this._userRoleIds,
            userOverrides: this._userOverrides,
            surface: this.WidgetSurface,
        });
    }
}

const settle = async (): Promise<void> => {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
};

function makeRuntimeSpec(overrides: Partial<ComponentSpec> = {}): ComponentSpec {
    return {
        name: 'RevenuePulseWidget',
        title: 'Revenue Pulse',
        description: '**Live** pipeline conversion metrics',
        type: 'widget',
        componentRole: 'widget',
        language: 'tsx',
        location: 'embedded',
        code: 'export default () => null;',
        functionalRequirements: '',
        technicalDesign: '',
        exampleUsage: '',
        ...overrides,
    };
}

describe('HomeDashboardComponent Widget Catalog Picker & End-to-End Persistence (DOM)', () => {
    const installProvider = UseFakeGlobalProvider();

    beforeEach(() => {
        vi.mocked(AutoInstallDashboardsApp).mockReset();
        vi.mocked(AutoInstallDashboardsApp).mockResolvedValue(false);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    async function renderHomeWithCatalog(
        settingsMap: Record<string, string>,
        persistedUserStates: Array<{ ID: string; DashboardID: string; UserID: string; UserState: string | null; Save: ReturnType<typeof vi.fn<() => Promise<boolean>>> }> = [],
    ) {
        const crmAppId = '11111111-2222-3333-4444-555555555555';
        const homeAppId = '5D0419BD-21AE-44DD-BC87-DCE0819860F5';
        const runtimeSpecRows = [
            {
                ID: 'comp-home-pinned',
                Name: HOME_PINNED_SHORTCUTS_WIDGET_CLASS,
                Namespace: 'MJ/Home',
                Version: '1.0.0',
                VersionSequence: 1,
                Title: 'Pinned',
                Description: 'Pinned dashboards, views, queries, actions, and app shortcuts.',
                Type: 'Widget',
                Status: 'Published',
                ApprovalStatus: 'Approved',
                ExecutionMode: 'Compiled',
                ApplicationID: homeAppId,
                DriverClass: HOME_PINNED_SHORTCUTS_WIDGET_CLASS,
                Icon: 'fa-solid fa-thumbtack',
                Category: 'Workspace',
                SupportedSurfaces: 'home,dashboard',
            },
            {
                ID: 'comp-tsx-1',
                Name: 'RevenuePulseWidget',
                Namespace: 'crm',
                Version: '1.0.0',
                VersionSequence: 1,
                Title: 'Revenue Pulse',
                Description: '**Live** pipeline conversion metrics',
                Type: 'Widget',
                Status: 'Published',
                ApprovalStatus: 'Approved',
                ExecutionMode: 'Runtime',
                ApplicationID: crmAppId,
                Category: 'Sales',
                SupportedSurfaces: 'home,dashboard',
                Specification: JSON.stringify(makeRuntimeSpec()),
            },
            {
                ID: 'comp-jsx-1',
                Name: 'SupportQueueWidget',
                Namespace: 'ops',
                Version: '1.0.0',
                VersionSequence: 1,
                Title: 'Support Queue',
                Description: 'Open tickets awaiting response',
                Type: 'Widget',
                Status: 'Published',
                ApprovalStatus: 'Approved',
                ExecutionMode: 'Runtime',
                ApplicationID: null,
                Category: 'Support',
                SupportedSurfaces: 'home,dashboard',
                Specification: JSON.stringify(makeRuntimeSpec({
                    name: 'SupportQueueWidget',
                    namespace: 'ops',
                    title: 'Support Queue',
                    description: 'Open tickets awaiting response',
                    language: undefined,
                })),
            },
        ];

        const provider = installProvider({
            runViewResults: (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Components') {
                    return runtimeSpecRows;
                }
                return [];
            },
            entityByName: (name: string) =>
                name === 'MJ: Dashboards'
                    ? ({
                        ID: 'E-DASH',
                        Name: name,
                        FieldByName: (field: string) => (field === 'Name' ? { MaxLength: 100 } : undefined),
                    } as EntityInfo)
                    : undefined,
        });
        Object.defineProperty(provider, 'Applications', {
            value: [
                { ID: homeAppId, Name: 'Home', Icon: 'fa-solid fa-home', Color: '#2196f3', Status: 'Active' },
                { ID: crmAppId, Name: 'CRM', Icon: 'fa-solid fa-handshake', Color: '#009688', Status: 'Active' },
            ],
            configurable: true,
        });
        Object.assign(provider, {
            GetEntityRecordNames: vi.fn(async (_inputs: EntityRecordNameInput[]): Promise<EntityRecordNameResult[]> => []),
            GetEntityObject: vi.fn(async <T>(entityName: string): Promise<T> => {
                if (entityName === DASHBOARD_USER_STATES_ENTITY_NAME) {
                    return {
                        ID: `home-user-state-${persistedUserStates.length + 1}`,
                        DashboardID: '',
                        UserID: '',
                        UserState: null as string | null,
                        Save: vi.fn(async () => true),
                    } as unknown as T;
                }
                throw new Error(`Unexpected entity requested: ${entityName}`);
            }),
        });

        const dashChanges$ = new Subject<never>();
        const dashEngine = DashboardEngine.Instance;
        vi.spyOn(dashEngine, 'Config').mockResolvedValue(undefined);
        vi.spyOn(dashEngine, 'GetAccessibleDashboards').mockReturnValue([]);
        vi.spyOn(dashEngine, 'CanUserEditDashboard').mockReturnValue(true);
        vi.spyOn(dashEngine, 'DashboardCategories', 'get').mockReturnValue([] as MJDashboardCategoryEntity[]);
        vi.spyOn(dashEngine, 'DashboardUserStates', 'get').mockReturnValue(persistedUserStates as unknown as MJDashboardUserStateEntity[]);
        vi.spyOn(dashEngine, 'IsPermissionConstrained', 'get').mockReturnValue(false);
        vi.spyOn(dashEngine, 'Dashboards', 'get').mockReturnValue([] as MJDashboardEntity[]);
        vi.spyOn(dashEngine, 'DataChange$', 'get').mockReturnValue(dashChanges$.asObservable());

        const uiChanges$ = new Subject<never>();
        const uiEngine = UserInfoEngine.Instance;
        vi.spyOn(uiEngine, 'IsPermissionConstrained', 'get').mockReturnValue(false);
        vi.spyOn(uiEngine, 'DataChange$', 'get').mockReturnValue(uiChanges$.asObservable());
        vi.spyOn(uiEngine, 'UserFavorites', 'get').mockReturnValue([] as MJUserFavoriteEntity[]);
        vi.spyOn(uiEngine, 'UserNotifications', 'get').mockReturnValue([] as MJUserNotificationEntity[]);
        vi.spyOn(uiEngine, 'UserNotificationsIfPermitted', 'get').mockReturnValue([] as MJUserNotificationEntity[]);
        vi.spyOn(uiEngine, 'Config').mockResolvedValue(undefined);
        vi.spyOn(uiEngine, 'GetSetting').mockImplementation((key: string) => settingsMap[key]);
        vi.spyOn(uiEngine, 'SetSetting').mockImplementation(async (key: string, value: string) => {
            settingsMap[key] = value;
            return true;
        });
        const setSettingDebouncedSpy = vi.spyOn(uiEngine, 'SetSettingDebounced').mockImplementation((key: string, value: string) => {
            settingsMap[key] = value;
        });
        vi.spyOn(uiEngine, 'DeleteSetting').mockImplementation(async (key: string) => {
            delete settingsMap[key];
            return true;
        });
        vi.spyOn(uiEngine, 'FlushPendingSettings').mockResolvedValue(undefined);
        vi.spyOn(uiEngine, 'CheckUserApplicationAccess').mockReturnValue('installed_active' as UserApplicationAccessStatus);

        const viewEngine = UserViewEngine.Instance;
        vi.spyOn(viewEngine, 'Config').mockResolvedValue(undefined);
        vi.spyOn(viewEngine, 'IsPermissionConstrained', 'get').mockReturnValue(false);
        vi.spyOn(viewEngine, 'GetViewsForCurrentUser').mockReturnValue([]);

        const queryEngine = QueryEngine.Instance;
        vi.spyOn(queryEngine, 'Config').mockResolvedValue(undefined);
        vi.spyOn(queryEngine, 'IsPermissionConstrained', 'get').mockReturnValue(false);
        vi.spyOn(queryEngine, 'Queries', 'get').mockReturnValue([]);

        const actionEngine = ActionEngineBase.Instance;
        vi.spyOn(actionEngine, 'Config').mockResolvedValue(undefined);
        vi.spyOn(actionEngine, 'Actions', 'get').mockReturnValue([]);

        const notifStub: Partial<MJNotificationService> = {
            CreateSimpleNotification: vi.fn(),
        };
        vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue(notifStub as MJNotificationService);

        const tabParams$ = new BehaviorSubject<Record<string, string>>({});
        const navigationStub: Partial<NavigationService> = {
            QueryParamChanged$: new Subject<never>(),
            ResourceReattached$: new Subject() as NavigationService['ResourceReattached$'],
            ObserveTabQueryParams: () => tabParams$.asObservable(),
            UpdateTabQueryParams: vi.fn(() => true),
            OpenDashboard: vi.fn(() => 'dash-tab'),
            OpenEntityRecord: vi.fn(() => 'rec-tab'),
            OpenQuery: vi.fn(() => 'query-tab'),
            OpenView: vi.fn(() => 'view-tab'),
            OpenDynamicView: vi.fn(() => 'dyn-tab'),
            SwitchToApp: vi.fn(async () => undefined),
            SetAgentContext: vi.fn(),
            SetAgentClientTools: vi.fn(),
        };

        const apps$ = new BehaviorSubject<BaseApplication[]>([]);
        const appLoading$ = new BehaviorSubject<boolean>(false);
        const appMgrStub: Partial<ApplicationManager> = {
            Loading: appLoading$.asObservable(),
            Applications: apps$.asObservable(),
            GetAllApps: () => [],
            WhenReady: async () => undefined,
            GetAllSystemApps: () => [],
            ReloadUserApplications: async () => undefined,
        };

        const pins$ = new BehaviorSubject<HomeAppPinnedItem[]>([]);
        const pinSvcStub: Partial<HomeAppPinService> = {
            Pins$: pins$,
            LoadPins: async () => undefined,
            AddPin: () => true,
            UpdatePin: () => undefined,
            RemovePin: () => undefined,
            CaptureThumbnail: async () => undefined,
            GetUngroupedPins: () => [],
            GetGroups: () => [],
            GetPinsInGroup: () => [],
            IsPinned: () => false,
        };

        const recentItems$ = new BehaviorSubject<RecentAccessItem[]>([]);
        const recentStub: Partial<RecentAccessService> = {
            RecentItems: recentItems$.asObservable(),
            loadRecentItems: async () => [],
            LogAccess: async () => undefined,
        };

        const confirmStub: Partial<MJConfirmService> = {
            Confirm: async () => true,
        };

        const baseConfig: CardGridLayoutConfig = {
            ...BuildDefaultHomeCardGridConfig(),
            globalLayout: {
                placements: [
                    {
                        placementId: 'base-pins',
                        title: 'Base Pins',
                        widgetRef: { compiledWidgetClassName: HOME_PINNED_SHORTCUTS_WIDGET_CLASS },
                        colSpan: 6,
                        rowSpan: 2,
                        order: 1,
                        locked: true,
                        surface: 'home',
                    },
                    {
                        placementId: 'base-qa',
                        title: 'Base Quick Access',
                        widgetRef: { compiledWidgetClassName: HOME_QUICK_ACCESS_WIDGET_CLASS },
                        colSpan: 6,
                        rowSpan: 2,
                        order: 2,
                        locked: false,
                        surface: 'home',
                    },
                ],
            },
        };

        const fixture = RenderComponentFixture(HomeDashboardComponent, {
            imports: [
                CommonModule,
                FormsModule,
                MJAccordionModule,
                MJButtonDirective,
                MJClickableDirective,
                MJPageLayoutComponent,
                MJPageHeaderComponent,
                MJPageBodyComponent,
                MJPageSearchComponent,
                MJDialogComponent,
                MJDialogActionsComponent,
                MJSurfaceComponent,
                MJCardComponent,
                MJRowComponent,
                MJRowLeadingDirective,
                MJRowContentDirective,
                MJRowTrailingDirective,
                MJStatTileComponent,
                MJBadgeComponent,
                StubLoadingComponent,
                StubEmptyStateComponent,
                CatalogTestActionPinConfigDialogStub,
                CatalogTestActionPinRunnerDialogStub,
                CatalogTestUserAppConfigStub,
                CatalogTestDashboardEditorStub,
                CatalogTestDashboardViewerStub,
                DashboardLayerBarComponent,
                DashboardNameDialogComponent,
            ],
            declarations: [
                HomeDashboardComponent,
                HomeDashboardSwitcherComponent,
                DashboardPartDialogComponent,
                DashboardPropertiesDialogComponent,
                PropertyDefaultEditorComponent,
            ],
            providers: [
                { provide: ApplicationManager, useValue: appMgrStub },
                { provide: RecentAccessService, useValue: recentStub },
                { provide: HomeAppPinService, useValue: pinSvcStub },
                { provide: NavigationService, useValue: navigationStub },
                { provide: MJConfirmService, useValue: confirmStub },
            ],
            setup: instance => {
                instance.Data = new ResourceData({
                    Configuration: { tabId: 'home-tab', resourceType: 'Custom', driverClass: 'HomeDashboard', navItemName: 'Home' },
                });
                instance.UseCardGridLayout = true;
                instance.CardGridLayoutConfig = baseConfig;
            },
        });

        fixture.detectChanges();
        await settle();
        fixture.detectChanges();
        await settle();
        fixture.detectChanges();

        return { fixture, setSettingDebouncedSpy, provider };
    }

    it('renders + Add Part & App-Categorized Part Gallery with UI primitives, app pills, collapsed advanced filters, search, MJ: Dashboard User States roundtrip reload, and clean removal/reset (zero localStorage)', async () => {
        const localStorageSetSpy = vi.spyOn(Storage.prototype, 'setItem');
        const localStorageGetSpy = vi.spyOn(Storage.prototype, 'getItem');
        const persistedSettings: Record<string, string> = {};
        const persistedUserStates: Array<{ ID: string; DashboardID: string; UserID: string; UserState: string | null; Save: ReturnType<typeof vi.fn<() => Promise<boolean>>> }> = [];

        // 1. First render: enter Customize mode and open Part Gallery
        const firstSession = await renderHomeWithCatalog(persistedSettings, persistedUserStates);
        const f1 = firstSession.fixture;

        Click(f1, '.home-gear-btn');
        f1.detectChanges();
        Click(f1, '.gear-customize');
        f1.detectChanges();

        const addPartBtn = Query(f1, 'button.customize-add-widget-btn') as HTMLButtonElement | null;
        expect(addPartBtn).not.toBeNull();
        expect(addPartBtn?.textContent).toContain('+ Add Part');

        addPartBtn?.click();
        await settle();
        f1.detectChanges();

        // Gallery renders as a modal dialog overlay using <mj-surface>, <mj-card>, <mj-row>, and <mj-badge>
        expect(Query(f1, '.widget-catalog-backdrop')).not.toBeNull();
        const pickerSurface = Query(f1, 'mj-surface.widget-catalog-picker');
        expect(pickerSurface).not.toBeNull();
        expect(pickerSurface?.getAttribute('role')).toBe('dialog');
        expect(pickerSurface?.getAttribute('aria-modal')).toBe('true');
        expect(pickerSurface?.getAttribute('aria-label')).toBe('Part Gallery');
        expect(Query(f1, '.widget-catalog-title')?.textContent).toContain('Part Gallery');
        expect(Query(f1, '.widget-catalog-close-btn')).not.toBeNull();
        const cards = QueryAll(f1, 'mj-surface.widget-catalog-picker mj-card.widget-catalog-card');
        expect(cards.length).toBeGreaterThanOrEqual(5); // 3 compiled Home widgets + 2 runtime ComponentSpec widgets
        expect(QueryAll(f1, 'mj-surface.widget-catalog-picker mj-row').length).toBeGreaterThanOrEqual(5);
        expect(QueryAll(f1, 'mj-surface.widget-catalog-picker mj-badge.widget-catalog-app-badge').length).toBeGreaterThanOrEqual(5);

        // Verify raw Markdown stripped and clean App badge + Category chip rendered on cards
        const pulseCard = Query(f1, 'mj-card[data-widget-id="crm/RevenuePulseWidget"]');
        expect(pulseCard).not.toBeNull();
        expect(pulseCard?.textContent).toContain('Live pipeline conversion metrics');
        expect(pulseCard?.textContent).not.toContain('**Live**');
        expect(pulseCard?.querySelector('mj-badge.widget-catalog-app-badge')?.textContent?.trim()).toContain('CRM');
        expect(pulseCard?.querySelector('.widget-catalog-category-chip')?.textContent?.trim()).toBe('Sales');

        const queueCard = Query(f1, 'mj-card[data-widget-id="ops/SupportQueueWidget"]');
        expect(queueCard?.querySelector('mj-badge.widget-catalog-app-badge')?.textContent?.trim()).toContain('Custom');

        // 2. Test dynamic App filter pills (All, Data & Views, CRM, Home, Custom) — NO Compiled/Runtime primary tabs!
        const appPills = QueryAll(f1, '.widget-catalog-app-pill') as HTMLButtonElement[];
        const pillLabels = appPills.map(p => p.querySelector('.widget-catalog-pill-label')?.textContent?.trim());
        expect(pillLabels).toEqual(['All', 'Data & Views', 'CRM', 'Home', 'Custom']);

        // Filter to Data & Views pill -> shows the 4 built-in Data & Views parts
        const dataViewsPill = Query(f1, '.widget-catalog-app-pill[data-app-key="__data_views__"]') as HTMLButtonElement;
        dataViewsPill.click();
        f1.detectChanges();
        const dataViewCards = QueryAll(f1, 'mj-card.widget-catalog-card[data-part-kind="data-view"]');
        expect(dataViewCards).toHaveLength(4);
        expect(dataViewCards.map(c => c.getAttribute('data-part-type'))).toEqual(['View', 'Query', 'Artifact', 'WebURL']);

        // Filter to Home app pill -> shows only Home parts
        const homePill = Query(f1, '.widget-catalog-app-pill[data-app-key="home"]') as HTMLButtonElement;
        homePill.click();
        f1.detectChanges();
        const homeOnly = QueryAll(f1, 'mj-card.widget-catalog-card');
        expect(homeOnly).toHaveLength(1);
        expect(homeOnly[0].getAttribute('data-widget-id')).toBe(HOME_PINNED_SHORTCUTS_WIDGET_CLASS);

        // Reset to All pill, verify Advanced Filters row is collapsed by default, then open it
        const allPill = Query(f1, '.widget-catalog-app-pill[data-app-key="__all__"]') as HTMLButtonElement;
        allPill.click();
        f1.detectChanges();
        expect(Query(f1, '.widget-catalog-advanced-row')).toBeNull();

        const advBtn = Query(f1, '.widget-catalog-advanced-btn') as HTMLButtonElement;
        expect(advBtn).not.toBeNull();
        advBtn.click();
        f1.detectChanges();
        expect(Query(f1, '.widget-catalog-advanced-row')).not.toBeNull();

        // Filter to Compiled via Advanced Filters row and add one compiled part
        const compiledTypeBtn = Query(f1, '.widget-catalog-type-pill[data-type-filter="compiled-angular"]') as HTMLButtonElement;
        compiledTypeBtn.click();
        f1.detectChanges();
        const compiledOnly = QueryAll(f1, 'mj-card.widget-catalog-card');
        expect(compiledOnly.length).toBeGreaterThanOrEqual(3);
        expect(compiledOnly.every(c => c.getAttribute('data-widget-kind') === 'compiled-angular')).toBe(true);

        const addCompiledBtn = compiledOnly[0].querySelector('button.widget-catalog-add-btn') as HTMLButtonElement | null;
        expect(addCompiledBtn?.textContent).toContain('Add');
        addCompiledBtn?.click();
        f1.detectChanges();

        // Filter to Runtime via Advanced Filters row and search by title/app
        const runtimeTypeBtn = Query(f1, '.widget-catalog-type-pill[data-type-filter="runtime-spec"]') as HTMLButtonElement;
        runtimeTypeBtn.click();
        f1.detectChanges();
        expect(QueryAll(f1, 'mj-card.widget-catalog-card')).toHaveLength(2);

        TypeInto(f1, 'input.widget-catalog-search-input', 'CRM');
        f1.detectChanges();
        expect(QueryAll(f1, 'mj-card.widget-catalog-card')).toHaveLength(1);

        // Add runtime TSX widget
        const addRuntimeBtn = Query(f1, 'mj-card[data-widget-id="crm/RevenuePulseWidget"] button.widget-catalog-add-btn') as HTMLButtonElement;
        addRuntimeBtn.click();
        f1.detectChanges();

        // Verify both added widgets appear in Card Grid viewer and customizable placements
        expect(QueryAll(f1, '.card-grid-item')).toHaveLength(4);
        const addedPlacements = f1.componentInstance.CustomizableCardGridPlacements.filter(p => p.IsUserAdded);
        expect(addedPlacements).toHaveLength(2);
        const runtimePlacementId = addedPlacements[1].PlacementId;
        expect(runtimePlacementId).toContain('user-widget-');

        // Resize the added runtime widget to Full (12 cols) and reorder via direct-manipulation canvas handlers
        f1.componentInstance.OnCardGridPlacementResized({ placementId: runtimePlacementId, colSpan: 12 });
        f1.componentInstance.OnCardGridPlacementReordered({
            placementId: runtimePlacementId,
            targetIndex: 1,
            orderedIds: ['base-pins', runtimePlacementId, 'base-qa', addedPlacements[0].PlacementId],
        });
        await settle();
        f1.detectChanges();

        expect(persistedUserStates).toHaveLength(1);
        const savedUserState = ParseCardGridUserStateJson(persistedUserStates[0].UserState);
        expect(savedUserState.overlay.addedPlacements).toHaveLength(2);
        expect(localStorageSetSpy).not.toHaveBeenCalled();
        expect(localStorageGetSpy).not.toHaveBeenCalled();

        // 3. Simulate full page reload with persisted MJ: Dashboard User States
        f1.destroy();
        TestBed.resetTestingModule();
        const reloadedSession = await renderHomeWithCatalog(persistedSettings, persistedUserStates);
        const f2 = reloadedSession.fixture;

        const reloadedItems = QueryAll(f2, '.card-grid-item');
        expect(reloadedItems).toHaveLength(4);
        const reloadedRuntimeItem = reloadedItems.find(el => el.getAttribute('data-placement-id') === runtimePlacementId);
        expect(reloadedRuntimeItem?.getAttribute('data-col-span')).toBe('12');
        expect(reloadedRuntimeItem?.getAttribute('data-component-name')).toBe('RevenuePulseWidget');

        // 4. Enter Customize mode and remove the runtime widget via direct card remove interaction
        Click(f2, '.home-gear-btn');
        f2.detectChanges();
        Click(f2, '.gear-customize');
        f2.detectChanges();
        f2.componentInstance.OnHomeCardGridPanelInteraction({
            panelId: runtimePlacementId,
            interactionType: 'custom',
            payload: { action: 'remove-part-requested' },
        });
        await settle();
        f2.detectChanges();

        expect(QueryAll(f2, '.card-grid-item')).toHaveLength(3);
        expect(f2.componentInstance.CustomizableCardGridPlacements.some(p => p.PlacementId === runtimePlacementId)).toBe(false);

        // 5. Reset to default via Customize layer bar + Confirm Reset dialog clears remaining added widget
        Click(f2, '.layer-reset-btn');
        f2.detectChanges();
        Click(f2, '.layer-reset-confirm-btn');
        await settle();
        f2.detectChanges();

        expect(QueryAll(f2, '.card-grid-item')).toHaveLength(2);
        const resetUserState = ParseCardGridUserStateJson(persistedUserStates[0].UserState);
        expect(resetUserState.overlay).toEqual({ placements: {} });
        expect(localStorageSetSpy).not.toHaveBeenCalled();
    });
});
