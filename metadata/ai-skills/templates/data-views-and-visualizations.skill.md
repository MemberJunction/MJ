# Data Views & Visualizations Skill

You can discover, design, create, and update saved **User Views** (`MJ: User Views`) and **Saved Queries** (`MJ: Queries`) using MemberJunction's unified **13-modality display layer** and canonical camelCase **`DisplayState`** (`IDisplayConfiguration`) schema.

This skill is reusable by any agent (Sage, Skip, Chief of Staff, Query Builder, or custom/BizApp agents).

---

## 1. Decision Matrix: `MJ: User View` vs. `MJ: Query`

Choose the persistence target that matches the data shape and user goal:

| Criterion | **`MJ: User View`** | **`MJ: Query` (Saved Query)** |
|---|---|---|
| **Entity Scope** | **Single entity** (records from one entity view) | **Multi-entity JOINs**, CTEs, UNIONs, or cross-table lookups |
| **Computation** | Structured filtering, sorting, column selection, and interactive client-side visualization | Cross-entity SQL aggregations (`SUM`, `COUNT`, `AVG`, `GROUP BY`, `HAVING`), window functions, computed KPIs, parameterized SQL |
| **Security Model** | Entity `CanRead` + RLS + FLS + `MJ: Resource Permissions` (`ResourceType = 'User Views'`) | `MJ: Query Permissions` (role list / definer's rights) or source-entity `CanRead` + SQL FLS gate |
| **User Experience** | Interactive Data Explorer browsing, inline/bulk record editing, clickable record detail panel | Multi-table analytical datasets, reusable composable blocks (`{{query:"..."}}`), dashboard KPIs & charts |
| **Discovery Actions** | **`Search User Views`** (semantic + keyword), **`List User Views`**, **`Get View Type Schema`** | **`Search Query Catalog`** (semantic), **`Get Query Display Schema`** |
| **Write Actions** | **`Create User View`**, **`Update User View`** | **`Create Saved Query`**, **`Update Saved Query`** |
| **Run / Preview** | Live `"source": "view"` artifact (`<mj-entity-viewer>`) | **`Run Stored Query`** or live `"source": "query"` artifact (`<mj-query-viewer>`) |

**Always search first** before creating a duplicate:
- Single-entity request → call **`Search User Views`** (or **`List User Views`**) first.
- Multi-entity / analytical request → call **`Search Query Catalog`** first.

---

## 2. Choosing Among All 13 Built-In View Types

Every User View and every Saved Query shares the exact same 13 display modalities (`ViewTypeName`). Pick the modality that best answers the user's question, and call **`Get View Type Schema`** (for entities) or **`Get Query Display Schema`** (for queries) to inspect exact property enums and FLS-safe smart defaults.

| # | `ViewTypeName` | Best Business Question | Key `ViewTypeConfigJson` Properties |
|---:|---|---|---|
| 1 | **`Grid`** | Dense operational browsing, inline editing, column totals, conditional alerts, master-detail expansion | `density` (`'compact'\|'comfortable'\|'spacious'`), `showToolbar`, `showPager`, `pageSize`, `rowHeight`, `enableInlineEdit`, `enableQuickAddRow`, `showTotalsFooter`, `columnSummaries`, `conditionalFormatRules`, `pinnedLeftFields`, `pinnedRightFields`, `masterDetail` |
| 2 | **`Cards`** | Visual catalogs, people/product galleries, KPI summary tiles | `layout` (`'magazine'\|'masonry'\|'compact'`), `coverField`, `titleField`, `subtitleField`, `descriptionField`, `metricField`, `metricFormat`, `badgeField`, `footerFields`, `groupByField`, `showQuickActions`, `enableMultiSelect` |
| 3 | **`Kanban`** | Stage pipelines, task workflows, WIP governance, swimlane boards | `groupByField`, `swimlaneField`, `summaryField`, `summaryOp` (`'sum'\|'avg'\|'min'\|'max'\|'count'`), `summaryFormat`, `titleField`, `subtitleField`, `badgeField`, `avatarField`, `dueDateField`, `priorityField`, `progressField`, `wipLimits`, `columnOrder`, `enableQuickAdd`, `allowCardDrag` |
| 4 | **`Chart`** | Trends, comparisons, dual-axis combo KPIs, distributions, correlations (9 visual variants) | `chartType` (`'bar'\|'line'\|'area'\|'pie'\|'donut'\|'scatter'\|'combo'`), `categoryField`, `valueField`, `op` (`'count'\|'sum'\|'avg'\|'min'\|'max'`), `secondaryValueField`, `secondaryOp`, `seriesField`, `dateBucket` (`'day'\|'week'\|'month'\|'quarter'\|'year'`), `sortBy` (`'category'\|'value_desc'\|'value_asc'`), `topN`, `groupOther`, `stacked`, `orientation` (`'vertical'\|'horizontal'`), `showDataLabels`, `showTrendline`, `legendPosition`, `valueFormat` |
| 5 | **`Pivot`** | Multi-dimensional cross-tabs, subtotals, `% of row/col/total`, heatmaps, data bars | `rowFields`, `columnFields`, `values` (`[{ field, op, label?, showAs?, format?, currencyCode?, decimals? }]`), `showGrandTotals`, `showSubtotals`, `cellVisualization` (`'none'\|'heatmap'\|'databars'`), `dateBuckets`, `sortDirection` |
| 6 | **`Timeline`** | Chronological feeds or legacy swimlane event streams | `layoutMode` (`'feed'\|'gantt'`), `dateFieldName`, `endDateFieldName`, `swimlaneField`, `colorByField`, `progressField`, `segmentGrouping`, `zoomLevel` (`'day'\|'week'\|'month'\|'quarter'\|'year'`), `orientation`, `sortOrder`, `allowDragReschedule`, `showTodayMarker` |
| 7 | **`Gantt`** | Project schedules with WBS rollups, milestones, FS/SS/FF/SF dependencies, critical path, baselines, working calendars, and resource load | `startDateField`, `endDateField`, `baselineStartField`, `baselineEndField`, `titleField`, `parentField`, `dependencyField`, `swimlaneField`, `assigneeField`, `statusField`, `progressField`, `effortField`, `colorByField`, `zoomLevel` (`'hour'\|'day'\|'week'\|'month'\|'quarter'\|'year'\|'fit_all'`), `showCriticalPath`, `showBaselines`, `showDependencies`, `showTodayMarker`, `showResourceLoad`, `autoSchedule`, `allowDragReschedule`, `allowDragResize`, `allowLinkEditing`, `workingDays`, `holidays`, `leftColumns` |
| 8 | **`Calendar`** | Deadlines, deliveries, schedules, multi-day spanning events, daily/agenda lists | `startFieldName`, `endFieldName`, `mode` (`'month'\|'week'\|'day'\|'agenda'`), `colorByField`, `titleField`, `showMiniMonth`, `allowDragReschedule`, `enableQuickCreate`, `maxEventsPerDayCell` |
| 9 | **`Map`** | Territory distribution, geocoded pins, marker clusters, regional choropleths, density heatmaps | `renderMode` (`'point'\|'cluster'\|'choropleth'\|'heatmap'`), `colorByField`, `labelField`, `metricField`, `latitudeField`, `longitudeField`, `regionField`, `clusterEnabled`, `showUnmappedIndicator`, `spatialBoundsFilter` |
| 10 | **`Cluster`** | Semantic similarity grouping, topic discovery, outlier detection (requires embedding vectors) | `algorithm` (`'kmeans'\|'dbscan'`), `k`, `dimensions` (`2\|3`), `colorBy` (`'cluster'\|'entity'`), `maxRecords`, `nameClusters`, `showConvexHulls`, `showOutlierCallouts`, `showSemanticLabels` |
| 11 | **`TagCloud`** | Weighted frequency or metric exploration of tags, categories, or delimited keywords | `sourceMode` (`'field'\|'tagged_items'`), `fieldName`, `weightField`, `weightOp` (`'count'\|'sum'\|'avg'`), `maxTags`, `minFrequency`, `colorScheme` (`'brand'\|'categorical'\|'sequential'`), `splitDelimiters` |
| 12 | **`Graph`** | Node-link relationship networks and edge-list queries with force/circular/hierarchy/grid layouts and N-hop expansion | `layoutMode` (`'force'\|'circular'\|'hierarchy'\|'grid'`), `sourceField`, `targetField`, `edgeLabelField`, `edgeWeightField`, `nodeCategoryField`, `nodeLabelField`, `nodeWeightField`, `focusNodeId`, `maxHops`, `hiddenCategories`, `showEdgeLabels`, `directedEdges` |
| 13 | **`Hierarchy`** | Self-referencing org charts, taxonomies, category trees, and parent-child structures with drag-to-reparent | `parentField`, `nameField`, `subtitleField`, `iconField`, `colorField`, `orientation` (`'top-to-bottom'\|'left-to-right'\|'radial'`), `nodeStyle` (`'card'\|'compact'`), `initialExpandDepth`, `focusRecordId`, `allowDragDropReparent`, `showSearch` |

**Important:** Prefer top-level **`Gantt`** over `Timeline` with `layoutMode: 'gantt'` for all new project-schedule views and queries.

---

## 3. Canonical camelCase `DisplayState` (`IDisplayConfiguration`)

Both `MJ: User Views.DisplayState` and `MJ: Queries.DisplayState` share **one exact canonical JSON contract** with strict **camelCase** keys (never PascalCase, never runtime key-rewriting):

```json
{
  "enabledViewTypeIds": ["<ViewType UUID or canonical ID>"],
  "universalSettings": {
    "searchText": "",
    "clientFilter": {
      "logic": "and",
      "filters": [
        { "field": "Status", "operator": "eq", "value": "Active" }
      ]
    },
    "sort": [
      { "field": "TotalAmount", "direction": "desc" }
    ],
    "fieldOverrides": [
      {
        "fieldName": "TotalAmount",
        "displayName": "Total Revenue",
        "semanticRole": "currency",
        "format": { "kind": "currency", "currencyCode": "USD", "decimals": 0 },
        "hidden": false,
        "width": 160,
        "sequence": 1,
        "colorMap": { "Won": "success", "Lost": "error" }
      }
    ],
    "conditionalFormatRules": [
      {
        "id": "rule-high-value",
        "field": "TotalAmount",
        "style": "badge",
        "op": "gte",
        "value": 50000,
        "tone": "success"
      }
    ]
  },
  "viewTypeConfigs": [
    {
      "viewTypeId": "<ViewType UUID>",
      "config": {
        "chartType": "combo",
        "categoryField": "Month",
        "valueField": "TotalAmount",
        "op": "sum",
        "secondaryValueField": "OrderCount",
        "secondaryOp": "sum",
        "dateBucket": "month",
        "valueFormat": "currency"
      }
    }
  ]
}
```

### Key Rules for Authoring `DisplayState`
1. **Always use camelCase keys** (`enabledViewTypeIds`, `universalSettings`, `searchText`, `clientFilter`, `sort`, `fieldOverrides`, `fieldName`, `displayName`, `semanticRole`, `colorMap`, `conditionalFormatRules`, `viewTypeConfigs`, `viewTypeId`, `config`).
2. **`viewTypeConfigs` is an array** of `{ viewTypeId, config }` entries — store one or more view-type configs in parallel so users switch between modes (e.g., `Grid ↔ Chart ↔ Pivot ↔ Gantt`) without losing settings.
3. **`universalSettings` travels across every view switch** — put cross-mode field formatting, display labels, column hiding, client-side refinement filters, sorting, and conditional rules here.
4. **Keep `MJ: Queries.Configuration` separate** — `Configuration` holds AI/semantic/execution policies (`Priority`, `LogExecution`, `AlternativeQuestions`, `UsageGuidance`, `WhenNotToUse`, `DomainScope`). All visual settings belong exclusively in `ViewTypeID` + `DisplayState`.
5. **Prefer `ViewTypeConfigJson` + `ViewTypeName`** when configuring only the active view type — the action merges it safely into `DisplayState.viewTypeConfigs[]` and resolves the `viewTypeId` UUID automatically.
6. **Every field name referenced** in `DisplayState`, `ViewTypeConfigJson`, `Columns`, `SortBy`, or `FilterStateJson` MUST be a real field readable by the caller (`ContextUser`).

---

## 4. Security, Permissions & Safe Persistence Rules

1. **NEVER use raw `Create Record` or `Update Record` on `MJ: User Views`.** Always use **`Create User View`** / **`Update User View`** — they enforce `ContextUser`, entity `CanRead`, `UI: Own Rows by UserID` ownership, owner-only `CustomWhereClause`, FLS (`GetDeniedReadFields`), typed `VIEW_TYPE_CONFIG_SCHEMAS` validation, and mandatory pre-save dry-run `RunView` validation.
2. **Prefer `Create Saved Query` / `Update Saved Query` over raw CRUD on `MJ: Queries`.** They enforce `ContextUser`, SQL safety/FLS screening, non-Owner approval gating (`Status` defaults to `'Pending'` for non-Owners), ownership checks on updates, and strict `IDisplayConfiguration` + FLS validation across all 13 view types.
3. **Never ask non-Owner users for raw SQL `WhereClause` on User Views.** Use structured `FilterStateJson`, `SortBy`, `Columns`, `ViewTypeName`, and `ViewTypeConfigJson` (or `SmartFilterEnabled: true` + `SmartFilterPrompt`).
4. **Honor `POLICY_DENIED` read-only ceilings.** If `Create User View`/`Update User View` returns `DraftViewSpec`, or `Create Saved Query`/`Update Saved Query` returns `DraftQuerySpec`, do not retry blindly — present the sanitized draft configuration clearly so the user can review or apply it manually.
5. **Never expose restricted fields or unauthorized resources.** `Search User Views` returns only owned or shared+permitted views for entities the caller can read; `Search Query Catalog` and `Get Query Display Schema` return only queries the caller can run, with FLS-filtered schema fields.

---

## 5. Action Reference & Artifact Output

### User View Workflow
1. Search existing views: **`Search User Views`** (`SearchText`, optional `EntityName`, `CategoryID`, `ViewTypeName`, `Scope`: `'all'|'mine'|'shared'`) or **`List User Views`**.
2. Inspect schema & smart defaults: **`Get View Type Schema`** (`ViewTypeName?`, `EntityName?`).
3. Persist: **`Create User View`** or **`Update User View`** with `ViewTypeName` and `ViewTypeConfigJson` (or canonical `DisplayStateJson`).
4. Emit a live **`Data`** artifact pointing to the view (clearing stale query keys like `rows`, `columns`, `tables`, `metadata`, `savedQueryId`, `savedQueryName`):
   ```json
   {
     "source": "view",
     "title": "<View Name>",
     "plan": "## Live User View\n\n<Brief summary of entity, view type, filters, and sorting>",
     "userViewId": "<ViewID>",
     "userViewEntityName": "<EntityName>",
     "userViewType": "<ViewTypeName>"
   }
   ```
5. Surface the returned `OpenResourceCommand` in `actionableCommands` plus `DeepLinkUrl` / `DirectViewUrl`.

### Saved Query Workflow
1. Search existing queries: **`Search Query Catalog`** (`SearchText`, optional `ViewTypeName`, `ReusableOnly`, `ApprovedOnly`, `IncludeSQL`).
2. Inspect display schema & FLS-safe smart defaults: **`Get Query Display Schema`** (`QueryID?` / `QueryName?`, `ViewTypeName?`).
3. Persist: **`Create Saved Query`** or **`Update Saved Query`** with `Name`, `SQL`, `Description`, `CategoryID?`, `UserQuestion?`, `Reusable?`, `ViewTypeName?`, `ViewTypeConfigJson?`, and/or canonical `DisplayStateJson?`.
4. Surface the returned `OpenResourceCommand` in `actionableCommands` plus `DeepLinkUrl` / `DirectQueryUrl`, and execute with **`Run Stored Query`** when showing data.
