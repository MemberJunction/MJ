# @memberjunction/viewing-core

## 6.3.0-edge.9

### Minor Changes

- b09fde2: Declared (virtual) columns: an entity's `Configuration.AdditionalSchemaInfo` (or `additionalSchemaInfo.json`) can declare columns CodeGen calculates in the base view or adds to the table, and settings for existing fields.
  - Eleven junction and action entities gain a `RecordName` name field, and four entities gain an `EntityAction` name column.
  - A name field someone pinned by hand stays the name, also when an upgrade adds a declared one; CodeGen warns about it.
  - A declared column is hidden from users who may not read what it is built from, and from everyone when it reads a server-only field, or an encrypted field the API may not decrypt.
  - CodeGen applies and retracts value lists, and materializes base views, only for entities in the schemas it manages.
  - A comment that quotes a hidden declared column or is anchored to one is hidden from the same users, and a comment is refused when the server cannot read the record to check it.
  - `spDeleteUnneededEntityFields` keeps the field of every declared column until CodeGen has finished removing the column.
  - Only a metadata push may set `Entity.Configuration.AdditionalSchemaInfo`, and only CodeGen may set `EntityField.Configuration.DeclaredColumn`.
  - `GetEntityRecordNames` makes one query per entity batch and reports a failed lookup separately from "no name".
  - `baseViewExcludedFields` no longer leaves out other computed columns.
  - On PostgreSQL, user search covers a declared text column that is marked searchable, although its field has no recorded length.
  - On PostgreSQL, rewriting a base view keeps the grants and the comment a database administrator gave it.
  - Sort, date and total pickers in views no longer offer fields hidden from the user.

### Patch Changes

- Updated dependencies [de4e013]
- Updated dependencies [7b03e2c]
- Updated dependencies [91c8f10]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [d131c0f]
- Updated dependencies [45830d2]
- Updated dependencies [2f3929d]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [a043941]
- Updated dependencies [ca5e5af]
- Updated dependencies [b744825]
- Updated dependencies [e4faf5f]
- Updated dependencies [5db905b]
- Updated dependencies [68dde59]
- Updated dependencies [49c0e2c]
- Updated dependencies [4213d60]
- Updated dependencies [79e78ad]
- Updated dependencies [bb702c3]
- Updated dependencies [5c4b582]
- Updated dependencies [f60591d]
- Updated dependencies [e2e3f20]
- Updated dependencies [0fc1764]
- Updated dependencies [9dac291]
- Updated dependencies [489bca4]
- Updated dependencies [89077b6]
- Updated dependencies [d2c28ec]
- Updated dependencies [6d352bd]
- Updated dependencies [08f9c75]
- Updated dependencies [8cb6ecf]
- Updated dependencies [d9f9681]
- Updated dependencies [024dae9]
- Updated dependencies [ff750f8]
- Updated dependencies [b1ad22f]
- Updated dependencies [fdd066b]
- Updated dependencies [bf182b1]
- Updated dependencies [14c53f6]
- Updated dependencies [a5054b0]
- Updated dependencies [c9e096d]
  - @memberjunction/core-entities@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/display-core@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- 6f6c2ac: Upgrade Bulk Edit Studio UX across L0/L1/L2 and Server: grouped per-record Dry-Run Preview cards with human-readable display names and git-short-SHA primary-key fallback pills (`FormatRecordKeyDisplay`), bounded preview sampling (`PreviewLimit`, default 50, clamped 1..200) while signing `PreviewToken` over the full target record set, searchable type-ahead field combobox, fixed `MJ: Record Processes` template saving (`ScopeType = 'Filter'`) with inline status/error feedback and searchable `Load Template` popover, and hardened `BulkEdit.SuggestRules` formula-rule normalization and prompt schema examples.
- e778978: Add the Bulk Operations & Grid Bulk Edit Studio upgrade: AST-safe formula date/string/math/null helpers in `SafeTransformAstEvaluator`, full FLS & provider-scoped lookup hardening in `EntityFieldRules`, zero-migration `Bulk Edit` authorization hierarchy (`metadata/authorizations/.bulk-edit.json`) enforced across `Entity.BulkUpdateField`, `RecordProcess.RunNow`, and new RO-3 operations `Entity.BulkExecuteFieldRules` (dry-run preview with signed confirmation token + audited `MJ: Process Runs` apply) and `BulkEdit.SuggestRules` ("Just Ask for Bulk Edit" AI drafting with server-side AST/FLS validation), plus the shared L0/L1/L2/L1R/Angular Bulk Edit Studio drawer across `@memberjunction/display-core`, `@memberjunction/display-react`, `@memberjunction/viewing-core`, and `@memberjunction/ng-entity-viewer`.
- 2d639a2: Keep viewer-scoped spreadsheet data out of shared edits and remove generated cells when a live table is deleted. Verify document data before export, disclose sampled rows, and preserve block configuration, chart values, workbook names and CSV coordinates. Improve Docs and Sheets synthesis diagnostics, AI formula cache invalidation and frozen table comparisons. Cover slide polish permissions and prose preservation with regression tests.
- 326b44a: Holistic security, formatting, lift-and-shift parity, and L0–L5 layering hardening across display, viewing, forms, entity/query viewers, and standards checks.
  - Removed unused pre-release `DrilldownTabsPaneComponent` (`@memberjunction/ng-entity-viewer`) and `LegacyViewRendererBridge` (`@memberjunction/ng-data-viewer`).

- 41dd067: Implement true L0 -> L1 -> thin L1A (Angular) & L1R (React) containment across all 14 display widgets and eliminate L3 split-brain:
  - Lift all 14 production L1 controllers in `@memberjunction/display-core/dom` (real MIT `ag-grid-community` with full-width master-detail rows, `d3` Charts/Graph/Hierarchy `<foreignObject>` cards/Cluster Scatter, `leaflet` OpenStreetMap Map, Pure MJ Gantt, plus lifted `origin/next` Pivot/Cards/Calendar/Timeline/Kanban/TreeView/WordCloud) backed by one shared `--mj-*` token stylesheet (`@memberjunction/display-core/display-widgets.css`).
  - Convert all 15 React `L1R` components (`@memberjunction/display-react`) and all 14 Angular `L1A` packages (`ng-*`) into pure containment shells over `@memberjunction/display-core/dom` with portal / `EmbeddedViewRef` slot projection and synchronous `MJCancellableEventArgs` bridging.
  - Unify `<mj-entity-viewer>` (`DataViewerMode = "always"`, deleting 9 duplicate legacy view renderers) and `<mj-query-viewer>` (removing the hardcoded Grid bypass) onto the exact same `<mj-data-viewer> -> L1A -> L1 -> L0` path; delegate `<mj-tree>` to `<mj-tree-view>`; deduplicate all 5 remaining `viewing-core` engines onto `@memberjunction/display-core`.
- e0b6b7c: Add nullable `ViewTypeID` (FK to `ViewType.ID`) and `DisplayState` (`NVARCHAR(MAX)`) columns on `MJ: Queries` (SQL Server + PostgreSQL migrations and regenerated entity classes) so Saved Queries share the canonical `IDisplayConfiguration` display model with `MJ: User Views`.

  Expose `Category` and `ViewType` related-entity name fields on `vwUserViews` (SQL Server + PostgreSQL migrations, `ViewTypeID.RelatedEntityNameFieldMap`, and regenerated `MJUserViewEntity` / schema / GraphQL types) so `User Views Search` indexes both display names.

  Add top-level `Gantt`, `Graph`, and `Hierarchy` entries to `metadata/view-types/.view-types.json` (13 built-in View Types) and fix `PreviewMotifs` schema drift across `Cards`, `Timeline`, `Map`, `Calendar`, and `Chart`, with unit tests verifying all 13 entries and motif sanitization.

  Add the `User Views Search` `MJ: Entity Documents` entry (`templates/mj-user-views-search.njk`), enrich `templates/mj-queries-search.njk` to index `Category`, `ViewType`, `DisplayState`, and `QueryFields`, declare `QueryFields` as an `Entity` param (`MJ: Query Fields` via `QueryID`) in `metadata/templates/.queries-search-template.json`, and preserve explicit `Entity`/`Record` template parameter bindings during re-extraction in `MJTemplateContentEntityServer`.

  Extend `@memberjunction/standards` `ui-layers` check to support the `L0`–`L5` framework-suffix taxonomy (`L0`, `L1`/`L1A`/`L1R`/`L1RN`, `L2`/`L2A`/`L2R`/`L2RN`, `L3`/`L3A`/`L3R`/`L3RN`, `L4A`/`L4R`, `L5A`/`L5R`/`L5RN`) while preserving backward compatibility with legacy `runtime`/`widgets`/`surface`/`shell` labels, and add optional per-subpath `"mjUILayerExports"` enforcement with comprehensive unit tests.

### Patch Changes

- c4d326f: Improve shared charts with responsive month and year axes, formatted values, customizable series colors, combo benchmarks and peak labels. Keep pivot headers and totals aligned while scrolling, improve heatmap and data bar readability, and let embedded views hide empty rows and duplicate headings. Avoid overlapping data labels in narrow charts and prevent drilldowns on grouped categories from opening unrelated records.
- 2d92085: Normalize SQL Server UTF-16 byte lengths for `nvarchar`/`nchar` fields in `ColumnLayoutCore` and prioritize contact/title metadata (`ExtendedType` for Email/Tel/Phone/URL and semantic column names) ahead of long memos so fields like `PrimaryEmail` (`nvarchar(500)` = 1000 bytes) and `PrimaryPhone` are not demoted to priority 90 in default grid layouts.
- 0e8dbd5: Align `ColumnLayoutEngine.GetFieldPriority` in `@memberjunction/display-core` with contact/directory semantic priorities (`OrganizationType`, `CurrentOrganizationName`, `PrimaryEmail`, `Website`, `PrimaryPhone`, `Status`) and prevent a secondary `Title` column from claiming `SemanticRole: 'title'` in `EntitySchemaAdapter` when the entity already declares an explicit `IsNameField` (such as `People.DisplayName`).
- 4a01865: Publish pinned Library artifacts and Media Studio cuts to MJ Pages. Authors can choose authenticated links, public snapshots, or both, with independent refresh schedules and display settings. Verify publisher permissions and signed snapshots before delivery, revalidate cached Pages, and bind media playback to current publication or guest access. Docs and Slides support per-embed chrome, and presentations play authorized media while keeping data blocks frozen.
- 52f4165: Fix multi-row Bulk Edit selection clobbering, add explicit grid Select mode (checkboxes hidden at rest with `allowMultiSelect` prop), preserve page position on bulk mutations via `RefreshInPlace()`, and add server-side `Entity.BulkUpdateField` Remote Operation with graceful `TransactionGroup` fallback.
- 617a495: Upgrade Grid Master-Detail row expansion to support 4-channel inbound FK discovery (1:N regardless of `DisplayInForm`, multi-FK OR groups, M:N `joinView` subqueries, and polymorphic `EntityIDFieldName` links), any accessible saved `MJ: User View` across all 13 built-in display modalities (plus `inherit`), and any registered Form Contribution (`BaseFormPanel` or metadata `MJ: Entity Form Contributions`) via a decoupled `BaseFormDetailContributionDriver` with frameless `EmbeddedInDetailRow` rendering and zero circular dependencies.
- e041051: Re-wire `@memberjunction/viewing-core` onto `@memberjunction/display-core` (L0) with `"mjUILayer": "L2"` and per-subpath `"mjUILayerExports"` (`"." -> L2`, `"./datasources" -> L3`). Add `IMJDatasetSchema` with `EntitySchemaAdapter`, `QuerySchemaAdapter` (including `MJ: Query Fields` lineage, polymorphic FK, currency/date/value-list inheritance, FLS denial masking, and `RunQueryResult.Fields` fallback), and `RuntimeSchemaAdapter`. Add `IViewingDataSource<TRow>` implementations (`EntityViewDataSource`, `SavedQueryDataSource`, `RuntimeDataSource`), upgrade `ViewTypeRegistryCore` to evaluate all 13 built-in view types dynamically (including `Gantt`, `Graph`, and `Hierarchy`), and add optional `RunQueryResultFieldMetadata` / `RunQueryResult.Fields` to `@memberjunction/core`. Also fix three edge-case bugs uncovered in `@memberjunction/display-core` (`SanitizePreviewSvg` unclosed `<` skip, `TagCloudEngine.BuildFromTaggedItems` honoring `link.Weight`, `ChartSeriesEngine` malformed runtime config guards, and `PivotAggregatorEngine.FormatValue` `WeakMap` formatter cache).
- 311ef47: Add full View <-> Query interoperability (Phases 1 & 2, zero-migration):
  - **L0 (`@memberjunction/display-core`)**: Added `GridDetailRelatedQueryPanelConfig`, `GridDetailRowFilterBinding`, `GridDetailEntityAnchorConfig`, and `drilldownTarget` across all 8 non-Grid modalities; implemented sort-invariant FNV-1a row identity keys (`qk:<hash>`) for non-unique/aggregated query datasets in `MJGridController`; generalized master-detail cycle guards to 3-segment `TargetKind::TargetId::BindingFingerprint`; added `TryBuildRowFilterBindingsClause` (SQL Server, PostgreSQL, ANSI, `IS NULL`, half-open `date-bucket` intervals) and regenerated catalog/AI declarations.
  - **L2 (`@memberjunction/viewing-core`)**: Added `AnalyzeDatasetGrain`, `DiscoverDrilldownTargets` (ranked Views, permission-filtered Queries with Approved default + `UserInfoEngine` opt-in `MJ.Drilldown.IncludeNonApprovedQueries`, and Form Contributions), `ResolveAccessibleQueryDetailConfig`, `CompileQueryBindings` (`row-field`, `parent-param`, `static`, transforms, `IsServerSet` refusal, FLS enforcement), and `CompileViewFilterBindings` (dual-dialect `PlatformSQL`).
  - **L2A/L3A & Explorer (`ng-data-viewer`, `ng-query-viewer`, `ng-entity-viewer`, `ng-explorer-core`, `ng-dashboards`)**: Extended `GridRowDetailComposerComponent` and `MJDataViewerComponent` for `related-query` panels, `ParentQueryParameters` pass-through, `filterBindings`, `entityAnchor` on form contributions/record overviews, target-bound Chart/Pivot/Map drilldown tabs with unconfigured aggregated-query CTA, and `DrilldownNavigateRequested` full-tab navigation; introduced the shared schema-driven `<mj-master-detail-prop-sheet>` in `@memberjunction/ng-data-viewer` consumed by both `<mj-entity-viewer>` and `<mj-query-viewer>`.

- Updated dependencies [d0ba4d4]
- Updated dependencies [52a53a7]
- Updated dependencies [407583d]
- Updated dependencies [5f43cc0]
- Updated dependencies [4839ce4]
- Updated dependencies [1b361b0]
- Updated dependencies [29a9a26]
- Updated dependencies [d4e0d79]
- Updated dependencies [6f6c2ac]
- Updated dependencies [e778978]
- Updated dependencies [3aa674d]
- Updated dependencies [e40c625]
- Updated dependencies [077e75d]
- Updated dependencies [c4d326f]
- Updated dependencies [7ac5bb1]
- Updated dependencies [2ede1b6]
- Updated dependencies [40bc8ae]
- Updated dependencies [e1a17be]
- Updated dependencies [2d639a2]
- Updated dependencies [0eed551]
- Updated dependencies [71c6988]
- Updated dependencies [66dc9a0]
- Updated dependencies [7b4afd3]
- Updated dependencies [f32b2cd]
- Updated dependencies [fa1e499]
- Updated dependencies [a62e908]
- Updated dependencies [0e8dbd5]
- Updated dependencies [f185101]
- Updated dependencies [e46f23a]
- Updated dependencies [f6f497a]
- Updated dependencies [6588fbe]
- Updated dependencies [c83d105]
- Updated dependencies [61532b0]
- Updated dependencies [bdff0b8]
- Updated dependencies [53de261]
- Updated dependencies [e8b98e6]
- Updated dependencies [2da739a]
- Updated dependencies [93dde1b]
- Updated dependencies [4af179c]
- Updated dependencies [0e177fd]
- Updated dependencies [eb48f51]
- Updated dependencies [5b4b46c]
- Updated dependencies [3a6128e]
- Updated dependencies [c31fdd7]
- Updated dependencies [85a5a81]
- Updated dependencies [424f1c8]
- Updated dependencies [71607a5]
- Updated dependencies [c14f0dd]
- Updated dependencies [302ac42]
- Updated dependencies [45b5871]
- Updated dependencies [7f52fcb]
- Updated dependencies [07f701b]
- Updated dependencies [ce90e62]
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [4a01865]
- Updated dependencies [27113b0]
- Updated dependencies [8d4c404]
- Updated dependencies [326b44a]
- Updated dependencies [cd5a96a]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [fd45e9d]
- Updated dependencies [e0e6006]
- Updated dependencies [5460078]
- Updated dependencies [5695bf3]
- Updated dependencies [b801051]
- Updated dependencies [9400d64]
- Updated dependencies [c0e888f]
- Updated dependencies [05c4a9f]
- Updated dependencies [a9aeb09]
- Updated dependencies [52f4165]
- Updated dependencies [be9072d]
- Updated dependencies [41dd067]
- Updated dependencies [907d321]
- Updated dependencies [e0b6b7c]
- Updated dependencies [86708c2]
- Updated dependencies [d3afc3d]
- Updated dependencies [617a495]
- Updated dependencies [e041051]
- Updated dependencies [311ef47]
- Updated dependencies [c9d6d34]
- Updated dependencies [22a2db3]
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/core-entities@6.3.0-edge.8
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/display-core@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [a9792ef]
- Updated dependencies [1670552]
- Updated dependencies [602d647]
- Updated dependencies [64cfd03]
- Updated dependencies [4d21f51]
- Updated dependencies [e6e8007]
- Updated dependencies [fa8f4e4]
- Updated dependencies [22fe5de]
- Updated dependencies [ab2d896]
- Updated dependencies [1e799b1]
- Updated dependencies [931edf2]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [1056b62]
- Updated dependencies [e75317f]
- Updated dependencies [44f9588]
- Updated dependencies [6365e92]
- Updated dependencies [fd477ef]
- Updated dependencies [93c5def]
- Updated dependencies [cefd3c7]
- Updated dependencies [7a6fce5]
- Updated dependencies [7416ce8]
- Updated dependencies [66f3be5]
- Updated dependencies [19cfc3a]
- Updated dependencies [9289779]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [bdedecb]
- Updated dependencies [f1a0831]
- Updated dependencies [3c97651]
- Updated dependencies [a8a7f80]
- Updated dependencies [a6f9b2d]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [e2c3f43]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [65c2745]
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [9455f9c]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [4763f00]
- Updated dependencies [f0507b7]
- Updated dependencies [303c70b]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [bcdf4ca]
- Updated dependencies [efc5416]
- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [83a7e6a]
- Updated dependencies [0c72686]
- Updated dependencies [5305047]
- Updated dependencies [daf4f82]
- Updated dependencies [1d34911]
- Updated dependencies [b1f263f]
  - @memberjunction/core@6.3.0-edge.6
  - @memberjunction/core-entities@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6

## 6.3.0-edge.5

### Minor Changes

- 8bd7a1d: Deliver the platform-wide User Views, Data Explorer, cross-stack viewing, and Explorer consolidation capabilities (with zero SQL migrations and declarative `metadata/` additions for view types, viewing components, User Views actions, Query Builder agent integration, and consolidated Explorer applications):
  - Extract the framework-agnostic L0 `@memberjunction/viewing-core` runtime (`ViewerQueryPlanner`, `FilterPillAdapter`, `GridEditSessionCore`, `WorkspaceDraftState`, `DataExplorerLayoutPrefsV1`, `ViewTypeRegistryCore`, `KanbanGroupingEngine`, `PivotAggregatorEngine`, `ChartSeriesEngine`, `CalendarPlacement`, and field/column/card formatters).
  - Upgrade `<mj-view-workspace>`, `DataExplorerDashboardComponent`, `UserViewResource`, and `<mj-entity-data-grid>` with `<mj-split-pane>`, `UserInfoEngine` preference persistence, FLS/RLS/concurrency-gated inline editing, FK lookup editor, context menus, `TransactionGroup` bulk edits, visual filter pills, `<mj-ai-filter-bar>` + `SmartFilterPreviewResolver` (`PreviewSmartFilter`), Alternate Base View selector, and the zero-cycle tabbed `RichRecordInspectorDrawerComponent`.
  - Add pluggable Kanban, Chart, and Pivot view types, `<mj-view-sharing-panel>` (`MJ: Resource Permissions` + `IsShared` sync), User View Categories, Pin to Home, Add to Dashboard, and columnar/keyset (`AfterKey`) query planning.
  - Support pure-TS utility parts (`language: "ts"`, `type: "utility"`), host `utilities.views` + `callbacks.OpenUserView` with default-deny `dataRequirements.views` allowlist and host FLS scrubbing, reusable viewing TSX/TS `ComponentSpec`s (`UserViewViewer`, `EntityDataGrid`, `FilterPillBar`, `KanbanBoard`, `PivotMatrix`, `RecordCardGrid`, `ViewingQueryHelpers`, `ViewingFilterHelpers`), Query Builder `Create User View` / `Update User View` / `List User Views` actions, and consolidated Explorer application routing (`MOVED_NAV_ITEMS`).

- 20fe755: Final UX polish, bug-fix, and platform integration pass for Data Explorer, User Views, Query SQL composition, and agent notifications:
  - Fixed field comments popover mounting in `RichRecordInspectorDrawerComponent` (read-only & Quick Edit), upgraded Summary fields to collapsible Form-Section grouping, and fixed URL `record` / `recordId` drawer restoration on browser refresh (`ViewWorkspaceComponent`, `DataExplorer`, `UserViewResource`).
  - Fixed `ViewTypeSwitcherComponent` dropdown overlay stacking (`position: fixed`, viewport-clamped z-index above grid toolbar) and unified AG Grid sort indicator restoration with header-click sort state.
  - Added `ResolveSmartViewDefaults` (with optional `EntityInfo.Configuration.viewing` JSON hints) in `@memberjunction/viewing-core`, upgraded all view property-sheet dropdowns to searchable `<mj-dropdown [Filterable]="true">`, and added interactive `<mj-entity-data-grid>` drill-down with "Open as Grid Filter" and persisted state to Chart and Pivot renderers.
  - Evolved `<mj-ai-filter-bar>` into the LLM-powered "Just Ask" View AI Bar routing every request through `AIPromptRunner` (`Smart Filter Generation` with `Gemini 3.5 Flash-Lite` & `GPT-OSS-120B (Cerebras)`) with context-aware current view state, additive/subtractive column mutations (`AddColumns`/`RemoveColumns`), `ClearFilter`, `OrderBy`, `ViewTypeName`, `GroupByField`, strict deterministic FLS & SQL injection validation (zero natural-language regex parsing), per-entity `UserInfoEngine` prompt history popover (last 20 prompts), and a translucent view-updating canvas overlay.
  - Wired `User Views` sharing into the unified `CreateShareNotification` pipeline (`MJ: User Notifications` + `/resource/view/:viewId`), extended `DataArtifactViewerComponent` to render `userViewId` Data artifacts inline live via `<mj-entity-viewer>`, and updated Query Builder prompts accordingly.
  - Added unified reusable `<mj-query-sql-viewer>` (`@memberjunction/ng-query-viewer`) with clickable parameterized `{{query:"..."}}` inline nested inspection and record navigation across Data/Query Artifact SQL tabs, Query Info Panel, Query Browser, and Query Form.
  - Fixed duplicate agent-completion toast notifications (UUID-normalized `dedupeKey`, case-insensitive `ShouldSuppressToast`) and wired toast click-through navigation back to the exact Chat conversation.
  - Fixed Query Builder live inline View artifacts by adding `userViewId`, `userViewEntityName`, `userViewExtraFilter`, and `userViewType` to `PayloadSelfWritePaths` and validation schema and updating the prompt example with required `plan` + `newElements`, decluttered `UserViewResource` toolbar (`Pin to Home` / `Add to Dashboard`), and fixed `ResourcePermissionsComponent` `OnPush` change detection (`markForCheck()` in `ngAfterViewInit`) when hosted inside `ViewSharingPanelComponent`.

- 8894a30: World-class User Views v2 across all 10 built-in ViewTypes, unified L0/L1 Kanban, Next-Gen Pivot & Chart Studio, Universal Live/Frozen Embeds in MJ Docs/Sheets/Slides, strongly-typed Agent Actions, Just Ask multi-view intelligence, and general-purpose ComponentSpec API documentation:
  - **L0 `@memberjunction/viewing-core`**: Added strongly-typed `ViewDisplayState` config contracts (`*ViewConfigSpec`), `VIEW_TYPE_CONFIG_SCHEMAS`, `ValidateTypedViewConfig()`, `EmbedContractSpec`, Kanban swimlanes/summaries/optimistic move state machine, Pivot multi-level hierarchies/subtotals/`% of Row|Col|Total`/heatmap bounds/matrix export, Chart dual-axis Combo Bar+Line + Scatter OLS trendlines, Calendar continuous multi-day span-bar lane packing & Agenda mode, Timeline Gantt engine, Grid conditional formatting & footer summaries, TagCloud aggregator, Cluster 2D convex hull & k-NN geometry, and Map spatial lasso utilities.
  - **Unified Kanban (`@memberjunction/ng-kanban` + `KanbanViewRenderer`)**: Upgraded `<mj-kanban-board>` with `ng-template` slots, calm-surface stage dots, WIP limits, column summaries, 44px collapsed rails, horizontal collapsible swimlanes, hover multi-select + Shift+click range, keyboard moves, inline quick-add, and cancelable `BeforeCardMove`/`AfterCardMove` (paired with `bizapps-tasks` migration).
  - **Next-Gen Pivot & Chart Studio (`@memberjunction/ng-charts` + `ng-entity-viewer`)**: Added L1 `<mj-combo-chart>` and `<mj-scatter-chart>`, 9-type visual Chart Gallery, floating Studio popover, interactive legend series toggling, PNG/SVG export, Pivot multi-level collapsible hierarchies, Heatmap/Data Bars, Excel/CSV matrix export, collapsible Field Wells drawer, and compact Home Dashboard card mode.
  - **Universal Live & Frozen Embeds (`DocumentLiveBlockEngine` + `@memberjunction/ng-artifacts`)**: Built `<mj-artifact-embed-frame>` and `<mj-universal-embed-picker>` wired into MJ Docs (`/embed` + live blocks), MJ Sheets (floating widgets + Saved View live tables), and MJ Slides (16:9 canvas + auto-freeze in Presentation Mode) with HMAC-signed `ViewTypeID + DisplayState` snapshots, viewer-scoped FLS scrubbing, and cycle protection.
  - **All 7 Remaining ViewTypes (10/10 Registry Coverage) & Unified Gantt**: Registered new `TagCloudViewType` (`<mj-word-cloud>` + drill-down), enabled `Cards` configuration (`SupportsConfiguration: 1`, Magazine/Masonry/Compact + field-role mapping), upgraded Map (floating mode bar, spatial lasso drill-down, geocoding health), Grid (sticky totals footer, conditional formatting, inline quick-add, column pinning, TSV copy), Timeline (unified onto `@memberjunction/ng-gantt` `<mj-gantt-chart>` shared with `bizapps-tasks`, DST-safe drag reschedule, `cursor: pointer`), Calendar (Agenda mode, multi-day spanning bars, `+N more` popover, mini-month, DST-safe drag), and Cluster (convex hulls, semantic labels, 2-sigma outliers, Save Cluster as List).
  - **Metadata-Driven `MJ: View Types.Configuration` Studio & Overview Previews**: Added `ViewType.Configuration` (`NVARCHAR(MAX) NULL`, `JSONType: ViewTypeConfiguration`, SQL Server + PostgreSQL migrations), upgraded `<mj-view-config-panel>` to support unified metadata-driven tab lists, per-tab pluggable `DriverClass` components, full custom prop-sheet takeover (`PropertySheetMode: 'custom'`), non-destructive ViewType switching, and `RequiresVisibleColumns` validation, and replaced hardcoded Data Explorer Overview card motifs with metadata-driven tokenized SVGs sanitized via strict allowlist `SanitizePreviewSvg`.
  - **Actions, Just Ask, Query Builder & Docs**: Added `ViewTypeConfigJson` validation to `Create/Update User View`, added `Get View Type Schema` action, extended `PreviewSmartFilter` Just Ask + Query Builder prompts across all 10 ViewTypes, and published `guides/VIEWING_COMPONENTS_API_GUIDE.md` + updated `guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`.

### Patch Changes

- dfbd950: Extract framework-agnostic L0 viewing primitives into `@memberjunction/viewing-core` and update Angular entity viewer and downstream workspace callers to consume them directly.
- 7ef1ce4: Reduce repeated work on cached view reads and reuse eligible immutable results on Redis peers. Keep delayed Redis reads from repopulating invalidated entries. Streamline telemetry analysis, narrow dataset status reads and remove duplicate current-user console messages. The Create Agent dialog and slide-in now load just the fields used to select prompts and actions.

  Avoid retaining encoded row strings alongside decoded results in the browser. Coalesce duplicate shared-tab reads without blocking their owner, and preserve Redis expiry on promoted results. Reuse normalized and encoded rows on eligible columnar and legacy reads while retaining per-request filtering. Preserve custom resolver hooks and charge normalized copies and encoded responses to the same budget.

  SQL Server deployments can opt into `databaseSettings.connectionPool.readOnlyValidation: 'socket'` on the dedicated read-only pool. The default remains a validation query.

  Build the application and entity metadata graphs once on cold start. Keep fields lazy through snapshot writes while preserving search and inactive-field flags, provider ownership and field permission isolation.

  Avoid per-row Date allocations when computing dataset freshness. Reuse JSON for eligible, protected dataset rows within the existing wire-format memory budget. Each response still carries its own item metadata and success state.

  Skip repeated date and number conversion checks on already native, frozen views after the server has encoded them. Recheck the requested field names, aliases and types on each read.

  Transfer dense batch views between tabs as compact columnar tuples, decoding once per caller. Keep sparse rows and legacy results on the decoded path and separate old tabs by cache key.

  Preserve milliseconds on native dataset dates and status checks. This keeps SQL and Redis reads consistent and makes a newer update within the same second visible to dataset clients.

  Recheck item timestamps before accepting cached rows and dataset deltas. Store native SQL precision alongside the whole-second timestamps older servers expect during a rolling upgrade.

  Index application settings and entity links once during metadata assembly and remove three nested UUID scans from the guard baseline.

  Reduce live dataset status traffic by applying the definition timestamp floor after the aggregate returns and omitting exact no-row aggregates after all scope checks. Require a complete response before treating status as current.

  Use the native message snapshot for warm browser storage reads. Retain separate copies for custom senders and check for decorated port methods. Prefer decoded rows when text expansion can overwhelm the savings from compact tuples.

  Batch eligible dataset cache lookups through the existing cache API. Retain the single-slot path and fetch only missing items from SQL.

  Use native snapshots for outbound tab messages and share one isolated storage read among waiters. Limit duplicate-write checks to confirmed resident values. Preserve binary edits, retry failed writes and keep delayed reads from replacing newer data.

  Batch distinct server cache lookups separately before and after SQL verification. Keep per-view eligibility, duplicate-key isolation, invalidation order, caller field projections and totals.

  Send the Redis slot script once per standalone pipeline and use its digest for subsequent keys. Overlap decoding with later replies, retry script misses by source and recheck expiry after freezing large results.

  Apply batched row updates to warm Redis peers in a single ordered pass. Preserve the single-change path, expiration and eviction when a normalized key is ambiguous.

  Keep dense rows compact on checked view refreshes between tabs, honor local cache opt-outs and reject incomplete checked batches. Reduce the size of batch view requests while keeping the ordinary result metadata intact.

  Retain only the bytes of a compressed HTTP response in the middleware cache. Avoid keeping a full codec allocation alive for each small response while preserving the original encoding, validators and shared cache hits.

  Limit conversation search results to the fields used in the panel. Resolve conversation visibility once per search, keep task ownership separate, and skip unused database totals.

  Defer construction of generated Zod fields until a schema is first used. Keep regular object schemas and eager construction on hosts without the deferred object factory. Let browser bundlers omit unreferenced schema factories without affecting class registration.

  During MJAPI startup, install built-in directive resolvers on the freshly merged GraphQL schema. Keep metadata, subscriptions, argument defaults and the public transformer’s copy behavior intact.

  Skip unneeded conversation window counts and recover only the newest agent run after a stalled stream. Read the previous payload only when needed and project just the link field on older runs while validating a chain.

  Reuse the original immutable rows on read-only columnar cache hits when the caller requests every column. Check each row’s shape, retain per-request field checks and hooks, and keep ordinary field projections mutable.

  Refresh the chat window once for a successful loaded completion and merge delegated replies from the current snapshot. Use the already loaded detail to validate conversation membership. Keep retry, reconciliation and stale-view checks. Reduce redundant artifact refreshes when a continuation appears.

  Share one verified narrow projection per immutable source on repeated read-only requests within the existing server memory budget.

  Index TypeGraphQL input definitions per schema build. Retire cached conversion trees after changes, isolate resolver selection by schema and honor the first matching registration in both module formats.

  Check only the fields present in verified compact projections during type normalization. Map reserved GraphQL column names once per uniform frozen recordset and preserve per-row handling when the mapping is ambiguous.

  Reduce the memory used by wide dense GraphQL results in Explorer by creating records with a common field layout. Keep omitted fields absent on every row.

  Load only the metadata used by chat attachment tiles and preserve the identifiers for opening the viewer. Build independent Explorer grid rows with a shared field layout on wide pages, and index selected and edited rows once per page. Skip per-row event snapshots when the output has no subscribers, and keep selection changes in grid order.
  Avoid recalculating the grid footer twice per check and gathering selected rows for a closed bulk editor. Preserve display order when copying multiple selected records.

  Reuse a serialized GraphQL view only when its row text and every selected response field match. On eligible compressed POSTs, use the current encoding and validator while avoiding a second large buffer allocation. Keep both caches within their existing budgets. Compare ordered column names against the mapped result so direct and batched replies can share those names without storing extra copies.

  Avoid throwing for an absent optional read-only pool. Compare canonical provider settings directly during setup. Preserve the full validation digest and rolling cache compatibility while skipping timestamp scans when schema hashes already match.

  Reduce pivot aggregation work by reserving distinct-value sets for distinct counts. Match a drilldown once per cell across its metrics while keeping the existing tab IDs and labels. Resolve date grouping once per predicate while filtering a drilldown.

  Reuse number formatters across cells of the same pivot metric or custom grid column, checking the current style, decimals, grouping and currency on each call.
  Resolve map latitude and longitude fields once per health, bounds, polygon or unmapped scan and honor entity and setting changes on the next pass.
  Resolve Kanban display fields and date and number formats within each board build, so the next build picks up provider, permission and configuration changes.

  Speed up the built-in pixel clustering on maps with many distinct markers. Heatmaps now look up the earliest matching seed and preserve membership and input order. Keep moving centers, inclusive distances and zoom behavior unchanged.

  Group visible Kanban swimlane cells once per checked render and look up multiple selected cards by UUID. Build range order only for Shift selection with an anchor.

  Resolve Explorer’s Kanban read-only state once per checked render. Reuse currency and number formatters for column and lane summaries within a single rebuild.

  Reuse repeated protected cache-check responses and exact frozen field subsets within the existing worker budget. Keep ordinary serialization when the shape, data or remaining allowance differs.

  Send dense, protected metadata with one shared column list when both ends support it. Restore ordinary records on the client, fall back on older servers and cancel retries when the provider context changes.

  Reduce preparation time for wide metadata fields when saving to structured-clone storage. Preserve independent field rows, nested values and lazy field loading.

  Index pending reads within a bounded view batch. Recheck live matches before joining an active query and preserve scheduling hooks for custom providers.

  Skip unused cache fingerprints and storage metadata on uncached view batches. Preserve callback registration, cache eligibility and post-processing for every result.

  Determine scatter plot dimensionality once per drawing pass and sort projected points by precomputed depth. Keep stable ties, custom point styling and in-place edits.

  Look up graph edge endpoints once per drawing pass, with a direct path for single edges and fresh coordinates after layout changes.

  Allow repeated date and number conversions on frozen Redis rows even when the cache check encoded the raw rows first. Keep the existing encoding when a converted copy would exceed the shared budget.

  Release each dynamic renderer’s output subscriptions when Explorer discards it on a context change. Keep subscriptions active while a cached renderer is hidden.

  Use the bound provider’s entity index when loading saved views. Read the ordered notification list once per Angular check to update the counts, filters and groups together.

  Bound memory for repeated checked view selections and legacy JSON within the existing worker allowance. Preserve per-request keys, caller-specific projections and date changes. Distinguish field names that contain commas from multiple names.

  Fit a second hot response into spare space with private lossless UTF-8 storage when possible. Recheck ordered metadata and final response text on every reuse. Wide selections can require more frequent encoding at small memory limits.

  Reduce repeated buffer allocation for wide compressed GraphQL responses on native HTTP. Keep the existing cache size limit and preserve public buffer ownership, custom transports and conditional responses.

  Return space for collected GraphQL replies to the worker allowance when cached source rows change. Keep new replies charged even when cleanup from an older generation is delayed.

  Reuse compressed bytes on repeated native GraphQL POSTs even when the view memo is disabled. Keep the existing size and memory limits, public cache behavior and wrapped response handling.

  Share a frozen mapped result between direct and one-item batch reads when encoding the second response alone lets both fit. Preserve the first response and shared rows under memory pressure.

  Reuse calendar, timestamp, number and currency formatters for the duration of an Explorer card rebuild. Keep every display value and refresh locale settings on the next pass.

- Updated dependencies [d1ee189]
- Updated dependencies [0d6674c]
- Updated dependencies [cdbe74b]
- Updated dependencies [7bb2acf]
- Updated dependencies [c3d8b49]
- Updated dependencies [8d98e72]
- Updated dependencies [8bd7a1d]
- Updated dependencies [0dff249]
- Updated dependencies [1084584]
- Updated dependencies [8032d59]
- Updated dependencies [26f4e93]
- Updated dependencies [b2d3c8e]
- Updated dependencies [f1a1e37]
- Updated dependencies [a49cb28]
- Updated dependencies [57852d7]
- Updated dependencies [1ec9030]
- Updated dependencies [ff4f26e]
- Updated dependencies [30e7f45]
- Updated dependencies [c61bb75]
- Updated dependencies [7ef1ce4]
- Updated dependencies [f683a69]
- Updated dependencies [e8ca954]
- Updated dependencies [d445f8c]
- Updated dependencies [7ba0ca6]
- Updated dependencies [c72a3e3]
- Updated dependencies [8ac2001]
- Updated dependencies [3d22d7c]
- Updated dependencies [5623123]
- Updated dependencies [ed2e38b]
- Updated dependencies [529da2b]
- Updated dependencies [57852d7]
- Updated dependencies [20fe755]
- Updated dependencies [57852d7]
- Updated dependencies [8894a30]
  - @memberjunction/core@6.3.0-edge.5
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/core-entities@6.3.0-edge.5
