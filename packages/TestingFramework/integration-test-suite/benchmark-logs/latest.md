# MemberJunction Performance & Agent Overhead Benchmark Report

- **Timestamp**: `2026-12-31T19:52:09.841Z`
- **Database**: `mjsec63_p1`
- **Primitives Total CPU Time (PB1–PB6)**: **81.82 ms**
- **`SaveReturnMode: 'datestamps_only'` Entities Active (PB13)**: **25** (`{"__mj":25}`)
- **Median of 10x `ErrorLog` Saves with `datestamps_only` (PB13)**: **63.78 ms**

## 1. Core, Cache & SQL Primitive Microbenchmarks (PB1–PB6, PB13, PB15–PB17)

| Check | Benchmark | Elapsed / Value |
|---|---|---:|
| **PB1** | `ClassFactory` (`GetRegistration` + `GetAllRegistrations`) & `ObjectCache.Find` (10k iters / 450 classes) | 3.9 ms |
| **PB2** | `EntityInfo.ChildEntities` + `BaseEntity` Hydration (`LoadFromData`/`SetMany`/`GetAll`) + FLS (2,000 rows x 25 fields) | 13.98 ms |
| **PB3** | `LocalCacheManager` `SetRunViewResult` + `SetDataset` + `GetStats` (80 large entries) | 1.33 ms |
| **PB4** | `TemplateEngineServer.RenderTemplateSimple` + `NunjucksSandbox` (1,000 renders) | 49.11 ms |
| **PB5** | `RedactParamsToJSON` + `AIEngineBase` permissions & catalog lookup (500 iters) | 8.31 ms |
| **PB6** | `PayloadManager.applyAgentChangeRequest` + `DeepDiffer` (50 turns) | 5.19 ms |
| **PB13** | `SaveReturnMode: 'datestamps_only'` 10x `MJ: Error Logs` SQL roundtrips (25 entities configured) | 63.78 ms |
| **PB15** | `LocalCacheManager.ApplyRowChanges` CoW (50 updates on 5,000 rows) | 44.35 ms |
| **PB15** | `BaseEngine` `PKMap` O(1) row-delta merge (100 deltas on 2,000 rows) | 0.43 ms (47.9x vs linear) |
| **PB15** | `GetEntityObjectWithOptions({ SkipNewRecord: true })` (500 calls) | 1.31 ms (vs 4.63 ms default) |
| **PB15** | `UserCache.UserByEmail` secondary index (10,000 lookups across 500 users) | 1.62 ms (36.4x vs linear) |
| **PB16** | Narrow `Fields: ['ID', 'Name']` + `UserSearchString` `RunView` (10 calls on `MJ: Actions`) | 94.47 ms (2 cols vs 41 wide) |
| **PB16** | `CanCountFromBaseTable` entities & `MJ: Record Changes` base-table `COUNT(*)` | 589 entities (`baseTable=true`) |
| **PB17** | `TwoTierCacheStorageProvider` L1 frozen CoW (200 reads + 50 row deltas) | 1.32 ms (`zeroClone=true`) |
| **PB17** | `FrozenRowSerializationCache` `WeakMap` wire serialize (5,000 rows x 20 responses) | 3.47 ms (6.16x vs `JSON.stringify`) |
| **PB19** | `BuildRecordChangePayload` `skipFullRecordJSON` (500 x 32 KB rows) | 0.06 ms (vs 9.21 ms unskipped, 153.5x faster) |
| **PB19** | `CanCountFromBaseTable` subqueries & PG temporal + `EXISTS` `count_only` | 3/3 filters, 66.27 ms (`baseTable=true`) |
| **PB20** | `EntityInfo` lazy `Fields` construction (all 72.69 ms) & 5-entity access | 0.55 ms (storage roundtrip: 702.91 ms, structuredClone=true) |
| **PB21** | Wave 6A frozen `Fields` wire cache (5,000 rows x 20), PG pools, BGE worker cap, `UserByID` (10k) | 12.56 ms (5.05x), RO=50/Adhoc=10, BGE=100, `UserByID`=2.62 ms |
| **PB22** | Wave 6B `SharedTabKernel` (10 tabs: single WS, RunView coalescing, single-IDB L1 & write dedup) | WS=1, RV backend=1, IDB reads=0, dedup writes=9 (70.44 ms) |
| **PB23** | Wave 6C edge hint permission sanitization & `SimpleVectorService` float32 lookup (1,000 x 384d, 100 queries) | Discarded=3, Conf=0.9089, `Float32`=30.23 ms (0.3023 ms/query) |

## 2. Multi-Turn Agent Loop & SQL Server Footprint Benchmarks (PB7–PB12)

| Check / Agent | Mode | Wall Time (ms) | LLM Time (ms) | Framework Overhead (ms) | Runs | Steps | Total Step DB Bytes | Pointer Steps (Start / End) | Est. Dedup Savings |
|---|---|---:|---:|---:|---:|---:|---:|---|---:|
| **PB7: Sage (4-turn deterministic)** | `deterministic-testllm` | 1041.68 | 202 | 839.68 | 1 | 8 | 52,874 B | 6 / 5 | 76.5% |
| **PB8: Query Builder + Query Strategist (deterministic)** | `deterministic-testllm` | 700.37 | 178 | 522.37 | 2 | 10 | 126,851 B | 4 / 2 | 43.3% |
| **PB9: Research Agent + Report Writer (deterministic)** | `deterministic-testllm` | 274.38 | 125 | 149.38 | 2 | 6 | 104,118 B | 2 / 1 | 32.1% |

## 3. Longitudinal Waves 1–4 & Baseline Regression Comparison (PB18)

| Metric | Unit | Pre-Wave-1 | Wave 2 | Wave 3 | Pre-Wave-4 | Wave 4 Baseline | Current | Delta vs Baseline | Status |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| **Aggregate Suite: Core/Cache/SQL Primitives (PB1–PB6, PB13, PB15–PB17) [informational ms]** | `ms` | — | — | — | 433.97 | 287.87 | **292.57** | +1.6% | **PASS** |
| **Same-Run Calibration: Primitives Workload (median of bracketed samples) [informational ms]** | `ms` | — | — | — | — | 67.67 | **61.69** | -8.8% | **PASS** |
| **Aggregate Suite: Deterministic Agent Framework Overhead (PB7–PB9) [informational ms]** | `ms` | — | 790.43 | 727.45 | 691.47 | 1491.08 | **1511.43** | +1.4% | **PASS** |
| **Same-Run Calibration: Agent Framework Workload (median of bracketed samples) [informational ms]** | `ms` | — | — | — | — | 86.59 | **82.66** | -4.5% | **PASS** |
| **PB1–PB6 Primitives Total CPU** | `ms` | 337.06 | 52.5 | 66.04 | 69.68 | 87.65 | **81.82** | -6.7% | **PASS** |
| **PB1 ClassFactory & ObjectCache (10k)** | `ms` | 53.68 | 2.57 | 3.01 | 2.38 | 3.28 | **3.9** | +18.9% | **PASS** |
| **PB2 BaseEntity Hydration & FLS (2k rows)** | `ms` | 75.39 | 6.68 | 18.3 | 18.95 | 27.53 | **13.98** | -49.2% | **IMPROVED** |
| **PB3 LocalCacheManager Writes & Stats** | `ms` | 42.9 | 1.18 | 0.72 | 0.74 | 1.43 | **1.33** | -7% | **PASS** |
| **PB4 TemplateEngine RenderSimple (1k)** | `ms` | 44.11 | 33.79 | 30.88 | 34.48 | 42.67 | **49.11** | +15.1% | **PASS** |
| **PB5 Action Snapshot & AI Perms (500)** | `ms` | 112.9 | 4.58 | 8.7 | 7.77 | 7.72 | **8.31** | +7.6% | **PASS** |
| **PB6 PayloadManager & DeepDiffer (50)** | `ms` | 8.08 | 3.7 | 4.43 | 5.36 | 5.02 | **5.19** | +3.4% | **PASS** |
| **PB13 datestamps_only 10x Saves (median)** | `ms` | — | — | — | 32.39 | 76.79 | **63.78** | -16.9% | **IMPROVED** |
| **PB15 ApplyRowChanges CoW (50 on 5k rows)** | `ms` | — | — | — | 60.89 | 20.92 | **44.35** | +112% | **FAIL** |
| **PB15 BaseEngine PKMap 100 Row Deltas** | `ms` | — | — | — | 69.84 | 0.16 | **0.43** | +168.8% | **PASS** |
| **PB15 GetEntityObject SkipNewRecord (500)** | `ms` | — | — | — | 2.85 | 1.71 | **1.31** | -23.4% | **IMPROVED** |
| **PB15 UserCache.UserByEmail (10k lookups)** | `ms` | — | — | — | 44.66 | 0.78 | **1.62** | +107.7% | **PASS** |
| **PB16 Narrow Search RunView (10 calls)** | `ms` | — | — | — | 105.1 | 95.9 | **94.47** | -1.5% | **PASS** |
| **PB17 TwoTier L1 CoW (200 reads + 50 deltas)** | `ms` | — | — | — | 32.18 | 1.35 | **1.32** | -2.2% | **PASS** |
| **PB17 FrozenRow WeakMap Wire (5k x 20)** | `ms` | — | — | — | 15.86 | 2.61 | **3.47** | +33% | **PASS** |
| **PB7 Sage 4-Turn Step Storage** | `bytes` | 179831 | 52774 | 52699 | 84218 | 52870 | **52874** | 0% | **PASS** |
| **PB8 Query Builder + Strategist Storage** | `bytes` | 172499 | 119464 | 119588 | 126565 | 126526 | **126851** | +0.3% | **PASS** |
| **PB9 Research Agent + Writer Storage** | `bytes` | 157183 | 103911 | 104050 | 104158 | 104119 | **104118** | 0% | **PASS** |
| **Calibrated Aggregate Primitives Ratio (suite_ms / cal_ms)** | `x` | — | — | — | — | 4.25x | **4.74x (1.12x vs baseline)** | +12% | **PASS** |
| **PB4 TemplateEngine Calibrated Ratio (pb4_ms / cal_ms)** | `x` | — | — | — | — | 0.63x | **0.8x (1.27x vs baseline)** | +27% | **WARN** |
| **PB13 datestamps_only 10x Saves Calibrated Ratio (pb13_ms / cal_ms)** | `x` | — | — | — | — | 1.13x | **1.03x (0.91x vs baseline)** | -9% | **PASS** |
| **PB16 Narrow Search RunView Calibrated Ratio (pb16_ms / cal_ms)** | `x` | — | — | — | — | 1.42x | **1.53x (1.08x vs baseline)** | +8% | **PASS** |
| **Calibrated Aggregate Agent Framework Ratio (suite_ms / cal_ms)** | `x` | — | — | — | — | 17.22x | **18.29x (1.06x vs baseline)** | +6% | **PASS** |
| **PB7 Sage Calibrated Framework Ratio (pb7_ms / cal_ms)** | `x` | — | — | — | — | 6.62x | **10.16x (1.53x vs baseline)** | +53% | **WARN** |
| **PB8 Query Builder Calibrated Framework Ratio (pb8_ms / cal_ms)** | `x` | — | — | — | — | 7.85x | **6.32x (0.81x vs baseline)** | -19% | **IMPROVED** |
| **PB9 Research Agent Calibrated Framework Ratio (pb9_ms / cal_ms)** | `x` | — | — | — | — | 2.76x | **1.81x (0.66x vs baseline)** | -34% | **IMPROVED** |
| **PB16 Narrow Search SQL Columns Projected** | `cols` | — | — | — | 37 | 2 | **2** | 0% | **PASS** |
| **PB16 MJ: Record Changes Count Targets Base Table** | `bool` | — | — | — | false | true | **true** | — | **PASS** |
| **PB15 BaseEngine PKMap vs Linear Speedup Ratio** | `x` | — | — | — | 1.0 | 99.3x | **47.9x** | — | **PASS** |
| **PB15 UserCache.UserByEmail vs Linear Speedup Ratio** | `x` | — | — | — | 1.0 | 54.1x | **36.4x** | — | **PASS** |
| **PB17 FrozenRow WeakMap vs JSON.stringify Speedup** | `x` | — | — | — | 1.0 | 6.23x | **6.16x** | — | **PASS** |
