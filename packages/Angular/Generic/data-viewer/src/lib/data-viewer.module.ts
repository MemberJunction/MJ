import { NgModule } from '@angular/core';
import { MJDataViewerComponent } from './data-viewer/data-viewer.component';
import { DisplayConfigPropSheetComponent } from './prop-sheets/display-config-prop-sheet.component';
import { MasterDetailPropSheetComponent } from './prop-sheets/master-detail-prop-sheet.component';
import { CalendarDataRendererComponent } from './renderers/calendar-data-renderer.component';
import { CardsDataRendererComponent } from './renderers/cards-data-renderer.component';
import { ChartDataRendererComponent } from './renderers/chart-data-renderer.component';
import { ClusterDataRendererComponent } from './renderers/cluster-data-renderer.component';
import { GanttDataRendererComponent } from './renderers/gantt-data-renderer.component';
import { GraphDataRendererComponent } from './renderers/graph-data-renderer.component';
import { GridDataRendererComponent } from './renderers/grid-data-renderer.component';
import { HierarchyDataRendererComponent } from './renderers/hierarchy-data-renderer.component';
import { KanbanDataRendererComponent } from './renderers/kanban-data-renderer.component';
import { MapDataRendererComponent } from './renderers/map-data-renderer.component';
import { PivotDataRendererComponent } from './renderers/pivot-data-renderer.component';
import { TagCloudDataRendererComponent } from './renderers/tag-cloud-data-renderer.component';
import { TimelineDataRendererComponent } from './renderers/timeline-data-renderer.component';

const STANDALONE_COMPONENTS = [
  MJDataViewerComponent,
  DisplayConfigPropSheetComponent,
  MasterDetailPropSheetComponent,
  GridDataRendererComponent,
  CardsDataRendererComponent,
  KanbanDataRendererComponent,
  ChartDataRendererComponent,
  PivotDataRendererComponent,
  TimelineDataRendererComponent,
  GanttDataRendererComponent,
  CalendarDataRendererComponent,
  MapDataRendererComponent,
  ClusterDataRendererComponent,
  TagCloudDataRendererComponent,
  GraphDataRendererComponent,
  HierarchyDataRendererComponent,
];

/** Convenience NgModule exporting `<mj-data-viewer>` and all 13 standalone L2A renderers. */
@NgModule({
  imports: [...STANDALONE_COMPONENTS],
  exports: [...STANDALONE_COMPONENTS],
})
export class MJDataViewerModule {}
