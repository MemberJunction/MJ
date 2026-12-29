import { CommonModule } from '@angular/common';
import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    Output,
    inject,
} from '@angular/core';
import {
    BaseEngineRegistry,
    LocalCacheManager,
    RunView,
    TelemetryManager,
} from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { UserHasNavItemAuthorization } from '@memberjunction/ng-base-application';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import {
    BaseDashboardPart,
    BuildWidgetDiscoveryFromCompiledClass,
    WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
import { NavigationService } from '@memberjunction/ng-shared';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import type { PrimitiveTone } from '@memberjunction/ui-primitives-core';
import {
    MJBadgeComponent,
    MJCardComponent,
    MJIconComponent,
    MJMetricComponent,
    MJRowComponent,
    MJRowContentDirective,
    MJRowLeadingDirective,
    MJRowTrailingDirective,
    MJStatTileComponent,
    MJSurfaceComponent,
} from '@memberjunction/ui-primitives-core/angular';

/** Registered `BaseDashboardPart` ClassFactory key for {@link SystemHealthWidgetComponent}. */
export const SYSTEM_HEALTH_WIDGET_CLASS = 'SystemHealthWidget';

/** Default maximum number of diagnostic check rows shown in the widget list. */
const DEFAULT_MAX_HEALTH_SIGNALS = 5; // Keeps Home, Dashboard, and Tray widgets compact and scannable

/** Projected row returned by `RunView` on `MJ: Error Logs` (`ResultType: 'simple'`). */
interface ErrorLogSummaryRow {
    ID: string;
    Code?: string | null;
    Message?: string | null;
    Category?: string | null;
}

/** Display model for a single runtime health signal inside {@link SystemHealthWidgetComponent}. */
export interface SystemHealthSignalRow {
    Id: string;
    Label: string;
    Detail: string;
    StatusText: string;
    Tone: PrimitiveTone;
    IconName: string;
}

function formatByteSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${bytes} B`;
}

/**
 * Standalone compiled Angular `BaseDashboardPart` widget presenting engine registry,
 * local cache efficiency, telemetry insights, and recent error log signals across
 * `home`, `dashboard`, and `tray` surfaces.
 */
@RegisterClass(BaseDashboardPart, 'SystemHealthWidget')
@Component({
    standalone: true,
    selector: 'mj-system-health-widget',
    templateUrl: './system-health-widget.component.html',
    styleUrls: ['./system-health-widget.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [
        CommonModule,
        MJSurfaceComponent,
        MJCardComponent,
        MJStatTileComponent,
        MJMetricComponent,
        MJBadgeComponent,
        MJRowComponent,
        MJRowLeadingDirective,
        MJRowContentDirective,
        MJRowTrailingDirective,
        MJIconComponent,
        MJButtonDirective,
    ],
})
export class SystemHealthWidgetComponent extends BaseDashboardPart {
    public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
        SYSTEM_HEALTH_WIDGET_CLASS,
        {
            Title: 'System Health & Diagnostics',
            Description: 'Live engine registry, local cache hit rate, telemetry insights, and runtime diagnostics.',
            Icon: 'fa-solid fa-heart-pulse',
            SupportedSurfaces: ['home', 'dashboard', 'tray'],
            DefaultSizeClass: 'md',
            DefaultColSpan: 6,
            DefaultRowSpan: 2,
            Properties: [
                {
                    name: 'showCacheStats',
                    type: 'boolean',
                    required: false,
                    defaultValue: true,
                    description: 'When true, shows local cache hit-rate and entry metrics.',
                },
                {
                    name: 'maxSignals',
                    type: 'number',
                    required: false,
                    defaultValue: DEFAULT_MAX_HEALTH_SIGNALS,
                    description: 'Maximum number of diagnostic signal rows shown.',
                },
            ],
            SettingsSchema: {
                type: 'object',
                title: 'System Health Settings',
                properties: {
                    showCacheStats: {
                        type: 'boolean',
                        title: 'Show local cache stats',
                        default: true,
                    },
                    maxSignals: {
                        type: 'integer',
                        title: 'Maximum signal rows',
                        default: DEFAULT_MAX_HEALTH_SIGNALS,
                        minimum: 1,
                        maximum: 20,
                    },
                },
                additionalProperties: false,
            },
        },
    );

    @Input() WidgetHostProps: WidgetHostProps | null = null;
    @Input() UserStateScope: string | null = null;
    @Input() ShowCacheStats = true;
    @Input() MaxSignals: number = DEFAULT_MAX_HEALTH_SIGNALS;
    @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

    public LoadedEngines = 0;
    public TotalEngines = 0;
    public MemoryDisplay = '0 B';
    public CacheHitRateDisplay = '0%';
    public TelemetryEvents = 0;
    public InsightCount = 0;
    public RecentErrorCount = 0;
    public OverallStatusLabel = 'Healthy';
    public OverallTone: PrimitiveTone = 'success';
    public Signals: SystemHealthSignalRow[] = [];

    private readonly navigationService = inject(NavigationService, { optional: true });

    constructor(cdr: ChangeDetectorRef) {
        super(cdr);
    }

    public get IsAuthorized(): boolean {
        return (
            UserHasNavItemAuthorization('Admin: Overview', this.ProviderToUse) ||
            UserHasNavItemAuthorization('Admin: System & Dev', this.ProviderToUse)
        );
    }

    public get EffectiveShowCacheStats(): boolean {
        const setting = this.WidgetHostProps?.userSettings?.['showCacheStats'];
        if (typeof setting === 'boolean') return setting;
        return this.ShowCacheStats;
    }

    protected override initialize(): void {
        if (!this.IsAuthorized) {
            this.IsLoading = false;
            this.Signals = [];
            this.ErrorMessage = 'You do not have permission to view this widget.';
            this.cdr.markForCheck();
            return;
        }
        queueMicrotask(() => {
            void this.loadContent();
        });
    }

    public async loadContent(): Promise<void> {
        if (!this.IsAuthorized) {
            this.IsLoading = false;
            this.Signals = [];
            this.ErrorMessage = 'You do not have permission to view this widget.';
            this.cdr.markForCheck();
            return;
        }
        this.ErrorMessage = null;
        this.IsLoading = true;
        this.cdr.markForCheck();

        let recentErrors: ErrorLogSummaryRow[] = [];
        try {
            const engineStats = BaseEngineRegistry.Instance.GetMemoryStats();
            this.TotalEngines = engineStats.totalEngines;
            this.LoadedEngines = engineStats.loadedEngines;
            this.MemoryDisplay = formatByteSize(engineStats.totalEstimatedMemoryBytes);
        } catch {
            this.TotalEngines = 0;
            this.LoadedEngines = 0;
            this.MemoryDisplay = '0 B';
        }

        try {
            const cacheMgr = LocalCacheManager.Instance;
            if (cacheMgr.IsInitialized) {
                const stats = cacheMgr.GetStats();
                const totalLookups = stats.hits + stats.misses;
                const hitRate = totalLookups > 0 ? Math.round((stats.hits / totalLookups) * 100) : 0;
                this.CacheHitRateDisplay = `${hitRate}%`;
            } else {
                this.CacheHitRateDisplay = 'Off';
            }
        } catch {
            this.CacheHitRateDisplay = 'Off';
        }

        try {
            const telemetry = TelemetryManager.Instance;
            const summary = telemetry.GetStats();
            this.TelemetryEvents = summary.totalEvents;
            this.InsightCount = telemetry.GetInsights().length;
        } catch {
            this.TelemetryEvents = 0;
            this.InsightCount = 0;
        }

        const provider = this.ProviderToUse;
        if (provider && typeof provider.EntityByName === 'function' && provider.EntityByName('MJ: Error Logs')) {
            try {
                const rv = RunView.FromMetadataProvider(provider);
                const errRes = await rv.RunView<ErrorLogSummaryRow>({
                    EntityName: 'MJ: Error Logs',
                    Fields: ['ID', 'Code', 'Message', 'Category'],
                    OrderBy: '__mj_CreatedAt DESC',
                    MaxRows: 5,
                    ResultType: 'simple',
                });
                if (errRes.Success) {
                    recentErrors = errRes.Results;
                }
            } catch {
                // Non-fatal in stripped test environments
            }
        }

        this.RecentErrorCount = recentErrors.length;
        this.rebuildSignals(recentErrors);
        this.IsLoading = false;
        this.cdr.markForCheck();
    }

    public ToggleShowCacheStats(): void {
        const next = !this.EffectiveShowCacheStats;
        this.ShowCacheStats = next;
        const nextSettings: JsonObject = {
            ...(this.WidgetHostProps?.userSettings ?? {}),
            showCacheStats: next,
        };
        if (this.WidgetHostProps) {
            this.WidgetHostProps = {
                ...this.WidgetHostProps,
                userSettings: nextSettings,
            };
        }
        this.UserSettingsChanged.emit(nextSettings);
        this.WidgetHostProps?.onSaveUserSettings(nextSettings);
        this.cdr.markForCheck();
    }

    public OnSignalClick(): void {
        if (this.Panel && this.NavigationRequested.observers.length > 0) {
            this.RequestOpenNavItem('System & Dev', 'Admin', { section: 'diagnostics' });
            return;
        }
        this.navigationService?.OpenNavItemByName('System & Dev', { section: 'diagnostics' });
    }

    private rebuildSignals(recentErrors: readonly ErrorLogSummaryRow[]): void {
        if (recentErrors.length > 0) {
            this.OverallStatusLabel = 'Attention';
            this.OverallTone = 'warning';
        } else if (this.InsightCount > 0) {
            this.OverallStatusLabel = 'Advisory';
            this.OverallTone = 'info';
        } else {
            this.OverallStatusLabel = 'Healthy';
            this.OverallTone = 'success';
        }

        const rows: SystemHealthSignalRow[] = [
            {
                Id: 'engines',
                Label: 'Engine Registry',
                Detail: `${this.LoadedEngines} of ${this.TotalEngines} loaded (${this.MemoryDisplay})`,
                StatusText: this.TotalEngines > 0 ? 'Active' : 'Idle',
                Tone: this.TotalEngines > 0 ? 'success' : 'neutral',
                IconName: 'check',
            },
            {
                Id: 'telemetry',
                Label: 'Telemetry Insights',
                Detail: `${this.TelemetryEvents} events captured`,
                StatusText: this.InsightCount > 0 ? `${this.InsightCount} insights` : 'Nominal',
                Tone: this.InsightCount > 0 ? 'warning' : 'success',
                IconName: this.InsightCount > 0 ? 'alert-triangle' : 'activity',
            },
        ];

        for (const err of recentErrors) {
            rows.push({
                Id: err.ID,
                Label: (err.Category?.trim() || err.Code?.trim() || 'Error Log'),
                Detail: (err.Message ?? 'Recent error recorded').trim(),
                StatusText: 'Error',
                Tone: 'error',
                IconName: 'alert-triangle',
            });
        }

        this.Signals = rows.slice(0, this.effectiveMaxSignals());
    }

    private effectiveMaxSignals(): number {
        const settingVal = this.WidgetHostProps?.userSettings?.['maxSignals'];
        if (typeof settingVal === 'number' && Number.isInteger(settingVal) && settingVal >= 1) {
            return settingVal;
        }
        return this.MaxSignals;
    }
}

/**
 * Tree-shaking retention helper so `@RegisterClass(BaseDashboardPart, 'SystemHealthWidget')`
 * stays active in production ESBuild bundles.
 */
export function LoadSystemHealthWidget(): void {
    // Referenced by CoreDashboardsModule
}
