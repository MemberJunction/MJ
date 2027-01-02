# @memberjunction/ng-gantt

## 6.3.0-edge.9

### Patch Changes

- Updated dependencies [a043941]
- Updated dependencies [ca5e5af]
- Updated dependencies [b744825]
- Updated dependencies [9dac291]
- Updated dependencies [a5054b0]
  - @memberjunction/display-core@6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- 326b44a: Holistic security, formatting, lift-and-shift parity, and L0–L5 layering hardening across display, viewing, forms, entity/query viewers, and standards checks.
  - Removed unused pre-release `DrilldownTabsPaneComponent` (`@memberjunction/ng-entity-viewer`) and `LegacyViewRendererBridge` (`@memberjunction/ng-data-viewer`).

- 41dd067: Implement true L0 -> L1 -> thin L1A (Angular) & L1R (React) containment across all 14 display widgets and eliminate L3 split-brain:
  - Lift all 14 production L1 controllers in `@memberjunction/display-core/dom` (real MIT `ag-grid-community` with full-width master-detail rows, `d3` Charts/Graph/Hierarchy `<foreignObject>` cards/Cluster Scatter, `leaflet` OpenStreetMap Map, Pure MJ Gantt, plus lifted `origin/next` Pivot/Cards/Calendar/Timeline/Kanban/TreeView/WordCloud) backed by one shared `--mj-*` token stylesheet (`@memberjunction/display-core/display-widgets.css`).
  - Convert all 15 React `L1R` components (`@memberjunction/display-react`) and all 14 Angular `L1A` packages (`ng-*`) into pure containment shells over `@memberjunction/display-core/dom` with portal / `EmbeddedViewRef` slot projection and synchronous `MJCancellableEventArgs` bridging.
  - Unify `<mj-entity-viewer>` (`DataViewerMode = "always"`, deleting 9 duplicate legacy view renderers) and `<mj-query-viewer>` (removing the hardcoded Grid bypass) onto the exact same `<mj-data-viewer> -> L1A -> L1 -> L0` path; delegate `<mj-tree>` to `<mj-tree-view>`; deduplicate all 5 remaining `viewing-core` engines onto `@memberjunction/display-core`.

### Patch Changes

- e1a17be: Implement WCAG 2.1 AA Display Widget Accessibility Criteria across the L0–L5 display layer (singleton document-scoped live-region announcer, unified roving tabindex, CancelReason announcements, focus survival, forced-colors / reduced-motion / 320px reflow / 44px touch targets CSS, accessible View-as-table & keyboard-action parity across all 13 display widgets + tree, L1A/L1R/L2/L3 host parity, canonical WIDGET_KEYBOARD_MAP docs, and axe-core + Playwright automated accessibility suites).
- 0aa0fa3: Replace `dhtmlx-gantt` (`GPL-2.0`) completely with a 100% MJ-owned pure L0/L1A `<mj-gantt-chart>` component powered by `@memberjunction/display-core`. Adds virtualized split-pane WBS treegrid, deterministic CPM critical path highlighting, summary brackets, diamond milestones, baselines with variance badges, `FS`/`SS`/`FF`/`SF` Bezier dependency arrows, Today marker, working calendar shading, resource load / over-allocation strip, cancelable `MJCancellableEventArgs` lifecycle events, full keyboard editing equivalents, ARIA treegrid + screen-reader schedule table alternative, SVG/PNG/CSV/JSON export, and semantic `--mj-*` design tokens. Migrates `@memberjunction/ng-tasks` to `<mj-gantt-chart>` and drops `dhtmlx-gantt` from `MJExplorer` and `ng-explorer-app`.
- 907d321: Disable AG Grid per-column client-side filters by default (with opt-in `showColumnFilters`), add declarative L0-L3 expandable Master-Detail rows with dynamic ResizeObserver auto-height, UUID cycle-safe recursive nesting, Grid Property Sheet smart presets and `UserInfoEngine` first-time discovery, and add the DEV-only runtime visual L0-L5 Layer X-Ray overlay (`?mjLayerXRay=1` / `Ctrl+Shift+L`).
- d3afc3d: S16 UX L0–L5 final QA polish, accessibility fixes, and regression test coverage:
  - **`@memberjunction/display-react`:** Rendered viewport-derived `GanttChart` time-axis header ticks (keeping month+day labels for short Fit All ranges via `includeYear = stepDays >= 60` so labels remain unique), added `role="row"`/`role="gridcell"` semantics in `CalendarDisplay` and `GanttChart`, suppressed Cartesian axis rails on pie/donut `ChartDisplay`, improved WCAG 2.1 AA semantics/truncation across display widgets, and added corresponding unit tests.
  - **`@memberjunction/display-core`:** Updated semantic contrast tokens in `display-tokens.css`.
  - **`@memberjunction/ng-gantt`:** Widened default grid/owner columns, added label halos, moved the `TODAY` indicator behind bars/labels, and improved treegrid semantics and contrast.
  - **`@memberjunction/ng-entity-viewer` & `@memberjunction/ng-query-viewer`:** Hardened async reload/save guards, error handling, SQL escaping, and added DOM regression tests (`F-8a`–`F-8e`).
  - **`@memberjunction/ng-bootstrap`, `@memberjunction/ng-bootstrap-lite`, `@memberjunction/server-bootstrap`:** Updated generated `mj-class-registrations.ts` manifests.

- Updated dependencies [6f6c2ac]
- Updated dependencies [e778978]
- Updated dependencies [c4d326f]
- Updated dependencies [e1a17be]
- Updated dependencies [66dc9a0]
- Updated dependencies [0e8dbd5]
- Updated dependencies [61532b0]
- Updated dependencies [326b44a]
- Updated dependencies [5460078]
- Updated dependencies [52f4165]
- Updated dependencies [be9072d]
- Updated dependencies [41dd067]
- Updated dependencies [907d321]
- Updated dependencies [d3afc3d]
- Updated dependencies [617a495]
- Updated dependencies [e041051]
- Updated dependencies [311ef47]
- Updated dependencies [c9d6d34]
  - @memberjunction/display-core@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- Updated dependencies [1e799b1]
- Updated dependencies [19cfc3a]
- Updated dependencies [15b8d88]
  - @memberjunction/global@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [83a7e6a]
  - @memberjunction/global@6.3.0-edge.6

## 6.3.0-edge.5

### Minor Changes

- 8894a30: World-class User Views v2 across all 10 built-in ViewTypes, unified L0/L1 Kanban, Next-Gen Pivot & Chart Studio, Universal Live/Frozen Embeds in MJ Docs/Sheets/Slides, strongly-typed Agent Actions, Just Ask multi-view intelligence, and general-purpose ComponentSpec API documentation:
  - **L0 `@memberjunction/viewing-core`**: Added strongly-typed `ViewDisplayState` config contracts (`*ViewConfigSpec`), `VIEW_TYPE_CONFIG_SCHEMAS`, `ValidateTypedViewConfig()`, `EmbedContractSpec`, Kanban swimlanes/summaries/optimistic move state machine, Pivot multi-level hierarchies/subtotals/`% of Row|Col|Total`/heatmap bounds/matrix export, Chart dual-axis Combo Bar+Line + Scatter OLS trendlines, Calendar continuous multi-day span-bar lane packing & Agenda mode, Timeline Gantt engine, Grid conditional formatting & footer summaries, TagCloud aggregator, Cluster 2D convex hull & k-NN geometry, and Map spatial lasso utilities.
  - **Unified Kanban (`@memberjunction/ng-kanban` + `KanbanViewRenderer`)**: Upgraded `<mj-kanban-board>` with `ng-template` slots, calm-surface stage dots, WIP limits, column summaries, 44px collapsed rails, horizontal collapsible swimlanes, hover multi-select + Shift+click range, keyboard moves, inline quick-add, and cancelable `BeforeCardMove`/`AfterCardMove` (paired with `bizapps-tasks` migration).
  - **Next-Gen Pivot & Chart Studio (`@memberjunction/ng-charts` + `ng-entity-viewer`)**: Added L1 `<mj-combo-chart>` and `<mj-scatter-chart>`, 9-type visual Chart Gallery, floating Studio popover, interactive legend series toggling, PNG/SVG export, Pivot multi-level collapsible hierarchies, Heatmap/Data Bars, Excel/CSV matrix export, collapsible Field Wells drawer, and compact Home Dashboard card mode.
  - **Universal Live & Frozen Embeds (`DocumentLiveBlockEngine` + `@memberjunction/ng-artifacts`)**: Built `<mj-artifact-embed-frame>` and `<mj-universal-embed-picker>` wired into MJ Docs (`/embed` + live blocks), MJ Sheets (floating widgets + Saved View live tables), and MJ Slides (16:9 canvas + auto-freeze in Presentation Mode) with HMAC-signed `ViewTypeID + DisplayState` snapshots, viewer-scoped FLS scrubbing, and cycle protection.
  - **All 7 Remaining ViewTypes (10/10 Registry Coverage) & Unified Gantt**: Registered new `TagCloudViewType` (`<mj-word-cloud>` + drill-down), enabled `Cards` configuration (`SupportsConfiguration: 1`, Magazine/Masonry/Compact + field-role mapping), upgraded Map (floating mode bar, spatial lasso drill-down, geocoding health), Grid (sticky totals footer, conditional formatting, inline quick-add, column pinning, TSV copy), Timeline (unified onto `@memberjunction/ng-gantt` `<mj-gantt-chart>` shared with `bizapps-tasks`, DST-safe drag reschedule, `cursor: pointer`), Calendar (Agenda mode, multi-day spanning bars, `+N more` popover, mini-month, DST-safe drag), and Cluster (convex hulls, semantic labels, 2-sigma outliers, Save Cluster as List).
  - **Metadata-Driven `MJ: View Types.Configuration` Studio & Overview Previews**: Added `ViewType.Configuration` (`NVARCHAR(MAX) NULL`, `JSONType: ViewTypeConfiguration`, SQL Server + PostgreSQL migrations), upgraded `<mj-view-config-panel>` to support unified metadata-driven tab lists, per-tab pluggable `DriverClass` components, full custom prop-sheet takeover (`PropertySheetMode: 'custom'`), non-destructive ViewType switching, and `RequiresVisibleColumns` validation, and replaced hardcoded Data Explorer Overview card motifs with metadata-driven tokenized SVGs sanitized via strict allowlist `SanitizePreviewSvg`.
  - **Actions, Just Ask, Query Builder & Docs**: Added `ViewTypeConfigJson` validation to `Create/Update User View`, added `Get View Type Schema` action, extended `PreviewSmartFilter` Just Ask + Query Builder prompts across all 10 ViewTypes, and published `guides/VIEWING_COMPONENTS_API_GUIDE.md` + updated `guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`.

### Patch Changes

- 8ac2001: Preserve each HTTP request’s timing context during shared compression. Share one input reservation per distinct response, stream oversized responses when a worker is free, and reduce compression effort when both budgets fill. Discard late responses for disconnected clients before hashing or compressing them. Starting or stopping diagnostics no longer cancels dataset loads.

  Reuse columnar JSON for repeated reads of the same protected, frozen result. Check date values on reuse and charge retained payloads against a per-process allowance. Set `cacheSettings.columnarMemoMB` to zero to disable reuse.

  Avoid initializing the Gantt chart after its view has been destroyed.

  Limit list membership reads to the current user’s lists for the selected entity. Batch large selections, reuse list counts, and allow retry after a failed lookup. Detect the Add All limit in one read.

  Skip the changed-row and deleted-ID queries when a stale page or aggregate needs a full refresh. Keep the existing cache check for current clients and incremental refresh for unbounded results.

  Order background scans consistently from the first page, skip unnecessary counts, and preserve the first count for record set progress. Skip the protected-table scan when enforcement is off with empty overrides.

- Updated dependencies [0d6674c]
- Updated dependencies [30e7f45]
- Updated dependencies [7ef1ce4]
- Updated dependencies [7ba0ca6]
  - @memberjunction/global@6.3.0-edge.5

## 6.3.0-edge.4

### Patch Changes

- @memberjunction/global@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- Updated dependencies [00cb061]
- Updated dependencies [09041a8]
  - @memberjunction/global@6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- Updated dependencies [d635ec5]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
  - @memberjunction/global@6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- Updated dependencies [2d938cf]
- Updated dependencies [2b4969f]
- Updated dependencies [6ea73e6]
- Updated dependencies [ce32cbf]
  - @memberjunction/global@6.3.0-edge.1

## 6.3.0-edge.0

### Patch Changes

- Updated dependencies [03bb8b6]
- Updated dependencies [31cc053]
- Updated dependencies [6fd9fb7]
- Updated dependencies [5c4fa7c]
- Updated dependencies [7ace3ee]
- Updated dependencies [c889b72]
  - @memberjunction/global@6.3.0-edge.0

## 6.2.0

### Patch Changes

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

- Updated dependencies [1419ba7]
- Updated dependencies [709de1a]
- Updated dependencies [dfe40a4]
- Updated dependencies [29b16ee]
- Updated dependencies [81aea34]
- Updated dependencies [59e32e0]
- Updated dependencies [4283a82]
- Updated dependencies [914e6ff]
- Updated dependencies [2274f42]
- Updated dependencies [80905a1]
- Updated dependencies [4ef13d6]
- Updated dependencies [25f7b82]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [4d647e6]
- Updated dependencies [17a4137]
- Updated dependencies [36a3f9e]
- Updated dependencies [5b41d48]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
  - @memberjunction/global@6.2.0

## 6.2.0-edge.8

### Patch Changes

- Updated dependencies [59e32e0]
  - @memberjunction/global@6.2.0-edge.8

## 6.2.0-edge.7

### Patch Changes

- Updated dependencies [1419ba7]
- Updated dependencies [29b16ee]
- Updated dependencies [4283a82]
- Updated dependencies [4ef13d6]
- Updated dependencies [36a3f9e]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
  - @memberjunction/global@6.2.0-edge.7

## 6.2.0-edge.6

### Patch Changes

- Updated dependencies [709de1a]
- Updated dependencies [914e6ff]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [5b41d48]
  - @memberjunction/global@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- Updated dependencies [81aea34]
- Updated dependencies [2274f42]
- Updated dependencies [17a4137]
  - @memberjunction/global@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- Updated dependencies [25f7b82]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
  - @memberjunction/global@6.2.0-edge.4

## 6.2.0-edge.3

### Patch Changes

- Updated dependencies [dfe40a4]
  - @memberjunction/global@6.2.0-edge.3

## 6.2.0-edge.2

### Patch Changes

- Updated dependencies [4d647e6]
  - @memberjunction/global@6.2.0-edge.2

## 6.2.0-edge.1

### Patch Changes

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

- Updated dependencies [80905a1]
  - @memberjunction/global@6.2.0-edge.1

## 6.2.0-edge.0

### Patch Changes

- @memberjunction/global@6.2.0-edge.0

## 6.1.0

### Patch Changes

- b915983: Align the Angular toolchain on the current 21.x patch line: framework packages 21.1.3 → 21.2.22,
  CLI/builders 21.1.3 → 21.2.23, CDK 21.1.3 → 21.2.14, ng-packagr → 21.2.7, PrimeNG 21.1.1 → 21.1.9.

  This is a patch-level move inside the supported Angular 21 LTS line, not a framework migration.
  It closes every open Angular security advisory on the repository — fifteen distinct GHSAs
  (i18n and template-sanitizer XSS bypasses, service-worker header leakage and credential
  stripping, HttpTransferCache cross-request leakage, and formatDate/number-format DoS), all fixed
  in 21.2.19 or earlier — which together accounted for 438 of the 749 open Dependabot alerts.

  Every published `@memberjunction/ng-*` package's `@angular/*` peer range moves from `^21.1.3`
  (or `^21.0.0`) to `^21.2.22`, so consumers must be on at least that patch. The era-6 platform
  manifest in `release-lines.json` records the new pin; era 5 (the certified 5.51 line) is
  unchanged.

  Also moves the exact `@angular/*` runtime pins that 23 libraries carried in `dependencies`
  into caret `peerDependencies` (adding the missing peers on `ng-react`), so a consumer on any
  in-range Angular 21.2.x build gets a single Angular copy instead of a nested second runtime, and
  drops the unused `primeng` peer from `ng-base-forms` (nothing in the repo imports PrimeNG).

- 815b9bc: feat(storage,core,forms): ephemeral staged binary upload pipeline, polymorphic related collections, and file record viewer
  - **Storage & Server**:
    - Implement Tier 2 ephemeral staged raw binary upload pipeline (UploadTokenManager, POST /media/upload-stage, CreateUploadStageToken mutation, UploadStorageFile token consumption).
    - Add single-use cryptographic token security, user identity ownership binding, automated TTL eviction, and memory bounds.
    - Sanitize paths/filenames and add X-Content-Type-Options: nosniff to /media endpoints.
  - **Core & ORM**:
    - Add support for polymorphic IS-A subtypes in RelatedRecordCollection and dirty state preservation across relationship chains.
    - Support IEntityConfiguration and entity hierarchy traversal.
  - **Angular & UI**:
    - Add 3-tier upload pipeline in RecordAttachmentsComponent with real-time wire progress.
    - Add dedicated MJ: Files custom record viewer form component in ng-core-entity-forms.
    - Add attachment count badges to base form container and toolbar.
    - Add ResizeObserver lifecycle handling to Gantt chart and OpenNewEntityRecord in SharedService.

- 05865ea: feat(angular): introduce `@memberjunction/ng-hierarchy-tree` visual hierarchy component and wire 15 core entity form hierarchy panels
  - **`@memberjunction/ng-hierarchy-tree`**: Reusable D3-based interactive visual hierarchy and taxonomy tree component with smooth pan/zoom, dynamic primary key metadata extraction, real-time path search and ancestor branch auto-expansion, subtree focus, cancelable lifecycle events, and `--mj-*` design token theming.
  - **`@memberjunction/ng-core-entity-forms`**: Adds 15 visual hierarchy form panels in the `after-related` slot for self-referencing and category entities in MJ Core (`AI Agent Categories`, `AI Prompt Categories`, `Action Categories`, `Dashboard Categories`, `Query Categories`, `Tags`, `Projects`, `Content Items`, `File Categories`, `List Categories`, `Record Process Categories`, `Skills`, `Template Categories`, `Test Suites`, `User View Categories`).
  - **`@memberjunction/ng-gantt`**: Polish host height layout on `MJGanttChartComponent`.

- 3eeab6d: The left Gantt grid can scroll independently of the timeline, has a splitter to change pane width, and supports user-resized columns. Callers get GridWidth / ColumnWidths inputs and Before/After resize events.
- c83f0d3: Gantt and Kanban emit double-click so host surfaces can open the underlying entity record without fighting DHTMLX's default lightbox.
- 01dd00c: Map DHTMLX `--dhx-gantt-*` theme variables onto MJ semantic tokens so the chart follows light/dark and white-label automatically.
- 5d29ece: Show the full Gantt item name on hover. DHTMLX column-border resize is PRO-only in the community build; tooltips cover truncated Name cells and bars.
- af0e32d: Expose DHTMLX timeline zoom on `<mj-gantt-chart>`: named levels (hour→year), ZoomIn/ZoomOut/SetZoomLevel, Ctrl/Cmd+wheel, and cancelable BeforeZoomChange / AfterZoomChange events.
- 394d276: Declare @angular/\* peer dependencies as ranges (^21.1.3) instead of exact pins across all Angular library packages. Peer declarations are compatibility claims, not install instructions: the exact pins falsely claimed incompatibility with every other Angular 21.x build, produced 502 peer-resolution errors under strict pnpm workspaces, and structurally blocked Angular security patches behind a full republish. Installed versions remain pinned by consuming apps and the era platform manifest; dependencies/devDependencies keep their exact pins.
- Updated dependencies [834f8d7]
- Updated dependencies [4586215]
- Updated dependencies [197fdf8]
- Updated dependencies [1940a4d]
- Updated dependencies [a5f92d2]
- Updated dependencies [cefc302]
- Updated dependencies [080f4cd]
- Updated dependencies [be0bdb2]
- Updated dependencies [48ff99f]
- Updated dependencies [23c2521]
- Updated dependencies [f5ec13b]
- Updated dependencies [de343b5]
- Updated dependencies [1bd9674]
- Updated dependencies [7fcdc2d]
  - @memberjunction/global@6.1.0

## 6.1.0-edge.7

### Patch Changes

- Updated dependencies [7fcdc2d]
  - @memberjunction/global@6.1.0-edge.7

## 6.1.0-edge.6

### Patch Changes

- b915983: Align the Angular toolchain on the current 21.x patch line: framework packages 21.1.3 → 21.2.22,
  CLI/builders 21.1.3 → 21.2.23, CDK 21.1.3 → 21.2.14, ng-packagr → 21.2.7, PrimeNG 21.1.1 → 21.1.9.

  This is a patch-level move inside the supported Angular 21 LTS line, not a framework migration.
  It closes every open Angular security advisory on the repository — fifteen distinct GHSAs
  (i18n and template-sanitizer XSS bypasses, service-worker header leakage and credential
  stripping, HttpTransferCache cross-request leakage, and formatDate/number-format DoS), all fixed
  in 21.2.19 or earlier — which together accounted for 438 of the 749 open Dependabot alerts.

  Every published `@memberjunction/ng-*` package's `@angular/*` peer range moves from `^21.1.3`
  (or `^21.0.0`) to `^21.2.22`, so consumers must be on at least that patch. The era-6 platform
  manifest in `release-lines.json` records the new pin; era 5 (the certified 5.51 line) is
  unchanged.

  Also moves the exact `@angular/*` runtime pins that 23 libraries carried in `dependencies`
  into caret `peerDependencies` (adding the missing peers on `ng-react`), so a consumer on any
  in-range Angular 21.2.x build gets a single Angular copy instead of a nested second runtime, and
  drops the unused `primeng` peer from `ng-base-forms` (nothing in the repo imports PrimeNG).

- Updated dependencies [197fdf8]
  - @memberjunction/global@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- Updated dependencies [1940a4d]
- Updated dependencies [23c2521]
  - @memberjunction/global@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- Updated dependencies [4586215]
- Updated dependencies [a5f92d2]
  - @memberjunction/global@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- 815b9bc: feat(storage,core,forms): ephemeral staged binary upload pipeline, polymorphic related collections, and file record viewer
  - **Storage & Server**:
    - Implement Tier 2 ephemeral staged raw binary upload pipeline (UploadTokenManager, POST /media/upload-stage, CreateUploadStageToken mutation, UploadStorageFile token consumption).
    - Add single-use cryptographic token security, user identity ownership binding, automated TTL eviction, and memory bounds.
    - Sanitize paths/filenames and add X-Content-Type-Options: nosniff to /media endpoints.
  - **Core & ORM**:
    - Add support for polymorphic IS-A subtypes in RelatedRecordCollection and dirty state preservation across relationship chains.
    - Support IEntityConfiguration and entity hierarchy traversal.
  - **Angular & UI**:
    - Add 3-tier upload pipeline in RecordAttachmentsComponent with real-time wire progress.
    - Add dedicated MJ: Files custom record viewer form component in ng-core-entity-forms.
    - Add attachment count badges to base form container and toolbar.
    - Add ResizeObserver lifecycle handling to Gantt chart and OpenNewEntityRecord in SharedService.

- 05865ea: feat(angular): introduce `@memberjunction/ng-hierarchy-tree` visual hierarchy component and wire 15 core entity form hierarchy panels
  - **`@memberjunction/ng-hierarchy-tree`**: Reusable D3-based interactive visual hierarchy and taxonomy tree component with smooth pan/zoom, dynamic primary key metadata extraction, real-time path search and ancestor branch auto-expansion, subtree focus, cancelable lifecycle events, and `--mj-*` design token theming.
  - **`@memberjunction/ng-core-entity-forms`**: Adds 15 visual hierarchy form panels in the `after-related` slot for self-referencing and category entities in MJ Core (`AI Agent Categories`, `AI Prompt Categories`, `Action Categories`, `Dashboard Categories`, `Query Categories`, `Tags`, `Projects`, `Content Items`, `File Categories`, `List Categories`, `Record Process Categories`, `Skills`, `Template Categories`, `Test Suites`, `User View Categories`).
  - **`@memberjunction/ng-gantt`**: Polish host height layout on `MJGanttChartComponent`.

- 3eeab6d: The left Gantt grid can scroll independently of the timeline, has a splitter to change pane width, and supports user-resized columns. Callers get GridWidth / ColumnWidths inputs and Before/After resize events.
- c83f0d3: Gantt and Kanban emit double-click so host surfaces can open the underlying entity record without fighting DHTMLX's default lightbox.
- 01dd00c: Map DHTMLX `--dhx-gantt-*` theme variables onto MJ semantic tokens so the chart follows light/dark and white-label automatically.
- 5d29ece: Show the full Gantt item name on hover. DHTMLX column-border resize is PRO-only in the community build; tooltips cover truncated Name cells and bars.
- af0e32d: Expose DHTMLX timeline zoom on `<mj-gantt-chart>`: named levels (hour→year), ZoomIn/ZoomOut/SetZoomLevel, Ctrl/Cmd+wheel, and cancelable BeforeZoomChange / AfterZoomChange events.
- Updated dependencies [834f8d7]
- Updated dependencies [cefc302]
- Updated dependencies [be0bdb2]
- Updated dependencies [f5ec13b]
- Updated dependencies [1bd9674]
  - @memberjunction/global@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- Updated dependencies [080f4cd]
- Updated dependencies [48ff99f]
- Updated dependencies [de343b5]
  - @memberjunction/global@6.1.0-edge.2

## 6.1.0-edge.1

### Patch Changes

- 394d276: Declare @angular/\* peer dependencies as ranges (^21.1.3) instead of exact pins across all Angular library packages. Peer declarations are compatibility claims, not install instructions: the exact pins falsely claimed incompatibility with every other Angular 21.x build, produced 502 peer-resolution errors under strict pnpm workspaces, and structurally blocked Angular security patches behind a full republish. Installed versions remain pinned by consuming apps and the era platform manifest; dependencies/devDependencies keep their exact pins.
  - @memberjunction/global@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- @memberjunction/global@6.1.0-edge.0

## 6.0.0

### Patch Changes

- @memberjunction/global@6.0.0

## 5.51.0

### Patch Changes

- @memberjunction/global@5.51.0

## 5.50.0

### Patch Changes

- @memberjunction/global@5.50.0

## 5.49.0

### Patch Changes

- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [9c07270]
  - @memberjunction/global@5.49.0

## 5.48.0

### Patch Changes

- @memberjunction/global@5.48.0

## 5.47.0

### Patch Changes

- @memberjunction/global@5.47.0

## 5.46.0

### Patch Changes

- @memberjunction/global@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/global@5.45.1

## 5.45.0

### Patch Changes

- Updated dependencies [c1f2d3d]
  - @memberjunction/global@5.45.0

## 5.44.0

### Patch Changes

- Updated dependencies [5396d90]
  - @memberjunction/global@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [9f6aa87]
  - @memberjunction/global@5.43.0

## 5.42.0

### Patch Changes

- Updated dependencies [0fa3cbc]
  - @memberjunction/global@5.42.0

## 5.41.0

### Patch Changes

- @memberjunction/global@5.41.0

## 5.40.2

### Patch Changes

- @memberjunction/global@5.40.2

## 5.40.1

### Patch Changes

- @memberjunction/global@5.40.1

## 5.40.0

### Patch Changes

- @memberjunction/global@5.40.0

## 5.39.0

### Patch Changes

- Updated dependencies [ae74fd5]
  - @memberjunction/global@5.39.0

## 5.38.0

### Patch Changes

- Updated dependencies [30f598d]
- Updated dependencies [3d739a3]
  - @memberjunction/global@5.38.0

## 5.37.0

### Patch Changes

- @memberjunction/global@5.37.0

## 5.36.0

### Patch Changes

- @memberjunction/global@5.36.0

## 5.35.0

### Patch Changes

- Updated dependencies [ac4b9a5]
  - @memberjunction/global@5.35.0

## 5.34.1

### Patch Changes

- @memberjunction/global@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [389d356]
  - @memberjunction/global@5.34.0

## 5.33.0

### Patch Changes

- Updated dependencies [5cc5326]
  - @memberjunction/global@5.33.0

## 5.32.0

### Patch Changes

- @memberjunction/global@5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- Updated dependencies [7ed7a4b]
  - @memberjunction/global@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/global@5.30.1

## 5.30.0

### Patch Changes

- @memberjunction/global@5.30.0

## 5.29.0

### Patch Changes

- @memberjunction/global@5.29.0

## 5.28.0

### Patch Changes

- @memberjunction/global@5.28.0

## 5.27.1

### Patch Changes

- Updated dependencies [d18aa6c]
  - @memberjunction/global@5.27.1

## 5.27.0

### Patch Changes

- @memberjunction/global@5.27.0

## 5.26.0

### Patch Changes

- @memberjunction/global@5.26.0

## 5.25.0

### Patch Changes

- @memberjunction/global@5.25.0

## 5.24.0

### Patch Changes

- @memberjunction/global@5.24.0

## 5.23.0

### Patch Changes

- 5bfe71f: New packages for Gantt and Kanban
- Updated dependencies [247df16]
  - @memberjunction/global@5.23.0
