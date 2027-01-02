# @memberjunction/ui-primitives-core

## 6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- 5460078: Integrate L1R/L2R/L3R React & Skip TSX display support: auto-inject `props.primitives` and `props.displays` (all 13 pure display widgets plus `DataViewer`, `UserViewViewer`, and `QueryViewer`) across in-realm and iframe sandboxes, add `utilities.queries`, `utilities.views.SearchViews`, and policy-gated in-realm `utilities.ops` mirrored through `BridgeHostDispatcher` with FLS enforcement, derive TSX Gate G8 contracts directly from `ui-primitives-core` and `display-core` `ai-declarations.d.ts`, and replace forked generic TSX `user-view-viewer`, `kanban-board`, and `pivot-matrix` implementations with thin wrappers over `props.displays`.

### Patch Changes

- e1a17be: Implement WCAG 2.1 AA Display Widget Accessibility Criteria across the L0–L5 display layer (singleton document-scoped live-region announcer, unified roving tabindex, CancelReason announcements, focus survival, forced-colors / reduced-motion / 320px reflow / 44px touch targets CSS, accessible View-as-table & keyboard-action parity across all 13 display widgets + tree, L1A/L1R/L2/L3 host parity, canonical WIDGET_KEYBOARD_MAP docs, and axe-core + Playwright automated accessibility suites).
- be9072d: Add the canonical L0 event argument hierarchy (`MJEventArgs` and `MJCancellableEventArgs`) to `@memberjunction/ui-primitives-core/core` and introduce the new pure L0 `@memberjunction/display-core` package containing canonical `IDatasetSchema` / `IDisplayConfiguration` contracts, smart defaults, 13-modality availability & validation engines, all 13 framework-free projection/layout engines (including a 100% MJ-owned deterministic CPM Gantt engine, Graph layout engine, and Hierarchy tree layout engine), `--mj-display-*` CSS design tokens, and deterministic catalog gates G1–G7.
- 7d98275: Migrate all 102 legacy `mjUILayer` declarations (`runtime`, `widgets`, `surface`, `shell`) to the canonical `L0`–`L5` framework-suffix taxonomy (`L0`, `L1`, `L1A`, `L1R`, `L1RN`, `L2`, `L2A`, `L3`, `L3A`, `L4A`, `L5A`, `L5R`) based on an explicit dependency and source-import audit (`scripts/audit-ui-layers.mjs` + `plans/archive/UI_LAYER_MIGRATION_TABLE.md`). Adds per-subpath `mjUILayerExports` to `@memberjunction/ui-primitives-core` and updates `UI_LAYERING_GUIDE.md`, `CLAUDE.md`, `AGENTS.md`, and Angular nested guides.

## 6.3.0-edge.7

### Minor Changes

- bdedecb: Add the Guided Tours framework primitive (Phases 0–3) and extract `@memberjunction/graph` as a standalone zero-dependency graph engine.
  - **`@memberjunction/graph`**: Extract generic DAG/state-machine traversal (`IGraphRepository`, `FindEligibleNodes`, `EvaluateOutgoingEdges`, `IsJoinSatisfied`, `DetectCycle`), topological/reachability/dominator algorithms, and pure Sugiyama layered layout (`LayoutGraphNodes`, `RankGraphNodes`, `GraphLayoutBounds`) from `@memberjunction/ai-core-plus` into a standalone L0 package shared by Flow agents, TaskGraph, and Guided Tours.
  - **Guided Tours schema, JSONTypes & Remote Operations**: Add the 14-table Guided Tours schema (`Tour`, `TourVersion`, `TourStep`, `TourStepPath`, `TourStepType`, `TourTrigger`, `TourPrerequisite`, `TourSurface`, `TourSurfaceTour`, `LearningPath`, `LearningPathTour`, `TourRun`, `TourRunStep`, `TourOverride`), strongly typed `Configuration` / `Anchor` / `Completion` / `Goal` / `Prepare` / `LaunchPolicy` / `Definition` `JSONType` interfaces, and 5 `Tours.*` Remote Operations (`RecordEvents`, `EvaluatePredicates`, `GetSurfaceTours`, `ClaimGuestRuns`, `PublishTour`).
  - **`@memberjunction/tours-runtime` & `TourEngine`**: Add the pure TypeScript `TourSession` runtime with pluggable step logic (`Spotlight`, `Action`, `Modal`, `Banner`, `Beacon`, `Choice`, `Media`, `AskAgent`, `EmbeddedComponent`), 13 anchor strategies, 10 completion checks, 7 smart triggers, eligibility & interruption-budget chain, `Visual` / `Verify` / `Recorder` directors, `TourAgentToolkit`, and `TourEngine` client metadata/progress cache with optimistic run overlays.
  - **`@memberjunction/ng-tours` & `<mj-tour-host>` web element**: Add Light DOM tour overlays isolated via `@layer mj-tours-defaults` + `mjt-` classes + `--mj-z-tour-*` tokens, SVG `evenodd` spotlight cutout, `SiblingInertManager` / `TourFocusManager` (including `ArrowLeft`/`ArrowRight` navigation), runtime `ComponentSpec` interactive steps (`<mj-react-component>`), and a two-stage standalone `<mj-tour-host>` custom element (`mj-tours.js` shell + lazy `mj-tours-session.js` + split step chunks).
  - **`@memberjunction/tours-server` & shared embed sessions**: Add `MJTourEntityServer` / `MJTourStepEntityServer` / `MJTourVersionEntityServer` immutability & canonical SHA-256 snapshotting, server predicates, Remote Operations (with automatic initial v1 snapshotting on first run and `UI`-role ownership enforcement), Actions, `TourSurface` (`ts_*`) guest session support in `WidgetSessionService` with RV4 guest-to-user claim and RV5 erasure, 36 core shipped tours (155 steps), 2 interactive `ComponentSpec` tour widgets, 11 learning paths, and deterministic server integration bundle `IT244` (`guided-tours`).
  - **MJ Explorer, Tour Studio, Embedded Sage (`Chrome="bar"`) & `tour-anchors` check**: Integrate `ExplorerTourHost`, shell User Menu Tours & Learning Paths launcher, Omnibar tour search & `"how do I"` signal, 4-tab `TourStudioDashboard`, compact `Chrome="bar"` mode on `<mj-realtime-session-overlay>` & `<mj-realtime-widget>` gated behind `Tours.SageVoiceGuide.Enabled` (default `false`), headless `TourChannel` driving verbs (`highlight`, `selectChoice`, `advanceStep`, `goBack`, `demonstrateStep`) with a 3-tier safety gate, `FormAnchorNavigator`, and the `tour-anchors` static standards check.

### Patch Changes

- aaa781e: Document token/input precedence rules, scale token guardrails (`--mj-control-height-xs` and `--mj-icon-size-<step>`), and grammar summary updates (`bare`, `frameless`, shared vs component-local vocabulary) in `NAMING.md`.

## 6.3.0-edge.6

### Patch Changes

- 77c7987: Share Explorer's client tool dispatcher across chat and realtime. Standard widgets expose scoped navigation and inspection through ComponentUI. Realtime screen and camera indicators follow frame delivery, and shared input requires a live, verified grant. Fix realtime test loading in the xAI and ElevenLabs packages.

## 6.3.0-edge.5

### Minor Changes

- 8d98e72: Implement the Data Explorer Command Studio (Option A) top-level experience, Home in-place multi-dashboard switching & editing, and dashboard rendering performance fixes:
  - Persistent collapsible/resizable left Entity & Schema Explorer rail (`<mj-split-pane>`) across Data Explorer Home and entity views, with instant filtering, `By App` / `Favs` / `A–Z` grouping, pinned views, and workspace shortcuts persisted via `UserInfoEngine`.
  - Redesigned Command Studio Home overview with KPI summary tiles, "Jump Back In — Saved Views" cards with scope filtering and pin persistence, Day-0 onboarding cards, workbench activity, and entity directory, with a consolidated single-row context strip above `<mj-view-workspace>`.
  - New cross-entity Saved Views Library (`UserViewsLibraryResource`) with scope tabs, entity/category/view-type filtering, gallery card and compact table views, preview drawer, `+ New View` entity picker, duplicate/delete actions, URL query-param round-trip, and agent context/tools.
  - Aligned `QueryBrowserResource` with Command Studio page chrome (`<mj-page-layout>`/`<mj-page-header>`/`<mj-page-body>` when standalone; suppressed when embedded in Admin) and wired `Data`, `Views`, `Queries`, and `Lists` into Data Explorer's default application navigation.
  - Consolidated the standalone `Lists` application (`Status: "Deprecated"`) into Data Explorer's `Lists` tab via the new Unified Lists Hub (`ListsHubResource`) with a resizable/collapsible Command Studio left rail persisted via `UserInfoEngine`, URL `?section=...` round-trip, and embedded Command Studio polish across All Lists, Shared With Me, View Refreshes, Set Operations, and Categories.
  - Unified Home dashboard switching & in-place editing: quiet single-gear menu (`Switch Dashboard ▸` 2-column visual icon-tile gallery on desktop / inline drill-in on mobile) listing Default Home, Pinned, and all accessible dashboards; swaps the active Home canvas in-place and persists `HomeApp.ActiveDashboardID` in `UserInfoEngine`; enables inline `Edit Dashboard` (`+ Add Part`, `Properties`, `Cancel`, `Save`) directly on Home for any editable Card Grid or Golden Layout dashboard.
  - Fixed dashboard multi-panel loading bottlenecks & stuck spinners: wrapped `QueryViewerComponent` and `BaseDashboardPart`/`ComponentPartComponent` post-`await` updates in `NgZone.run()` for ES2022 `async/await` + `OnPush`, stopped blocking `RunQuery` on parameter save, added `UserViewEngine`/`QueryEngine` cache-first lookup in `ViewPartComponent`/`QueryPartComponent`, and eliminated the Chart/Pivot initial double-fetch waterfall via `RequiresAllRecords`.
  - Fixed cross-app lazy loading for all 8 built-in compiled `BaseDashboardPart` dashboard widgets (`ActionsSummaryWidget`, `AIAgentActivityWidget`, `DataExplorerEntitiesWidget`, `SchedulingHealthWidget`, `SystemHealthWidget`, `HomeQuickAccessWidget`, `HomePinnedShortcutsWidget`, `HomeNotificationsSummaryWidget`) by passing string-literal keys to `@RegisterClass(BaseDashboardPart, '...')` and regenerating `LAZY_FEATURE_CONFIG` with their `BaseDashboardPart::*` lazy chunk entries.

## 6.3.0-edge.4

### Patch Changes

- eb13b92: Replace `outline: none` with `outline: 2px solid transparent; outline-offset: 2px;` on the five interactive primitive `:focus-visible` rules (`surface`, `row`, `badge`, `card`, `stat-tile`) so keyboard focus rings remain visible in `forced-colors: active` mode while keeping normal-mode `box-shadow` focus rings unchanged. Add a `@media (prefers-reduced-motion: reduce)` rule disabling primitive transitions and add Playwright forced-colors/reduced-motion verification.
- bf49056: Make `packages/Angular/Generic/shared/src/lib/_tokens.scss` the single source of truth for design tokens by moving the 21 missing tokens (`--mj-control-height-xs`, `--mj-icon-size-{xs..xl}`, and `--mj-tone-{neutral,success,warning,error,info}-{bg,text,border}`) into `_tokens.scss` (leaving `--mj-font-family-display` intentionally unset at `:root` — dropping it from `MJ_TOKENS_LIGHT` and the `MJDesignTokenName` union — so container-scoped `--mj-font-family` overrides work), compiling `packages/UI/primitives-core/styles/tokens.css` deterministically from `_tokens.scss` inside `@layer foundation` with Gate G2 drift verification (light status borders now align with Explorer's 500 step and dark status backgrounds with 15% tints), switching `.mj-badge-solid` text to `--mj-text-inverse` and stepping light `--mj-status-{success,warning}-text` to the 800 step (in lockstep with `@memberjunction/theme-engine`) so solid badges and selected-surface status text clear WCAG AA in both light and dark themes, and adding `foundation` to the `@layer` declaration in `@memberjunction/ng-explorer-app` `styles.scss`.
- 51ad63a: Add sized public tokens for `mj-stat-tile` (`padding`, `gap`, `min-height`) and `mj-metric` (`min-height`, compact `xs` `gap`), fix `mj-stat-tile` `min-height` at `md` so public tokens always override size defaults across `xs`, `sm`, `md`, and `lg`, align `mj-stat-tile` `lg` default gap to `--mj-space-4` (16px, matching the core size map instead of falling back to 8px), and stop spreading inner metric CSS variables onto the outer stat-tile host.

## 6.3.0-edge.3

### Patch Changes

- 839ee11: Add `@memberjunction/ui-primitives-core` implementing the framework-agnostic Lego `surface` and `row` core (`ComputeSurfaceProps`, `ComputeRowProps`), publishable `tokens.css`/`primitives.css`, 4-surface tracer bindings (Angular 21, plain Web React, ComponentSpec dedicated `lego` prop, and DOM-free React Native), deterministic catalog generator, and CI Gates G1-G7.
- ab313db: De-brand `@memberjunction/ui-primitives-core` to MJ UI Primitives and rename ComponentSpec host registry APIs to `props.primitives`, `UIPrimitiveRegistry`, `ComponentSpecPrimitiveHostProps`, `CreateUIPrimitiveRegistry`, and `CreateComponentSpecPrimitiveHostProps`.
- 59ab658: Deliver MJ UI Primitives Wave 1 (`badge`, `metric`, `card`, `stat-tile`, `icon`) across pure TypeScript core and all four rendering surfaces (Angular 21, Web React, ComponentSpec `props.primitives`, and DOM-free React Native), export deterministic cross-platform design tokens (`catalog/tokens.json` and `src/core/tokens.ts`), expand Gates G1–G7 with 100% core coverage and Playwright/axe-core verification, and declare `@layer reset, tokens, primitives, components, utilities;` in `@memberjunction/ng-explorer-app`.
- 70f63ab: Rename `--mj-metric-value-size` to `--mj-metric-font-size` before first publish so metric tokens use the `font-size` property word consistently, regenerate the primitive catalog, and make `plans/ui-foundation/NAMING.md` the single authority for the naming vocabulary.
- 7f9fcb8: Add deterministic UI primitives adoption audit script (`scripts/audit-ui-primitives-adoption.mjs`) and headless-CI-safe MobileApp preview verification script (`packages/MobileApp/scripts/verify-mobile-preview.mjs`) with full Vitest unit test coverage and updated package documentation.
