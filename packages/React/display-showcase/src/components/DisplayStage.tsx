import { Fragment, type ReactNode } from 'react';
import {
  MJCancellableEventArgs,
  type BuiltInViewTypeName,
  type CalendarViewConfigSpec,
  type CardsViewConfigSpec,
  type ChartViewConfigSpec,
  type ClusterViewConfigSpec,
  type DisplayRecord,
  type GanttViewConfigSpec,
  type GraphViewConfigSpec,
  type GridViewConfigSpec,
  type HierarchyViewConfigSpec,
  type IDatasetSchema,
  type KanbanViewConfigSpec,
  type MapViewConfigSpec,
  type PivotViewConfigSpec,
  type TagCloudViewConfigSpec,
  type TimelineViewConfigSpec,
} from '@memberjunction/display-core';
import {
  CalendarDisplay,
  CardGallery,
  ChartDisplay,
  ClusterScatter,
  DataGrid,
  GanttChart,
  GraphDisplay,
  HierarchyTree,
  KanbanBoard,
  MapDisplay,
  PivotTable,
  TimelineFeed,
  TreeView,
  WordCloud,
  type GridDetailRowContext,
} from '@memberjunction/display-react';
import type { HierarchyRenderMode } from './ModalityTabs.js';

export interface ShowcaseEventRecord {
  ID: string;
  Timestamp: string;
  Widget: string;
  EventName: string;
  Cancelable: boolean;
  Canceled: boolean;
  Detail: string;
}

export interface DisplayStageProps {
  ActiveViewType: BuiltInViewTypeName;
  HierarchyMode: HierarchyRenderMode;
  Rows: readonly DisplayRecord[];
  Schema: IDatasetSchema;
  ViewConfig: Record<string, unknown>;
  CancelBeforeEvents: boolean;
  CanOpenEntityForm?: boolean;
  OnOpenEntityForm?: (recordId: string, record: DisplayRecord) => void;
  OnRecordEvent: (entry: ShowcaseEventRecord) => void;
}

function makeEventId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function formatDetailValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function renderGridDetailRow(
  context: GridDetailRowContext,
  canOpenForm?: boolean,
  onOpenForm?: (recordId: string, record: DisplayRecord) => void,
): ReactNode {
  const entries = Object.entries(context.Record);
  return (
    <div
      className="showcase-detail-panel"
      role="region"
      aria-label={`Details for row ${context.RowKey}`}
      data-testid="grid-detail-panel"
    >
      <div className="showcase-detail-header">
        <h3 className="showcase-detail-title">
          Master-Detail Row Slot · Row #{context.RowIndex + 1} ({context.RowKey})
        </h3>
        <div className="showcase-detail-actions">
          {canOpenForm && onOpenForm ? (
            <button
              type="button"
              className="showcase-btn showcase-btn-sm"
              data-variant="primary"
              data-testid="showcase-open-form-btn"
              onClick={() => onOpenForm(context.RowKey, context.Record)}
            >
              Open Entity Form
            </button>
          ) : null}
          <button
            type="button"
            className="showcase-btn showcase-btn-sm"
            onClick={context.Collapse}
          >
            Collapse
          </button>
        </div>
      </div>
      <div className="showcase-detail-grid">
        {entries.map(([key, value]) => (
          <div key={key} className="showcase-detail-cell">
            <div className="showcase-detail-key">{key}</div>
            <div className="showcase-detail-val">{formatDetailValue(value)}</div>
          </div>
        ))}
      </div>
      <pre className="showcase-detail-json">{JSON.stringify(context.Record, null, 2)}</pre>
    </div>
  );
}

function stableSerialize(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (typeof value !== 'object') return JSON.stringify(value) ?? String(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerialize(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableSerialize(v)}`).join(',')}}`;
}

function buildWidgetKey(
  viewType: BuiltInViewTypeName,
  hierarchyMode: HierarchyRenderMode,
  viewConfig: Record<string, unknown>,
): string {
  const modeSuffix = viewType === 'Hierarchy' ? `:${hierarchyMode}` : '';
  return `${viewType}${modeSuffix}:${stableSerialize(viewConfig)}`;
}

/** Renders the active `@memberjunction/display-react` (`L1R`) widget against live MJAPI data. */
export function DisplayStage(props: DisplayStageProps) {
  const {
    ActiveViewType,
    HierarchyMode,
    Rows,
    Schema,
    ViewConfig,
    CancelBeforeEvents,
    CanOpenEntityForm,
    OnOpenEntityForm,
    OnRecordEvent,
  } = props;

  const emitCancelable = (widget: string, eventName: string, args: MJCancellableEventArgs, detail: string) => {
    if (CancelBeforeEvents) {
      args.Cancel = true;
      args.CancelReason = 'Canceled interactively from Display Property Sheet event toggle.';
    }
    OnRecordEvent({
      ID: makeEventId(),
      Timestamp: new Date().toLocaleTimeString(),
      Widget: widget,
      EventName: eventName,
      Cancelable: true,
      Canceled: args.Cancel,
      Detail: args.Cancel ? `${detail} (canceled)` : detail,
    });
  };

  const emitInfo = (widget: string, eventName: string, detail: string) => {
    OnRecordEvent({
      ID: makeEventId(),
      Timestamp: new Date().toLocaleTimeString(),
      Widget: widget,
      EventName: eventName,
      Cancelable: false,
      Canceled: false,
      Detail: detail,
    });
  };

  const ariaLabel = `${ActiveViewType} display for ${Schema.DisplayName ?? Schema.Name}`;

  const renderWidget = (): ReactNode => {
    switch (ActiveViewType) {
      case 'Grid': {
        const gridConfig = ViewConfig as GridViewConfigSpec;
        return (
          <DataGrid
            Data={Rows}
            Schema={Schema}
            Config={{
              ...gridConfig,
              masterDetail: {
                ...(gridConfig.masterDetail ?? {}),
                enabled: true,
              },
            }}
            AriaLabel={ariaLabel}
            TestId="active-widget-Grid"
            RowExpandable
            RenderDetailRow={(ctx) => renderGridDetailRow(ctx, CanOpenEntityForm, OnOpenEntityForm)}
            OnAfterRowActivate={(args) => {
              emitInfo('DataGrid', 'AfterRowActivate', `Activated row ${args.RowKey}`);
              if (CanOpenEntityForm && OnOpenEntityForm) {
                OnOpenEntityForm(args.RowKey, args.Record);
              }
            }}
            OnBeforeRowExpand={(args) =>
              emitCancelable('DataGrid', 'BeforeRowExpand', args, `Row ${args.RowKey} → ${args.Expanding ? 'expand' : 'collapse'}`)
            }
            OnAfterRowExpand={(args) =>
              emitInfo('DataGrid', 'AfterRowExpand', `Row ${args.RowKey} ${args.Expanded ? 'expanded' : 'collapsed'}`)
            }
            OnBeforeRowSelect={(args) =>
              emitCancelable('DataGrid', 'BeforeRowSelect', args, `Row ${args.RowKey}`)
            }
            OnBeforeSortChange={(args) =>
              emitCancelable('DataGrid', 'BeforeSortChange', args, `Field ${args.FieldName} (${args.NextSort[0]?.direction ?? 'none'})`)
            }
            OnBeforeSelectionChange={(args) =>
              emitCancelable('DataGrid', 'BeforeSelectionChange', args, `${args.NextKeys.length} selected`)
            }
          />
        );
      }
      case 'Cards':
        return (
          <CardGallery
            Data={Rows}
            Schema={Schema}
            Config={ViewConfig as CardsViewConfigSpec}
            AriaLabel={ariaLabel}
            TestId="active-widget-Cards"
            OnBeforeCardActivate={(args) =>
              emitCancelable('CardGallery', 'BeforeCardActivate', args, `Card ${args.CardKey}`)
            }
            OnAfterCardActivate={(args) =>
              emitInfo('CardGallery', 'AfterCardActivate', `Card ${args.CardKey} activated`)
            }
            OnBeforeCardSelect={(args) =>
              emitCancelable('CardGallery', 'BeforeCardSelect', args, `Card ${args.CardKey}`)
            }
          />
        );
      case 'Kanban':
        return (
          <KanbanBoard
            Data={Rows}
            Schema={Schema}
            Config={ViewConfig as KanbanViewConfigSpec}
            AriaLabel={ariaLabel}
            TestId="active-widget-Kanban"
            OnBeforeCardMove={(args) =>
              emitCancelable('KanbanBoard', 'BeforeCardMove', args, `Card ${args.CardId}: ${args.FromColumnKey} → ${args.ToColumnKey}`)
            }
            OnAfterCardMove={(args) =>
              emitInfo('KanbanBoard', 'AfterCardMove', `Moved ${args.CardId} → ${args.ToColumnKey}`)
            }
            OnBeforeColumnToggle={(args) =>
              emitCancelable('KanbanBoard', 'BeforeColumnToggle', args, `Column ${args.ColumnKey}`)
            }
          />
        );
      case 'Chart':
        return (
          <ChartDisplay
            Data={Rows}
            Schema={Schema}
            Config={ViewConfig as ChartViewConfigSpec}
            AriaLabel={ariaLabel}
            TestId="active-widget-Chart"
            OnBeforeChartSegmentClick={(args) =>
              emitCancelable('ChartDisplay', 'BeforeChartSegmentClick', args, `${args.Category} (${args.Value})`)
            }
            OnAfterChartSegmentClick={(args) =>
              emitInfo('ChartDisplay', 'AfterChartSegmentClick', `${args.Category}`)
            }
            OnBeforeSeriesToggle={(args) =>
              emitCancelable('ChartDisplay', 'BeforeSeriesToggle', args, `Series ${args.SeriesName}`)
            }
          />
        );
      case 'Pivot':
        return (
          <PivotTable
            Data={Rows}
            Schema={Schema}
            Config={ViewConfig as PivotViewConfigSpec}
            AriaLabel={ariaLabel}
            TestId="active-widget-Pivot"
            OnBeforePivotRowToggle={(args) =>
              emitCancelable('PivotTable', 'BeforePivotRowToggle', args, `Row ${args.RowKey}`)
            }
            OnBeforePivotCellClick={(args) =>
              emitCancelable('PivotTable', 'BeforePivotCellClick', args, `${args.RowKey} × ${args.ColumnKey}`)
            }
          />
        );
      case 'Timeline':
        return (
          <TimelineFeed
            Data={Rows}
            Schema={Schema}
            Config={ViewConfig as TimelineViewConfigSpec}
            AriaLabel={ariaLabel}
            TestId="active-widget-Timeline"
            OnBeforeTimelineItemClick={(args) =>
              emitCancelable('TimelineFeed', 'BeforeTimelineItemClick', args, `Item ${args.ItemKey}`)
            }
            OnAfterTimelineItemClick={(args) =>
              emitInfo('TimelineFeed', 'AfterTimelineItemClick', `Opened ${args.ItemKey}`)
            }
          />
        );
      case 'Gantt':
        return (
          <GanttChart
            Data={Rows}
            Schema={Schema}
            Config={ViewConfig as GanttViewConfigSpec}
            AriaLabel={ariaLabel}
            TestId="active-widget-Gantt"
            OnBeforeTaskReschedule={(args) =>
              emitCancelable('GanttChart', 'BeforeTaskReschedule', args, `Task ${args.TaskId} → ${args.NewStart.toISOString().slice(0, 10)}`)
            }
            OnAfterTaskReschedule={(args) =>
              emitInfo('GanttChart', 'AfterTaskReschedule', `Rescheduled ${args.TaskId}`)
            }
            OnBeforeTaskResize={(args) =>
              emitCancelable('GanttChart', 'BeforeTaskResize', args, `Task ${args.TaskId}`)
            }
            OnBeforeLinkCreate={(args) =>
              emitCancelable('GanttChart', 'BeforeLinkCreate', args, `${args.PredecessorID} → ${args.SuccessorID} (${args.LinkType})`)
            }
            OnBeforeGanttRowToggle={(args) =>
              emitCancelable('GanttChart', 'BeforeGanttRowToggle', args, `Task ${args.TaskId}`)
            }
          />
        );
      case 'Calendar':
        return (
          <CalendarDisplay
            Data={Rows}
            Schema={Schema}
            Config={ViewConfig as CalendarViewConfigSpec}
            AriaLabel={ariaLabel}
            TestId="active-widget-Calendar"
            OnBeforeCalendarEventClick={(args) =>
              emitCancelable('CalendarDisplay', 'BeforeCalendarEventClick', args, `Event ${args.EventKey}`)
            }
            OnBeforeCalendarEventMove={(args) =>
              emitCancelable('CalendarDisplay', 'BeforeCalendarEventMove', args, `Event ${args.EventKey} → ${args.TargetDate.toISOString().slice(0, 10)}`)
            }
          />
        );
      case 'Map':
        return (
          <MapDisplay
            Data={Rows}
            Schema={Schema}
            Config={ViewConfig as MapViewConfigSpec}
            AriaLabel={ariaLabel}
            TestId="active-widget-Map"
            OnBeforeMapPointSelect={(args) =>
              emitCancelable('MapDisplay', 'BeforeMapPointSelect', args, `Point ${args.PointKey}`)
            }
            OnAfterMapPointSelect={(args) =>
              emitInfo('MapDisplay', 'AfterMapPointSelect', `Selected ${args.PointKey}`)
            }
            OnBeforeBoundsChange={(args) =>
              emitCancelable('MapDisplay', 'BeforeBoundsChange', args, 'Bounds updated')
            }
          />
        );
      case 'Cluster':
        return (
          <ClusterScatter
            Data={Rows}
            Schema={Schema}
            Config={ViewConfig as ClusterViewConfigSpec}
            AriaLabel={ariaLabel}
            TestId="active-widget-Cluster"
            OnBeforeClusterPointSelect={(args) =>
              emitCancelable('ClusterScatter', 'BeforeClusterPointSelect', args, `Point ${args.PointId}`)
            }
            OnAfterClusterPointSelect={(args) =>
              emitInfo('ClusterScatter', 'AfterClusterPointSelect', `Selected ${args.PointId}`)
            }
          />
        );
      case 'TagCloud':
        return (
          <WordCloud
            Data={Rows}
            Schema={Schema}
            Config={ViewConfig as TagCloudViewConfigSpec}
            AriaLabel={ariaLabel}
            TestId="active-widget-TagCloud"
            OnBeforeTagSelect={(args) =>
              emitCancelable('WordCloud', 'BeforeTagSelect', args, `Tag "${args.Tag}"`)
            }
            OnAfterTagSelect={(args) =>
              emitInfo('WordCloud', 'AfterTagSelect', `Selected "${args.Tag}"`)
            }
          />
        );
      case 'Graph':
        return (
          <GraphDisplay
            Data={Rows}
            Schema={Schema}
            Config={ViewConfig as GraphViewConfigSpec}
            AriaLabel={ariaLabel}
            TestId="active-widget-Graph"
            OnBeforeGraphNodeSelect={(args) =>
              emitCancelable('GraphDisplay', 'BeforeGraphNodeSelect', args, `Node ${args.NodeId}`)
            }
            OnAfterGraphNodeSelect={(args) =>
              emitInfo('GraphDisplay', 'AfterGraphNodeSelect', `Selected ${args.NodeId}`)
            }
            OnBeforeGraphLayoutChange={(args) =>
              emitCancelable('GraphDisplay', 'BeforeGraphLayoutChange', args, `Layout → ${args.LayoutMode}`)
            }
            OnBeforeGraphHopChange={(args) =>
              emitCancelable('GraphDisplay', 'BeforeGraphHopChange', args, `Hops → ${args.MaxHops}`)
            }
          />
        );
      case 'Hierarchy':
        if (HierarchyMode === 'tree') {
          return (
            <TreeView
              Data={Rows}
              Schema={Schema}
              AriaLabel={`TreeView outline for ${Schema.DisplayName ?? Schema.Name}`}
              TestId="active-widget-TreeView"
              OnBeforeNodeSelect={(args) =>
                emitCancelable('TreeView', 'BeforeNodeSelect', args, `Node ${args.NodeId}`)
              }
              OnAfterNodeSelect={(args) =>
                emitInfo('TreeView', 'AfterNodeSelect', `Selected ${args.NodeId}`)
              }
              OnBeforeNodeToggle={(args) =>
                emitCancelable('TreeView', 'BeforeNodeToggle', args, `Node ${args.NodeId}`)
              }
            />
          );
        }
        return (
          <HierarchyTree
            Data={Rows}
            Schema={Schema}
            Config={ViewConfig as HierarchyViewConfigSpec}
            AriaLabel={ariaLabel}
            TestId="active-widget-Hierarchy"
            OnBeforeNodeSelect={(args) =>
              emitCancelable('HierarchyTree', 'BeforeNodeSelect', args, `Node ${args.NodeId}`)
            }
            OnAfterNodeSelect={(args) =>
              emitInfo('HierarchyTree', 'AfterNodeSelect', `Selected ${args.NodeId}`)
            }
            OnBeforeNodeToggle={(args) =>
              emitCancelable('HierarchyTree', 'BeforeNodeToggle', args, `Node ${args.NodeId}`)
            }
            OnBeforeNodeReparent={(args) =>
              emitCancelable('HierarchyTree', 'BeforeNodeReparent', args, `${args.NodeId} → ${args.NewParentId ?? 'root'}`)
            }
          />
        );
      default:
        return null;
    }
  };

  const widgetKey = buildWidgetKey(ActiveViewType, HierarchyMode, ViewConfig);

  return (
    <div className="showcase-widget-frame">
      <Fragment key={widgetKey}>{renderWidget()}</Fragment>
    </div>
  );
}
