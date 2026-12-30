# Viewing Components & `ComponentSpec` API Guide

**Complete multi-layer API reference for MemberJunction's viewing stack — from L0 framework-agnostic engines (`@memberjunction/viewing-core`), through L1 presentational Angular widgets and L2 User View plugins & universal embeds, up to first-class `ComponentSpec` (TSX / JSX) authoring and AI agent tools.**

> **Platform Capability Note:** `ComponentSpec` TSX/JSX components are a **first-class, general-purpose MemberJunction platform capability** that anyone can author and ship — human developers, application teams building vertical BizApps, custom enterprise integrations, and any AI agent (with Skip being one example consumer among many). Every L0 engine, L1/L2 viewing component, and `ComponentSpec` recipe below is designed for direct developer and agent authorship.

> **Companion guides:** [`USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`](USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md) (end-to-end architecture & security), [`UI_LAYERING_GUIDE.md`](UI_LAYERING_GUIDE.md) (L0–L3 boundaries & cancelable `Before*`/`After*` events), [`HOME_APP_AND_DASHBOARDS_GUIDE.md`](HOME_APP_AND_DASHBOARDS_GUIDE.md) (dashboard parts & cross-filtering), and [`DOCS_SLIDES_SHEETS_ARCHITECTURE.md`](DOCS_SLIDES_SHEETS_ARCHITECTURE.md) (Docs, Sheets & Slides live blocks).

---

## Architecture Map (L0 → L1 → L2 → `ComponentSpec` & Agents)

```mermaid
flowchart TB
    subgraph L0["L0 · Framework-Agnostic Pure TS (@memberjunction/viewing-core)"]
        SCHEMAS["VIEW_TYPE_CONFIG_SCHEMAS · ValidateTypedViewConfig()\nAll 10 *ViewConfigSpec · EmbedContractSpec"]
        ENGINES["KanbanGroupingEngine · KanbanBoardStateMachine\nPivotAggregatorEngine · ChartSeriesEngine\nCalendarPlacement · TimelineGanttEngine\nGridConditionalFormatEngine · TagCloudAggregatorEngine\nClusterGeometryUtil · SpatialFilterUtil · CardTemplateEngine"]
        DEFAULTS["ResolveSmartViewDefaults · ViewerQueryPlanner\nFilterPillAdapter · GridEditSessionCore · WorkspaceDraftState"]
    end

    subgraph L1["L1 · Presentational Angular Widgets (Zero Core/Router)"]
        W1["@memberjunction/ng-kanban & @memberjunction/ng-gantt\n<mj-kanban-board> + <mj-gantt-chart> (shared w/ bizapps-tasks)"]
        W2["@memberjunction/ng-charts\n<mj-bar-chart> · <mj-area-chart> · <mj-donut-chart>\n<mj-combo-chart> · <mj-scatter-chart>"]
        W3["@memberjunction/ng-word-cloud · ng-timeline\nng-map-view · ng-clustering"]
    end

    subgraph L2["L2 · Data-Aware Composites & Universal Embeds"]
        EV["@memberjunction/ng-entity-viewer\nIViewRenderer · <mj-entity-viewer> · <mj-view-workspace>"]
        EMB["@memberjunction/ng-artifacts\n<mj-artifact-embed-frame> · <mj-universal-embed-picker>"]
    end

    subgraph CS["First-Class ComponentSpec (TSX / JSX) & AI Surfaces"]
        TSX["Human Developers · App Teams · Custom Integrations · Any AI Agent\nUserViewViewer · EntityDataGrid · FilterPillBar · KanbanBoard · PivotMatrix"]
        AI["CoreActions (Create/Update/List User View, Get View Type Schema)\nJust Ask (PreviewSmartFilter + ViewTypeConfigJson)"]
    end

    L0 --> L1
    L0 --> L2
    L0 --> CS
    L1 --> L2
    L2 --> EMB
```

---

## 1. L0 Framework-Agnostic Runtime (`@memberjunction/viewing-core`)

Zero Angular dependencies, `"mjUILayer": "runtime"`, `sideEffects: false`. Importable from Angular, Node/MJServer, Actions, React/TSX `ComponentSpec`s, and CLI tools.

### 1.1 Built-In ViewType Registry, Schemas & Validator

| Export | Kind | Purpose |
|---|---|---|
| `BUILT_IN_VIEW_TYPE_NAMES` | `readonly BuiltInViewTypeName[]` | Ordered list of all 10 canonical ViewTypes: `'Grid'`, `'Cards'`, `'Kanban'`, `'Chart'`, `'Pivot'`, `'Timeline'`, `'Map'`, `'Calendar'`, `'Cluster'`, `'TagCloud'`. |
| `VIEW_TYPE_DRIVER_BY_NAME` | `Record<BuiltInViewTypeName, BuiltInViewTypeDriverClass>` | Maps canonical name (`'Kanban'`) to ClassFactory `DriverClass` (`'KanbanViewType'`). |
| `VIEW_TYPE_NAME_BY_DRIVER` | `Record<BuiltInViewTypeDriverClass, BuiltInViewTypeName>` | Reverse map from `DriverClass` to canonical `BuiltInViewTypeName`. |
| `VIEW_TYPE_CONFIG_SCHEMAS` | `Record<BuiltInViewTypeName, ViewTypeConfigSchemaDescriptor>` | Machine-readable property catalog (property name, type, allowed enums, `IsEntityFieldReference`, description) for all 10 ViewTypes. |
| `TypedViewTypeConfig` | Discriminated union | `{ ViewType: 'Grid'; Config: GridViewConfigSpec } \| ... \| { ViewType: 'TagCloud'; Config: TagCloudViewConfigSpec }`. |
| `NormalizeBuiltInViewTypeName(raw)` | Function | Case-insensitive alias/driver resolver (e.g. `'gantt'` → `'Timeline'`, `'wordcloud'` → `'TagCloud'`, `'pivottable'` → `'Pivot'`, `'board'` → `'Kanban'`). |
| `ValidateTypedViewConfig(viewTypeInput, rawConfig, entityInfo?, userOrDenied?)` | Function | Validates enums, numeric bounds, entity field existence, and FLS read-denials; returns `{ Valid, ViewType, NormalizedConfig, Errors, Warnings, ReferencedFields }`. |
| `EmbedContractSpec` | Interface | Universal cross-surface embed contract (`SourceKind`, `TargetId`, `VersionId`, `DisplayMode: 'live' \| 'card' \| 'snapshot'`, `ViewTypeOverride`, `TitleOverride`, `HeightPx`, `RefreshPolicy`, `MaxDepth`). |

### 1.2 All 10 Strongly-Typed `*ViewConfigSpec` Interfaces

| Interface | ViewType | Key Persisted Properties |
|---|---|---|
| `GridViewConfigSpec` | `Grid` | `density` (`'compact'\|'comfortable'\|'spacious'`), `showToolbar`, `showPager`, `pageSize`, `rowHeight`, `enableInlineEdit`, `enableQuickAddRow`, `showBulkActionBar`, `showTotalsFooter`, `columnSummaries` (`Record<string, GridColumnSummaryOp>`), `conditionalFormatRules` (`GridConditionalFormatRule[]`), `pinnedLeftFields`, `pinnedRightFields` |
| `CardsViewConfigSpec` | `Cards` | `layout` (`'magazine'\|'masonry'\|'compact'`), `coverField`, `titleField`, `subtitleField`, `descriptionField`, `metricField`, `metricFormat`, `badgeField`, `footerFields`, `groupByField`, `showQuickActions`, `enableMultiSelect` |
| `KanbanViewConfigSpec` | `Kanban` | `groupByField`, `swimlaneField`, `summaryField`, `summaryOp` (`'sum'\|'avg'\|'min'\|'max'\|'count'`), `summaryFormat`, `titleField`, `subtitleField`, `badgeField`, `avatarField`, `dueDateField`, `priorityField`, `progressField`, `sortByField`, `sortDirection`, `includeUnassignedColumn`, `unassignedLabel`, `wipLimits` (`Record<string, number>`), `columnOrder`, `collapsedColumns`, `collapsedSwimlanes`, `enableQuickAdd`, `allowCardDrag`, `compactMode` |
| `ChartViewConfigSpec` | `Chart` | `chartType` (`'bar'\|'line'\|'area'\|'pie'\|'donut'\|'scatter'\|'combo'`), `categoryField`, `valueField`, `op`, `secondaryValueField`, `secondaryOp`, `secondaryLabel`, `seriesField`, `dateBucket` (`'day'\|'week'\|'month'\|'quarter'\|'year'`), `sortBy` (`'category'\|'value_desc'\|'value_asc'`), `maxCategories`, `topN`, `groupOther`, `groupOverflowLabel`, `legendPosition` (`'right'\|'bottom'\|'hidden'`), `stacked`, `orientation` (`'vertical'\|'horizontal'`), `showDataLabels`, `showTrendline`, `hiddenSeries`, `valueFormat`, `drilldownTabs`, `activeDrilldownTabId`, `drilldownSplitSize`, `compactCardMode` |
| `PivotViewConfigSpec` | `Pivot` | `rowFields`, `columnFields`, `values` (`PivotViewValueConfigSpec[]` with `field`, `op`, `label`, `showAs`, `format`, `currencyCode`, `decimals`), `blankLabel`, `showGrandTotals`, `showSubtotals`, `cellVisualization` (`'none'\|'heatmap'\|'databars'`), `collapsedRowKeys`, `collapsedColumnKeys`, `dateBuckets`, `sortDirection`, `drilldownTabs`, `activeDrilldownTabId`, `drilldownSplitSize`, `compactCardMode` |
| `TimelineViewConfigSpec` | `Timeline` | `layoutMode` (`'feed'\|'gantt'`), `dateFieldName`, `endDateFieldName`, `swimlaneField`, `colorByField`, `progressField`, `orientation` (`'vertical'\|'horizontal'`), `sortOrder` (`'asc'\|'desc'`), `segmentGrouping`, `zoomLevel` (`'day'\|'week'\|'month'\|'quarter'\|'year'`), `allowDragReschedule`, `showTodayMarker` |
| `MapViewConfigSpec` | `Map` | `renderMode` (`'point'\|'cluster'\|'choropleth'\|'heatmap'`), `colorByField`, `labelField`, `metricField`, `latitudeField`, `longitudeField`, `regionField`, `clusterEnabled`, `showUnmappedIndicator`, `spatialBoundsFilter` (`MapBoundingBoxFilter`), `displayState` |
| `CalendarViewConfigSpec` | `Calendar` | `startFieldName`, `endFieldName`, `mode` (`'month'\|'week'\|'day'\|'agenda'`), `colorByField`, `titleField`, `showMiniMonth`, `allowDragReschedule`, `enableQuickCreate`, `maxEventsPerDayCell` |
| `ClusterViewConfigSpec` | `Cluster` | `algorithm` (`'kmeans'\|'dbscan'`), `k`, `dimensions` (`2\|3`), `colorBy` (`'cluster'\|'entity'`), `maxRecords`, `nameClusters`, `showConvexHulls`, `showOutlierCallouts`, `showSemanticLabels`, `cachedLabels` (`ClusterLabelCache`: `fingerprint`, `updatedAt`, `labels[]`) |
| `TagCloudViewConfigSpec` | `TagCloud` | `sourceMode` (`'field'\|'tagged_items'`), `fieldName`, `weightField`, `weightOp` (`'count'\|'sum'\|'avg'`), `maxTags`, `minFrequency`, `colorScheme` (`'brand'\|'categorical'\|'sequential'`), `splitDelimiters`, `drilldownTabs`, `activeDrilldownTabId`, `drilldownSplitSize` |

### 1.3 L0 Projection Engines & Utilities Reference

| Engine / Function | Static Methods / Functions | Responsibilities |
|---|---|---|
| **`KanbanGroupingEngine`** | `ResolveGroupableFields(entity, user?)`<br>`Group(records, entity, config, user?)`<br>`ResolveTargetValueForColumn(targetColumnKey)`<br>`ComputeSummary(records, field, op)` | 2D column + horizontal swimlane bucketing, `EntityFieldValues` sequence ordering, WIP limit flags (`IsOverWipLimit`), column/lane numeric KPI summaries, FLS read-denial protection (`RestrictedByFls`). |
| **`KanbanBoardStateMachine`** | `ApplyOptimisticMove(records, move)`<br>`RevertOptimisticMove(snapshot)`<br>`ComputeSelection(currentIds, orderedIds, clickedId, shiftKey, multiToggle)`<br>`ToggleCollapsedKey(collapsedKeys, key)`<br>`ReorderColumns(columnKeys, fromKey, toKey)`<br>`BuildQuickAddPayload({ title, titleField, columnKey, groupByField, swimlaneKey?, swimlaneField? })` | Pure immutable optimistic drag-drop moves + rollback snapshots, Shift+click range selection, column/swimlane collapse & reorder state, and quick-add record payload synthesis. |
| **`PivotAggregatorEngine`** | `Build(records, entity, config, user?)`<br>`FormatValue(value, spec)`<br>`FlattenToExportMatrix(projection)` | Multi-level collapsible row/column hierarchies (`PivotHierarchyNode`), parent subtotals, `% of Row / % of Column / % of Grand Total` (`showAs`), date bucketing, heatmap min/max bounds, currency/percent/compact formatting, and flat `.xlsx`/`.csv` export matrix generation. |
| **`ChartSeriesEngine`** | `Build(records, entity, config, user?)`<br>`FormatDateBucket(raw, bucket, dateOnly?)`<br>`BuildDateBucketRange(label, bucket)`<br>`BuildDateBucketSqlPredicate(field, label, bucket)` | Aggregates records into bar, stacked bar, horizontal bar, line, area, pie, donut, scatter (with OLS trendline), and dual-axis `combo` (bar + line) datasets; distinguishes real `"Other"` from synthetic overflow (`CategoryIsOverflow`, `OverflowCategoryIndex`); provides single-source-of-truth date-bucket matching and SQL range predicates for Chart & Pivot drill-downs. |
| **`CalendarPlacement`** | `StartOfDay`, `AddDays`, `StartOfWeek`, `DayKey`, `ToCalendarDate`, `IsCalendarDateField`, `GetCalendarDateFields`, `ResolveCalendarFields`, `BuildCalendarItem`, `BuildCalendarItems`, `GetMonthWeeks`, `GetVisibleDays`, `GroupItemsByDay`, `PackWeekSpanLanes`, `GroupItemsForAgenda`, `ShiftDatePreservingTime`, `ComputeRescheduledDatePatch`, `ShiftAnchor` | SQL date-only safe & DST-safe wall-clock calendar projection, continuous multi-day spanning bar lane packing, Agenda chronological grouping, and timestamp-preserving drag-to-reschedule date patching. |
| **`TimelineGanttEngine`** | `Build(records, entity, config, user?)`<br>`ProjectToChartItems(projection, options?)`<br>`ComputeShiftedDates(...)` · `ComputeResizedDates(...)`<br>`ComputeDragDatePatch(...)` | Zoomable time-axis ticks (`day`/`week`/`month`/`quarter`/`year`), swimlane grouping, DST-safe drag-move / edge-resize date computation (preserving `null` milestone ends), and pure L0 `GanttChartItemProjection[]` adapter feeding `<mj-gantt-chart>`, `bizapps-tasks`, and `ComponentSpec` TSX/JSX consumers. |
| **`ViewTypePreviewMotif`** | `ParseViewTypeConfiguration(raw)`<br>`SanitizePreviewSvg(svg)`<br>`ResolveViewTypePreviewMotif(name, displayName, vtConfig, savedConfig)` | Parses `MJ: View Types.Configuration` (`ViewTypeConfiguration`), evaluates metadata-driven `PreviewMotifs` subtype rules (`Chart · Combo`, `Timeline · Gantt`, `Map · Cluster`, `Pivot · Heatmap`), and sanitizes schematic SVGs via a strict geometric tag/attribute allowlist (zero XSS). |
| **`RecordKeyHelpers`** | `NormalizeViewingRecordKey(key)`<br>`AreViewingRecordKeysEqual(a, b)`<br>`SaveInlineRecordPatch(...)` | Lowercases only RFC-4122 UUID segments while preserving case-sensitive non-UUID PKs; performs preflight FLS + atomic multi-field `BaseEntity.Save()` with upfront missing-PK rejection and safe error catching. |
| **`GridConditionalFormatEngine`** | `ComputeFieldBounds(records, rules)`<br>`EvaluateCell(record, fieldName, rules, bounds)`<br>`ComputeFooterSummaries(records, summaries)`<br>`FormatRangeAsTsv(records, fields)` | Declarative conditional cell formatting (`badge`, `heatmap`, `progress_bar`, `sparkline`, `text_color`), sticky column-totals footer aggregation, and multi-cell clipboard TSV formatting. |
| **`TagCloudAggregatorEngine`** | `Build(records, entity, config, user?)`<br>`BuildFromTaggedItems(links, records, config)` | Tokenizes delimited text/enum fields or `MJ: Tagged Items` links weighted by `count`/`sum`/`avg`, applies `minFrequency` & `maxTags`, and preserves FLS read checks. |
| **`ClusterGeometryUtil`** | `ComputeConvexHull2D(points)`<br>`ComputeClusterHulls(points)`<br>`FindNearestNeighbors(target, points, k)` | Andrew's monotone chain 2D convex hulls, centroids, cluster area bounds, and k-NN nearest-neighbor ranking for semantic cluster overlays. |
| **`SpatialFilterUtil`** | `PointInBoundingBox(point, bounds)`<br>`PointInPolygon(point, polygon)`<br>`ComputeSpatialHealth(records, latField, lngField)` | Bounding-box and ray-casting polygon/lasso containment filtering plus geocoded vs. unmapped record coverage statistics. |
| **`CardTemplateEngine`** | `GenerateTemplate(entity)`<br>`GetInitials(title)`<br>`ComputeRecordColor(pkString)`<br>`GetCombinedTitle(record, template)`<br>`ApplyRoleConfig(entity, config)`<br>`GroupCardsByField(records, field)`<br>`GetCardFieldType(field)` | Metadata-driven default card templates, explicit `CardsViewConfigSpec` field-role mapping, section grouping, and deterministic initials/accent calculation. |
| **`ResolveSmartViewDefaults`** | `ResolveSmartViewDefaults(entity, user?)` | Reads optional `EntityInfo.Configuration.viewing` hints or ranks FLS-readable categorical/measure fields for Chart, Pivot, Kanban, and Just Ask starter suggestions. |

---

## 2. L1 Presentational Angular Widgets

Every L1 widget is entity-agnostic, imports zero `@angular/router` or Explorer services, styles exclusively with `--mj-*` design tokens, and emits cancelable `Before*` / `After*` event pairs.

### 2.1 `@memberjunction/ng-kanban` — `<mj-kanban-board>`

Powers both `KanbanViewRendererComponent` (User Views) and vertical BizApps such as `bizapps-tasks` (`TaskKanbanComponent`) via `ng-template` slots.

**`@Input()` Properties:**

| Input | Type | Default | Description |
|---|---|---|---|
| `Columns` | `KanbanColumnDef[]` | `[]` | Ordered column definitions (key, label, dot color, optional `WipLimit`, optional summary display). |
| `Cards` | `KanbanCardData<T>[]` | `[]` | Strongly typed cards (`T = Record<string, unknown>`) carrying column/swimlane keys and payload `Data: T`. |
| `Swimlanes` | `KanbanSwimlaneDefinition[]` | `[]` | Optional horizontal swimlane definitions for 2D matrix boards. |
| `ReadOnly` | `boolean` | `false` | Disables drag-and-drop and quick-add affordances. |
| `EnableSelection` | `boolean` | `false` | Shows hover-reveal checkboxes and supports Shift+click range selection. |
| `SelectedIDs` | `string[]` | `[]` | Controlled list of selected card IDs. |
| `CollapsedColumns` | `string[]` | `[]` | Column keys collapsed into compact 44px vertical rails. |
| `CollapsedSwimlanes` | `string[]` | `[]` | Swimlane keys currently collapsed. |
| `EnableColumnCollapse` | `boolean` | `true` | Shows column rail collapse toggles. |
| `EnableQuickAdd` | `boolean` | `false` | Shows inline `+ Add card` control at column footers. |
| `QuickAddPlaceholder` / `QuickAddButtonLabel` | `string` | `'Enter title...'` / `'Add card'` | Inline quick-add copy. |
| `EmptyColumnText` / `EmptyColumnReadOnlyText` | `string` | `'Drop here'` / `'No items'` | Empty dropzone copy. |
| `CardTemplateInput`, `CardBadgesTemplateInput`, `ColumnHeaderTemplateInput`, `ColumnFooterTemplateInput`, `EmptyColumnTemplateInput` | `TemplateRef<...> \| null` | `null` | Programmatic `TemplateRef` overrides (alternative to projected `#template` slots). |

**`ng-template` Slots (`@ContentChild`):**
- `#cardTemplate` (`KanbanCardTemplateContext<T>`) — full custom card body (used by `bizapps-tasks` for task priority pills, assignee avatars, overdue badges, and AI indicators).
- `#cardBadges` / `#cardBadgesTemplate` (`KanbanCardBadgesTemplateContext<T>`) — inject custom chips into the default card layout without replacing the whole card.
- `#columnHeaderTemplate` (`KanbanColumnHeaderTemplateContext<T>`) — custom column header (e.g., WIP pill + `$` pipeline total).
- `#columnFooterTemplate` (`KanbanColumnFooterTemplateContext<T>`) — custom column footer.
- `#emptyColumnTemplate` (`KanbanEmptyColumnTemplateContext`) — custom empty dropzone.

**`@Output()` Events & Key Public Methods:**
- **Cancelable pairs**: `BeforeCardMove` (`Cancel = true` vetoes drop & suppresses `AfterCardMove`) / `AfterCardMove` / `CardMoved`; `BeforeQuickAdd` / `AfterQuickAdd` / `QuickAdd`.
- **Interaction & state**: `CardClicked`, `CardDoubleClicked`, `SelectionChange`, `SelectedIDsChange`, `CollapsedColumnsChange`, `ColumnCollapseToggle`, `CollapsedSwimlanesChange`, `SwimlaneCollapseToggle`.
- **Public methods**: `GetColumnCards(columnKey)`, `GetSwimlaneCards(swimlaneKey)`, `GetCellCards(columnKey, swimlaneKey?)`, `IsColumnOverWip(col, count)`, `IsColumnAtWip(col, count)`, `ToggleColumnCollapsed(columnKey)`, `ToggleSwimlaneCollapsed(swimlaneKey)`, `OpenQuickAdd(columnKey, swimlaneKey?)`, `SubmitQuickAdd(columnKey, swimlaneKey?)`, `CancelQuickAdd()`.

### 2.2 `@memberjunction/ng-charts`

All chart components extend `BaseChartComponent`, sharing these common `@Input()`s / `@Output()`s:
- **Shared `@Input()`s**: `Height` (`number | 'fill'`), `AspectRatio`, `ValueFormatter` (`ChartValueFormatter`), `AriaLabel`, `ShowLegend` (`true`), `ShowTooltip` (`true`), `InteractiveLegend` (`false`), `EmptyMessage` (`'No data'`), `ShowDataLabels` (`boolean`), `HiddenSeries` (`ReadonlyArray<string>`).
- **Shared `@Output()`**: `SeriesToggle` (`EventEmitter<ChartSeriesToggleEvent>`).

| Selector | Component-Specific `@Input()`s | Component-Specific `@Output()`s |
|---|---|---|
| `<mj-bar-chart>` | `Categories`, `Series`, `Orientation` (`'vertical'\|'horizontal'`), `Stacked`, `ShowGridlines` | `SegmentClick` (`ChartPointEvent`) |
| `<mj-area-chart>` | `Categories`, `Series`, `StackMode` (`'none'\|'stacked'\|'percent'`), `Curve` (`'smooth'\|'linear'`), `FillOpacity`, `ShowGridlines` | `PointClick` (`ChartPointEvent`) |
| `<mj-donut-chart>` | `Slices` (`DonutSlice[]`), `InnerRadiusRatio` (`0` = pie, `0.62` = donut), `ShowPercentLabels`, `CenterLabel`, `CenterTitle`, `CenterValue` | `SliceClick` (`ChartSliceEvent`) |
| `<mj-combo-chart>` | `Categories`, `BarSeries`, `LineSeries`, `Stacked`, `ShowGridlines`, `SecondaryValueFormatter` | `SegmentClick` (`ComboChartPointEvent`) |
| `<mj-scatter-chart>` | `Points` (`ScatterChartPoint[]`), `Trendline` (`ScatterChartTrendline`), `ShowTrendline`, `ShowGridlines`, `XAxisLabel`, `YAxisLabel`, `XValueFormatter`, `YValueFormatter` | `PointClick`, `PointDoubleClick` (`ScatterChartPointEvent`) |

### 2.3 `@memberjunction/ng-word-cloud` — `<mj-word-cloud>`

- **`@Input()`s**: `Items` (`WordCloudItem[]`), `MinFontSize` (`12`), `MaxFontSize` (`48`), `Layout` (`'spiral' | 'rectangular'`), `ColorMode` (`'brand' | 'categorical' | 'weight-gradient'`), `Interactive` (`true`), `MaxItems` (`100`), `Animate` (`true`).
- **`@Output()`s**: `ItemClick`, `ItemHover`, `ItemLeave` (`WordCloudItemEvent`).

### 2.4 `@memberjunction/ng-timeline` — `<mj-timeline>`

- **`@Input()`s**: `groups` / `events` / `config` (orientation, sort order, segment grouping, collapsible segments, virtual scrolling, keyboard navigation, `selectedEventId`).
- **Cancelable `@Output()` pairs**: `BeforeEventClick`/`AfterEventClick`, `BeforeEventExpand`/`AfterEventExpand`, `BeforeEventCollapse`/`AfterEventCollapse`, `BeforeEventHover`/`AfterEventHover`, `BeforeActionClick`/`AfterActionClick`, `BeforeSegmentExpand`/`AfterSegmentExpand`, `BeforeLoad`/`AfterLoad`.

### 2.4b `@memberjunction/ng-gantt` — `<mj-gantt-chart>`

Shared across BOTH `TimelineViewRendererComponent` (User Views Gantt mode) and vertical BizApps such as `bizapps-tasks` (`TaskGanttComponent`), backed by L0 `TimelineGanttEngine.ProjectToChartItems(...)`:

- **`@Input()`s**: `Items` (`GanttItemData[]`, supporting `ID`, `Name`, `StartDate`, `EndDate`, `Duration`, `Progress`, `ParentID`, `Open`, `Type?: 'task' | 'project' | 'milestone'`, `Color?: string`, `ReadOnly?: boolean`, `Data`), `Links` (`GanttLinkData[]`), `Height`, `ReadOnly` (reactive), `ShowProgress`, `Columns` (`GanttColumnDef[]`), `EnableZoom`, `ShowZoomControls`, `ZoomLevel` (`'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year'`), `EnableGridScroll`, `EnableGridResize`, `EnableColumnResize`, `EnableTooltips`, `GridWidth`, `ColumnWidths`.
- **`@Output()`s**: `ItemClicked` (`GanttItemClickedEvent`), `ItemDoubleClicked`, `ItemChanged` (`GanttItemChangedEvent`), cancelable `BeforeZoomChange` / `AfterZoomChange`, `BeforeGridResize` / `AfterGridResize`, `BeforeColumnResize` / `AfterColumnResize`.
- **Token & Ergonomics**: 100% `--mj-*` themed via `gantt-theme.css` with `cursor: pointer` on interactive bars/rows and `cursor: ew-resize` on resize edges.

### 2.5 `@memberjunction/ng-map-view` — `<mj-map-view>`

- **`@Input()`s**: `Entity` (`EntityInfo`), `Records`, `LatitudeField` (`'__mj_Latitude'`), `LongitudeField` (`'__mj_Longitude'`), `RenderMode` (`'point' | 'cluster' | 'choropleth' | 'heatmap'`), `BoundaryField` (`'BoundaryGeoJSON'`), `DisplayState`, `TotalRecordCount`.
- **`@Output()`s**: `MarkerClick` (`MapMarkerClickEvent`), `RegionClick` (`MapRegionClickEvent`), `DisplayStateChange` (`MapDisplayState`), `RenderModeChange` (`MapRenderMode`).

### 2.6 `@memberjunction/ng-clustering` — `<mj-cluster-scatter>` & `<mj-cluster-config-panel>`

- **`<mj-cluster-scatter>` `@Input()`s**: `Points`, `Clusters`, `ColorBy` (`'cluster' | 'entity'`), `IsLoading`, `DotRadius` (`5`), `DotOpacity` (`0.75`), `HighlightRadius` (`8`), `ShowLegend`, `ShowTooltip`, `TooltipFields`, `FieldPriority`, `FieldDisplayNames`, `EntityName`, `ColorPalette`, `EnableZoom`, `EnablePan`, `AnimateTransitions`, `SelectedPointIds`, `MinZoom` (`0.5`), `MaxZoom` (`10`).
- **`<mj-cluster-scatter>` `@Output()`s**: Cancelable `BeforePointClick`, `BeforePointHover`, `BeforeZoom`; informational `PointClicked`, `OpenRecordRequested`, `PointHovered`, `AfterClusteringComplete`, `ClusterSelected`, `SelectionChanged`, `ViewportChanged`, `LabelEdited`.
- **`<mj-cluster-config-panel>` `@Output()`s**: Cancelable `BeforeRunClustering`, `BeforeSave`; informational `ConfigChanged`, `AlgorithmChanged`, `DimensionsChanged`.

---

## 3. L2 User View Plugins, Workspace & Universal Embeds

### 3.1 `IViewRenderer<TConfig>` Contract (`@memberjunction/ng-entity-viewer`)

Every built-in and custom ViewType renderer implements `IViewRenderer<TConfig>`:
- **Host-bound inputs**: `entity`, `records`, `selectedRecordId`, `filterText`, `config: TConfig`, `provider`, `totalRecordCount`, `page`, `pageSize`, `isLoading`, `SavedViewID`.
- **Host-subscribed outputs**: `recordSelected`, `recordOpened`, `openRelatedRecordRequested`, `createRecordRequested`, `configChanged`, `dataRequest` (`ViewDataRequest`), `configureRequested`, `drilldownToGridRequested` (`ViewDrilldownFilterRequest`).
- **Optional query narrowing**: `GetRequiredFields?(entity: EntityInfo, config: TConfig): string[] | null` lets `ViewerQueryPlanner` shrink wire `Fields` payloads automatically.

### 3.2 `<mj-entity-viewer>` (`@memberjunction/ng-entity-viewer`)

- **Key `@Input()`s**: `Entity`, `ViewEntity`, `Provider`, `ExtraFilter`, `AlternateBaseView`, `FilterText`, `GridState`, `ViewTypeID`, `ViewTypeConfigs`, `AutoSaveView`, `ShowRecycleBin`, `CompactEmbedMode` (hides Explorer chrome when embedded inside Docs, Slides, Sheets, or Dashboard cards).
- **Key `@Output()`s**: `RecordSelected`, `RecordOpened`, `DataLoaded`, `FilterTextChange`, `FilteredCountChanged`, `OpenRelatedRecordRequested`, `DrilldownToGridRequested`, `CreateRecordRequested`, `ConfigureRequested`, `BeforeViewTypeChange` / `AfterViewTypeChange`, `ActiveViewTypeResolved`, `BeforeViewTypeConfigChange` / `AfterViewTypeConfigChange`.
- **Public methods**: `LoadData()`, `Refresh()`, `RefreshInPlace()`, `GoToPageNumber(n)`, `NextPage()`, `PreviousPage()`, `SetServerPageSize(size)`, `ApplySort(field, dir)`, `SelectRecord(record)`, `ExportRecords(format)`, `GetExportColumns()`, `SelectViewTypeById(id)`, `SelectViewTypeByName(name, configPatch?, options?)`, `GetActiveViewTypeConfigs()`, `SaveDefaultViewTypeSettings()`, `RevertViewTypeConfigs()`, `ResetActiveDrilldownTabs()`.

### 3.3 `<mj-view-workspace>` (`@memberjunction/ng-entity-viewer`)

Full Data Explorer / `UserViewResource` shell combining `<mj-view-selector>`, `<mj-ai-filter-bar>` ("Just Ask"), `<mj-filter-pill-bar>`, `<mj-entity-viewer>`, `<mj-view-config-panel>`, and the Form-Section Record Inspector Drawer (`BaseRecordDrawerDriver`).
- **Cancelable `@Output()` pairs**: `BeforeViewSave` / `AfterViewSave`, `BeforeViewDelete` / `AfterViewDelete`.
- **Navigation & state `@Output()`s**: `OpenRecordRequested`, `OpenViewInTabRequested`, `CreateNewRecordRequested`, `OpenRelatedRecordRequested`, `RecordSelected`, `ViewSelected`, `SelectedViewChange`, `AlternateBaseViewChange`, `FilterTextChanged`, `DataLoaded`, `FilteredCountChanged`, `DetailPanelOpenChange`, `DensityChange`, `FavoriteViewToggled`, `SaveAsListRequested`, `OpenForeignKeyRecordRequested`, `NavigateToRelatedRequested`.

### 3.3b Metadata-Driven `<mj-view-config-panel>` & `MJ: View Types.Configuration`

`<mj-view-config-panel>` reads `MJViewTypeEntity.ConfigurationObject` (`ViewTypeConfiguration`) to support three extensibility modes without editing Data Explorer or View Studio source:

1. **Unified Metadata-Driven Tabs (`PropertySheetMode: 'unified'`, default)**: Renders only the tabs declared in `PropSheetTabs` in exact order (`'view-type'`, `'type-settings'`, `'columns'`, `'filters'`, `'sorting'`, `'aggregates'`, `'sharing'`, `'properties'`), activates `DefaultPropSheetTab` on open, labels `'type-settings'` with `TypeSettingsTabLabel`/`TypeSettingsTabIcon`, switches ViewTypes non-destructively, and enforces `VisibleColumns.length > 0` only when `RequiresVisibleColumns === true`.
2. **Per-Tab Pluggable `DriverClass` Components**: Any `ViewConfigCustomTabDefinition` object (`{ Key, Label, Icon?, DriverClass }`) inside `PropSheetTabs` resolves `DriverClass` via `MJGlobal.Instance.ClassFactory` (extending `BaseViewConfigTabPlugin<TConfig>`) and mounts dynamically inside that tab pane.
3. **Full Custom Takeover (`PropertySheetMode: 'custom'`)**: Mounts the ViewType's `PropertySheetDriverClass` (extending `BaseViewCustomPropSheet<TConfig>` with `SaveRequested` / `CloseRequested`) directly across the entire studio body.

### 3.4 `<mj-artifact-embed-frame>` & Universal Embeds (`@memberjunction/ng-artifacts`)

Shared live/pinned/frozen embed frame mounted across **MJ Docs**, **MJ Sheets**, and **MJ Slides** via `EmbedContractSpec` (`@memberjunction/viewing-core`).

**`<mj-artifact-embed-frame>` `@Input()`s:**
- `Spec: EmbedContractSpec | null` — target kind (`'user_view' | 'saved_query' | 'artifact' | 'component_spec' | 'entity_records'`), `TargetId`, `VersionId`, `DisplayMode` (`'live' | 'card' | 'snapshot'`), `ViewTypeOverride`, `HeightPx`, `MaxDepth` (default `3`).
- `EntityName`, `ViewEntity`, `ExtraFilter`, `ArtifactVersion`, `ArtifactTypeName`, `DriverClass`, `QueryParameters`.
- `FrozenSnapshot: FrozenBlockSnapshot | null` & `SnapshotVerified: boolean | null` — renders HMAC-verified frozen snapshots (including frozen `ViewTypeID` + `DisplayState` config so frozen Chart/Pivot/Kanban views retain full visual fidelity).
- `PresentationMode: boolean` — automatically locks live embeds to verified Frozen Snapshots during Slides presentation mode.
- `Editable`, `ShowHeader`, `Compact`, `AncestorArtifactIDs: ReadonlySet<string> | null` (cycle-guard blocking recursive embeds at depth `<= 3`).

**`<mj-artifact-embed-frame>` `@Output()`s:**
- `RefreshRequested`, `DisplayModeChanged` (`EmbedDisplayMode`), `ViewTypeOverrideChanged` (`BuiltInViewTypeName | null`), `OpenInTabRequested` (`EmbedOpenInTabEvent`), `RemoveRequested`, `FreezeRequested`, `OpenEntityRecord`, `NavigationRequested`, `ContentCommitted`.

**`<mj-universal-embed-picker>` (`@memberjunction/ng-artifacts`)** — Searchable catalog modal triggered by Docs `/embed`, Sheets `+ Embed`, and Slides `+ Embed`:
- **`@Input()`s**: `Title` (`'Embed Live View or Artifact'`), `Visible` (`boolean`), `AllowedTabs` (`ReadonlyArray<UniversalEmbedPickerTab> | null`), `InitialTab` (`UniversalEmbedPickerTab`, default `'user_views'`), `ExcludeArtifactIDs` (`ReadonlySet<string> | null` — prevents circular self-embedding), `CatalogItems` (`UniversalEmbedCatalogItem[] | null` — optional host-supplied catalog).
- **`@Output()`s**: `EmbedSelected` (`EventEmitter<UniversalEmbedSelectionEvent>` carrying the ready-to-embed `EmbedContractSpec` with `DisplayMode` and optional `ViewTypeOverride`), `Cancelled` (`EventEmitter<void>`).
- **Public methods**: `GetTabCount(tab)`, `SelectTab(tab)`, `SelectViewTypeFilter(filter)`, `SelectItem(item)`, `SelectDisplayMode(mode)`, `OnConfirm()`, `OnCancel()`.

---

## 4. Authoring First-Class `ComponentSpec` (TSX / JSX) Components

MemberJunction's `ComponentSpec` runtime (`@memberjunction/interactive-component-types`, `@memberjunction/react-runtime`, `@memberjunction/ng-react`) is a **general-purpose platform capability** for authoring dynamic, sandboxed, FLS-enforced TSX/JSX UI components and pure-TS utilities (`language: 'tsx'` or `'ts'`).

Who authors `ComponentSpec`s:
- **Human developers & product teams** shipping dynamic dashboards, domain-specific visualizations, or white-label customer views without Angular rebuilds.
- **Custom integrations & Open Apps** packaging reusable interactive panels in `metadata/components/`.
- **Any AI agent** (such as Skip, domain copilots, or custom studio agents) synthesizing interactive views over governed MJ data.

### 4.1 Host-Injected Viewing Displays (`props.displays`) & Shipped Generic Grid

Viewing modalities are injected directly by the host via `props.displays` (backed by `@memberjunction/display-react` / `@memberjunction/display-core` / `@memberjunction/viewing-core`), so `ComponentSpec` authors use them without declaring `Generic/Viewing` registry dependencies. `EntityDataGrid` remains a pure-JS registry generic (`metadata/components/code/generic/entity-data-grid.js`) for backwards compatibility with MJ 6.2 hosts.

| Surface / Component | Source | Key Props | Key Events / Callbacks |
|---|---|---|---|
| **`displays.UserViewViewer`** | `props.displays` (host-injected) | `ViewID`, `ViewName`, `EntityName`, `ExtraFilter`, `Utilities`, `Callbacks` | `OnRowClick`, `OnViewChanged`, `OnViewModeChanged` |
| **`displays.QueryViewer`** | `props.displays` (host-injected) | `QueryID`, `QueryName`, `CategoryPath`, `Parameters`, `Utilities`, `Callbacks` | `OnRowClick`, `OnDataLoaded` |
| **`displays.DataViewer`** | `props.displays` (host-injected) | `Data`, `ViewType`, `Config`, `Utilities`, `Callbacks` | `OnRowClick`, `OnViewTypeChange` |
| **`displays.DataGrid`** | `props.displays` (host-injected) | `Data`, `Columns`, `Config` | `OnRowClick`, `OnSortChange`, `OnSelectionChange` |
| **`displays.CardGallery`** | `props.displays` (host-injected) | `Data`, `Config` (`titleField`, `subtitleField`, `badgeField`, `metricField`) | `OnCardClick` |
| **`displays.KanbanBoard`** | `props.displays` (host-injected) | `Data`, `Config` (`groupByField`, `titleField`, `wipLimits`, `sortByField`) | `OnCardClick` |
| **`displays.PivotTable`** | `props.displays` (host-injected) | `Data`, `Config` (`rowFields`, `columnFields`, `values`, `showGrandTotals`) | `OnCellClick` |
| **`displays.ChartDisplay`** | `props.displays` (host-injected) | `Data`, `Config` (`chartType`, `categoryField`, `valueField`, `seriesField`) | `OnPointClick` |
| **`EntityDataGrid`** | `metadata/components/` (`js`, legacy-compatible generic) | `entityName`, `fields`, `extraFilter`, `orderBy`, `pageSize`, `selectionMode`, `exportable` | `onRowClick`, `onSelectionChanged`, `onSortChanged`, `onFilterChanged` |

### 4.2 Security Contract: `dataRequirements.views` & `utilities.views`

Every `ComponentSpec` accessing User Views declares its allowlisted entities/views in `spec.dataRequirements.views`. At runtime, `ComponentAccessPolicy` and `BridgeDataProvider` enforce **default-deny** allowlisting and **host-side FLS scrubbing** (`GetDeniedReadFields(user)`) before any metadata or row enters the React sandbox (`in-realm` or `iframe-opaque`):

```json
{
  "dataRequirements": {
    "mode": "views",
    "views": [
      { "entityName": "Deals", "allowAllViews": true },
      { "entityName": "Activities", "viewNames": ["Upcoming Follow-Ups"] }
    ],
    "entities": [
      { "name": "Deals", "displayFields": ["ID", "Name", "Stage", "Tier", "Amount", "CloseDate"] }
    ]
  }
}
```

Available runtime APIs on `props.utilities.views` and `props.callbacks`:
- `utilities.views.GetView({ viewId?, viewName?, entityName? })` — returns FLS-scrubbed view metadata (`ID`, `Name`, `EntityName`, `ViewTypeName`, `Columns`, `FilterState`, `DisplayState`).
- `utilities.views.ListViewsForEntity({ entityName, includeShared? })` — lists accessible views for an allowlisted entity.
- `utilities.views.ExecuteView({ viewId?, viewName?, entityName?, extraFilter?, maxRows? })` — executes the view server-side with caller RLS + FLS and returns `{ Success, Results, TotalRowCount }`.
- `callbacks.OpenUserView({ viewId, entityName })` — asks the Angular host (`MJReactComponent.OpenUserView`) to open the full view in Data Explorer / `UserViewResource`.
- `callbacks.OpenEntityRecord(entityName, compositeKey)` — opens the native MJ entity form.

### 4.3 Recipe 1 — Consuming L0 Viewing Engines Directly in a TSX `ComponentSpec`

Because `@memberjunction/viewing-core` is pure TypeScript, any developer or agent can pair `utilities.views.ExecuteView` with L0 engines (`KanbanGroupingEngine`, `PivotAggregatorEngine`, `ChartSeriesEngine`, `ValidateTypedViewConfig`) for deterministic math identical to Data Explorer:

```tsx
interface PipelineCommandProps {
  utilities: {
    views: {
      ExecuteView: (req: { entityName: string; viewName?: string; extraFilter?: string }) => Promise<{
        Success: boolean;
        Results: Array<Record<string, unknown>>;
      }>;
    };
  };
  callbacks: {
    OpenEntityRecord?: (entityName: string, key: { KeyValuePairs: Array<{ FieldName: string; Value: unknown }> }) => void;
    OpenUserView?: (opts: { viewId?: string; entityName: string }) => void;
  };
  styles?: Record<string, string>;
}

export function PipelineCommandPanel({ utilities, callbacks }: PipelineCommandProps) {
  const [rows, setRows] = React.useState<Array<Record<string, unknown>>>([]);
  const [selectedStage, setSelectedStage] = React.useState<string | null>(null);
  const [selectedRecordId, setSelectedRecordId] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    utilities.views
      .ExecuteView({ entityName: 'Deals', viewName: 'Active Pipeline' })
      .then((res) => {
        if (active && res.Success) setRows(res.Results);
      });
    return () => {
      active = false;
    };
  }, [utilities.views]);

  // Aggregate stage totals deterministically and drive cross-filtered detail list
  const stageTotals = React.useMemo(() => {
    const map = new Map<string, { count: number; total: number }>();
    for (const r of rows) {
      const stage = String(r['Stage'] ?? 'Unassigned');
      const cur = map.get(stage) ?? { count: 0, total: 0 };
      cur.count += 1;
      cur.total += Number(r['Amount'] ?? 0);
      map.set(stage, cur);
    }
    return Array.from(map.entries()).map(([stage, stats]) => ({ stage, ...stats }));
  }, [rows]);

  const filteredRows = React.useMemo(
    () => (selectedStage ? rows.filter((r) => String(r['Stage'] ?? 'Unassigned') === selectedStage) : rows),
    [rows, selectedStage]
  );

  return (
    <div style={{ display: 'grid', gap: '16px', color: 'var(--mj-text-primary)' }}>
      {/* Interactive Stage Summary Strip (Cross-Filter Source) */}
      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
        {stageTotals.map((s) => {
          const isSelected = selectedStage === s.stage;
          return (
            <button
              key={s.stage}
              type="button"
              onClick={() => setSelectedStage(isSelected ? null : s.stage)}
              style={{
                padding: '10px 14px',
                borderRadius: '8px',
                border: `1px solid ${isSelected ? 'var(--mj-brand-primary)' : 'var(--mj-border-default)'}`,
                background: isSelected ? 'var(--mj-surface-selected)' : 'var(--mj-bg-surface-card)',
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              <div style={{ fontSize: '12px', color: 'var(--mj-text-secondary)' }}>{s.stage}</div>
              <div style={{ fontSize: '18px', fontWeight: 600 }}>${s.total.toLocaleString()}</div>
              <div style={{ fontSize: '11px', color: 'var(--mj-text-muted)' }}>{s.count} deals</div>
            </button>
          );
        })}
      </div>

      {/* Synchronized Record List with Drill-Down to Native MJ Form */}
      <div style={{ display: 'grid', gap: '8px' }}>
        {filteredRows.map((deal) => {
          const id = String(deal['ID']);
          const active = selectedRecordId === id;
          return (
            <div
              key={id}
              onClick={() => setSelectedRecordId(id)}
              onDoubleClick={() =>
                callbacks.OpenEntityRecord?.('Deals', { KeyValuePairs: [{ FieldName: 'ID', Value: id }] })
              }
              style={{
                padding: '10px 12px',
                borderRadius: '6px',
                border: `1px solid ${active ? 'var(--mj-brand-primary)' : 'var(--mj-border-subtle)'}`,
                background: active ? 'var(--mj-surface-selected)' : 'var(--mj-bg-surface)',
                display: 'flex',
                justifyContent: 'space-between',
                cursor: 'pointer',
              }}
            >
              <span>{String(deal['Name'])}</span>
              <strong>${Number(deal['Amount'] ?? 0).toLocaleString()}</strong>
            </div>
          );
        })}
      </div>
    </div>
  );
}
```

### 4.4 Recipe 2 — Multi-View Composition & Cross-Component Wiring in TSX

Any `ComponentSpec` can render host-injected displays (`displays.UserViewViewer`, `displays.KanbanBoard`, `displays.PivotTable`, `displays.DataGrid`, etc.) directly from `props.displays` and wire synchronized cross-filtering, shared selection state, and drill-down handoff without declaring registry dependencies:

```tsx
interface ExecutiveSalesCockpitProps {
  displays: {
    KanbanBoard: React.ComponentType<Record<string, unknown>>;
    PivotTable: React.ComponentType<Record<string, unknown>>;
    UserViewViewer: React.ComponentType<Record<string, unknown>>;
  };
  utilities: {
    views: {
      ExecuteView: (req: { entityName: string; viewName?: string }) => Promise<{
        Success: boolean;
        Results: Array<Record<string, unknown>>;
      }>;
    };
  };
  callbacks: {
    OpenEntityRecord?: (entityName: string, key: { KeyValuePairs: Array<{ FieldName: string; Value: unknown }> }) => void;
    OpenUserView?: (opts: { viewId?: string; entityName: string }) => void;
  };
}

export function ExecutiveSalesCockpit({ displays, utilities, callbacks }: ExecutiveSalesCockpitProps) {
  const { KanbanBoard, PivotTable, UserViewViewer } = displays;
  const [deals, setDeals] = React.useState<Array<Record<string, unknown>>>([]);
  const [drillFilter, setDrillFilter] = React.useState<string>('');
  const [selectedDeal, setSelectedDeal] = React.useState<Record<string, unknown> | null>(null);

  React.useEffect(() => {
    utilities.views.ExecuteView({ entityName: 'Deals', viewName: 'Open Pipeline' }).then((res) => {
      if (res.Success) setDeals(res.Results);
    });
  }, [utilities.views]);

  const handlePivotCellClick = (evt: { rowKey?: string; columnKey?: string }) => {
    const clauses: string[] = [];
    if (evt.rowKey) clauses.push(`Region = '${evt.rowKey.replace(/'/g, "''")}'`);
    if (evt.columnKey) clauses.push(`Tier = '${evt.columnKey.replace(/'/g, "''")}'`);
    setDrillFilter(clauses.join(' AND '));
  };

  return (
    <div style={{ display: 'grid', gap: '20px' }}>
      {/* Top: Pivot Table cross-filters the bottom UserViewViewer */}
      <PivotTable
        Data={deals}
        Config={{
          rowFields: ['Region'],
          columnFields: ['Tier'],
          values: [{ field: 'Amount', op: 'sum', format: 'currency' }],
          showGrandTotals: true,
        }}
        OnCellClick={handlePivotCellClick}
      />

      {/* Middle: Interactive Kanban Board sharing synchronized selection */}
      <KanbanBoard
        Data={deals}
        Config={{ groupByField: 'Stage', titleField: 'Name', wipLimits: { Proposal: 5, Negotiation: 3 } }}
        OnCardClick={(evt: { record: Record<string, unknown> }) => setSelectedDeal(evt.record)}
      />

      {/* Bottom: Live UserViewViewer filtered dynamically by Pivot click */}
      <UserViewViewer
        EntityName="Deals"
        ViewName="Open Pipeline"
        ExtraFilter={drillFilter}
        Utilities={utilities}
        Callbacks={callbacks}
        OnRowClick={(evt: { record: Record<string, unknown> }) =>
          callbacks.OpenEntityRecord?.('Deals', {
            KeyValuePairs: [{ FieldName: 'ID', Value: evt.record['ID'] }],
          })
        }
      />

      {selectedDeal && (
        <div style={{ fontSize: '12px', color: 'var(--mj-text-secondary)' }}>
          Selected deal: <strong>{String(selectedDeal['Name'])}</strong>
        </div>
      )}
    </div>
  );
}
```

### 4.5 Hosting `ComponentSpec` Across MJ Surfaces

Once registered as an `MJ: Components` record (or persisted as a `Component` artifact), the same TSX/JSX `ComponentSpec` renders uniformly everywhere:
- **Home & Metadata Dashboards**: Add as a `'Component'` dashboard part (`MJ: Dashboard Parts`) with cross-filtering input/output wires (`DashboardPropertyResolver`).
- **MJ Docs, MJ Sheets & MJ Slides**: Embed live via `<mj-artifact-embed-frame>` (`SourceKind: 'component_spec'`) with cycle guards and optional version pinning.
- **Any Angular App**: Mount `<mj-react-component [ComponentSpec]="spec" [SandboxMode]="'iframe-opaque'" (OpenUserView)="onOpenView($event)">`.

---

## 5. AI Agent Actions & Just Ask (`PreviewSmartFilter`) API

### 5.1 Strongly-Typed User View CoreActions (`@memberjunction/core-actions`)

Registered in [`metadata/actions/.user-views-actions.json`](../metadata/actions/.user-views-actions.json):

| Action | Key Input Parameters | Validation & Security | Outputs |
|---|---|---|---|
| **`Create User View`** | `EntityName` / `EntityID`, `Name`, `Description`, `CategoryID`, `Columns`, `SortBy`, `FilterStateJson`, `ViewTypeName` (all 10), `ViewTypeID`, **`ViewTypeConfigJson`**, `DisplayStateJson`, `SmartFilterEnabled`, `SmartFilterPrompt`, `IsShared`, `IsDefault` | `ValidateTypedViewConfig()` against `VIEW_TYPE_CONFIG_SCHEMAS`, entity field existence, role FLS (`GetDeniedReadFields`), agent policy `deniedFieldPatterns`, `UI: Own Rows by UserID`, Owner-only `CustomWhereClause`, mandatory dry-run `RunView` (`MaxRows: 1`), read-only `DraftViewSpec` ceiling | `ViewID`, `ViewName`, `EntityName`, `ViewTypeName`, `SampleTotalRowCount`, `DeepLinkUrl`, `DirectViewUrl`, `OpenResourceCommand` (or `DraftViewSpec`) |
| **`Update User View`** | `ViewID` (required) + any subset of `Create User View` inputs | Same pipeline; partial `ViewTypeConfigJson` shallow-merges into existing `DisplayState.viewTypeConfigs` entry without clobbering sibling keys | Same outputs as `Create User View` |
| **`List User Views`** | `EntityName` / `EntityID`, `IncludeShared`, `SearchText`, `MaxRows` | Entity `CanRead`, owner/shared RLS, agent read policy, FLS column/sort/filter redaction | `Views`, `TotalCount` |
| **`Get View Type Schema`** | Optional `ViewTypeName` (1 of 10), optional `EntityName` / `EntityID` | Authenticated `ContextUser`, entity `CanRead` + FLS filtering on `RecommendedDefaults` | `ViewTypeNames`, `Schemas` (`ViewTypeConfigSchemaDescriptor[]`), `RecommendedDefaults` |

### 5.2 Just Ask (`PreviewSmartFilter`) GraphQL & Component Contract

- **GraphQL Query (`SmartFilterPreviewResolver`)**: Accepts `entityName`, `prompt`, `alternateBaseView`, `currentColumns`, `currentOrderBy`, `currentViewType`, `currentWhereClause`, `currentSmartFilterPrompt`.
- **Response (`SmartFilterPreviewResult`)**: Returns `Success`, `WhereClause`, `HasWhereClauseChange`, `SmartFilterPrompt`, `ClearFilter`, `UserExplanation`, `ErrorMessage`, `OrderBy`, `Columns`, `AddColumns`, `RemoveColumns`, `ViewTypeName` (all 10 built-in ViewTypes), `GroupByField`, and **`ViewTypeConfigJson`** (server-validated via `ValidateTypedViewConfig` against entity metadata + caller FLS before returning).
- **Client Wiring**: `GraphQLDataProvider.PreviewSmartFilter` → `<mj-ai-filter-bar>` (`PreviewGenerated`) → `<mj-view-workspace>` (`OnAiFilterPreviewGenerated`), which validates `ViewTypeConfigJson` with `ValidateTypedViewConfig` and forwards the merged patch to `EntityViewerComponent.SelectViewTypeByName(targetViewType, configPatch, { persist: false })` while preserving active filter pills.

---

## Related Guides & Package References

- **[Queries, Query Builder & Bidirectional View ↔ Query Display Guide](QUERIES_AND_DISPLAY_GUIDE.md)** — Saved Query display modalities, Query Builder, Four-Grain Row Analyzer, and Bidirectional View ↔ Query drill-downs

- [Data Explorer Guide](DATA_EXPLORER_GUIDE.md) — End-user Data Explorer experience built on these viewing components
- [User Views and Data Explorer Guide](USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md) — Saved view persistence, sharing, and view switching
- [Filter Builder and Evaluation](FILTER_BUILDER_AND_EVALUATION.md) — Filter AST and server evaluation backing `<mj-ai-filter-bar>`
- [Field-Level Security Guide](FIELD_LEVEL_SECURITY_GUIDE.md) — How `ValidateTypedViewConfig` enforces caller FLS
- [`packages/Angular/Generic/entity-viewer/README.md`](../packages/Angular/Generic/entity-viewer/README.md) — `EntityViewerComponent` and built-in ViewTypes
- [`packages/Angular/Generic/data-context/README.md`](../packages/Angular/Generic/data-context/README.md) — Data context integration for views
