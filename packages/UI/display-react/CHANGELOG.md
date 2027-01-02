# @memberjunction/display-react

## 6.3.0-edge.9

### Patch Changes

- Updated dependencies [a043941]
- Updated dependencies [ca5e5af]
- Updated dependencies [b744825]
- Updated dependencies [9dac291]
- Updated dependencies [a5054b0]
  - @memberjunction/display-core@6.3.0-edge.9
  - @memberjunction/ui-primitives-core@6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- 6f6c2ac: Upgrade Bulk Edit Studio UX across L0/L1/L2 and Server: grouped per-record Dry-Run Preview cards with human-readable display names and git-short-SHA primary-key fallback pills (`FormatRecordKeyDisplay`), bounded preview sampling (`PreviewLimit`, default 50, clamped 1..200) while signing `PreviewToken` over the full target record set, searchable type-ahead field combobox, fixed `MJ: Record Processes` template saving (`ScopeType = 'Filter'`) with inline status/error feedback and searchable `Load Template` popover, and hardened `BulkEdit.SuggestRules` formula-rule normalization and prompt schema examples.
- e778978: Add the Bulk Operations & Grid Bulk Edit Studio upgrade: AST-safe formula date/string/math/null helpers in `SafeTransformAstEvaluator`, full FLS & provider-scoped lookup hardening in `EntityFieldRules`, zero-migration `Bulk Edit` authorization hierarchy (`metadata/authorizations/.bulk-edit.json`) enforced across `Entity.BulkUpdateField`, `RecordProcess.RunNow`, and new RO-3 operations `Entity.BulkExecuteFieldRules` (dry-run preview with signed confirmation token + audited `MJ: Process Runs` apply) and `BulkEdit.SuggestRules` ("Just Ask for Bulk Edit" AI drafting with server-side AST/FLS validation), plus the shared L0/L1/L2/L1R/Angular Bulk Edit Studio drawer across `@memberjunction/display-core`, `@memberjunction/display-react`, `@memberjunction/viewing-core`, and `@memberjunction/ng-entity-viewer`.
- 326b44a: Holistic security, formatting, lift-and-shift parity, and L0–L5 layering hardening across display, viewing, forms, entity/query viewers, and standards checks.
  - Removed unused pre-release `DrilldownTabsPaneComponent` (`@memberjunction/ng-entity-viewer`) and `LegacyViewRendererBridge` (`@memberjunction/ng-data-viewer`).

- 41dd067: Implement true L0 -> L1 -> thin L1A (Angular) & L1R (React) containment across all 14 display widgets and eliminate L3 split-brain:
  - Lift all 14 production L1 controllers in `@memberjunction/display-core/dom` (real MIT `ag-grid-community` with full-width master-detail rows, `d3` Charts/Graph/Hierarchy `<foreignObject>` cards/Cluster Scatter, `leaflet` OpenStreetMap Map, Pure MJ Gantt, plus lifted `origin/next` Pivot/Cards/Calendar/Timeline/Kanban/TreeView/WordCloud) backed by one shared `--mj-*` token stylesheet (`@memberjunction/display-core/display-widgets.css`).
  - Convert all 15 React `L1R` components (`@memberjunction/display-react`) and all 14 Angular `L1A` packages (`ng-*`) into pure containment shells over `@memberjunction/display-core/dom` with portal / `EmbeddedViewRef` slot projection and synchronous `MJCancellableEventArgs` bridging.
  - Unify `<mj-entity-viewer>` (`DataViewerMode = "always"`, deleting 9 duplicate legacy view renderers) and `<mj-query-viewer>` (removing the hardcoded Grid bypass) onto the exact same `<mj-data-viewer> -> L1A -> L1 -> L0` path; delegate `<mj-tree>` to `<mj-tree-view>`; deduplicate all 5 remaining `viewing-core` engines onto `@memberjunction/display-core`.

### Patch Changes

- c4d326f: Improve shared charts with responsive month and year axes, formatted values, customizable series colors, combo benchmarks and peak labels. Keep pivot headers and totals aligned while scrolling, improve heatmap and data bar readability, and let embedded views hide empty rows and duplicate headings. Avoid overlapping data labels in narrow charts and prevent drilldowns on grouped categories from opening unrelated records.
- e1a17be: Implement WCAG 2.1 AA Display Widget Accessibility Criteria across the L0–L5 display layer (singleton document-scoped live-region announcer, unified roving tabindex, CancelReason announcements, focus survival, forced-colors / reduced-motion / 320px reflow / 44px touch targets CSS, accessible View-as-table & keyboard-action parity across all 13 display widgets + tree, L1A/L1R/L2/L3 host parity, canonical WIDGET_KEYBOARD_MAP docs, and axe-core + Playwright automated accessibility suites).
- 52f4165: Fix multi-row Bulk Edit selection clobbering, add explicit grid Select mode (checkboxes hidden at rest with `allowMultiSelect` prop), preserve page position on bulk mutations via `RefreshInPlace()`, and add server-side `Entity.BulkUpdateField` Remote Operation with graceful `TransactionGroup` fallback.
- 907d321: Disable AG Grid per-column client-side filters by default (with opt-in `showColumnFilters`), add declarative L0-L3 expandable Master-Detail rows with dynamic ResizeObserver auto-height, UUID cycle-safe recursive nesting, Grid Property Sheet smart presets and `UserInfoEngine` first-time discovery, and add the DEV-only runtime visual L0-L5 Layer X-Ray overlay (`?mjLayerXRay=1` / `Ctrl+Shift+L`).
- d3afc3d: S16 UX L0–L5 final QA polish, accessibility fixes, and regression test coverage:
  - **`@memberjunction/display-react`:** Rendered viewport-derived `GanttChart` time-axis header ticks (keeping month+day labels for short Fit All ranges via `includeYear = stepDays >= 60` so labels remain unique), added `role="row"`/`role="gridcell"` semantics in `CalendarDisplay` and `GanttChart`, suppressed Cartesian axis rails on pie/donut `ChartDisplay`, improved WCAG 2.1 AA semantics/truncation across display widgets, and added corresponding unit tests.
  - **`@memberjunction/display-core`:** Updated semantic contrast tokens in `display-tokens.css`.
  - **`@memberjunction/ng-gantt`:** Widened default grid/owner columns, added label halos, moved the `TODAY` indicator behind bars/labels, and improved treegrid semantics and contrast.
  - **`@memberjunction/ng-entity-viewer` & `@memberjunction/ng-query-viewer`:** Hardened async reload/save guards, error handling, SQL escaping, and added DOM regression tests (`F-8a`–`F-8e`).
  - **`@memberjunction/ng-bootstrap`, `@memberjunction/ng-bootstrap-lite`, `@memberjunction/server-bootstrap`:** Updated generated `mj-class-registrations.ts` manifests.

- 8971ded: Add the pure `L1R` `@memberjunction/display-react` package implementing all 13 built-in display modalities (`DataGrid`, `CardGallery`, `KanbanBoard`, `ChartDisplay`, `PivotTable`, `TimelineFeed`, `GanttChart`, `CalendarDisplay`, `MapDisplay`, `ClusterScatter`, `WordCloud`, `GraphDisplay`, `HierarchyTree`) plus `RecordCard` and `TreeView`, powered by `@memberjunction/display-core` with zero MemberJunction runtime dependencies, strict PascalCase props, synchronous `MJCancellableEventArgs`, `forwardRef` imperative handles, WCAG 2.1 AA accessibility, and Gate G3 parity tests.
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
- Updated dependencies [7d98275]
- Updated dependencies [617a495]
- Updated dependencies [e041051]
- Updated dependencies [311ef47]
- Updated dependencies [c9d6d34]
  - @memberjunction/display-core@6.3.0-edge.8
  - @memberjunction/ui-primitives-core@6.3.0-edge.8
