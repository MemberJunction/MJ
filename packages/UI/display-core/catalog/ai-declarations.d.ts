// Generated deterministically from @memberjunction/display-core descriptors.
// Zero timestamps. Regenerate via `pnpm run catalog:generate`.

export type MJBuiltInDisplayType = 'Calendar' | 'Cards' | 'Chart' | 'Cluster' | 'Gantt' | 'Graph' | 'Grid' | 'Hierarchy' | 'Kanban' | 'Map' | 'Pivot' | 'TagCloud' | 'Timeline';
export type MJBuiltInDisplayDriver = 'CalendarViewType' | 'CardsViewType' | 'ChartViewType' | 'ClusterViewType' | 'GanttViewType' | 'GraphViewType' | 'GridViewType' | 'HierarchyViewType' | 'KanbanViewType' | 'MapViewType' | 'PivotViewType' | 'TagCloudViewType' | 'TimelineViewType';

/** Month, Week, Day, and Agenda calendar with multi-day span bars, drag-to-reschedule, and quick-create. */
export interface MJCalendarDisplayKeys {
  'allowDragReschedule': true;
  'colorByField': true;
  'enableQuickCreate': true;
  'endFieldName': true;
  'maxEventsPerDayCell': true;
  'mode': true;
  'showMiniMonth': true;
  'startFieldName': true;
  'titleField': true;
}

/** Responsive Magazine, Masonry, or Compact card gallery with role mapping and multi-select batch bar. */
export interface MJCardsDisplayKeys {
  'badgeField': true;
  'coverField': true;
  'descriptionField': true;
  'drilldownTarget': true;
  'enableMultiSelect': true;
  'footerFields': true;
  'groupByField': true;
  'layout': true;
  'metricField': true;
  'metricFormat': true;
  'showQuickActions': true;
  'subtitleField': true;
  'titleField': true;
}

/** Interactive analytical chart studio (Bar, Stacked Bar, H-Bar, Line, Area, Donut, Pie, Combo Bar+Line, Scatter w/ trendline). */
export interface MJChartDisplayKeys {
  'activeDrilldownTabId': true;
  'categoryField': true;
  'chartType': true;
  'compactCardMode': true;
  'dateBucket': true;
  'drilldownSplitSize': true;
  'drilldownTabs': true;
  'drilldownTarget': true;
  'groupOther': true;
  'groupOverflowLabel': true;
  'hiddenSeries': true;
  'hideSummaryVisually': true;
  'legendPosition': true;
  'maxCategories': true;
  'op': true;
  'orientation': true;
  'referenceLine': true;
  'secondaryLabel': true;
  'secondaryOp': true;
  'secondarySeriesLabel': true;
  'secondaryValueField': true;
  'secondaryValueFormat': true;
  'seriesField': true;
  'showDataLabels': true;
  'showPeakCallouts': true;
  'showReferenceLine': true;
  'showTrendline': true;
  'sortBy': true;
  'stacked': true;
  'topN': true;
  'valueField': true;
  'valueFormat': true;
}

/** Semantic embedding scatter with convex hulls, outlier callouts, k-NN similarity, and cached labels. */
export interface MJClusterDisplayKeys {
  'algorithm': true;
  'cachedLabels': true;
  'colorBy': true;
  'dimensions': true;
  'drilldownTarget': true;
  'k': true;
  'maxRecords': true;
  'nameClusters': true;
  'showConvexHulls': true;
  'showOutlierCallouts': true;
  'showSemanticLabels': true;
}

/** Pure MJ-owned deterministic CPM Gantt chart with FS/SS/FF/SF links, cascade auto-scheduling, working calendars, WBS rollups, baseline variance, milestones, and resource load. */
export interface MJGanttDisplayKeys {
  'allowDragReschedule': true;
  'allowDragResize': true;
  'allowLinkEditing': true;
  'assigneeField': true;
  'autoSchedule': true;
  'baselineEndField': true;
  'baselineStartField': true;
  'collapsedTaskIds': true;
  'colorByField': true;
  'dependencyField': true;
  'effortField': true;
  'endDateField': true;
  'holidays': true;
  'leftColumns': true;
  'parentField': true;
  'progressField': true;
  'showBaselines': true;
  'showCriticalPath': true;
  'showDependencies': true;
  'showResourceLoad': true;
  'showTodayMarker': true;
  'splitPaneWidthPx': true;
  'startDateField': true;
  'statusField': true;
  'swimlaneField': true;
  'titleField': true;
  'workingDays': true;
  'zoomLevel': true;
}

/** Deterministic network graph supporting force-directed, circular, hierarchy, and grid layouts with N-hop neighborhood filtering. */
export interface MJGraphDisplayKeys {
  'activeDrilldownTabId': true;
  'directedEdges': true;
  'drilldownTabs': true;
  'drilldownTarget': true;
  'edgeLabelField': true;
  'edgeWeightField': true;
  'focusNodeId': true;
  'hiddenCategories': true;
  'layoutMode': true;
  'maxHops': true;
  'nodeCategoryField': true;
  'nodeLabelField': true;
  'nodeWeightField': true;
  'showEdgeLabels': true;
  'sourceField': true;
  'targetField': true;
}

/** Tabular grid with column pinning, inline edit, quick-add row, conditional formatting, totals footer, and master-detail row expansion. */
export interface MJGridDisplayKeys {
  'allowCellFocus': true;
  'allowMultiSelect': true;
  'columnSummaries': true;
  'conditionalFormatRules': true;
  'density': true;
  'enableInlineEdit': true;
  'enableQuickAddRow': true;
  'masterDetail': true;
  'pageSize': true;
  'pinnedLeftFields': true;
  'pinnedRightFields': true;
  'rowHeight': true;
  'selectionMode': true;
  'showBulkActionBar': true;
  'showColumnFilters': true;
  'showDensitySelector': true;
  'showPager': true;
  'showToolbar': true;
  'showTotalsFooter': true;
}

/** Deterministic tree layout supporting top-down org chart, left-to-right taxonomy, compact radial, path search, ancestor expansion, and cycle guards. */
export interface MJHierarchyDisplayKeys {
  'allowDragDropReparent': true;
  'collapsedNodeIds': true;
  'colorField': true;
  'focusRecordId': true;
  'iconField': true;
  'initialExpandDepth': true;
  'levelSpacing': true;
  'nameField': true;
  'nodeHeight': true;
  'nodeStyle': true;
  'nodeWidth': true;
  'orientation': true;
  'parentField': true;
  'showSearch': true;
  'siblingSpacing': true;
  'subtitleField': true;
}

/** Drag-and-drop stage board with horizontal swimlanes, WIP limits, column summaries, collapsible rails, and inline quick-add. */
export interface MJKanbanDisplayKeys {
  'allowCardDrag': true;
  'avatarField': true;
  'badgeField': true;
  'collapsedColumns': true;
  'collapsedSwimlanes': true;
  'columnOrder': true;
  'compactMode': true;
  'drilldownTarget': true;
  'dueDateField': true;
  'enableQuickAdd': true;
  'groupByField': true;
  'includeUnassignedColumn': true;
  'priorityField': true;
  'progressField': true;
  'sortByField': true;
  'sortDirection': true;
  'subtitleField': true;
  'summaryField': true;
  'summaryFormat': true;
  'summaryOp': true;
  'swimlaneField': true;
  'titleField': true;
  'unassignedLabel': true;
  'wipLimits': true;
}

/** Geospatial map supporting Points, Marker Clusters, Choropleth regions, Heatmap, and spatial bounds filtering. */
export interface MJMapDisplayKeys {
  'clusterEnabled': true;
  'colorByField': true;
  'displayState': true;
  'drilldownTarget': true;
  'labelField': true;
  'latitudeField': true;
  'longitudeField': true;
  'metricField': true;
  'regionField': true;
  'renderMode': true;
  'showUnmappedIndicator': true;
  'spatialBoundsFilter': true;
}

/** Multi-level cross-tabulation matrix with collapsible hierarchies, subtotals, % of Row/Col/Total, and heatmap/data bars. */
export interface MJPivotDisplayKeys {
  'activeDrilldownTabId': true;
  'blankLabel': true;
  'cellVisualization': true;
  'collapsedColumnKeys': true;
  'collapsedRowKeys': true;
  'colorByColumn': true;
  'colorScale': true;
  'columnFields': true;
  'columnRules': true;
  'compactCardMode': true;
  'dateBuckets': true;
  'drilldownSplitSize': true;
  'drilldownTabs': true;
  'drilldownTarget': true;
  'hideEmptyRows': true;
  'hideToolbarTitle': true;
  'iconPosition': true;
  'iconSet': true;
  'rowFields': true;
  'showGrandTotals': true;
  'showSubtotals': true;
  'sortDirection': true;
  'valueRanges': true;
  'values': true;
}

/** Weighted interactive tag/word cloud extracted from delimited fields or tagged-item links. */
export interface MJTagCloudDisplayKeys {
  'activeDrilldownTabId': true;
  'colorScheme': true;
  'drilldownSplitSize': true;
  'drilldownTabs': true;
  'drilldownTarget': true;
  'fieldName': true;
  'maxTags': true;
  'minFrequency': true;
  'sourceMode': true;
  'splitDelimiters': true;
  'weightField': true;
  'weightOp': true;
}

/** Chronological activity feed or legacy swimlane timeline schedule. */
export interface MJTimelineDisplayKeys {
  'allowDragReschedule': true;
  'colorByField': true;
  'dateFieldName': true;
  'endDateFieldName': true;
  'layoutMode': true;
  'orientation': true;
  'progressField': true;
  'segmentGrouping': true;
  'showTodayMarker': true;
  'sortOrder': true;
  'swimlaneField': true;
  'zoomLevel': true;
}

export const MJ_DISPLAY_TOKENS = ["--mj-display-accent","--mj-display-bg","--mj-display-bg-elevated","--mj-display-bg-subtle","--mj-display-border","--mj-display-border-strong","--mj-display-calendar-event-bg","--mj-display-cluster-hull-fill","--mj-display-gantt-bar-bg","--mj-display-gantt-bar-progress-bg","--mj-display-gantt-baseline-bg","--mj-display-gantt-critical-bg","--mj-display-gantt-critical-link","--mj-display-gantt-holiday-bg","--mj-display-gantt-milestone-bg","--mj-display-gantt-resource-over-bg","--mj-display-gantt-summary-bg","--mj-display-gantt-today-line","--mj-display-graph-edge","--mj-display-graph-edge-active","--mj-display-graph-node-bg","--mj-display-graph-node-border","--mj-display-grid-detail-bg","--mj-display-grid-footer-bg","--mj-display-grid-row-bg-hover","--mj-display-hierarchy-link","--mj-display-hierarchy-node-active","--mj-display-hierarchy-node-match","--mj-display-kanban-lane-bg","--mj-display-kanban-wip-over-bg","--mj-display-kanban-wip-over-border","--mj-display-map-pin-bg","--mj-display-pivot-heatmap-high","--mj-display-pivot-subtotal-bg","--mj-display-radius","--mj-display-tag-color-primary","--mj-display-text","--mj-display-text-muted","--mj-display-transition-ms"] as const;
