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
import { CompositeKey, RunView } from '@memberjunction/core';
import type { MJAIAgentRunEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import {
    BaseDashboardPart,
    BuildWidgetDiscoveryFromCompiledClass,
    WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
import { NavigationService } from '@memberjunction/ng-shared';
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

/** Registered `BaseDashboardPart` ClassFactory key for {@link AIAgentActivityWidgetComponent}. */
export const AI_AGENT_ACTIVITY_WIDGET_CLASS = 'AIAgentActivityWidget';

/** Default maximum number of agent runs displayed inside the widget list. */
const DEFAULT_MAX_AGENT_RUNS = 6; // Keeps multi-surface Home, Dashboard, and Companion placements compact

/** Projected row returned by `RunView` on `MJ: AI Agent Runs` (`ResultType: 'simple'`). */
interface AIAgentRunSummaryRow {
    ID: string;
    AgentID?: string | null;
    Agent?: string | null;
    Status?: MJAIAgentRunEntity['Status'] | null;
    Success?: boolean | null;
    StartedAt?: Date | string | null;
    CompletedAt?: Date | string | null;
    TotalTokensUsed?: number | null;
    TotalCost?: number | null;
    ErrorMessage?: string | null;
}

/** Display model for one agent run row inside {@link AIAgentActivityWidgetComponent}. */
export interface AIAgentActivityItem {
    ID: string;
    AgentName: string;
    Status: MJAIAgentRunEntity['Status'];
    StatusTone: PrimitiveTone;
    IconName: string;
    DurationLabel: string;
    TokensLabel: string;
    SummaryPreview: string;
}

/**
 * Strips common Markdown syntax so card previews always render clean plain text.
 */
function stripMarkdownText(raw: string | null | undefined): string {
    if (!raw) return '';
    return raw
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/^#{1,6}\s+/gm, '')
        .replace(/[*_~>-]{1,3}/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function resolveStatusTone(status: MJAIAgentRunEntity['Status']): PrimitiveTone {
    switch (status) {
        case 'Completed':
            return 'success';
        case 'Failed':
            return 'error';
        case 'Running':
            return 'info';
        case 'Paused':
        case 'AwaitingFeedback':
            return 'warning';
        default:
            return 'neutral';
    }
}

function resolveStatusIcon(status: MJAIAgentRunEntity['Status']): string {
    switch (status) {
        case 'Completed':
            return 'check';
        case 'Failed':
            return 'alert-triangle';
        case 'Running':
            return 'activity';
        default:
            return 'info';
    }
}

function formatDuration(startedAt: Date | string | null | undefined, completedAt: Date | string | null | undefined): string {
    if (!startedAt) return '—';
    const startMs = new Date(startedAt).getTime();
    if (Number.isNaN(startMs)) return '—';
    const endMs = completedAt ? new Date(completedAt).getTime() : Date.now();
    if (Number.isNaN(endMs) || endMs < startMs) return '—';
    const seconds = Math.round((endMs - startMs) / 1000);
    if (seconds < 60) return `${seconds}s`;
    const mins = Math.floor(seconds / 60);
    const remSec = seconds % 60;
    return `${mins}m ${remSec}s`;
}

function formatTokenCount(tokens: number | null | undefined): string {
    if (tokens == null || !Number.isFinite(tokens) || tokens <= 0) return '0 tok';
    if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M tok`;
    if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K tok`;
    return `${tokens} tok`;
}

function toActivityItem(row: AIAgentRunSummaryRow): AIAgentActivityItem {
    const status: MJAIAgentRunEntity['Status'] = row.Status ?? 'Running';
    const agentName = stripMarkdownText(row.Agent) || 'AI Agent';
    const errorPreview = stripMarkdownText(row.ErrorMessage);
    const durationLabel = formatDuration(row.StartedAt, row.CompletedAt);
    const tokensLabel = formatTokenCount(row.TotalTokensUsed);
    const summaryPreview = errorPreview || `${durationLabel} · ${tokensLabel}`;
    return {
        ID: row.ID,
        AgentName: agentName,
        Status: status,
        StatusTone: resolveStatusTone(status),
        IconName: resolveStatusIcon(status),
        DurationLabel: durationLabel,
        TokensLabel: tokensLabel,
        SummaryPreview: summaryPreview,
    };
}

/**
 * Standalone compiled Angular `BaseDashboardPart` widget summarizing live and recent
 * AI agent runs, success rates, and token usage across `home`, `dashboard`, and `companion` surfaces.
 */
@RegisterClass(BaseDashboardPart, AI_AGENT_ACTIVITY_WIDGET_CLASS)
@Component({
    standalone: true,
    selector: 'mj-ai-agent-activity-widget',
    templateUrl: './ai-agent-activity-widget.component.html',
    styleUrls: ['./ai-agent-activity-widget.component.css'],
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
    ],
})
export class AIAgentActivityWidgetComponent extends BaseDashboardPart {
    public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
        AI_AGENT_ACTIVITY_WIDGET_CLASS,
        {
            Title: 'AI Agent Activity',
            Description: 'Live summary of recent AI agent runs, completion rate, active agents, and token volume.',
            Icon: 'fa-solid fa-robot',
            SupportedSurfaces: ['home', 'dashboard', 'companion'],
            DefaultSizeClass: 'md',
            DefaultColSpan: 6,
            DefaultRowSpan: 2,
            Properties: [
                {
                    name: 'maxItems',
                    type: 'number',
                    required: false,
                    defaultValue: DEFAULT_MAX_AGENT_RUNS,
                    description: 'Maximum number of recent agent runs shown.',
                },
                {
                    name: 'failedOnly',
                    type: 'boolean',
                    required: false,
                    defaultValue: false,
                    description: 'When true, displays only failed agent runs.',
                },
            ],
            SettingsSchema: {
                type: 'object',
                title: 'AI Agent Activity Settings',
                properties: {
                    failedOnly: {
                        type: 'boolean',
                        title: 'Show failed runs only',
                        default: false,
                    },
                    maxItems: {
                        type: 'integer',
                        title: 'Maximum runs to display',
                        default: DEFAULT_MAX_AGENT_RUNS,
                        minimum: 1,
                        maximum: 25,
                    },
                },
                additionalProperties: false,
            },
        },
    );

    @Input() WidgetHostProps: WidgetHostProps | null = null;
    @Input() UserStateScope: string | null = null;
    @Input() MaxItems: number = DEFAULT_MAX_AGENT_RUNS;
    @Input() FailedOnly = false;
    @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

    public Runs: AIAgentActivityItem[] = [];
    public TotalRuns = 0;
    public ActiveRuns = 0;
    public FailedRuns = 0;
    public SuccessRateLabel = '—';
    public TotalTokensLabel = '0';

    private allRuns: AIAgentActivityItem[] = [];
    private totalTokenSum = 0;
    private readonly navigationService = inject(NavigationService, { optional: true });

    constructor(cdr: ChangeDetectorRef) {
        super(cdr);
    }

    public get EffectiveFailedOnly(): boolean {
        const setting = this.WidgetHostProps?.userSettings?.['failedOnly'];
        if (typeof setting === 'boolean') return setting;
        return this.FailedOnly;
    }

    protected override initialize(): void {
        queueMicrotask(() => {
            void this.loadContent();
        });
    }

    public async loadContent(): Promise<void> {
        this.ErrorMessage = null;
        const provider = this.ProviderToUse;
        if (!provider || typeof provider.EntityByName !== 'function') {
            this.rebuildVisible();
            return;
        }
        if (!provider.EntityByName('MJ: AI Agent Runs')) {
            this.rebuildVisible();
            return;
        }

        this.IsLoading = true;
        this.cdr.markForCheck();

        try {
            const rv = RunView.FromMetadataProvider(provider);
            const result = await rv.RunView<AIAgentRunSummaryRow>({
                EntityName: 'MJ: AI Agent Runs',
                Fields: ['ID', 'AgentID', 'Agent', 'Status', 'Success', 'StartedAt', 'CompletedAt', 'TotalTokensUsed', 'TotalCost', 'ErrorMessage'],
                OrderBy: 'StartedAt DESC',
                MaxRows: this.effectiveMaxItems() * 3,
                ResultType: 'simple',
            });
            if (result.Success) {
                this.allRuns = result.Results.map(toActivityItem);
                this.totalTokenSum = result.Results.reduce((acc, r) => acc + (r.TotalTokensUsed ?? 0), 0);
            }
        } catch {
            // Non-fatal in stripped test environments
        } finally {
            this.IsLoading = false;
            this.rebuildVisible();
        }
    }

    public SetFailedOnly(failedOnly: boolean): void {
        this.FailedOnly = failedOnly;
        const nextSettings: JsonObject = {
            ...(this.WidgetHostProps?.userSettings ?? {}),
            failedOnly,
        };
        if (this.WidgetHostProps) {
            this.WidgetHostProps = {
                ...this.WidgetHostProps,
                userSettings: nextSettings,
            };
        }
        this.UserSettingsChanged.emit(nextSettings);
        this.WidgetHostProps?.onSaveUserSettings(nextSettings);
        this.rebuildVisible();
    }

    public OnRunClick(item: AIAgentActivityItem): void {
        if (!item.ID) return;
        if (this.Panel && this.NavigationRequested.observers.length > 0) {
            this.RequestOpenEntityRecord('MJ: AI Agent Runs', item.ID, 'view');
            return;
        }
        if (this.WidgetHostProps?.onOpenRecord) {
            void this.WidgetHostProps.onOpenRecord({
                entityName: 'MJ: AI Agent Runs',
                primaryKey: [{ fieldName: 'ID', value: item.ID }],
                openMode: 'default',
            });
            return;
        }
        this.navigationService?.OpenEntityRecord('MJ: AI Agent Runs', CompositeKey.FromID(item.ID));
    }

    private rebuildVisible(): void {
        this.TotalRuns = this.allRuns.length;
        this.ActiveRuns = this.allRuns.filter(r => r.Status === 'Running').length;
        this.FailedRuns = this.allRuns.filter(r => r.Status === 'Failed').length;
        const finished = this.allRuns.filter(r => r.Status === 'Completed' || r.Status === 'Failed');
        const completed = finished.filter(r => r.Status === 'Completed').length;
        this.SuccessRateLabel = finished.length > 0
            ? `${Math.round((completed / finished.length) * 100)}%`
            : '—';
        this.TotalTokensLabel = formatTokenCount(this.totalTokenSum).replace(' tok', '');

        const filtered = this.EffectiveFailedOnly
            ? this.allRuns.filter(r => r.Status === 'Failed')
            : this.allRuns;
        this.Runs = filtered.slice(0, this.effectiveMaxItems());
        this.cdr.markForCheck();
    }

    private effectiveMaxItems(): number {
        const settingVal = this.WidgetHostProps?.userSettings?.['maxItems'];
        if (typeof settingVal === 'number' && Number.isInteger(settingVal) && settingVal >= 1) {
            return settingVal;
        }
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

/**
 * Tree-shaking retention helper so `@RegisterClass(BaseDashboardPart, 'AIAgentActivityWidget')`
 * stays active in production ESBuild bundles.
 */
export function LoadAIAgentActivityWidget(): void {
    // Referenced by AIDashboardsModule
}
