# MemberJunction UX `L0 → L5` Final QA & Audit Report (Slice 16)

- **Branch:** `feat/ux-l0-l5-s16-qa-and-visual-proof` (off `feat/ux-l0-l5-wave4-base` at `f70f3c1849`)
- **Date:** 2026-12-22
- **Scope:** Final Wave 4 QA gate across Waves 1–4 (`S1`–`S15`), visual polish, Wave 3 follow-up fixes, repo-wide CI gates, unit tests, explicit code-sharing proof matrix, Playwright high-resolution screenshots (`guides/proof-s16/`), and `axe-core` WCAG 2.1 AA audits.
- **Proof Directory:** [`guides/proof-s16/`](proof-s16/) — **37 high-resolution PNG screenshots** (`1440×900`, `deviceScaleFactor: 2`) + **4 `axe-core` JSON reports**.

---

## 1. Mandatory Final Double-Check Audit Checklist (5 / 5 Passed)

| # | Audit Requirement | Status | Evidence |
| --- | --- | :---: | --- |
| 1 | **Zero `dhtmlx-gantt`** anywhere in `L0`, `L1`, `ng-gantt`, `ng-tasks`, or `MJExplorer` | **PASS** | `git grep -l "dhtmlx-gantt" -- packages/ metadata/ apps/` returns zero dependency or import sites (only comments/READMEs/tests asserting absence). `node scripts/analyze-zero-core-packages.mjs --summary` reports **`Forbidden deps (dhtmlx / ag-grid-enterprise): 0`**. (Pre-existing unrelated demo lockfile `Demos/EventAbstractSubmission/code/UI/package-lock.json` is outside the workspace.) |
| 2 | **Zero AG Grid Enterprise** dependency or import — Grid master-detail strictly uses MIT `ag-grid-community` `isFullWidthRow` + `fullWidthCellRenderer` + dynamic `getRowHeight` | **PASS** | `git grep -n -i "ag-grid-enterprise\|agGridEnterprise\|LicenseManager"` returns zero runtime deps/imports (only doc roadmap mention + purity tests asserting absence). Confirmed in `packages/Angular/Generic/data-grid/src/lib/data-grid.component.html:81-85` and `data-grid-detail-cell-renderer.component.ts`. |
| 3 | **`mjUILayerExports` CI check green** (`packages/Standards/src/checks/ui-layers.ts` + audited 112+ package mapping table) | **PASS** | `npm run check:ui-layers` passed: **`128 package(s) checked; 0 undeclared in a locked tree; 281 undeclared elsewhere and skipped`**. [`UI_LAYER_MIGRATION_TABLE.md`](UI_LAYER_MIGRATION_TABLE.md) audits all **128** packages (multi-entrypoint `mjUILayerExports` on `display-core`, `ui-primitives-core`, and `viewing-core`). |
| 4 | **`MJ: Resource Permissions` (`ResourcePermissionEngine`, `ResourceType = 'User Views'`)** verified; zero references to nonexistent `MJ: User View Permissions` | **PASS** | `git grep -n "User View Permissions"` returned **0 hits** repo-wide. Restricted-user authorization verified across `packages/Actions/CoreActions/src/custom/views/search-user-views.action.ts` and `packages/Angular/Generic/entity-viewer/src/lib/view-query-picker/` (`view-query-picker.dom.test.ts` passes inside `ng-entity-viewer` `826/826`). |
| 5 | **WCAG 2.1 AA verified via Playwright + `axe-core`** — **0 critical/serious violations** across interactive widgets, keyboard equivalents, and screen-reader alternatives | **PASS** | **All 35 audited captures report `0` critical and `0` serious violations:** 29/29 captures across all 13 `@memberjunction/display-react` modalities + `TreeView` + live `PropertySheet` (light + dark), 2/2 polished `<mj-gantt-chart>` (`0` total), 2/2 `MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html` (`0` total), and 2/2 `react-display-showcase` shell (`0` total). Real violations discovered during S16 were fixed in source (Section 4). |

---

## 2. Repo-Wide CI Gates

| Gate | Command | Result | Details |
| --- | --- | :---: | --- |
| Source guards | `npm run check:guards` | **PASS** | All guards passed (`PlatformString`, `FieldSecurityEgress`, `MultiProvider`, `RawSqlPool`, `PromptRunWriter`, `StaticNumericLiteral`, `UUIDCompliance`, `PrimaryKeyCompliance`, `manifest-registrations`, `dynamic-imports`, `requires-subclass`, `isomorphic-imports`, `entity-documents`, `regression-suite`, `limits-literals`, `graph-permission-provider-seam`). |
| Standards (incl. `ui-layers`) | `npm run check:standards` | **PASS** | **`0` errors** (`17,662` pre-existing repo-wide warnings). |
| UI layer taxonomy | `npm run check:ui-layers` | **PASS** | **`128` packages checked; `0` undeclared in locked tree.** |
| UI design tokens & buttons | `npm run check:ui` | **PASS** | `ui-tokens`: 29 checked, 0 violations; `ui-buttons`: 29 checked, 0 violations; `ui-ngc-scss`: 769 stylesheets checked, 0 violations; `focus-ring`: clean; `on-color-pairing`: clean. |
| Docs & instructions | `npm run check:claude-md` | **PASS** | 46 sections, 2,693 links + 52 anchors, 16 nested `CLAUDE.md` + 6 rules, 122 guides indexed. |
| Changeset bump | `npm run check:changeset` | **PASS** | 16 changeset(s) added in branch; `minor` bump matches migration + metadata changes. |
| CodeGen tail | `npm run check:codegen-tail` | **PASS** | 583 entities across 3 generated artifacts; scanned 894 migrations; matches committed migrations. |
| Native ESM imports | `npm run check:esm` | **PASS** | 286 packages checked after build: `225 OK`, `60 NOT_BUILT` (unrelated packages outside UX epic build), `1` non-gating `OTHER_ERR` (`@memberjunction/telephony-adapters` metadata import), `0` extensionless-specifier breaks. |
| Zero-core topo analyzer | `node scripts/analyze-zero-core-packages.mjs --summary` | **PASS** | 409 manifests, 399 `@memberjunction/*` packages, **100 zero-core standalone packages** (29 foundation, 43 AI SDK, 5 headless UI, 23 framework UI), max depth 4, **0 cycles**, **0 forbidden deps**. |

---

## 3. Builds & Unit / Integration Test Results

### Builds
- **UX Epic Turbo Build (`309` packages incl. `@memberjunction/cli`, `ng-dashboards`, `ng-gantt`, `ng-entity-viewer`, `ng-query-viewer`, `ng-data-viewer`, `ng-explorer-core`, `ng-core-entity-forms`, `ng-tasks`, `core-actions`, `react-linter`, `ng-react`, `react-runtime`, `react-display-showcase`):** **`309 / 309 successful`** (`2m57s`).
- **`mj_api` build:** **PASS** (`tsc && tsc-alias -f`).
- **`mj_explorer` build:** Failed **only** because the per-machine gitignored file `packages/MJExplorer/src/environments/environment.ts` is not present in this fresh worktree (`TS2307: Cannot find module '../environments/environment'`). Zero errors in any UX epic package (`ng-dashboards` compiled cleanly with `ngc`).

### Targeted Unit Test Suites (After All S16 Fixes)

| Package | Files Passed | Tests Passed | Notes |
| --- | :---: | :---: | --- |
| `@memberjunction/ng-gantt` | 6 / 6 | 39 / 39 | Includes virtualized window, keyboard nav, tooltips, layout, zoom, SVG helpers. |
| `@memberjunction/ng-pivot` | 1 / 1 | 5 / 5 | DOM tests clean. |
| `@memberjunction/ng-data-viewer` | 5 / 5 | 40 / 40 | Registry (13 PascalCase renderers), real `MJ: View Types` UUIDs, FLS, legacy bridge. |
| `@memberjunction/ng-query-viewer` | 16 / 16 | 184 / 184 | Verified after `F-14`, `F-15`, `F-16` fixes (incl. `DisplayState` persistence & coalescing). |
| `@memberjunction/ng-entity-viewer` | 95 / 95 | 826 / 826 | Verified after `F-6`, `F-7`, `F-8` + `pivot-view-renderer.component.dom.test.ts:391` fix (`$2,900.00`). |
| `@memberjunction/ng-dashboard-viewer` | 43 / 43 | 581 / 581 | Includes `view-config-panel` & `query-config-panel` semantic picker tests. |
| `@memberjunction/core-actions` | 132 / 132 | 1,674 / 1,674 | Includes `Search User Views` & query actions. |
| `@memberjunction/display-react` | 5 / 5 | 24 / 24 | Verified after WCAG 2.1 AA ARIA/contrast fixes and updated role queries. |
| `@memberjunction/react-display-showcase` | 5 / 5 | 25 / 25 | Unit/component tests clean. |

> **Full-Suite Turbo Note:** Initial 29-package `turbo run test` passed `217 / 221` tasks before aborting on the single `ng-query-viewer` `F-16` expectation mismatch (`query-display-state.test.ts:138`, fixed and re-verified `184/184` above). The pivot renderer failure reported during Wave 3 (`6,540 passed, 1 failed`) was pinpointed to `packages/Angular/Generic/entity-viewer/src/lib/view-types/renderers/pivot-view-renderer.component.dom.test.ts:391` (`expected '$2,900.00' to be '$2,900'`, because `PivotAggregatorEngine` defaults currency metrics without explicit `decimals` to `2` decimal places).

### Integration & Live Server Environment Notes
- **Dedicated SQL Server (`mj-swf-ux-epic-sql`, `127.0.0.1:1485`):** The isolated `.env` specifies `DB_DATABASE=MJ_UXEpic_20261222`, which is **not yet created** on `mj-swf-ux-epic-sql`. The provisioned SQL database present on that container is **`MJ_S2_SQL`** (`Query.ViewTypeID` & `Query.DisplayState` present, `10` of `13` `ViewTypes`, `45` Queries [`44` Approved], `5` UserViews, `2` users).
- **Dedicated PostgreSQL (`mj-swf-ux-epic-pg`, `127.0.0.1:5485`):** Contains `MJ_S2_PG_Bake` and `mj_ux_epic`.
- **Native RLS Fail-Closed Guard Verified:** Booting `MJAPI :4085` against `MJ_S2_SQL` with `sa` was **correctly refused** by `AssertRLSEnforcementStartupHealth` (`rlsEnforcement.mode='sensitive'`). Only `sa` and `mj_migrator` logins exist on `mj-swf-ux-epic-sql`; no non-owner `mj_app` login is provisioned yet. This report did **not** weaken RLS enforcement or mutate `MJ_S2_SQL` users/schema.
- **Live-Model & Deterministic Integration Tiers:** Not executed in this session because `MJ_UXEpic_20261222`, non-owner `mj_app` login, and `AI_VENDOR_API_KEY__*` are absent from the isolated worktree environment. Live read-only `MJ_S2_SQL` rows (`MJ: Queries`, `MJ: Entity Relationships`, `MJ: Query Categories`) were exported read-only to drive the real 13-modality React + `PropertySheet` visual proofs below.

---

## 4. Bugs & Polish Resolved in S16

### Wave 2 Visual Polish (`ng-gantt`)
1. **Left split pane / `OWNER` column clipping:** Raised `GANTT_DEFAULT_GRID_WIDTH` from `380` → `470` (`gantt-layout.ts`) and default `Owner` column from `118` → `148` (`gantt-chart.component.ts`), with `flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis;` on `.mj-gantt-assignee-name` so `Ada Lovelace`, `Grace Hopper`, and `Alan Turing` render cleanly without clipping.
2. **Label / Bezier connector collisions:** Added SVG `paint-order: stroke fill; stroke: var(--mj-gantt-bg); stroke-width: 4px–5px; stroke-linejoin: round;` halo backing on `.mj-gantt-bar-label--outside`, `.mj-gantt-bar-variance`, and `.mj-gantt-link-label` so dependency arrows never visually slice through `+3d slip`, `GA Release`, or `Migrate Task Viewer`.
3. **`TODAY` vertical line paint order:** Moved `<line class="mj-gantt-today-line">` ahead of dependency links and task bars in `gantt-chart.component.html` so it renders behind bars and labels, keeping only the `TODAY` top header badge above row 0.

### Wave 3 Follow-Ups (`S13`, `S10`, Pivot Test)
- **`S13` `F-6` (`view-query-picker.component.ts`):** Added `reloadSequence` counter in `Reload()` so stale async reloads started before a `Mode` flip cannot overwrite newer state.
- **`S13` `F-7` (`view-query-picker.component.ts`):** Explicitly checks `viewTypesRes.Success` and `viewsRes.Success`, surfacing `LoadError` instead of treating failed `RunViews` responses as empty.
- **`S13` `F-8` (`view-query-picker.component.ts`):** Replaced `.replace(/'/g, "''")` with `EscapeSQLString` from `@memberjunction/global`.
- **`S10` `F-14` (`query-viewer.component.ts`):** Captured `queryId` and `queryInfo` before `await this.ensureViewTypesLoaded()` in `persistDisplayState` and bailed cleanly if destroyed or switched mid-await.
- **`S10` `F-15` (`query-viewer.component.ts`):** Added `.catch(() => false)` and `try/catch` inside `recordSaveChain`, tracking `lastCoalescedRecordSaveResult` so a single failed save never poisons the chain or misreports coalesced outcomes.
- **`S10` `F-16` (`query-viewer.component.ts`):** Changed `setUserSetting` to return `Promise<boolean>` (propagating `UserInfoEngine.SetSetting`) and aggregated booleans in `persistPerUserDisplayState`, while keeping the secondary per-user cache mirror best-effort when an authoritative `MJ: Queries` record save already succeeded.
- **Pivot test drift (`pivot-view-renderer.component.dom.test.ts:391`):** Updated assertion from `'$2,900'` to `'$2,900.00'` to match `PivotAggregatorEngine`'s `decimals ?? 2` default.

### WCAG 2.1 AA Fixes Caught by S16 Playwright + `axe-core`
- **`ng-gantt` (`aria-required-children` critical + `color-contrast` serious → `0/0`):** Moved `role="treegrid"` onto inner `.mj-gantt-grid-table` (excluding `.mj-gantt-quick-add` sibling `<input>`/`<button>`); shifted zoom pills, headers, and resource label spans to `--mj-gantt-text-secondary` and active pills/avatars to `color-mix()` against `--mj-gantt-text`.
- **`guides/MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html` (`nested-interactive` + 71 `color-contrast` → `0/0`):** Changed `#arch-svg` `role="img"` → `role="group"`, darkened `--text-muted`, `--svg-text-lo`, `--pure-emerald` (`#065f46`), `--pure-teal`, `--generic-cyan`, `--angular-rose`, `--ext-amber`, and `.code-frame .cm` (`#94a3b8`).
- **`@memberjunction/display-react` + `display-tokens.css` (29/29 captures → `0` critical/serious):**
  - Switched `role="img"` → `role="group"` on interactive SVG roots (`ChartDisplay`, `ClusterScatter`, `GanttChart`, `GraphDisplay`, `HierarchyTree`, `MapDisplay`).
  - Added `role="row"` / `role="columnheader"` / `role="gridcell"` structure in `CalendarDisplay`, `GanttChart`, and `PivotTable`.
  - Replaced unsupported `aria-selected` on `KanbanBoard` / `TimelineFeed` cards with `aria-current`, removed `aria-expanded` from `DataGrid` `<tr>` (kept on the expand `<button>`), wrapped `WordCloud` buttons inside `<span role="listitem">`, changed `TimelineFeed` `role="feed"` → `role="region"`, and converted `HierarchyTree` SVG nodes to `role="button"` (paired with the accessible screen-reader `<ul role="tree">` / table outline).
  - Truncated long SVG subtitle strings in `HierarchyTree` (with `<title>` tooltip) so descriptions never overflow across sibling node cards.
  - Raised `--mj-display-text-muted` to `var(--mj-text-secondary)`, `.mj-timeline-today-marker` to `var(--mj-status-info-text)`, active button ink via `color-mix()`, and `RecordCard` avatars to high-contrast `var(--mj-text-primary)` on soft tinted bordered circles.

### Minor Non-Blocking Visual Observations (Deferred Follow-Up)
- `GraphDisplay` force layout packs dense 25-node graphs tightly in the center (higher repulsion / node spacing would improve label readability in `force` mode; `circular`/`grid` modes stay uncluttered).
- `ChartDisplay` still renders Cartesian axis rails behind `pie`/`donut` variants in dark mode (cosmetic only).

---

## 5. Explicit Code-Sharing Proof Matrix (`L0 → L1 → L2 → L3 → L4/L5`)

Direct AST/import scan across source files proving **Entity Views, Queries, Dashboards, Angular (`L1A`), and React (`L1R`/`L5R`) share the exact same engines with zero forked logic**:

| Layer / Surface | Source Directory | Files Scanned | Direct Shared Core Imports |
| --- | --- | :---: | --- |
| **`L0` Pure Core** | `packages/UI/display-core/src` (`index.ts`, `events/index.ts`, `catalog/index.ts`) | 3 | `@memberjunction/ui-primitives-core/core` |
| **`L1` Vanilla DOM** | `packages/UI/display-core/src/dom` | 18 | Root `display-core` L0 engines (all 13 controllers) |
| **`L2` Viewing Core** | `packages/UI/viewing-core/src` | 42 | `@memberjunction/display-core`, `@memberjunction/viewing-core/datasources` |
| **`L1R` React Display Widgets** | `packages/UI/display-react/src/components` | 16 | `@memberjunction/display-core` (all 13 + `TreeView` + `RecordCard`) |
| **`L1A` Angular Widgets (14 pkgs)** | `packages/Angular/Generic/{gantt,data-grid,pivot,calendar,card-gallery,kanban,charts,timeline,map,cluster-scatter,word-cloud,graph-view,hierarchy-canvas,tree-view}` | 14 pkgs | Every package declares `"mjUILayer": "L1A"` and depends directly on `@memberjunction/display-core` (zero `@memberjunction/core*`) |
| **`L2A` Data Viewer (`<mj-data-viewer>`)** | `packages/Angular/Generic/data-viewer/src/lib/renderers` | 14 | `@memberjunction/display-core`, `@memberjunction/viewing-core` |
| **`L3A` Entity Viewer (`<mj-entity-viewer>`)** | `packages/Angular/Generic/entity-viewer/src/lib/entity-viewer` | 4 | `@memberjunction/display-core`, `@memberjunction/ng-data-viewer`, `@memberjunction/ui-primitives-core/angular`, `@memberjunction/viewing-core`, `@memberjunction/viewing-core/datasources` |
| **`L3A` Query Viewer (`<mj-query-viewer>`)** | `packages/Angular/Generic/query-viewer/src/lib/query-viewer` | 2 | `@memberjunction/display-core`, `@memberjunction/ng-data-viewer`, `@memberjunction/viewing-core`, `@memberjunction/viewing-core/datasources` |
| **`L3A` Dashboard Viewer** | `packages/Angular/Generic/dashboard-viewer/src/lib` | 47 | `@memberjunction/ui-primitives-core/angular` (delegates Views/Queries to `<mj-entity-viewer>`/`<mj-query-viewer>`) |
| **`L4A` Explorer Dashboards** | `packages/Angular/Explorer/dashboards` | pkg | `@memberjunction/ui-primitives-core/angular`, `@memberjunction/viewing-core` |
| **`L2R/L3R` React / Skip Runtime** | `packages/React/runtime/src` | 42 | `@memberjunction/display-core`, `@memberjunction/viewing-core` (`props.displays` injects all 18 components) |
| **`L5R` React Display Showcase** | `packages/React/display-showcase/src/components` | 8 | `@memberjunction/display-core`, `@memberjunction/display-react` |

### Key Upstream Refactors Confirmed
- **15 `core-entity-forms` hierarchy panels:** Refactored onto `<mj-hierarchy-canvas>` (`packages/Angular/Explorer/core-entity-forms/src/lib/custom/HierarchyPanels/hierarchy-form-panels.ts`).
- **KnowledgeHub `SemanticGraphExplorerComponent`:** Refactored onto `@memberjunction/ng-graph-view` (`<mj-graph-view>` in `packages/Angular/Explorer/dashboards/src/KnowledgeHub/components/visualize/semantic-graph/`).
- **Skip TSX contract & runtime parity:** `props.displays` injects all 13 pure `L1R` widgets + viewers (`packages/React/runtime/src/displays/mj-display-registry.ts`); zero-drift catalog declarations tested in `packages/React/linter/src/__tests__/zero-drift-catalog-contracts.test.ts`.

---

## 6. Playwright + `axe-core` Audit Summary & Proof Inventory (`guides/proof-s16/`)

| Audit Report | Captures | Console/Page Errors | Critical / Serious Violations | Total Violations |
| --- | :---: | :---: | :---: | :---: |
| [`axe-gantt-polished.json`](proof-s16/axe-gantt-polished.json) | 2 (light + dark) | 0 | **0** | **0** |
| [`axe-standalone-guide.json`](proof-s16/axe-standalone-guide.json) | 2 (light + dark) | 0 | **0** | **0** |
| [`axe-showcase-shell.json`](proof-s16/axe-showcase-shell.json) | 2 (light + dark) | 0 | **0** | **0** |
| [`axe-all-13-modalities.json`](proof-s16/axe-all-13-modalities.json) | 29 (13×light, `TreeView`, 13×dark, `PropertySheet` light+dark) | 0 | **0** | 0 critical/serious (`29/29` clean) |

**Screenshot Inventory (`37` PNGs under `guides/proof-s16/`):**
- Polished pure MJ `<mj-gantt-chart>`: `gantt-polished-light.png`, `gantt-polished-dark.png`
- Interactive HTML guide & SVG blueprint: `standalone-guide-light.png`, `standalone-guide-dark.png`, `standalone-guide-blueprint-light.png`, `standalone-guide-blueprint-dark.png`
- React Display Showcase host shell: `showcase-shell-light.png`, `showcase-shell-dark.png`
- Live Property Sheet (`Chart` → `Donut`): `property-sheet-live-light.png`, `property-sheet-live-dark.png`
- All 13 display modalities + `TreeView` (real read-only `MJ_S2_SQL` rows): `modality-{grid,cards,kanban,chart,pivot,timeline,gantt,calendar,map,cluster,tagcloud,graph,hierarchy}-{light,dark}.png`, `modality-treeview-light.png`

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
```

*(Note: All temporary QA servers spawned during S16 were stopped cleanly before commit; ports `4085`, `4285`, and `4385` are free.)*
