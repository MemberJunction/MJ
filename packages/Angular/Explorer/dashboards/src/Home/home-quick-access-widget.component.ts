import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    Output,
    inject,
} from '@angular/core';
import { CompositeKey, IMetadataProvider, RunView } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import { ApplicationManager, BaseApplication } from '@memberjunction/ng-base-application';
import {
    BaseDashboardPart,
    BuildWidgetDiscoveryFromCompiledClass,
    WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
import { NavigationService, RecentAccessItem, RecentAccessService } from '@memberjunction/ng-shared';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { HOME_QUICK_ACCESS_WIDGET_CLASS, StripMarkdownPreview } from './home-layered-layout';

/** Default maximum number of accessible apps rendered in the Quick Access grid before overflow. */
const DEFAULT_MAX_QUICK_ACCESS_APPS = 24; // Renders full classic Quiet Home My applications grid

/** Default maximum number of recent items rendered in the Quick Access card. */
const DEFAULT_MAX_QUICK_ACCESS_RECENTS = 5; // Matches HomeDashboardComponent's 5-item recent cap

/** Projected row shape returned by `RunView` on `MJ: Applications` (`ResultType: 'simple'`). */
interface ApplicationSummaryRow {
    ID: string;
    Name: string;
    Description?: string | null;
    Icon?: string | null;
    Color?: string | null;
}

/** Display model for an accessible application card inside {@link HomeQuickAccessWidgetComponent}. */
export interface HomeQuickAccessAppItem {
    ID: string;
    Name: string;
    Description: string;
    Icon: string;
    AccentColor: string;
}

/** Display model for a recent navigation shortcut inside {@link HomeQuickAccessWidgetComponent}. */
export interface HomeQuickAccessRecentItem {
    Id: string;
    Title: string;
    EntityName: string;
    RecordId: string;
    ResourceType: string;
    Icon: string;
}

/**
 * Evaluates whether `applicationId` is accessible to the current user according to
 * `UserInfoEngine` role authorization and installation state.
 */
export function IsApplicationAccessibleForUser(
    applicationId: string,
    provider?: IMetadataProvider | null,
): boolean {
    if (!applicationId) return false;
    const engine = resolveUserInfoEngine(provider);
    if (!engine || engine.IsPermissionConstrained) {
        return true;
    }
    if (typeof engine.UserHasApplicationAccess === 'function' && !engine.UserHasApplicationAccess(applicationId)) {
        return false;
    }
    if (typeof engine.CheckUserApplicationAccess === 'function') {
        const status = engine.CheckUserApplicationAccess(applicationId);
        if (status === 'not_authorized' || status === 'installed_inactive') {
            return false;
        }
    }
    return true;
}

function resolveUserInfoEngine(provider?: IMetadataProvider | null): UserInfoEngine | null {
    if (provider && typeof UserInfoEngine?.GetProviderInstance === 'function') {
        const scoped = UserInfoEngine.GetProviderInstance<UserInfoEngine>(provider, UserInfoEngine) as UserInfoEngine | undefined;
        if (scoped) return scoped;
    }
    return (UserInfoEngine?.Instance as UserInfoEngine | undefined) ?? null;
}

/**
 * Compiled Angular default widget for Core Home rendering the user's accessible applications
 * and recent shortcuts with instant first paint and zero React or BizApps dependencies (P13).
 */
@RegisterClass(BaseDashboardPart, HOME_QUICK_ACCESS_WIDGET_CLASS)
@Component({
    standalone: false,
    selector: 'mj-home-quick-access-widget',
    templateUrl: './home-quick-access-widget.component.html',
    styleUrls: ['./home-quick-access-widget.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HomeQuickAccessWidgetComponent extends BaseDashboardPart {
    public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
        HOME_QUICK_ACCESS_WIDGET_CLASS,
        {
            Title: 'Quick Access',
            Description: 'Launch accessible applications and jump back to recently opened items.',
            Icon: 'fa-solid fa-table-cells-large',
            SupportedSurfaces: ['home', 'dashboard'],
            DefaultSizeClass: 'lg',
            DefaultColSpan: 6, // Half of the 12-column Core Home grid
            DefaultRowSpan: 2, // Pairs vertically with Pinned Shortcuts
            SelfHeaded: true,
            Properties: [
                {
                    name: 'maxApps',
                    type: 'number',
                    required: false,
                    defaultValue: DEFAULT_MAX_QUICK_ACCESS_APPS,
                    description: 'Maximum number of application tiles displayed.',
                },
                {
                    name: 'showRecents',
                    type: 'boolean',
                    required: false,
                    defaultValue: true,
                    description: 'Whether to display recent items beneath applications.',
                },
            ],
            SettingsSchema: {
                type: 'object',
                title: 'Quick Access Settings',
                properties: {
                    showRecents: {
                        type: 'boolean',
                        title: 'Show recent shortcuts',
                        default: true,
                    },
                },
                additionalProperties: false,
            },
        },
    );

    @Input() WidgetHostProps: WidgetHostProps | null = null;
    @Input() UserStateScope: string | null = null;
    @Input() MaxApps: number = DEFAULT_MAX_QUICK_ACCESS_APPS;
    @Input() ShowRecents: boolean = true;
    @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

    public Apps: HomeQuickAccessAppItem[] = [];
    public Recents: HomeQuickAccessRecentItem[] = [];

    private readonly destroy$ = new Subject<void>();
    private readonly appManager = inject(ApplicationManager, { optional: true });
    private readonly recentAccessService = inject(RecentAccessService, { optional: true });
    private readonly navigationService = inject(NavigationService, { optional: true });

    constructor(cdr: ChangeDetectorRef) {
        super(cdr);
    }

    public get EffectiveShowRecents(): boolean {
        const setting = this.WidgetHostProps?.userSettings?.['showRecents'];
        if (typeof setting === 'boolean') return setting;
        const raw = this.Panel?.config?.['props'];
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            const propVal = (raw as Record<string, JsonObject | string | number | boolean | null>)['showRecents'];
            if (typeof propVal === 'boolean') return propVal;
        }
        return this.ShowRecents;
    }

    public get EffectiveMaxApps(): number {
        const raw = this.Panel?.config?.['props'];
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            const val = (raw as Record<string, JsonObject | string | number | boolean | null>)['maxApps'];
            if (typeof val === 'number' && Number.isInteger(val) && val >= 1) {
                return val;
            }
        }
        return this.MaxApps;
    }

    protected override initialize(): void {
        this.bindStreams();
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
        if (this.appManager) {
            const current = this.appManager.GetAllApps();
            if (current.length > 0) {
                this.applyBaseApplications(current);
                return;
            }
        }
        await this.loadAppsFromMetadataFallback();
    }

    /**
     * Emits an upward `OpenApplication` navigation intent when hosted inside `DashboardViewerComponent`,
     * or delegates to `NavigationService.SwitchToApp` when rendered standalone.
     */
    public OnAppClick(app: HomeQuickAccessAppItem): void {
        if (this.NavigationRequested.observers.length > 0) {
            this.RequestOpenApplication(app.ID);
            return;
        }
        if (this.navigationService) {
            void this.navigationService.SwitchToApp(app.ID);
        }
    }

    /**
     * Emits an upward navigation intent for a recent item, honoring host listeners or `NavigationService`.
     */
    public OnRecentClick(item: HomeQuickAccessRecentItem): void {
        if (item.ResourceType === 'dashboard') {
            if (this.NavigationRequested.observers.length > 0) {
                this.RequestOpenDashboard(item.RecordId);
                return;
            }
            this.navigationService?.OpenDashboard(item.RecordId, item.Title);
            return;
        }
        if (item.ResourceType === 'query') {
            if (this.NavigationRequested.observers.length > 0) {
                this.RequestOpenQuery(item.RecordId);
                return;
            }
            this.navigationService?.OpenQuery(item.RecordId, item.Title);
            return;
        }
        if (item.ResourceType === 'view') {
            this.navigationService?.OpenView(item.RecordId, item.Title);
            return;
        }

        const entityInfo = item.EntityName ? this.ProviderToUse.EntityByName(item.EntityName) : undefined;
        if (this.NavigationRequested.observers.length > 0) {
            this.RequestOpenEntityRecord(item.EntityName, item.RecordId, 'view');
            return;
        }
        if (this.WidgetHostProps?.onOpenRecord && item.EntityName) {
            const key = CompositeKey.FromURLSegment(entityInfo, item.RecordId);
            void this.WidgetHostProps.onOpenRecord({
                entityName: item.EntityName,
                primaryKey: key.KeyValuePairs.map(kv => ({ fieldName: kv.FieldName, value: String(kv.Value) })),
                openMode: 'default',
            });
            return;
        }
        if (this.navigationService && item.EntityName) {
            const key = CompositeKey.FromURLSegment(entityInfo, item.RecordId);
            if (key.KeyValuePairs.length > 0) {
                this.navigationService.OpenEntityRecord(item.EntityName, key);
            }
        }
    }

    public ToggleShowRecents(): void {
        const next = !this.EffectiveShowRecents;
        this.ShowRecents = next;
        this.UserSettingsChanged.emit({ showRecents: next });
        this.WidgetHostProps?.onSaveUserSettings({
            ...(this.WidgetHostProps.userSettings ?? {}),
            showRecents: next,
        });
        this.cdr.markForCheck();
    }

    private bindStreams(): void {
        if (this.appManager?.Applications) {
            this.appManager.Applications
                .pipe(takeUntil(this.destroy$))
                .subscribe((apps) => {
                    this.applyBaseApplications(apps);
                });
        }

        if (this.recentAccessService?.RecentItems) {
            this.recentAccessService.RecentItems
                .pipe(takeUntil(this.destroy$))
                .subscribe((items) => {
                    this.applyRecentItems(items);
                });
        }
    }

    private applyBaseApplications(apps: readonly BaseApplication[]): void {
        const maxApps = this.EffectiveMaxApps;
        this.Apps = apps
            .filter(app => app.Name !== 'Home' && IsApplicationAccessibleForUser(app.ID, this.ProviderToUse))
            .slice(0, maxApps)
            .map(app => ({
                ID: app.ID,
                Name: app.Name,
                Description: StripMarkdownPreview(app.Description),
                Icon: app.Icon || 'fa-solid fa-cube',
                AccentColor: app.GetColor() || 'var(--mj-brand-primary)',
            }));
        this.cdr.markForCheck();
    }

    private applyRecentItems(items: readonly RecentAccessItem[]): void {
        const seen = new Set<string>();
        const mapped: HomeQuickAccessRecentItem[] = [];
        for (const item of items) {
            const dedupeKey = `${item.entityName}:${item.recordId}`;
            if (seen.has(dedupeKey)) continue;
            seen.add(dedupeKey);
            mapped.push({
                Id: item.id,
                Title: StripMarkdownPreview(item.recordName || item.entityName || item.recordId),
                EntityName: item.entityName,
                RecordId: item.recordId,
                ResourceType: item.resourceType,
                Icon: resolveRecentIcon(item.resourceType),
            });
            if (mapped.length >= DEFAULT_MAX_QUICK_ACCESS_RECENTS) break;
        }
        this.Recents = mapped;
        this.cdr.markForCheck();
    }

    private async loadAppsFromMetadataFallback(): Promise<void> {
        const provider = this.ProviderToUse;
        if (!provider || typeof provider.EntityByName !== 'function') {
            this.Apps = [];
            this.cdr.markForCheck();
            return;
        }
        if (!provider.EntityByName('MJ: Applications')) {
            this.Apps = [];
            this.cdr.markForCheck();
            return;
        }

        try {
            const rv = RunView.FromMetadataProvider(provider);
            const result = await rv.RunView<ApplicationSummaryRow>({
                EntityName: 'MJ: Applications',
                ExtraFilter: "Status = 'Active' AND Name <> 'Home'",
                Fields: ['ID', 'Name', 'Description', 'Icon', 'Color'],
                OrderBy: 'Name ASC',
                MaxRows: this.EffectiveMaxApps,
                ResultType: 'simple',
            });
            if (!result.Success) {
                this.Apps = [];
                this.cdr.markForCheck();
                return;
            }
            this.Apps = result.Results
                .filter(row => IsApplicationAccessibleForUser(row.ID, provider))
                .slice(0, this.EffectiveMaxApps)
                .map(row => ({
                    ID: row.ID,
                    Name: row.Name,
                    Description: StripMarkdownPreview(row.Description),
                    Icon: row.Icon || 'fa-solid fa-cube',
                    AccentColor: row.Color || 'var(--mj-brand-primary)',
                }));
            this.cdr.markForCheck();
        } catch {
            this.Apps = [];
            this.cdr.markForCheck();
        }
    }
}

function resolveRecentIcon(resourceType: string): string {
    switch (resourceType) {
        case 'dashboard': return 'fa-solid fa-gauge-high';
        case 'view': return 'fa-solid fa-table-list';
        case 'query': return 'fa-solid fa-database';
        case 'artifact': return 'fa-solid fa-cubes';
        default: return 'fa-solid fa-file';
    }
}

/**
 * Tree-shaking retention helper so `@RegisterClass(BaseDashboardPart, 'HomeQuickAccessWidget')`
 * stays active in production ESBuild bundles.
 */
export function LoadHomeQuickAccessWidget(): void {
    // Referenced by CoreDashboardsModule and HomeDashboardComponent
}
