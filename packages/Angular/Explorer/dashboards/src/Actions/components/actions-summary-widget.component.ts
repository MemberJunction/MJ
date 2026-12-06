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
import { RegisterClass } from '@memberjunction/global';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import {
  BaseDashboardPart,
  BuildWidgetDiscoveryFromCompiledClass,
  WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
import { NavigationService } from '@memberjunction/ng-shared';
import {
  MJBadgeComponent,
  MJCardComponent,
  MJIconComponent,
  MJRowComponent,
  MJRowContentDirective,
  MJRowLeadingDirective,
  MJRowTrailingDirective,
  MJStatTileComponent,
  MJSurfaceComponent,
} from '@memberjunction/ui-primitives-core/angular';
import { IsActionResultSuccess } from '../action-result-code';

/** Registered ClassFactory key for {@link ActionsSummaryWidgetComponent}. */
export const ACTIONS_SUMMARY_WIDGET_CLASS = 'ActionsSummaryWidget';

/** Default maximum number of recent actions shown inside {@link ActionsSummaryWidgetComponent}. */
const DEFAULT_MAX_RECENT_ACTIONS = 5; // Keeps the Actions summary card compact on Home, Dashboard, and Desktop surfaces

/** Maximum number of recent execution log rows sampled to compute execution health. */
const EXECUTION_SAMPLE_LIMIT = 50; // Caps lightweight widget rollup query to the latest 50 executions

/** Projected row returned by `RunView` on `MJ: Actions` (`ResultType: 'simple'`). */
interface ActionSummaryRow {
  ID: string;
  Name: string;
  Status?: string | null;
  Type?: string | null;
  __mj_UpdatedAt?: Date | string | null;
}

/** Projected row returned by `RunView` on `MJ: Action Execution Logs` (`ResultType: 'simple'`). */
interface ActionExecutionRow {
  ID: string;
  ActionID?: string | null;
  ResultCode?: string | null;
  StartedAt?: Date | string | null;
}

/** Display model for one recent action item inside {@link ActionsSummaryWidgetComponent}. */
export interface ActionsSummaryItem {
  ID: string;
  Name: string;
  Status: string;
  Type: string;
  Tone: 'success' | 'warning' | 'error' | 'neutral';
}

/**
 * Standalone compiled Angular dashboard widget displaying Actions inventory health,
 * recent execution success rate, and quick-open action rows across Home, Dashboard,
 * and Desktop Widget surfaces.
 */
@RegisterClass(BaseDashboardPart, ACTIONS_SUMMARY_WIDGET_CLASS)
@Component({
  standalone: true,
  selector: 'mj-actions-summary-widget',
  imports: [
    CommonModule,
    MJSurfaceComponent,
    MJCardComponent,
    MJStatTileComponent,
    MJBadgeComponent,
    MJRowComponent,
    MJRowLeadingDirective,
    MJRowContentDirective,
    MJRowTrailingDirective,
    MJIconComponent,
  ],
  templateUrl: './actions-summary-widget.component.html',
  styleUrls: ['./actions-summary-widget.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ActionsSummaryWidgetComponent extends BaseDashboardPart {
  public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
    ACTIONS_SUMMARY_WIDGET_CLASS,
    {
      Title: 'Actions Summary',
      Description: 'Overview of active actions, execution success rate, and recently updated actions.',
      Icon: 'fa-solid fa-bolt',
      SupportedSurfaces: ['home', 'dashboard', 'desktop-widget'],
      DefaultSizeClass: 'md',
      DefaultColSpan: 6, // Half-width card pairing cleanly on Home and Dashboard grids
      DefaultRowSpan: 2, // Fits KPI tiles plus up to 5 recent action rows
      Properties: [
        {
          name: 'maxItems',
          type: 'number',
          required: false,
          defaultValue: DEFAULT_MAX_RECENT_ACTIONS,
          description: 'Maximum number of recent actions displayed.',
        },
      ],
      SettingsSchema: {
        type: 'object',
        title: 'Actions Summary Settings',
        properties: {
          maxItems: {
            type: 'number',
            title: 'Maximum actions shown',
            default: DEFAULT_MAX_RECENT_ACTIONS,
          },
        },
        additionalProperties: false,
      },
    },
  );

  @Input() WidgetHostProps: WidgetHostProps | null = null;
  @Input() UserStateScope: string | null = null;
  @Input() MaxItems: number = DEFAULT_MAX_RECENT_ACTIONS;
  @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

  public TotalActions = 0;
  public ActiveActions = 0;
  public ExecutionCount = 0;
  public SuccessRatePercent = 100;
  public RecentActions: ActionsSummaryItem[] = [];

  private readonly navigationService = inject(NavigationService, { optional: true });

  constructor(cdr: ChangeDetectorRef) {
    super(cdr);
  }

  public get EffectiveMaxItems(): number {
    const settingVal = this.WidgetHostProps?.userSettings?.['maxItems'];
    if (typeof settingVal === 'number' && Number.isInteger(settingVal) && settingVal >= 1) {
      return settingVal;
    }
    const panelProps = this.Panel?.config?.['props'];
    if (panelProps && typeof panelProps === 'object' && !Array.isArray(panelProps)) {
      const configured = (panelProps as Record<string, JsonObject | string | number | boolean | null>)['maxItems'];
      if (typeof configured === 'number' && Number.isInteger(configured) && configured >= 1) {
        return configured;
      }
    }
    return this.MaxItems;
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
      this.resetMetrics();
      return;
    }

    const hasActions = Boolean(provider.EntityByName('MJ: Actions'));
    if (!hasActions) {
      this.resetMetrics();
      return;
    }

    this.IsLoading = true;
    this.cdr.markForCheck();

    try {
      const rv = RunView.FromMetadataProvider(provider);
      const hasLogs = Boolean(provider.EntityByName('MJ: Action Execution Logs'));
      const queries = [
        {
          EntityName: 'MJ: Actions',
          Fields: ['ID', 'Name', 'Status', 'Type', '__mj_UpdatedAt'],
          OrderBy: '__mj_UpdatedAt DESC',
          ResultType: 'simple' as const,
        },
        ...(hasLogs
          ? [
              {
                EntityName: 'MJ: Action Execution Logs',
                Fields: ['ID', 'ActionID', 'ResultCode', 'StartedAt'],
                OrderBy: 'StartedAt DESC',
                MaxRows: EXECUTION_SAMPLE_LIMIT,
                ResultType: 'simple' as const,
              },
            ]
          : []),
      ];

      const results = await rv.RunViews(queries);
      const actionsRes = results[0];
      const logsRes = hasLogs ? results[1] : undefined;

      const actions = actionsRes?.Success ? (actionsRes.Results as ActionSummaryRow[]) : [];
      const logs = logsRes?.Success ? (logsRes.Results as ActionExecutionRow[]) : [];

      this.TotalActions = actions.length;
      this.ActiveActions = actions.filter(a => a.Status === 'Active').length;
      this.ExecutionCount = logs.length;
      const successes = logs.filter(l => IsActionResultSuccess(l.ResultCode ?? undefined)).length;
      this.SuccessRatePercent = logs.length > 0 ? Math.round((successes / logs.length) * 100) : 100;
      this.RecentActions = actions.slice(0, this.EffectiveMaxItems).map(toActionSummaryItem);
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Unable to load actions summary.';
      this.resetMetrics();
    } finally {
      this.IsLoading = false;
      this.cdr.markForCheck();
    }
  }

  public OnOpenAction(item: ActionsSummaryItem): void {
    if (this.Panel && this.NavigationRequested.observers.length > 0) {
      this.RequestOpenEntityRecord('MJ: Actions', item.ID, 'view');
      return;
    }
    if (this.WidgetHostProps?.onOpenRecord) {
      void this.WidgetHostProps.onOpenRecord({
        entityName: 'MJ: Actions',
        primaryKey: [{ fieldName: 'ID', value: item.ID }],
        openMode: 'default',
      });
      return;
    }
    if (this.navigationService) {
      this.navigationService.OpenEntityRecord('MJ: Actions', CompositeKey.FromID(item.ID));
    }
  }

  public OnOpenActionsOverview(): void {
    if (this.Panel && this.NavigationRequested.observers.length > 0) {
      this.RequestOpenNavItem('Overview', 'Actions');
      return;
    }
    if (this.navigationService) {
      void this.navigationService.SwitchToApp('Actions');
    }
  }

  private resetMetrics(): void {
    this.TotalActions = 0;
    this.ActiveActions = 0;
    this.ExecutionCount = 0;
    this.SuccessRatePercent = 100;
    this.RecentActions = [];
    this.cdr.markForCheck();
  }
}

function toActionSummaryItem(row: ActionSummaryRow): ActionsSummaryItem {
  const status = row.Status ?? 'Pending';
  return {
    ID: row.ID,
    Name: row.Name,
    Status: status,
    Type: row.Type ?? 'Custom',
    Tone: resolveStatusTone(status),
  };
}

function resolveStatusTone(status: string): 'success' | 'warning' | 'error' | 'neutral' {
  switch (status) {
    case 'Active':
      return 'success';
    case 'Pending':
      return 'warning';
    case 'Disabled':
      return 'error';
    default:
      return 'neutral';
  }
}

/**
 * Tree-shaking retention helper so `@RegisterClass(BaseDashboardPart, 'ActionsSummaryWidget')`
 * remains active in production ESBuild bundles.
 */
export function LoadActionsSummaryWidget(): void {
  void ActionsSummaryWidgetComponent;
}
