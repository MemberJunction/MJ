/**
 * View-Type Plugin Architecture — public surface.
 *
 * Exports the contracts, the engine, and the built-in descriptors, plus a single
 * {@link LoadViewTypeDescriptors} guard that force-references every concrete descriptor so
 * bundlers (ESBuild/Vite) don't tree-shake their `@RegisterClass` side effects away.
 */
export * from './view-type.contracts';
export * from './view-type.engine';

export * from './descriptors/grid-view-type';
export * from './descriptors/cards-view-type';
export * from './descriptors/timeline-view-type';
export * from './descriptors/map-view-type';
export * from './descriptors/calendar-view-type';
export * from './descriptors/kanban-view-type';
export * from './descriptors/chart-view-type';
export * from './descriptors/pivot-view-type';
export * from './descriptors/tag-cloud-view-type';
export * from './descriptors/gantt-view-type';
export * from './descriptors/graph-view-type';
export * from './descriptors/hierarchy-view-type';

import { LoadGridViewType } from './descriptors/grid-view-type';
import { LoadCardsViewType } from './descriptors/cards-view-type';
import { LoadTimelineViewType } from './descriptors/timeline-view-type';
import { LoadMapViewType } from './descriptors/map-view-type';
import { LoadCalendarViewType } from './descriptors/calendar-view-type';
import { LoadKanbanViewType } from './descriptors/kanban-view-type';
import { LoadChartViewType } from './descriptors/chart-view-type';
import { LoadPivotViewType } from './descriptors/pivot-view-type';
import { LoadTagCloudViewType } from './descriptors/tag-cloud-view-type';
import { LoadGanttViewType } from './descriptors/gantt-view-type';
import { LoadGraphViewType } from './descriptors/graph-view-type';
import { LoadHierarchyViewType } from './descriptors/hierarchy-view-type';

/**
 * Tree-shaking guard. Call this once (e.g. from the EntityViewer module or a host
 * bootstrap) to guarantee all built-in view-type descriptors register themselves
 * with the ClassFactory. Safe to call multiple times.
 */
export function LoadViewTypeDescriptors(): void {
  LoadGridViewType();
  LoadCardsViewType();
  LoadTimelineViewType();
  LoadMapViewType();
  LoadCalendarViewType();
  LoadKanbanViewType();
  LoadChartViewType();
  LoadPivotViewType();
  LoadTagCloudViewType();
  LoadGanttViewType();
  LoadGraphViewType();
  LoadHierarchyViewType();
}
