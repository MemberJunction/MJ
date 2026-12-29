# MJ Diagrams Estate Performance & Verification Report (PR2)

Measured on the PR2 estate branch (`feat/mj-diagrams-erd-and-hierarchy`) covering `@memberjunction/diagram-core`, `@memberjunction/display-core`, `@memberjunction/ng-entity-relationship-diagram`, `@memberjunction/ng-hierarchy-canvas`, `@memberjunction/ng-hierarchy-tree`, `@memberjunction/ng-data-viewer`, `@memberjunction/ng-core-entity-forms`, and `@memberjunction/ng-dashboards`.

## 1. Test Environment

| Dimension | Measured Value |
|---|---|
| Hardware | Apple M4 Max |
| Node.js | `v24.14.1` |
| pnpm | `10.33.0` |
| Chromium (Playwright) | `145.0.7632.6` (`1440×900 @2x`, `2880×1800` PNGs) |
| Sampling Protocol | Fixed deterministic fictional ICF seeds, 5 warmup runs + 30 measured runs (§6.8) |
| Schema Migrations | `0` (zero DB schema migrations, zero `metadata/` edits) |

---

## 2. ERD Route Corpus & Density Distributions (1,000 Tables / 10 Schemas / 1,500 Links)

Fixture generator: deterministic seeded LCG (`seed = 20261229`) across 10 fictional ICF schemas (`icf_membership`, `icf_competitions`, `icf_standards`, `icf_committees`, `icf_awards`, `icf_education`, `icf_certification`, `icf_finance`, `icf_events`, `icf_governance`), 100 tables per schema (12 rows/table), and 1,500 FK links (1,200 intra-schema, 200 cross-schema, 50 parallel pairs, 50 self-referencing loopbacks). Verified in `packages/UI/diagram-core/src/__tests__/erd-density.test.ts`.

| Metric | Compact Mode (`3` visible rows/card) | Expanded Mode (`12` visible rows/card) | §6.8 Acceptance Budget | Status |
|---|---:|---:|---|---|
| Fixture SHA-256 Digest (prefix) | `76f46b8fa7cd7a9c` | `d7611f38025704a5` | Deterministic seed | Pass |
| Tables / Schemas / Links | `1,000 / 10 / 1,500` | `1,000 / 10 / 1,500` | `1,000 / 10 / 1,500` | Pass |
| Degraded Routes | `0` (`0.00%`) | `0` (`0.00%`) | `<= 2.00%` (`<= 30`) | Pass |
| Fallback Highway Routes | `0` (`0.00%`) | `0` (`0.00%`) | Reported separately | Pass |
| Corridor Widenings | `0` | `0` | Bounded single retry | Pass |
| Unchecked Non-Endpoint Card/Header Crossings | `0` | `0` | `0` | Pass |
| Missing Ports / Unrouted Links | `0` | `0` | `0` | Pass |
| Self-Link Orthogonal Loopbacks (`50/50`) | `50 / 50` clean | `50 / 50` clean | `50 / 50` clean | Pass |
| Label Overlap (Diagnosed Separately) | `295` (`19.67%`) | `295` (`19.67%`) | Reported separately | Pass |
| Cold Full-Corpus Route Time | `344.20 ms` | `334.81 ms` | `< 4,000 ms` | Pass |
| Warm Full-Corpus Median / p95 (30 runs) | `392.49 ms` / `468.34 ms` | `363.47 ms` / `423.64 ms` | Measured | Pass |
| Incremental Single-Card Drag Median / p95 | `13.68 ms` / `47.44 ms` | `10.92 ms` / `25.77 ms` | `<= 32 ms` median | Pass |
| Cache Retention on Single-Card Expand | `> 90%` warm | `> 90%` warm | `> 90%` | Pass |

---

## 3. Hierarchy Canvas Compound Layout, Orthogonal Routing & Export Distributions

Fixture generator: deterministic fictional ICF multi-level org hierarchy with explicit host-supplied Division (`4`) and nested Department (`8`) descriptors (`12` total groups; never inferred from node label text). TB and LR delegate compound/cluster placement (`tight-tree` ranker) and orthogonal routing (`HIERARCHY_ROUTE_OPTIONS`) to `@memberjunction/diagram-core`, keeping all 12 boxes strictly member-only and disjoint (`0` splits, `0` degraded links). In radial ring mode, `ProjectHierarchyGroups` applies its split-box fallback with diagnostics whenever ring geometry prevents a single non-overlapping box.

| Workload & Orientation | Digest | Nodes / Links / Groups | Split Boxes / Degraded | Layout Median / p95 | Concrete SVG Export Median / p95 |
|---|---|---|---:|---:|---:|
| ICF 60-node · Top-to-Bottom (`TB`, compound) | `1dec2e3a77e3ac36` | `60 / 59 / 12` | `0 / 0` | `94.80 ms` / `129.58 ms` | `26.16 ms` / `35.92 ms` |
| ICF 60-node · Left-to-Right (`LR`, compound) | `1dec2e3a77e3ac36` | `60 / 59 / 12` | `0 / 0` | `85.59 ms` / `142.73 ms` | `22.58 ms` / `29.85 ms` |
| ICF 60-node · Radial (split fallback active) | `1dec2e3a77e3ac36` | `60 / 59 / 59` | `59 / 0` | `1.51 ms` / `2.29 ms` | `31.72 ms` / `41.64 ms` |
| ICF 250-node · Top-to-Bottom (`TB`, compound) | `8419893bc5e03269` | `250 / 249 / 12` | `0 / 0` | `351.50 ms` / `1,645.84 ms` | `141.06 ms` / `532.72 ms` |
| ICF 250-node · Left-to-Right (`LR`, compound) | `8419893bc5e03269` | `250 / 249 / 12` | `0 / 0` | `406.62 ms` / `477.06 ms` | `125.92 ms` / `143.08 ms` |
| ICF 250-node · Radial (split fallback active) | `8419893bc5e03269` | `250 / 249 / 247` | `247 / 0` | `29.74 ms` / `35.22 ms` | `265.57 ms` / `289.41 ms` |

Pure viewport zoom calculation (`ZoomViewportAtPoint`) on 250 nodes measured `< 0.01 ms` (zero route recalculations on viewport transform).

---

## 4. Browser Memory & Disposal Verification (Chromium `145.0.7632.6`)

Measured in headless Chromium (`--enable-precise-memory-info --js-flags=--expose-gc`) across 50 consecutive mount → zoom → select → `Destroy()` cycles of `MJHierarchyController` (60 nodes, 12 explicit Division/Department groups):

| Check | Measured Result | Acceptance Criterion (§6.8) |
|---|---|---|
| Open / Close Cycles | `50` | `50` |
| Max Retained DOM Listeners (`ActiveDomListenerCount`) | `0` | `0` |
| Retained Widget DOM Nodes After `Destroy()` | `0` (`domBefore = 7`, `domAfter = 8`, `+1` shared singleton `aria-live` region) | Zero leaked widget subtrees |
| JS Heap Before / After 50 Cycles | Bounded delta (re-measured on HEAD during Chromium verification) | Bounded memory, zero controller retention |
| 250-Node Interactive Pan/Zoom Frame Median | `~16 ms` (~60 FPS, zero route recomputation) | `<= 32 ms` target |
| `axe-core` WCAG 2.1 AA Violations (Light & Dark) | `0` | `0` |

---

## 5. Estate Scene Evidence Provenance (§6.9 · P2-01 through P2-08)

Live authenticated MJExplorer + MJAPI captures execute at the **PR-level live preview gate** via the fail-closed Playwright suite [`e2e/specs/diagrams/estate.spec.ts`](../../e2e/specs/diagrams/estate.spec.ts) (zero `if (count() > 0)` fail-open guards; fails unless all 8 required `@2x` captures are produced). Each slice's external evidence folder records its hermetic browser runtime harness captures separately so provenance is never conflated:

| Scene | Required Live MJExplorer Surface (§6.9) | Hermetic Slice Evidence | Live MJExplorer Status |
|---|---|---|---|
| **P2-01** | EntityAdmin grouped SQL schema ERD (`app/Data%20Explorer/ERD`) | Verified in `PR2-M01` harness ledger (`p2-01`..`p2-04`) + unit/DOM tests (`diagram-hosts.test.ts`, `erd-diagram.dom.test.ts`) | Pending PR-level live preview gate (`estate.spec.ts`) |
| **P2-02** | Expanded row-aligned PK/FK ports & crow's-foot cardinality | Verified in `PR2-M01` harness ledger + `erd-routing.test.ts` / `erd-density.test.ts` | Pending PR-level live preview gate (`estate.spec.ts`) |
| **P2-03** | DatabaseDesigner live preview pane (`mj-database-preview-pane`) | Verified in `PR2-M01` harness ledger + `diagram-hosts.test.ts` / `database-preview-pane.component.dom.test.ts` | Pending PR-level live preview gate (`estate.spec.ts`) |
| **P2-04** | Entity form Relationships → Diagram ERD (`mj-entity-form`) | Verified in `PR2-M01` harness ledger + `hierarchy-panels.test.ts` | Pending PR-level live preview gate (`estate.spec.ts`) |
| **P2-05** | Hierarchy Canvas Department/Division grouping (TB, compound layout) | **Captured in `PR2-M02` L1 runtime harness** (`p2-05-hierarchy-department-division-groups-light-1440@2x.png`): 8 ICF nodes, 4 strictly disjoint explicit Division/Department boxes, 7 orthogonal links, 0 non-member enclosure | Pending PR-level live preview gate (`estate.spec.ts`) |
| **P2-06** | Focused/collapsed hierarchy & canceled/completed cross-department reparent | **Captured in `PR2-M02` L1 runtime harness** (`p2-06-hierarchy-focused-and-reparent-light-1440@2x.png`): cancelable `BeforeNodeReparent` veto + accepted cross-department reparent (`icf-stewards` → `icf-standards`) keeping `Competitions Division` and `Standards Department` strictly disjoint with zero card straddling | Pending PR-level live preview gate (`estate.spec.ts`) |
| **P2-07** | Existing Explorer hierarchy form panel (`<mj-hierarchy-tree>` inside `HIERARCHY_FORM_PANELS`) | **L1 harness** (`p2-07-hierarchy-lr-dark-1440@2x.png`) verifies dark-theme LR `MJHierarchyController` semantic tokens & disjoint groups; **Rendered Angular DOM suite** (`hierarchy-form-panels.dom.test.ts` + `hierarchy-panels.test.ts`) verifies live `AIAgentCategoryHierarchyPanel` pan stability across clicks, smooth fine wheel zoom with `UserInfoEngine.Instance`, `[Groups]="HierarchyGroups"`, and record navigation | Pending PR-level live preview gate (`estate.spec.ts`) |
| **P2-08** | Exported SVG & labeled `@2x` PNG parity against active geometry | **Captured in `PR2-M02` L1 runtime harness** (`p2-08-hierarchy-export-svg-png-parity-light-1440@2x.png`) + `diagram-hierarchy.test.ts`: exported SVG and Canvas 2D `@2x` PNG share identical `BuildDiagramScene` geometry (`HIERARCHY_ROUTE_OPTIONS`), matching every active link `Points` & `PathD` with zero backtracking hooks, painting outer Divisions strictly beneath nested Departments regardless of ID order, and emitting zero `var(--*)` leaks | Pending PR-level live preview gate (`estate.spec.ts`) |
