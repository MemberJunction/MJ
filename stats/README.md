# Repository Stats

Lines-of-code snapshots over time, counted with [cloc](https://github.com/AlDanial/cloc) over git-tracked files
(`node_modules`, `dist`, and other ignored paths are excluded automatically). Every count is split into
**hand-written** vs **generated** — deterministic tool output such as CodeGen entity classes/forms/resolvers,
`mj codegen manifest` registrations, mj-sync metadata migrations, baseline consolidations, pg-migrate
conversions, connector metadata, recorded evaluation output, and lockfiles. `CHANGELOG` files are left out of
every count. The exact patterns live in [repo-stats.mjs](repo-stats.mjs).

To record a new snapshot (or use the `/update-stats` Claude command, which adds narrative analysis):

```bash
node stats/repo-stats.mjs              # current tree
node stats/repo-stats.mjs <commit>     # backfill a historical commit
node stats/repo-stats.mjs --recount    # recount all history after a pattern change
node stats/repo-stats.mjs --render     # re-render README from data.csv (no recount)
```

**Latest** (2027-01-01, `cb5e04dd63`): **7,102,211** hand-written source LOC · 7,529,894 source incl. generated · **21,920,823** total LOC (54% generated) · 38,966 files

## Latest analysis (2027-01-01)

Hand-written source (TS+JS+HTML+CSS+MD) more than tripled in five months, from 2,129,737 to 7,102,211 lines, across roughly 2,240 merged pull requests, 812 of them in December alone. TypeScript accounts for most of it: +4,537,012 hand-written lines, with the file count going from 6,741 to 21,437. This interval is five months long because no snapshot after 2026-08-01 reached `next`. An unmerged 2026-09-01 snapshot showed hand-written source up only about 3% in August, so nearly all of the growth came after the start of September. By raw diff lines, about 48% of the net new non-generated TypeScript is tests and integration-test suites.

The TypeScript growth is broad. `packages/Angular` and `packages/AI` each added around a million raw lines, followed by `packages/UI` (+432K), `packages/MJServer` (+335K) and the testing framework (+320K). The most visible product areas are collaborative Docs, Sheets, Slides and the Library workspace (#6215, then the move of their engines into framework-agnostic packages in #8285); Unified Inbox v3 (#8303 and a long run of December follow-ups), whose `packages/Communication/inbox-server` is new in December and already +177K lines; the Notetaker (#7240, #7386); Web Studio and the marketing primitives (#7608, #7859); the content pipeline (#4986); and Predictive Studio's truth-suite and honest-serving work (#5978, #6517). Hand-written Markdown grew by 250,337 lines, much of it design documents under `plans/`. Hand-written HTML is the one source bucket that fell (-42,099), because the 147K-line vendored `ym-api-reference.html` was deleted with the connector sources (#3385). Without that, it would have grown by about 100K.

On the generated side, SQL added 2,726,944 lines. The PostgreSQL mirrors in `migrations-pg/v6` are the larger part, with several `Metadata_Sync` migrations of 100K+ lines each behind much of the rest. Generated JSON rose by 466,892: about 547K lines of recorded model output from content-pipeline evaluation runs, partly offset by removing the npm `package-lock.json` in the pnpm cutover. The generated share of the repo fell from 70% to 54%.

The counting rules changed with this snapshot, and every earlier date was recounted the same way. `CHANGELOG.md` and `CHANGELOG.json` are no longer counted at all; they held about 1.04M lines. Lockfiles, recorded evaluation output, auto-generated integration actions, old install scripts, DBAutoDoc benchmark results and more CodeGen and metadata-sync migration names now count as generated. Under the old rules this snapshot's hand-written source would have read 8.02M. One known overstatement remains, outside the headline: hand-written SQL (1,981,105 lines) includes migrations with CodeGen output appended below the authored part, and roughly 80% of the lines in such migrations are CodeGen's.

## Hand-written vs generated over time

Lines in top-to-bottom legend order: **hand-written source (TS+JS+HTML+CSS+MD), generated source, all generated code (every language)**.

```mermaid
xychart-beta
    title "Hand-written source vs generated code (thousands of lines)"
    x-axis ["2023-11-10", "2024-03-31", "2024-06-30", "2024-09-30", "2024-12-31", "2025-03-31", "2025-06-30", "2025-09-30", "2025-12-31", "2026-03-31", "2026-06-11", "2026-06-20", "2026-08-01", "2027-01-01"]
    y-axis "KLOC"
    line [0, 34, 48, 55, 61, 66, 253, 387, 688, 1315, 1743, 1862, 2130, 7102]
    line [0, 40, 135, 99, 100, 105, 123, 100, 140, 220, 254, 263, 282, 428]
    line [0, 80, 315, 313, 313, 323, 344, 340, 1886, 3041, 8399, 9823, 8547, 11938]
```

## Source code over time

Lines in top-to-bottom legend order: **TypeScript, HTML, Markdown, CSS, JavaScript** (totals incl. generated).

```mermaid
xychart-beta
    title "Source LOC by language, incl. generated (thousands of lines)"
    x-axis ["2023-11-10", "2024-03-31", "2024-06-30", "2024-09-30", "2024-12-31", "2025-03-31", "2025-06-30", "2025-09-30", "2025-12-31", "2026-03-31", "2026-06-11", "2026-06-20", "2026-08-01", "2027-01-01"]
    y-axis "KLOC"
    line [0, 64, 168, 137, 142, 153, 263, 299, 433, 737, 1048, 1145, 1369, 5997]
    line [0, 6, 10, 11, 12, 12, 27, 46, 91, 328, 385, 392, 420, 432]
    line [0, 0, 0, 0, 1, 1, 53, 69, 196, 295, 355, 376, 407, 658]
    line [0, 3, 4, 4, 4, 5, 29, 40, 68, 132, 161, 162, 162, 267]
    line [0, 1, 1, 1, 1, 1, 4, 33, 40, 42, 49, 50, 54, 177]
```

## Source vs generated/data over time

Lines: **Source total (TS+JS+HTML+CSS+MD), SQL, JSON**. SQL is dominated by tool-emitted migrations;
JSON is mostly declarative metadata and committed tool outputs.

```mermaid
xychart-beta
    title "Source vs SQL vs JSON (thousands of lines)"
    x-axis ["2023-11-10", "2024-03-31", "2024-06-30", "2024-09-30", "2024-12-31", "2025-03-31", "2025-06-30", "2025-09-30", "2025-12-31", "2026-03-31", "2026-06-11", "2026-06-20", "2026-08-01", "2027-01-01"]
    y-axis "KLOC"
    line [0, 74, 184, 154, 160, 172, 376, 487, 828, 1535, 1997, 2125, 2412, 7530]
    line [0, 17, 191, 253, 258, 282, 405, 650, 1166, 2399, 7351, 7586, 8144, 11662]
    line [0, 29, 32, 36, 36, 40, 83, 123, 1355, 1449, 2091, 3332, 1592, 2543]
```

## History

Per-language cells show total LOC with the generated share in parentheses. **Hand Source** = source LOC minus generated.

| Date | Commit | TypeScript | JavaScript | HTML | CSS | Markdown | Hand Source | SQL | JSON | Grand Total | Files |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| [2023-11-10](reports/2023-11-10.md) · [analysis](analysis/2023-11-10.md) | `ded939260c` | 0 | 0 | 1 | 0 | 27 | **28** | 0 | 0 | 28 | 2 |
| [2024-03-31](reports/2024-03-31.md) · [analysis](analysis/2024-03-31.md) | `ddd43bf190` | 64,038 (57%) | 533 | 5,753 (52%) | 3,156 | 334 | **34,294** | 16,647 (90%) | 28,835 (87%) | 127,721 | 928 |
| [2024-06-30](reports/2024-06-30.md) · [analysis](analysis/2024-06-30.md) | `008aed0251` | 167,864 (76%) | 658 | 10,397 (65%) | 4,179 | 413 | **48,385** | 190,984 (80%) | 32,013 (85%) | 407,418 | 1,337 |
| [2024-09-30](reports/2024-09-30.md) · [analysis](analysis/2024-09-30.md) | `a5290aaeeb` | 137,332 (67%) | 748 | 11,472 (68%) | 4,185 | 441 | **54,994** | 253,193 (72%) | 36,477 (85%) | 444,761 | 1,510 |
| [2024-12-31](reports/2024-12-31.md) · [analysis](analysis/2024-12-31.md) | `681e361c18` | 142,226 (65%) | 1,385 | 11,738 (64%) | 4,438 | 588 | **60,551** | 257,685 (71%) | 36,241 (85%) | 455,381 | 1,608 |
| [2025-03-31](reports/2025-03-31.md) · [analysis](analysis/2025-03-31.md) | `2bfb39a6b3` | 152,757 (64%) | 1,386 | 12,270 (64%) | 4,596 | 705 | **66,321** | 282,370 (65%) | 40,210 (86%) | 495,447 | 1,715 |
| [2025-06-30](reports/2025-06-30.md) · [analysis](analysis/2025-06-30.md) | `adee85788a` | 263,127 (43%) | 3,537 | 26,876 (34%) | 28,782 (1%) | 53,261 | **252,869** | 404,760 (45%) | 82,670 (46%) | 864,229 | 2,636 |
| [2025-09-30](reports/2025-09-30.md) · [analysis](analysis/2025-09-30.md) | `3f71ef40a9` | 299,077 (30%) | 32,899 | 46,359 (18%) | 39,997 (1%) | 68,673 | **387,499** | 649,918 (29%) | 123,051 (44%) | 1,261,392 | 3,336 |
| [2025-12-31](reports/2025-12-31.md) · [analysis](analysis/2025-12-31.md) | `fc0d67833f` | 432,542 (19%) | 40,442 | 91,124 (45%) | 67,869 | 195,681 (7%) | **688,039** | 1,165,550 (46%) | 1,355,387 (90%) | 3,350,729 | 4,982 |
| [2026-03-31](reports/2026-03-31.md) · [analysis](analysis/2026-03-31.md) | `ada6e1a5d1` | 737,301 (14%) | 42,256 | 327,894 (28%) | 132,178 | 295,148 (10%) | **1,314,844** | 2,399,109 (63%) | 1,449,456 (90%) | 5,398,229 | 7,501 |
| [2026-06-11](reports/2026-06-11.md) · [analysis](analysis/2026-06-11.md) | `ade23a0282` | 1,047,770 (12%) | 48,800 | 384,546 (27%) | 161,046 | 354,507 (8%) | **1,742,511** | 7,351,084 (86%) | 2,091,101 (88%) | 11,459,926 | 13,446 |
| [2026-06-20](reports/2026-06-20.md) · [analysis](analysis/2026-06-20.md) | `77f7a12456` | 1,145,017 (11%) | 50,223 | 391,642 (27%) | 162,430 | 376,065 (8%) | **1,862,113** | 7,586,164 (86%) | 3,332,086 (92%) | 13,066,031 | 14,304 |
| [2026-08-01](reports/2026-08-01.md) · [analysis](analysis/2026-08-01.md) | `d5140516d7` | 1,368,624 (10%) | 54,345 | 419,850 (27%) | 161,762 | 407,398 (7%) | **2,129,737** | 8,143,823 (85%) | 1,591,779 (82%) | 12,173,475 | 16,544 |
| [2027-01-01](reports/2027-01-01.md) · [analysis](analysis/2027-01-01.md) | `cb5e04dd63` | 5,996,996 (4%) | 176,641 | 431,764 (38%) | 266,690 | 657,803 (5%) | **7,102,211** | 11,662,405 (83%) | 2,542,623 (70%) | 21,920,823 | 38,966 |

Full per-language breakdowns and snapshot-over-snapshot deltas are in [reports/](reports/);
narrative analyses in [analysis/](analysis/). The history was recounted in January 2027 when the exclusion and
generated patterns changed, so analyses dated before 2027 quote the older, higher figures. Raw time series: [data.csv](data.csv).
