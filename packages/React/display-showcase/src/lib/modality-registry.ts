/**
 * Authoritative showcase metadata covering ALL 13 `@memberjunction/display-react` modalities
 * (+ `TreeView` outline companion under `Hierarchy`).
 */

import {
  BUILT_IN_VIEW_TYPE_NAMES,
  type BuiltInViewTypeName,
} from '@memberjunction/display-core';

export interface ShowcaseModalityDescriptor {
  Name: BuiltInViewTypeName;
  Label: string;
  ComponentName: string;
  CompanionComponentName?: string;
  Category: 'Structured' | 'Analytics' | 'Scheduling' | 'Spatial & Semantic' | 'Relationships';
  Summary: string;
  HighlightBadge?: string;
  KeyCapability: string;
}

export const SHOWCASE_MODALITIES: readonly ShowcaseModalityDescriptor[] = [
  {
    Name: 'Grid',
    Label: 'Grid',
    ComponentName: 'DataGrid',
    Category: 'Structured',
    Summary: 'Virtual-friendly table with master-detail row expansion, sorting, pinning, inline editing, and totals footer.',
    HighlightBadge: 'Master-Detail Slot',
    KeyCapability: 'Expand any row to inspect nested fields & JSON without AG Grid Enterprise.',
  },
  {
    Name: 'Cards',
    Label: 'Cards',
    ComponentName: 'CardGallery',
    Category: 'Structured',
    Summary: 'Responsive magazine, masonry, and compact record galleries driven by semantic role mapping.',
    KeyCapability: 'Switch layouts and cover/title/metric/badge fields live.',
  },
  {
    Name: 'Kanban',
    Label: 'Kanban',
    ComponentName: 'KanbanBoard',
    Category: 'Structured',
    Summary: 'Stage columns with horizontal swimlanes, WIP limits, keyboard card moves, and summary aggregations.',
    KeyCapability: 'Full keyboard move equivalence and cancelable BeforeCardMove.',
  },
  {
    Name: 'Chart',
    Label: 'Chart',
    ComponentName: 'ChartDisplay',
    Category: 'Analytics',
    Summary: '9-variant analytical chart studio (bar, stacked, horizontal bar, line, area, pie, donut, scatter, combo).',
    KeyCapability: 'Screen-reader data table alternative and interactive series toggles.',
  },
  {
    Name: 'Pivot',
    Label: 'Pivot',
    ComponentName: 'PivotTable',
    Category: 'Analytics',
    Summary: 'Multi-level cross-tabulation with subtotals, % of Row/Col/Total, heatmap, and data-bar overlays.',
    KeyCapability: 'Collapsible row hierarchies with instant aggregation changes.',
  },
  {
    Name: 'Timeline',
    Label: 'Timeline',
    ComponentName: 'TimelineFeed',
    Category: 'Scheduling',
    Summary: 'Chronological feed grouped by day, week, month, quarter, or year with vertical/horizontal orientations.',
    KeyCapability: 'Live segment grouping and date-field remapping.',
  },
  {
    Name: 'Gantt',
    Label: 'Gantt',
    ComponentName: 'GanttChart',
    Category: 'Scheduling',
    Summary: '100% MJ-owned deterministic CPM Gantt chart with FS/SS/FF/SF links, WBS rollups, baselines, and resource load.',
    HighlightBadge: 'Pure L0/L1 · Zero dhtmlx',
    KeyCapability: 'Critical path highlighting, working calendars, and keyboard scheduling.',
  },
  {
    Name: 'Calendar',
    Label: 'Calendar',
    ComponentName: 'CalendarDisplay',
    Category: 'Scheduling',
    Summary: 'Month, week, day, and agenda calendar with multi-day span bars and keyboard rescheduling.',
    KeyCapability: 'Instant mode switching with mini-month navigation.',
  },
  {
    Name: 'Map',
    Label: 'Map',
    ComponentName: 'MapDisplay',
    Category: 'Spatial & Semantic',
    Summary: 'Geospatial points, clusters, choropleth regions, and heatmap layers.',
    KeyCapability: 'Maps latitude/longitude or region fields with unmapped health indicators.',
  },
  {
    Name: 'Cluster',
    Label: 'Cluster',
    ComponentName: 'ClusterScatter',
    Category: 'Spatial & Semantic',
    Summary: 'Semantic embedding scatter with k-means/DBSCAN clustering, convex hulls, and outlier callouts.',
    KeyCapability: 'Supports 2D/3D projections and convex hull overlays.',
  },
  {
    Name: 'TagCloud',
    Label: 'Tag Cloud',
    ComponentName: 'WordCloud',
    Category: 'Spatial & Semantic',
    Summary: 'Weighted interactive keyword and tag cloud with click selection and accessible list alternative.',
    KeyCapability: 'Extracts frequencies from delimited tags or categorical fields.',
  },
  {
    Name: 'Graph',
    Label: 'Graph',
    ComponentName: 'GraphDisplay',
    Category: 'Relationships',
    Summary: 'Force, circular, hierarchical, and grid network layouts with N-hop neighborhood focus.',
    KeyCapability: 'Cancelable node/edge/layout/hop events from live edge datasets.',
  },
  {
    Name: 'Hierarchy',
    Label: 'Hierarchy',
    ComponentName: 'HierarchyTree',
    CompanionComponentName: 'TreeView',
    Category: 'Relationships',
    Summary: 'Self-referencing tree canvas (top-down, left-to-right, compact) paired with accessible TreeView outline.',
    HighlightBadge: 'HierarchyTree + TreeView',
    KeyCapability: 'Toggle between visual node canvas and WAI-ARIA TreeView outline.',
  },
];

export const SHOWCASE_MODALITY_BY_NAME: Readonly<Record<BuiltInViewTypeName, ShowcaseModalityDescriptor>> =
  Object.fromEntries(
    SHOWCASE_MODALITIES.map((entry) => [entry.Name, entry]),
  ) as Record<BuiltInViewTypeName, ShowcaseModalityDescriptor>;

/** Verifies at runtime/test time that the showcase covers every built-in display-core modality. */
export function GetMissingShowcaseModalities(): BuiltInViewTypeName[] {
  const registered = new Set(SHOWCASE_MODALITIES.map((m) => m.Name));
  return BUILT_IN_VIEW_TYPE_NAMES.filter((name) => !registered.has(name));
}
