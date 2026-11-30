import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EventEmitter,
    HostListener,
    Input,
    Output,
    inject,
} from '@angular/core';
import { CompositeKey } from '@memberjunction/core';
import { DashboardEngine, UserInfoEngine } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import {
    BaseDashboardPart,
    BuildWidgetDiscoveryFromCompiledClass,
    WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
import { ActionPinConfiguration, HomeAppPinnedItem, HomeAppPinService, NavigationService } from '@memberjunction/ng-shared';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { HOME_PINNED_SHORTCUTS_WIDGET_CLASS, StripMarkdownPreview } from './home-layered-layout';
import { DashboardIdOfPin, FindDashboard, ResolvePinResourceType } from './home-pinned-dashboards';

/** Default maximum number of pinned shortcut tiles displayed inside the Home Pinned section. */
const DEFAULT_MAX_SHORTCUTS = 24; // Shows full classic Quiet Home pin grid without artificial truncation

/** Vertical gap in pixels between the gear trigger button and its floating dropdown menu. */
const GEAR_MENU_VERTICAL_GAP_PX = 6; // Visual clearance below gear trigger button

/** Approximate height of the gear dropdown menu used to flip above when near viewport bottom. */
const GEAR_MENU_ESTIMATED_HEIGHT_PX = 290; // Fits 2 actions + 3 layout modes + collapse toggle without viewport clipping

/** Minimum edge margin in pixels keeping the floating gear menu inside the viewport. */
const GEAR_MENU_VIEWPORT_MARGIN_PX = 8; // Standard 8px viewport safe inset (--mj-space-2)

/** User setting key shared with classic Home for collapsing/expanding the Pinned section. */
const PINNED_COLLAPSED_SETTING = 'HomeApp.PinnedCollapsed';

/** User setting key persisting the Pinned widget layout mode (`auto` | `cards` | `compact`) via `UserInfoEngine`. */
const PINNED_LAYOUT_MODE_SETTING = 'HomeApp.PinnedLayoutMode';

/** User setting key persisting whether the Pinned widget shows its collapse chevron (`false` by default) via `UserInfoEngine`. */
const PINNED_ALLOW_COLLAPSE_SETTING = 'HomeApp.PinnedAllowCollapse';

/** Display layout mode for {@link HomePinnedShortcutsWidgetComponent}. */
export type HomePinnedLayoutMode = 'auto' | 'cards' | 'compact';

/** View model for one pinned shortcut rendered inside {@link HomePinnedShortcutsWidgetComponent}. */
export interface HomePinnedShortcutSummary {
    Id: string;
    DisplayName: string;
    ResourceType: string;
    KindLabel: string;
    GroupName: string | null;
    Icon: string;
    Thumbnail: string | null;
    AccentColor: string;
    Pin: HomeAppPinnedItem;
}

/** Fixed-position coordinates anchoring the gear dropdown menu outside card overflow bounds. */
export interface GearMenuPositionStyle {
    top: string;
    right: string;
}

/**
 * Compiled Angular default widget for Core Home rendering the adaptive Pinned shortcuts surface.
 * Uses CSS `@container` queries (`pinned-widget`) to flow seamlessly from wide 16:9 thumbnail cards
 * to medium 2-column compact cards to a dense horizontal row list in narrow sidebars, paired with a
 * single clean gear menu and opt-in collapse toggle (off by default).
 */
@RegisterClass(BaseDashboardPart, HOME_PINNED_SHORTCUTS_WIDGET_CLASS)
@Component({
    standalone: false,
    selector: 'mj-home-pinned-shortcuts-widget',
    templateUrl: './home-pinned-shortcuts-widget.component.html',
    styleUrls: ['./home-pinned-shortcuts-widget.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HomePinnedShortcutsWidgetComponent extends BaseDashboardPart {
    public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
        HOME_PINNED_SHORTCUTS_WIDGET_CLASS,
        {
            Title: 'Pinned',
            Description: 'Pinned dashboards, views, queries, actions, and app shortcuts.',
            Icon: 'fa-solid fa-thumbtack',
            SupportedSurfaces: ['home', 'dashboard'],
            DefaultSizeClass: 'wide',
            DefaultColSpan: 12, // Full-width Quiet Home section by default
            DefaultRowSpan: 1, // Natural intrinsic Auto height by default
            SelfHeaded: true,
            Properties: [
                {
                    name: 'maxItems',
                    type: 'number',
                    required: false,
                    defaultValue: DEFAULT_MAX_SHORTCUTS,
                    description: 'Maximum number of pinned shortcuts to display.',
                },
            ],
            SettingsSchema: {
                type: 'object',
                title: 'Pinned Shortcuts Settings',
                properties: {
                    filterKind: {
                        type: 'string',
                        title: 'Filter shortcut type',
                        enum: ['all', 'dashboards', 'other'],
                        default: 'all',
                    },
                    layoutMode: {
                        type: 'string',
                        title: 'Display layout mode',
                        enum: ['auto', 'cards', 'compact'],
                        default: 'auto',
                    },
                    allowCollapse: {
                        type: 'boolean',
                        title: 'Allow collapsing section',
                        default: false,
                    },
                },
                additionalProperties: false,
            },
        },
    );

    @Input() WidgetHostProps: WidgetHostProps | null = null;
    @Input() UserStateScope: string | null = null;
    @Input() MaxItems: number = DEFAULT_MAX_SHORTCUTS;
    @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

    public Shortcuts: HomePinnedShortcutSummary[] = [];
    public TotalPinCount = 0;
    public DashboardPinCount = 0;
    public GroupCount = 0;
    public PinnedExpanded = true;
    public GearMenuOpen = false;
    public GearMenuFixedStyle: GearMenuPositionStyle | null = null;

    private rawPins: HomeAppPinnedItem[] = [];
    private selectedFilterKind: 'all' | 'dashboards' | 'other' = 'all';
    private selectedLayoutMode: HomePinnedLayoutMode = 'auto';
    private allowCollapseEnabled = false;
    private readonly destroy$ = new Subject<void>();
    private readonly elementRef = inject(ElementRef<HTMLElement>);
    private readonly pinService = inject(HomeAppPinService, { optional: true });
    private readonly navigationService = inject(NavigationService, { optional: true });
    private readonly appManager = inject(ApplicationManager, { optional: true });

    constructor(cdr: ChangeDetectorRef) {
        super(cdr);
    }

    public get FilterKind(): 'all' | 'dashboards' | 'other' {
        const setting = this.WidgetHostProps?.userSettings?.['filterKind'];
        if (setting === 'dashboards' || setting === 'other' || setting === 'all') {
            return setting;
        }
        return this.selectedFilterKind;
    }

    public get LayoutMode(): HomePinnedLayoutMode {
        const setting = this.WidgetHostProps?.userSettings?.['layoutMode'];
        if (setting === 'auto' || setting === 'cards' || setting === 'compact') {
            return setting;
        }
        return this.selectedLayoutMode;
    }

    public get AllowCollapse(): boolean {
        const setting = this.WidgetHostProps?.userSettings?.['allowCollapse'];
        if (typeof setting === 'boolean') {
            return setting;
        }
        return this.allowCollapseEnabled;
    }

    /** True when the body should be visible (always true unless `AllowCollapse` is enabled and user collapsed it). */
    public get IsBodyExpanded(): boolean {
        return !this.AllowCollapse || this.PinnedExpanded;
    }

    @HostListener('document:keydown.escape')
    public OnEscapeKey(): void {
        if (this.GearMenuOpen) {
            this.CloseGearMenu();
        }
    }

    @HostListener('document:click', ['$event'])
    public OnDocumentClick(event: MouseEvent): void {
        if (!this.GearMenuOpen) return;
        const target = event.target as Node | null;
        if (target && this.elementRef.nativeElement.contains(target)) {
            return;
        }
        this.CloseGearMenu();
    }

    @HostListener('window:resize')
    public OnWindowResize(): void {
        if (this.GearMenuOpen) {
            this.CloseGearMenu();
        }
    }

    protected override initialize(): void {
        try {
            const rawLayout = UserInfoEngine.Instance?.GetSetting(PINNED_LAYOUT_MODE_SETTING);
            if (rawLayout === 'auto' || rawLayout === 'cards' || rawLayout === 'compact') {
                this.selectedLayoutMode = rawLayout;
            }
            const rawAllowCollapse = UserInfoEngine.Instance?.GetSetting(PINNED_ALLOW_COLLAPSE_SETTING);
            this.allowCollapseEnabled = rawAllowCollapse === 'true';

            const collapsed = UserInfoEngine.Instance?.GetSetting(PINNED_COLLAPSED_SETTING);
            this.PinnedExpanded = !this.AllowCollapse || collapsed !== 'true';
        } catch {
            this.selectedLayoutMode = 'auto';
            this.allowCollapseEnabled = false;
            this.PinnedExpanded = true;
        }

        if (this.pinService?.Pins$) {
            this.pinService.Pins$
                .pipe(takeUntil(this.destroy$))
                .subscribe((pins) => {
                    this.rawPins = pins;
                    this.rebuildShortcuts();
                });
        }
        queueMicrotask(() => {
            void this.loadContent();
        });
    }

    protected override cleanup(): void {
        this.destroy$.next();
        this.destroy$.complete();
    }

    public async loadContent(): Promise<void> {
        this.ErrorMessage = null;
        if (this.pinService && this.rawPins.length === 0) {
            try {
                await this.pinService.LoadPins();
            } catch {
                // Non-fatal in stripped environments
            }
        }
        this.rebuildShortcuts();
    }

    public ToggleGearMenu(event: MouseEvent): void {
        event.stopPropagation();
        if (this.GearMenuOpen) {
            this.CloseGearMenu();
            return;
        }
        this.GearMenuOpen = true;
        this.GearMenuFixedStyle = this.computeGearMenuFixedStyle(event.currentTarget as HTMLElement | null);
        this.cdr.markForCheck();
    }

    public CloseGearMenu(): void {
        if (!this.GearMenuOpen) return;
        this.GearMenuOpen = false;
        this.GearMenuFixedStyle = null;
        this.cdr.markForCheck();
    }

    public OnMenuAddPin(): void {
        this.CloseGearMenu();
        this.RequestAddPin();
    }

    public OnMenuOpenDashboards(): void {
        this.CloseGearMenu();
        this.RequestOpenDashboards();
    }

    public TogglePinnedExpanded(): void {
        if (!this.AllowCollapse) return;
        this.OnPinnedExpandedChange(!this.PinnedExpanded);
    }

    public OnPinnedExpandedChange(expanded: boolean): void {
        this.PinnedExpanded = expanded;
        try {
            UserInfoEngine.Instance?.SetSettingDebounced(PINNED_COLLAPSED_SETTING, expanded ? 'false' : 'true');
        } catch {
            // Non-fatal when settings store is unavailable in unit tests
        }
        this.cdr.markForCheck();
    }

    public SetLayoutMode(mode: HomePinnedLayoutMode): void {
        this.selectedLayoutMode = mode;
        this.persistWidgetSettingsPatch({ layoutMode: mode });
        try {
            UserInfoEngine.Instance?.SetSettingDebounced(PINNED_LAYOUT_MODE_SETTING, mode);
        } catch {
            // Non-fatal when settings store is unavailable in unit tests
        }
        this.CloseGearMenu();
        this.cdr.markForCheck();
    }

    public ToggleAllowCollapse(): void {
        const nextAllow = !this.AllowCollapse;
        this.allowCollapseEnabled = nextAllow;
        if (!nextAllow && !this.PinnedExpanded) {
            this.OnPinnedExpandedChange(true);
        }
        this.persistWidgetSettingsPatch({ allowCollapse: nextAllow });
        try {
            UserInfoEngine.Instance?.SetSettingDebounced(PINNED_ALLOW_COLLAPSE_SETTING, nextAllow ? 'true' : 'false');
        } catch {
            // Non-fatal when settings store is unavailable in unit tests
        }
        this.cdr.markForCheck();
    }

    public SetFilterKind(kind: 'all' | 'dashboards' | 'other'): void {
        this.selectedFilterKind = kind;
        this.persistWidgetSettingsPatch({ filterKind: kind });
        this.rebuildShortcuts();
    }

    public RequestAddPin(): void {
        this.EmitPartEvent('AddPinRequested', {});
    }

    public RequestOpenDashboards(): void {
        this.EmitPartEvent('OpenDashboardsRequested', {});
    }

    public OnShortcutClick(shortcut: HomePinnedShortcutSummary): void {
        const pin = shortcut.Pin;
        const resourceType = shortcut.ResourceType;
        const config = pin.Configuration;

        if (resourceType === 'Actions') {
            this.EmitPartEvent('OpenPin', { pinId: pin.Id });
            return;
        }

        if (resourceType === 'Dashboards') {
            const dashboardId = DashboardIdOfPin(pin);
            if (!dashboardId) return;
            if (this.NavigationRequested.observers.length > 0) {
                this.RequestOpenDashboard(dashboardId);
                return;
            }
            this.navigationService?.OpenDashboard(dashboardId, shortcut.DisplayName);
            return;
        }

        if (resourceType === 'Queries') {
            const queryId = readString(config['queryId']);
            if (!queryId) return;
            if (this.NavigationRequested.observers.length > 0) {
                this.RequestOpenQuery(queryId);
                return;
            }
            this.navigationService?.OpenQuery(queryId, shortcut.DisplayName);
            return;
        }

        if (resourceType === 'Records') {
            const entityName = readString(config['Entity']) ?? readString(config['entity']);
            const recordId = readString(config['recordId']);
            if (!entityName || !recordId) return;
            if (this.NavigationRequested.observers.length > 0) {
                this.RequestOpenEntityRecord(entityName, recordId, 'view');
                return;
            }
            if (this.navigationService) {
                const entityInfo = this.ProviderToUse.EntityByName(entityName);
                const key = CompositeKey.FromURLSegment(entityInfo, recordId);
                if (key.KeyValuePairs.length > 0) {
                    this.navigationService.OpenEntityRecord(entityName, key);
                }
            }
            return;
        }

        if (resourceType === 'User Views') {
            const viewId = readString(config['viewId']);
            if (!config['isDynamic'] && viewId) {
                if (this.navigationService) {
                    this.navigationService.OpenView(viewId, shortcut.DisplayName);
                } else {
                    this.EmitPartEvent('OpenPin', { pinId: pin.Id });
                }
                return;
            }
            const entityName = readString(config['Entity']) ?? readString(config['entity']);
            if (entityName) {
                if (this.navigationService) {
                    this.navigationService.OpenDynamicView(entityName, readString(config['extraFilter']) ?? undefined);
                } else {
                    this.EmitPartEvent('OpenPin', { pinId: pin.Id });
                }
                return;
            }
            this.EmitPartEvent('OpenPin', { pinId: pin.Id });
            return;
        }

        if (resourceType === 'Custom') {
            const appName = readString(config['appName']) ?? pin.ApplicationName;
            const navItemName = readString(config['navItemName']);
            if (!appName) return;
            if (this.NavigationRequested.observers.length > 0 && navItemName) {
                this.RequestOpenNavItem(navItemName, appName);
                return;
            }
            const app = this.appManager?.GetAllApps().find(a => a.Name === appName);
            if (app && this.navigationService) {
                void this.navigationService.SwitchToApp(app.ID, navItemName ?? undefined);
            }
            return;
        }

        this.EmitPartEvent('OpenPin', { pinId: pin.Id });
    }

    private persistWidgetSettingsPatch(patch: JsonObject): void {
        const nextSettings: JsonObject = {
            ...(this.WidgetHostProps?.userSettings ?? {}),
            ...patch,
        };
        if (this.WidgetHostProps) {
            this.WidgetHostProps = {
                ...this.WidgetHostProps,
                userSettings: nextSettings,
            };
        }
        this.UserSettingsChanged.emit(nextSettings);
        this.WidgetHostProps?.onSaveUserSettings(nextSettings);
    }

    private computeGearMenuFixedStyle(triggerEl: HTMLElement | null): GearMenuPositionStyle | null {
        if (!triggerEl || typeof window === 'undefined') return null;
        const rect = triggerEl.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;

        const viewportW = window.innerWidth || 1280;
        const viewportH = window.innerHeight || 800;
        const spaceBelow = viewportH - rect.bottom - GEAR_MENU_VERTICAL_GAP_PX;
        const rawTop = spaceBelow >= GEAR_MENU_ESTIMATED_HEIGHT_PX
            ? rect.bottom + GEAR_MENU_VERTICAL_GAP_PX
            : Math.max(GEAR_MENU_VIEWPORT_MARGIN_PX, rect.top - GEAR_MENU_ESTIMATED_HEIGHT_PX - GEAR_MENU_VERTICAL_GAP_PX);
        const rightInset = Math.max(GEAR_MENU_VIEWPORT_MARGIN_PX, viewportW - rect.right);

        return {
            top: `${Math.round(rawTop)}px`,
            right: `${Math.round(rightInset)}px`,
        };
    }

    private rebuildShortcuts(): void {
        const dashboards = DashboardEngine.Instance && !DashboardEngine.Instance.IsPermissionConstrained
            ? DashboardEngine.Instance.Dashboards
            : [];

        const groups = new Set<string>();
        let dashboardCount = 0;

        const mapped: HomePinnedShortcutSummary[] = this.rawPins.map((pin) => {
            const resourceType = ResolvePinResourceType(pin);
            if (resourceType === 'Dashboards') dashboardCount++;
            if (pin.Group?.trim()) groups.add(pin.Group.trim());

            const dashId = DashboardIdOfPin(pin);
            const matchedDash = dashId ? FindDashboard(dashboards, dashId) : null;
            const displayName = StripMarkdownPreview(matchedDash?.Name || pin.DisplayName || 'Shortcut');
            const actionCfg = pin.Configuration as unknown as Partial<ActionPinConfiguration>;

            return {
                Id: pin.Id,
                DisplayName: displayName,
                ResourceType: resourceType,
                KindLabel: formatResourceKindLabel(resourceType, pin),
                GroupName: pin.Group?.trim() || null,
                Icon: pin.Icon || resolveDefaultPinIcon(resourceType),
                Thumbnail: pin.Thumbnail || null,
                AccentColor: actionCfg?.accentColor || pin.Color || 'var(--mj-brand-primary)',
                Pin: pin,
            };
        });

        this.TotalPinCount = mapped.length;
        this.DashboardPinCount = dashboardCount;
        this.GroupCount = groups.size;

        const kind = this.FilterKind;
        const filtered = mapped.filter((item) => {
            if (kind === 'dashboards') return item.ResourceType === 'Dashboards';
            if (kind === 'other') return item.ResourceType !== 'Dashboards';
            return true;
        });

        this.Shortcuts = filtered.slice(0, this.effectiveMaxItems());
        this.cdr.markForCheck();
    }

    private effectiveMaxItems(): number {
        const raw = this.Panel?.config?.['props'];
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            const val = (raw as Record<string, JsonObject | string | number | boolean | null>)['maxItems'];
            if (typeof val === 'number' && Number.isInteger(val) && val >= 1) {
                return val;
            }
        }
        return this.MaxItems;
    }
}

function readString<T>(value: T): string | null {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function formatResourceKindLabel(resourceType: string, pin: HomeAppPinnedItem): string {
    switch (resourceType) {
        case 'Dashboards': return 'Dashboard';
        case 'User Views': return 'View';
        case 'Queries': return 'Query';
        case 'Reports': return 'Report';
        case 'Actions': return 'Quick Action';
        case 'Custom': return pin.ApplicationName || 'App Shortcut';
        default: return resourceType;
    }
}

function resolveDefaultPinIcon(resourceType: string): string {
    switch (resourceType) {
        case 'Dashboards': return 'fa-solid fa-gauge-high';
        case 'User Views': return 'fa-solid fa-table-list';
        case 'Queries': return 'fa-solid fa-database';
        case 'Reports': return 'fa-solid fa-chart-bar';
        case 'Actions': return 'fa-solid fa-bolt';
        case 'Custom': return 'fa-solid fa-cube';
        default: return 'fa-solid fa-thumbtack';
    }
}

/**
 * Tree-shaking retention helper so `@RegisterClass(BaseDashboardPart, 'HomePinnedShortcutsWidget')`
 * stays active in production ESBuild bundles.
 */
export function LoadHomePinnedShortcutsWidget(): void {
    // Referenced by CoreDashboardsModule and HomeDashboardComponent
}
