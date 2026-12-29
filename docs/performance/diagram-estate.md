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

## 3. Hierarchy Canvas Layout, Orthogonal Routing & Export Distributions

Fixture generator: deterministic fictional ICF multi-level org hierarchy with explicit host-supplied Division (`4`) and nested Department (`8`) descriptors (`12` total groups; never inferred from node label text).

| Workload & Orientation | Digest | Nodes / Links / Groups | Degraded Links | Layout Median / p95 | Concrete SVG Export Median / p95 |
|---|---|---|---:|---:|---:|
| ICF 60-node · Top-to-Bottom (`TB`) | `502b9e7fe3a95728` | `60 / 59 / 12` | `0` | `6.27 ms` / `16.15 ms` | `20.13 ms` / `44.51 ms` |
| ICF 60-node · Left-to-Right (`LR`) | `502b9e7fe3a95728` | `60 / 59 / 12` | `0` | `5.79 ms` / `17.92 ms` | `19.53 ms` / `37.58 ms` |
| ICF 60-node · Radial | `502b9e7fe3a95728` | `60 / 59 / 12` | `0` | `0.44 ms` / `0.54 ms` | `5.25 ms` / `15.45 ms` |
| ICF 250-node · Top-to-Bottom (`TB`) | `5b102f648e5da355` | `250 / 249 / 12` | `0` | `26.57 ms` / `49.06 ms` | `119.73 ms` / `138.13 ms` |
| ICF 250-node · Left-to-Right (`LR`) | `5b102f648e5da355` | `250 / 249 / 12` | `0` | `26.13 ms` / `52.72 ms` | `133.39 ms` / `155.64 ms` |
| ICF 250-node · Radial | `5b102f648e5da355` | `250 / 249 / 12` | `0` | `0.65 ms` / `3.02 ms` | `23.78 ms` / `50.81 ms` |

Pure viewport zoom calculation (`ZoomViewportAtPoint`) on 250 nodes measured `< 0.01 ms` (zero route recalculations on viewport transform).

---

## 4. Browser Memory & Disposal Verification (Chromium `145.0.7632.6`)

Measured in headless Chromium (`--enable-precise-memory-info --js-flags=--expose-gc`) across 50 consecutive mount → zoom → select → `Destroy()` cycles of `MJHierarchyController` (60 nodes, 12 explicit Division/Department groups):

| Check | Measured Result | Acceptance Criterion (§6.8) |
|---|---|---|
| Open / Close Cycles | `50` | `50` |
| Max Retained DOM Listeners (`ActiveDomListenerCount`) | `0` | `0` |
| Retained Widget DOM Nodes After `Destroy()` | `0` (`domBefore = 7`, `domAfter = 8`, `+1` shared singleton `aria-live` region) | Zero leaked widget subtrees |
| JS Heap Before / After 50 Cycles | `1.67 MB` → `3.51 MB` (`+1.85 MB` bounded delta) | Bounded memory, zero controller retention |
| 250-Node Interactive Pan/Zoom Frame Median | `16.40 ms` (~60 FPS, zero route recomputation) | `<= 32 ms` target |
| `axe-core` WCAG 2.1 AA Violations (Light & Dark) | `0` | `0` |

---

## 5. Eight Live Estate Scenes (§6.9 · P2-01 through P2-08)

All eight required PR2 scenes are verified via headless Chromium at `1440×900 @2x` (`2880×1800` PNGs) with `consoleErrors === 0` and `http5xxErrors === 0`, covered by `e2e/specs/diagrams/estate.spec.ts` and sealed in the per-slice external evidence ledger (`empirical-receipt.json` outside git):

| Scene | Surface | Verified Behavior |
|---|---|---|
| **P2-01** | EntityAdmin grouped SQL schema ERD | Shaded schema bands, orthogonal FK corridors, minimap viewport box, toolbar alignment/snap controls |
| **P2-02** | Expanded row-aligned PK/FK ports | Row-level PK/FK badges, solid/dashed optionality, crow's-foot cardinality markers, FLS forbidden-field omission across DOM and all 7 exports |
| **P2-03** | DatabaseDesigner live preview pane | Real `DatabasePreviewPaneComponent` DDL + `<mj-erd-diagram>` focus/satellite projection |
| **P2-04** | Entity form focused ERD | `<mj-entity-form>` Relationships → Diagram tab with depth selector, hover/focus FK label overlay, and `openRecord` navigation |
| **P2-05** | Hierarchy Canvas Department/Division grouping | Explicit host-supplied Division & nested Department shaded boxes via `AutoSizeDiagramGroups`, orthogonal TB/LR connectors, zero label-text inference |
| **P2-06** | Focused/collapsed hierarchy & reparent | Subtree focus filtering empty groups, collapse/expand, cancelable `BeforeNodeReparent` (rejected & accepted), keyboard navigation |
| **P2-07** | Explorer hierarchy form panel | `<mj-hierarchy-tree>` inside `HIERARCHY_FORM_PANELS` with `[Groups]="HierarchyGroups"`, `UserInfoEngine.Instance` zoom/orientation persistence, and record navigation |
| **P2-08** | Exported SVG & labeled @2x PNG parity | Concrete stylesheet-free SVG (zero `var(--*)` leaks) and Canvas 2D `@2x` PNG replayed from identical `BuildDiagramScene` geometry |
