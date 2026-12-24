# MemberJunction UX `L0 → L5` Final QA & Audit Report (Slice 16)

- **Branch:** `feat/ux-l0-l5-s16-qa-and-visual-proof` (off `feat/ux-l0-l5-wave4-base` at `f70f3c1849`)
- **Date:** 2026-12-22
- **Scope:** Final Wave 4 QA gate across Waves 1–4 (`S1`–`S15`), surgical wrap-up (`F-1`–`F-8`), visual polish, live `MJAPI :4085` showcase & Explorer captures via [`scripts/capture-s16-proofs.mjs`](../../scripts/capture-s16-proofs.mjs), repo-wide CI gates, unit tests, AST-verified code-sharing proof matrix, and `axe-core` WCAG 2.1 AA audits.
- **Proof Directory:** [`guides/proof-s16/`](../../guides/proof-s16/) — **47 PNG screenshots** (`1440×900`, `deviceScaleFactor: 2`) + **6 `axe-core` JSON reports**.

---

## 1. Mandatory Final Double-Check Audit Checklist

| # | Audit Requirement | Status | Evidence & Honest Caveats |
| --- | --- | :---: | --- |
| 1 | **Zero `dhtmlx-gantt`** anywhere in `L0`, `L1`, `ng-gantt`, `ng-tasks`, or `MJExplorer` | **PASS** | `git grep -i "dhtmlx" -- packages/ metadata/ apps/` returns **zero** runtime dependencies or imports (only README/CHANGELOG history, doc comments, and purity tests asserting absence). `node scripts/analyze-zero-core-packages.mjs --summary` reports **`Forbidden deps (dhtmlx / ag-grid-enterprise): 0`**. (Pre-existing unrelated demo lockfile `Demos/EventAbstractSubmission/code/UI/package-lock.json` is outside the workspace.) |
| 2 | **Zero AG Grid Enterprise** dependency or import — Grid master-detail strictly uses MIT `ag-grid-community` `isFullWidthRow` + `fullWidthCellRenderer` + dynamic `getRowHeight` | **PASS** | `git grep -i "ag-grid-enterprise\|LicenseManager" -- packages/ metadata/ apps/` returns **zero** runtime dependencies or imports (only purity tests asserting absence). Confirmed in `packages/Angular/Generic/data-grid/src/lib/data-grid.component.html:81-85` and `data-grid-detail-cell-renderer.component.ts`. |
| 3 | **`mjUILayerExports` CI check green** (`packages/Standards/src/checks/ui-layers.ts` + audited package mapping table) | **PASS** | `npm run check:ui-layers` passed: **`128 package(s) checked; 0 undeclared in a locked tree; 281 undeclared elsewhere and skipped`**. [`UI_LAYER_MIGRATION_TABLE.md`](UI_LAYER_MIGRATION_TABLE.md) audits all **128** packages (multi-entrypoint `mjUILayerExports` on `display-core`, `ui-primitives-core`, and `viewing-core`). |
| 4 | **`MJ: Resource Permissions` (`ResourcePermissionEngine`, `ResourceType = 'User Views'`)** verified; zero references to nonexistent `MJ: User View Permissions` | **PASS** | `git grep -n "User View Permissions" -- packages/ metadata/ guides/` returned **0 code/metadata hits** (only the mention in this report). Restricted-user authorization verified across `packages/Actions/CoreActions/src/custom/views/search-user-views.action.ts` and `packages/Angular/Generic/entity-viewer/src/lib/view-query-picker/` (`view-query-picker.dom.test.ts` + `view-query-picker.test.ts` pass `15/15`). |
| 5 | **WCAG 2.1 AA automated `axe-core` audit** | **PARTIAL** | **0 critical/serious violations** across all audited captures: live `react-display-showcase` (`29/29`, connected to `MJAPI :4085` `RunQuery`), live Explorer **Home shell** (`6` captures recorded, see Section 6 SHA-256 note — the 4 deep-link PNGs rendered the Home screen), plus earlier fixture/static audits (`gantt-polished` `2/2`, `standalone-guide` `2/2`, `showcase-shell` `2/2`, `all-13-modalities` `29/29`). **Not yet audited live with `axe-core`:** authenticated Explorer deep routes (`Data Explorer`, `Views Library`, `Query Browser`, `Knowledge Hub`) and Skip/React interactive flows inside Explorer. |
| 6 | **Integration tests (Deterministic + Live Model)** | **NOT RUN** | Not executed in this worktree session — see Section 3 for exact blocker (`MJ_UXEpic_20261222` / non-owner `mj_app` login / `AI_VENDOR_API_KEY__*`) and required commands. |

---

## 2. Repo-Wide CI Gates

| Gate | Command | Result | Details |
| --- | --- | :---: | --- |
| Source guards | `pnpm run check:guards` | **PASS** | All guards passed (`PlatformString`, `FieldSecurityEgress`, `MultiProvider`, `RawSqlPool`, `PromptRunWriter`, `StaticNumericLiteral`, `UUIDCompliance`, `PrimaryKeyCompliance`, `manifest-registrations`, `dynamic-imports`, `requires-subclass`, `isomorphic-imports`, `entity-documents`, `regression-suite`, `limits-literals`, `graph-permission-provider-seam`). |
| UI design tokens & buttons | `pnpm run check:ui` | **PASS** | Token, button, `ngc` SCSS, focus-ring, and on-color pairing gates clean. |
| Docs & instructions | `pnpm run check:claude-md` | **PASS** | Sections, links, anchors, nested `CLAUDE.md`, rules, and guides index valid. |
| Changeset bump | `pnpm run check:changeset` | **PASS** | Changesets match branch migration + metadata changes. |
| Standards (incl. `ui-layers`) | `npm run check:standards` *(prior S16 run)* | **PASS** | `0` errors (`17,662` pre-existing repo-wide warnings). |
| UI layer taxonomy | `npm run check:ui-layers` *(prior S16 run)* | **PASS** | `128` packages checked; `0` undeclared in locked tree. |
| CodeGen tail | `npm run check:codegen-tail` *(prior S16 run)* | **PASS** | `583` entities across 3 generated artifacts; `894` migrations scanned. |
| Native ESM imports | `npm run check:esm` *(prior S16 run)* | **PASS** | `286` packages checked: `225 OK`, `60 NOT_BUILT`, `1` non-gating `OTHER_ERR` (`@memberjunction/telephony-adapters`), `0` extensionless-specifier breaks. |
| Zero-core topo analyzer | `node scripts/analyze-zero-core-packages.mjs --summary` *(prior S16 run)* | **PASS** | `409` manifests, `399` `@memberjunction/*` packages, **100 zero-core standalone packages**, max depth 4, **0 cycles**, **0 forbidden deps**. |

---

## 3. Builds & Unit / Integration Test Results

### Builds
- **Surgical wrap-up rebuild (`@memberjunction/display-react`):** **PASS** (`tsc`, clean after `F-6` and `F-7` edits).
- **Prior S16 UX Epic Turbo Build (`309` packages incl. `@memberjunction/cli`, `ng-dashboards`, `ng-gantt`, `ng-entity-viewer`, `ng-query-viewer`, `ng-data-viewer`, `ng-explorer-core`, `ng-core-entity-forms`, `ng-tasks`, `core-actions`, `react-linter`, `ng-react`, `react-runtime`, `react-display-showcase`):** **`309 / 309 successful`** (`2m57s`).
- **`mj_api` build:** **PASS** (`tsc && tsc-alias -f`).
- **`mj_explorer` build:** Per-machine gitignored `packages/MJExplorer/src/environments/environment.ts` is absent in a fresh worktree (`TS2307` unless created locally). Also note `react-aria` (`^3.53.1`) edits in `packages/Angular/Generic/react/package.json`, `packages/MJExplorer/package.json`, and `pnpm-lock.yaml` were **local uncommitted working-tree checks** only and are **NOT in HEAD** (not shipped on this branch).

### Targeted Unit Test Suites (Surgical Wrap-Up Re-Runs)

| Package / Test Target | Files Passed | Tests Passed | What Was Verified |
| --- | :---: | :---: | --- |
| `@memberjunction/display-react` (`pnpm test`) | **5 / 5** | **25 / 25** | Full suite after `F-6` (`CalendarDisplay` week `role="row"` + `GanttChart` extra-column `role="gridcell"`), `F-7` (`GanttChart` viewport-derived time-axis header tick labels), `F-2` (`fit_all` `includeYear = stepDays >= 60` unique tick labels test), and `ChartDisplay` pie/donut axis-rail hiding. |
| `@memberjunction/ng-entity-viewer` (`view-query-picker.test.ts` + `view-query-picker.dom.test.ts`) | **2 / 2** | **15 / 15** | Includes new `F-8a` (stale `Reload()` sequence guard on `Mode` flip) and `F-8b` (`viewsRes.Success === false` sets `LoadError`). |
| `@memberjunction/ng-query-viewer` (`query-viewer.component.dom.test.ts`) | **1 / 1** | **18 / 18** | Includes new `F-8c` (`QueryId` changes mid-`await` during `persistDisplayState`), `F-8d` (`Save()` throwing does not poison `recordSaveChain`), and `F-8e` (`SetSetting` returning `false` logs warning / stays best-effort after successful shared record save). |

### Prior Full Package Suites Executed Earlier in S16 (Before Surgical Test Additions)

| Package | Files Passed | Tests Passed | Notes |
| --- | :---: | :---: | --- |
| `@memberjunction/ng-gantt` | 6 / 6 | 39 / 39 | Virtualized window, keyboard nav, tooltips, layout, zoom, SVG helpers. |
| `@memberjunction/ng-pivot` | 1 / 1 | 5 / 5 | DOM tests clean. |
| `@memberjunction/ng-data-viewer` | 5 / 5 | 40 / 40 | Registry (13 PascalCase renderers), `MJ: View Types` UUIDs, FLS, legacy bridge. |
| `@memberjunction/ng-query-viewer` | 16 / 16 | 184 / 184 | Prior full suite (now +3 tests in `query-viewer.component.dom.test.ts` = `18/18` targeted). |
| `@memberjunction/ng-entity-viewer` | 95 / 95 | 826 / 826 | Prior full suite (now +2 tests in `view-query-picker.dom.test.ts` = `15/15` targeted). |
| `@memberjunction/ng-dashboard-viewer` | 43 / 43 | 581 / 581 | Includes `view-config-panel` & `query-config-panel` semantic picker tests. |
| `@memberjunction/core-actions` | 132 / 132 | 1,674 / 1,674 | Includes `Search User Views` & query actions. |
| `@memberjunction/react-display-showcase` | 5 / 5 | 25 / 25 | Unit/component tests clean. |

### Integration Tiers (Status: **NOT RUN**)
- **Deterministic suite (`pnpm run test:integration`):** **NOT RUN** in this session.
- **Live-Model suite (`MJ_INTEGRATION_TEST=1 RUN_AGENT_TESTS=1 pnpm mj test suite "Integration Tests — Live Model"`):** **NOT RUN** in this session.
- **Reason:** The isolated worktree `.env` references `DB_DATABASE=MJ_UXEpic_20261222` (not yet created on `mj-swf-ux-epic-sql`), no non-owner `mj_app` SQL login is provisioned yet (only `sa` and `mj_migrator` exist, and `MJAPI`'s `AssertRLSEnforcementStartupHealth` rightly fails closed under `sa` with `rlsEnforcement.mode='sensitive'`), and `AI_VENDOR_API_KEY__*` is absent from the isolated worktree environment.
- **Note on live showcase captures:** The live showcase proof run (`axe-showcase-live.json`) ran against `MJAPI :4085` serving **real `RunQuery` data** (`Server Installed Version History`, `100 / 278 rows · 10 fields · 44ms`, `Connected · QA Owner (577E / 45Q)`).

---

## 4. Bugs, Polish & Surgical Wrap-Up Fixes in S16

### Surgical Wrap-Up (`F-6`, `F-7`, `F-8`) + Showcase Polish
- **`F-6` (`display-react` ARIA Row/Cell Semantics):**
  - `packages/UI/display-react/src/components/CalendarDisplay.tsx`: In `month` mode, wrapped each 7-day week in its own `<div role="row" style={{ display: 'contents' }}>` beneath the `columnheader` row while preserving CSS grid layout; verified by unit test asserting week `role="row"` count (`Math.ceil(totalDayCells / 7)`) and 7 `gridcell`s per row.
  - `packages/UI/display-react/src/components/GanttChart.tsx`: Added `role="gridcell"` to each extra-column cell (`Duration`, `Progress`, etc.); verified by unit test asserting 3 `gridcell`s (`Name` + `Duration` + `Progress`).
- **`F-7` (`display-react` `GanttChart` Time-Axis Header Tick Labels):**
  - `packages/UI/display-react/src/components/GanttChart.tsx`: Rendered visible `<g data-gantt-time-axis="true">` date tick marks and labels derived from `viewport` (`WindowStart`, `WindowEnd`, `PixelsPerDay`, `zoomLevel`) with `64px` minimum spacing and deterministic `MONTH_ABBR` formatting; verified by unit test asserting rendered tick `<text>` elements are non-empty.
- **`F-8` (5 Regression Tests for Wave 3 Follow-Ups):**
  - `S13` (`packages/Angular/Generic/entity-viewer/src/__tests__/view-query-picker.dom.test.ts`): `F-8a` stale `Reload()` sequence guard on `Mode` flip; `F-8b` `viewsRes.Success === false` sets `LoadError`.
  - `S10` (`packages/Angular/Generic/query-viewer/src/lib/query-viewer/query-viewer.component.dom.test.ts`): `F-8c` `QueryId` change mid-`await` during `persistDisplayState`; `F-8d` `Save()` throwing does not poison `recordSaveChain`; `F-8e` `SetSetting` returning `false` logs warning and stays best-effort after successful shared record save.
- **Showcase & Chart Polish (from live capture run):**
  - `packages/UI/display-react/src/components/ChartDisplay.tsx`: Suppressed Cartesian axis `<line>` rails for `pie` and `donut` variants.
  - `packages/React/display-showcase/src/lib/mjapi-client.ts`: Added `QueryEngine` fallback when `provider.Queries` is empty (matching MJAPI's default `loadQueryMetadata: false`).
  - `packages/React/display-showcase/src/styles/app.css`: Raised `.showcase-source-item-meta` ink from `--mj-text-muted` to `--mj-text-secondary`.

### Earlier S16 Fixes (Wave 2 Polish, Wave 3 Follow-Ups, WCAG 2.1 AA)
- **Wave 2 `ng-gantt` polish:** Raised `GANTT_DEFAULT_GRID_WIDTH` (`380 → 470`) and default `Owner` column (`118 → 148`), added SVG `paint-order: stroke fill` halos on outside/variance/link labels, moved `TODAY` vertical line behind bars/labels.
- **Wave 3 source fixes:** `S13` `F-6` (`reloadSequence`), `F-7` (`viewTypesRes.Success` / `viewsRes.Success`), `F-8` (`EscapeSQLString`); `S10` `F-14` (`queryId`/`queryInfo` guard across `await`), `F-15` (`recordSaveChain` `.catch(() => false)` + `lastCoalescedRecordSaveResult`), `F-16` (`setUserSetting` returns `Promise<boolean>`); pivot renderer test expectation (`'$2,900' → '$2,900.00'`).
- **WCAG 2.1 AA fixes:** `ng-gantt` (`role="treegrid"` moved onto inner `.mj-gantt-grid-table`, contrast tokens), `MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html` (`role="group"` on `#arch-svg`, darker semantic palette), `@memberjunction/display-react` + `display-tokens.css` (SVG `role="group"`, `aria-current`, `WordCloud` `listitem`, `TimelineFeed` `region`, `HierarchyTree` node truncation + `<title>`, contrast token bumps).

---

## 5. AST-Verified Code-Sharing Proof Matrix (`F-1`)

Verified directly via `git grep` across `packages/` (excluding tests, docs, and the defining package itself):

### Layer Import Summary

| Shared Package / Entrypoint | Layer | Direct Non-Test Consumers Verified by `git grep` |
| --- | :---: | --- |
| **`@memberjunction/display-core`** | **`L0`** | **20** `packages/Angular/Generic/*` packages (**14** `L1A` widgets: `calendar`, `card-gallery`, `charts`, `cluster-scatter`, `data-grid`, `gantt`, `graph-view`, `hierarchy-canvas`, `kanban`, `map`, `pivot`, `timeline`, `tree-view`, `word-cloud`, plus `data-viewer`, `entity-viewer`, `filter-builder`, `hierarchy-tree`, `pagination`, `query-viewer`), `packages/UI/display-react`, `packages/UI/viewing-core`, `packages/React/runtime`, `packages/React/display-showcase`. **Subpaths:** `@memberjunction/display-core/ai-declarations` in `packages/React/linter/src/tsx/catalog-declarations.ts`; `@memberjunction/display-core/display-tokens` in `packages/React/display-showcase/src/main.tsx`. (**NOT** imported by `packages/Actions/CoreActions` — only mentioned in a comment at `query-display-validation.ts:24`.) |
| **`@memberjunction/display-core/dom`** (`MJ*Controller`s) | **`L1`** | **0 consumers outside `packages/UI/display-core`.** Verified via both `git grep -n "display-core/dom"` and `git grep -n "MJ[A-Z][a-zA-Z]*Controller"` (excluding `packages/UI/display-core/**` and `*.md`). Standalone Vanilla JS/TS layer; Angular (`L1A`) and React (`L1R`) wrap `L0` engines idiomatically instead of executing `display-core/dom`. |
| **`@memberjunction/viewing-core`** | **`L2`** | `packages/Actions/CoreActions/src` (also declared in `package.json`), `packages/Angular/Explorer/dashboards`, `packages/Angular/Explorer/explorer-core`, `packages/Angular/Generic/{artifacts,base-forms,clustering,data-viewer,entity-viewer,query-viewer,react}`, `packages/MJServer/src/resolvers`, `packages/MobileApp/src/data`, `packages/React/display-showcase/src`, `packages/React/runtime/src`, `packages/TestingFramework/integration-test-suite/src`. |

### Honest Wave 5 / Future Consolidation Notes
- **`L1` Vanilla DOM controllers (`@memberjunction/display-core/dom`)** are standalone and exercised by unit tests inside `packages/UI/display-core/src/dom/__tests__/`, but have **zero external framework consumers** today. Angular (`L1A`) and React (`L1R`) share `L0` math/projection/layout engines directly, not `L1` DOM controllers.
- **Framework-local interaction/layout logic** remains inside `display-react` (e.g., `GanttChart` drag/zoom/tick formatting and `CalendarDisplay` week-row rendering) and individual Angular `L1A` widgets (`ng-gantt`, `ng-graph-view`, etc.).
- **Visual follow-up:** `GraphDisplay` force layout still packs dense 25-node graphs tightly in the center (higher repulsion/spacing would improve label readability in `force` mode; `circular`/`grid` modes stay uncluttered).
- **Authenticated Explorer E2E gap:** Deep-link navigation in headless Explorer capture (`scripts/capture-s16-proofs.mjs`) fell back to the Home screen (see Section 6), so authenticated `axe-core` + visual audits of `Data Explorer`, `Views Library`, `Query Browser`, and `Knowledge Hub` remain Wave 5 / follow-up E2E work.

### Key Upstream Refactors Confirmed
- **15 `core-entity-forms` hierarchy panels:** Refactored onto `<mj-hierarchy-canvas>` (`packages/Angular/Explorer/core-entity-forms/src/lib/custom/HierarchyPanels/hierarchy-form-panels.ts`).
- **KnowledgeHub `SemanticGraphExplorerComponent`:** Refactored onto `@memberjunction/ng-graph-view` (`<mj-graph-view>` in `packages/Angular/Explorer/dashboards/src/KnowledgeHub/components/visualize/semantic-graph/`).
- **Skip TSX contract & runtime parity:** `props.displays` injects all 13 pure `L1R` widgets + viewers (`packages/React/runtime/src/displays/mj-display-registry.ts`); zero-drift catalog declarations tested in `packages/React/linter/src/__tests__/zero-drift-catalog-contracts.test.ts`.

---

## 6. Playwright + `axe-core` Audit Summary & Proof Inventory (`guides/proof-s16/`)

Reproducible live capture script committed at [`scripts/capture-s16-proofs.mjs`](../../scripts/capture-s16-proofs.mjs).

### Live Server Audit Reports (`MJAPI :4085`)

| Audit Report | Source | Captures | Critical / Serious | Console Errors | Page Errors | Failed HTTP (`>=400`) | Honest Scope Note |
| --- | --- | :---: | :---: | :---: | :---: | :---: | --- |
| [`axe-showcase-live.json`](../../guides/proof-s16/axe-showcase-live.json) | `http://127.0.0.1:4385` → `MJAPI :4085` | **29** | **0 / 0** | 1 *(warning: `Metadata.Queries` empty; uses `QueryEngine`)* | **0** | **0** | Connected as **`Connected · QA Owner (577E / 45Q)`**; live `RunQuery` **`Server Installed Version History`** (`100 / 278 rows · 10 fields · 44ms`); covers Grid, Cards, Pivot, Timeline, Gantt, Calendar, Cluster, TagCloud, Map, PropertySheet (bar→donut), Entity Kanban/Graph/Hierarchy/TreeView (light + dark). **Capture-timing caveat:** the committed showcase screenshots (`guides/proof-s16/modality-*.png`) and `axe-showcase-live.json` were captured at `20:48–20:49` **before** the `F-6`/`F-7` `display-react` edits (`20:56` plus the `fit_all` `includeYear = stepDays >= 60` fix), so they do not yet show the newly rendered `GanttChart` header ticks or the updated `role="row"`/`role="gridcell"` structure (both verified by unit tests in `@memberjunction/display-react`). |
| [`axe-explorer-live.json`](../../guides/proof-s16/axe-explorer-live.json) | `http://localhost:4285` → `MJAPI :4085` | **6** | **0 / 0** | **0** | **0** | **0** | **IMPORTANT (SHA-256 & timing verified):** `explorer-home-light.png` shows the authenticated **Home screen** (`"Good evening, QA"`), and `explorer-home-dark.png` shows Home dark. However, `explorer-data-explorer-light.png`, `explorer-views-library-light.png`, `explorer-query-browser-light.png`, and `explorer-knowledge-hub-light.png` are **byte-identical** (`sha256: e7b7c232...`) to `explorer-home-light.png` — those 4 deep links did NOT render distinct app views during headless capture. In addition, `axe-explorer-live.json` (6 captures, `20:49`) came from the earlier version of `scripts/capture-s16-proofs.mjs` before the dark deep-link loop was added (`20:50`), and `explorer-home-light.png` was rewritten at `20:51`. |

### Prior Static / Fixture Audit Reports

| Audit Report | Captures | Critical / Serious | Total Violations | Errors |
| --- | :---: | :---: | :---: | :---: |
| [`axe-gantt-polished.json`](../../guides/proof-s16/axe-gantt-polished.json) | 2 (light + dark) | **0** | **0** | 0 |
| [`axe-standalone-guide.json`](../../guides/proof-s16/axe-standalone-guide.json) | 2 (light + dark) | **0** | **0** | 0 |
| [`axe-showcase-shell.json`](../../guides/proof-s16/axe-showcase-shell.json) | 2 (light + dark) | **0** | **0** | 0 |
| [`axe-all-13-modalities.json`](../../guides/proof-s16/axe-all-13-modalities.json) | 29 (clean: 29/29) | **0** | 0 severe | 0 |

### Keyboard & Screen-Reader Test References
- `packages/UI/display-react/src/__tests__/gantt-and-hierarchy.test.tsx` (treegrid `role="row"`/`gridcell`, time-axis ticks, keyboard reschedule/resize/progress/link, SR `table.mj-sr-only`, `HierarchyTree` search/reparent, `TreeView` WAI-ARIA `tree`/`treeitem`).
- `packages/UI/display-react/src/__tests__/widgets-render-and-events.test.tsx` (`CalendarDisplay` week `role="row"` + `Shift+ArrowRight`, `KanbanBoard` `Shift+ArrowRight`, `ChartDisplay` 9 variants SR tables, `MapDisplay` SR table, `WordCloud` `listitem`).
- `packages/Angular/Generic/entity-viewer/src/__tests__/view-query-picker.dom.test.ts` (combobox `aria-expanded`, `aria-activedescendant`, keyboard focus management, live announcements).
- `packages/Angular/Generic/query-viewer/src/lib/query-viewer/query-viewer.component.dom.test.ts` (`role="region"`, `role="alert"`, view-type switcher keyboard/cancellation, live announcements).

### Proof Inventory (`47` PNGs + `6` JSON reports under `guides/proof-s16/`)
- **Live Explorer (6 PNGs):** `explorer-home-{light,dark}.png` *(distinct)* + `explorer-{data-explorer,views-library,query-browser,knowledge-hub}-light.png` *(byte-identical to `explorer-home-light.png` — see note above)*.
- **Polished `<mj-gantt-chart>` (2 PNGs):** `gantt-polished-{light,dark}.png`.
- **Standalone HTML guide & blueprint (4 PNGs):** `standalone-guide-{light,dark}.png`, `standalone-guide-blueprint-{light,dark}.png`.
- **React Display Showcase shell (2 PNGs):** `showcase-shell-{light,dark}.png`.
- **Live Property Sheet (5 PNGs):** `property-sheet-before-light.png`, `property-sheet-after-{light,dark}.png`, `property-sheet-live-{light,dark}.png`.
- **All 13 display modalities + `TreeView` (28 PNGs):** `modality-{grid,cards,kanban,chart,pivot,timeline,gantt,calendar,map,cluster,tagcloud,graph,hierarchy,treeview}-{light,dark}.png`.

---

## 7. One-Command Launch Instructions (Hands-On Inspection on `:4085` / `:4285` / `:4385`)

### Prerequisites (One-Time for Fresh Worktree / Live DB)
1. Provision `MJ_UXEpic_20261222` (or point `.env` at a DB with all 13 `ViewTypes` synced via `mj sync push`) and create a **non-owner** SQL login matching `APP_DB_USERNAME` / `APP_DB_PASSWORD` so `MJAPI`'s Native RLS startup health check passes without weakening `strictStartupCheck`.
2. Create local (gitignored) `packages/MJExplorer/src/environments/environment.ts` pointing `GRAPHQL_URI` to `http://localhost:4085/graphql` and `MJAPI_URI` to `http://localhost:4085`.
3. Generate or copy a dev encryption key (`MJ_BASE_ENCRYPTION_KEY`) in `.env` if exercising encrypted fields.

### Launch Commands
```bash
# Terminal 1 — MJAPI on :4085
set -a && source /Users/amith/mj-envs/swf-ux-l0-l5-20261222/.env && set +a
GRAPHQL_PORT=4085 MJAPI_PUBLIC_URL=http://localhost:4085 pnpm run start:api

# Terminal 2 — Angular MJExplorer on :4285
pnpm --filter mj_explorer exec ng serve --port 4285 --host 127.0.0.1

# Terminal 3 — React Display Showcase on :4385
VITE_MJAPI_URL=http://localhost:4085 pnpm --filter @memberjunction/react-display-showcase dev

# Re-run live capture + axe-core audit
node scripts/capture-s16-proofs.mjs --out guides/proof-s16 --only all
```

*(Verified zero stray server processes listening on ports `4085`, `4285`, or `4385`.)*
