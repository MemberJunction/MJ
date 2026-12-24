# MemberJunction Performance & Agent Overhead Benchmark Report

- **Timestamp**: `2026-12-24T21:34:28.852Z`
- **Database**: `vm_dvc_it`
- **Primitives Total CPU Time (PB1–PB6)**: **101.85 ms**
- **`SaveReturnMode: 'datestamps_only'` Entities Active (PB13)**: **25** (`{"__mj":25}`)
- **Median of 10x `ErrorLog` Saves with `datestamps_only` (PB13)**: **497.23 ms**

## 1. Core, Cache & SQL Primitive Microbenchmarks (PB1–PB6, PB13, PB15–PB17)

| Check | Benchmark | Elapsed / Value |
|---|---|---:|
| **PB1** | `ClassFactory` (`GetRegistration` + `GetAllRegistrations`) & `ObjectCache.Find` (10k iters / 450 classes) | 5 ms |
| **PB2** | `EntityInfo.ChildEntities` + `BaseEntity` Hydration (`LoadFromData`/`SetMany`/`GetAll`) + FLS (2,000 rows x 25 fields) | 15.29 ms |
| **PB3** | `LocalCacheManager` `SetRunViewResult` + `SetDataset` + `GetStats` (80 large entries) | 1.46 ms |
| **PB4** | `TemplateEngineServer.RenderTemplateSimple` + `NunjucksSandbox` (1,000 renders) | 60.31 ms |
| **PB5** | `RedactParamsToJSON` + `AIEngineBase` permissions & catalog lookup (500 iters) | 12.22 ms |
| **PB6** | `PayloadManager.applyAgentChangeRequest` + `DeepDiffer` (50 turns) | 7.57 ms |
| **PB13** | `SaveReturnMode: 'datestamps_only'` 10x `MJ: Error Logs` SQL roundtrips (25 entities configured) | 497.23 ms |
| **PB15** | `LocalCacheManager.ApplyRowChanges` CoW (50 updates on 5,000 rows) | 39.93 ms |
| **PB15** | `BaseEngine` `PKMap` O(1) row-delta merge (100 deltas on 2,000 rows) | 0.19 ms (106.4x vs linear) |
| **PB15** | `GetEntityObjectWithOptions({ SkipNewRecord: true })` (500 calls) | 1.68 ms (vs 5.34 ms default) |
| **PB15** | `UserCache.UserByEmail` secondary index (10,000 lookups across 500 users) | 1.53 ms (44.2x vs linear) |
| **PB16** | Narrow `Fields: ['ID', 'Name']` + `UserSearchString` `RunView` (10 calls on `MJ: Actions`) | 480.03 ms (2 cols vs 41 wide) |
| **PB16** | `CanCountFromBaseTable` entities & `MJ: Record Changes` base-table `COUNT(*)` | 557 entities (`baseTable=true`) |
| **PB17** | `TwoTierCacheStorageProvider` L1 frozen CoW (200 reads + 50 row deltas) | 1.45 ms (`zeroClone=true`) |
| **PB17** | `FrozenRowSerializationCache` `WeakMap` wire serialize (5,000 rows x 20 responses) | 3.77 ms (5.5x vs `JSON.stringify`) |
| **PB19** | `BuildRecordChangePayload` `skipFullRecordJSON` (500 x 32 KB rows) | 0.07 ms (vs 13.79 ms unskipped, 197x faster) |
| **PB19** | `CanCountFromBaseTable` subqueries & PG temporal + `EXISTS` `count_only` | 3/3 filters, 64.13 ms (`baseTable=true`) |
| **PB20** | `EntityInfo` lazy `Fields` construction (all 84.19 ms) & 5-entity access | 0.64 ms (storage roundtrip: 385.01 ms, structuredClone=true) |
| **PB21** | Wave 6A frozen `Fields` wire cache (5,000 rows x 20), PG pools, BGE worker cap, `UserByID` (10k) | 24.22 ms (0.97x), RO=50/Adhoc=10, BGE=100, `UserByID`=3.65 ms |
| **PB22** | Wave 6B `SharedTabKernel` (10 tabs: single WS, RunView coalescing, single-IDB L1 & write dedup) | WS=1, RV backend=1, IDB reads=0, dedup writes=9 (69.08 ms) |
| **PB23** | Wave 6C edge hint permission sanitization & `SimpleVectorService` float32 lookup (1,000 x 384d, 100 queries) | Discarded=3, Conf=0.9089, `Float32`=28.83 ms (0.2883 ms/query) |

## 2. Multi-Turn Agent Loop & SQL Server Footprint Benchmarks (PB7–PB12)

| Check / Agent | Mode | Wall Time (ms) | LLM Time (ms) | Framework Overhead (ms) | Runs | Steps | Total Step DB Bytes | Pointer Steps (Start / End) | Est. Dedup Savings |
|---|---|---:|---:|---:|---:|---:|---:|---|---:|
| **PB7: Sage (4-turn deterministic)** | `deterministic-testllm` | 1975.09 | 206 | 1769.09 | 1 | 8 | 52,871 B | 6 / 5 | 76.5% |
| **PB8: Query Builder + Query Strategist (deterministic)** | `deterministic-testllm` | 3812.67 | 179 | 3633.67 | 2 | 10 | 110,357 B | 4 / 3 | 50.6% |
| **PB9: Research Agent + Report Writer (deterministic)** | `deterministic-testllm` | 699.43 | 139 | 560.43 | 2 | 6 | 120,560 B | 1 / 1 | 21.4% |

## 3. Longitudinal Waves 1–4 & Baseline Regression Comparison (PB18)

| Metric | Unit | Pre-Wave-1 | Wave 2 | Wave 3 | Pre-Wave-4 | Wave 4 Baseline | Current | Delta vs Baseline | Status |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| **Aggregate Suite: Core/Cache/SQL Primitives (PB1–PB6, PB13, PB15–PB17) [informational ms]** | `ms` | — | — | — | 433.97 | 287.87 | **1127.66** | +291.7% | **WARN** |
| **Same-Run Calibration: Primitives Workload (median of bracketed samples) [informational ms]** | `ms` | — | — | — | — | 67.67 | **73.84** | +9.1% | **PASS** |
| **Aggregate Suite: Deterministic Agent Framework Overhead (PB7–PB9) [informational ms]** | `ms` | — | 790.43 | 727.45 | 691.47 | 1491.08 | **1705.59** | +14.4% | **PASS** |
| **Same-Run Calibration: Agent Framework Workload (median of bracketed samples) [informational ms]** | `ms` | — | — | — | — | 86.59 | **110.82** | +28% | **WARN** |
| **PB1–PB6 Primitives Total CPU** | `ms` | 337.06 | 52.5 | 66.04 | 69.68 | 87.65 | **101.85** | +16.2% | **PASS** |
| **PB1 ClassFactory & ObjectCache (10k)** | `ms` | 53.68 | 2.57 | 3.01 | 2.38 | 3.28 | **5** | +52.4% | **PASS** |
| **PB2 BaseEntity Hydration & FLS (2k rows)** | `ms` | 75.39 | 6.68 | 18.3 | 18.95 | 27.53 | **15.29** | -44.5% | **IMPROVED** |
| **PB3 LocalCacheManager Writes & Stats** | `ms` | 42.9 | 1.18 | 0.72 | 0.74 | 1.43 | **1.46** | +2.1% | **PASS** |
| **PB4 TemplateEngine RenderSimple (1k)** | `ms` | 44.11 | 33.79 | 30.88 | 34.48 | 42.67 | **60.31** | +41.3% | **WARN** |
| **PB5 Action Snapshot & AI Perms (500)** | `ms` | 112.9 | 4.58 | 8.7 | 7.77 | 7.72 | **12.22** | +58.3% | **PASS** |
| **PB6 PayloadManager & DeepDiffer (50)** | `ms` | 8.08 | 3.7 | 4.43 | 5.36 | 5.02 | **7.57** | +50.8% | **PASS** |
| **PB13 datestamps_only 10x Saves (median)** | `ms` | — | — | — | 32.39 | 76.79 | **497.23** | +547.5% | **FAIL** |
| **PB15 ApplyRowChanges CoW (50 on 5k rows)** | `ms` | — | — | — | 60.89 | 20.92 | **39.93** | +90.9% | **WARN** |
| **PB15 BaseEngine PKMap 100 Row Deltas** | `ms` | — | — | — | 69.84 | 0.16 | **0.19** | +18.8% | **PASS** |
| **PB15 GetEntityObject SkipNewRecord (500)** | `ms` | — | — | — | 2.85 | 1.71 | **1.68** | -1.8% | **PASS** |
| **PB15 UserCache.UserByEmail (10k lookups)** | `ms` | — | — | — | 44.66 | 0.78 | **1.53** | +96.2% | **PASS** |
| **PB16 Narrow Search RunView (10 calls)** | `ms` | — | — | — | 105.1 | 95.9 | **480.03** | +400.6% | **FAIL** |
| **PB17 TwoTier L1 CoW (200 reads + 50 deltas)** | `ms` | — | — | — | 32.18 | 1.35 | **1.45** | +7.4% | **PASS** |
| **PB17 FrozenRow WeakMap Wire (5k x 20)** | `ms` | — | — | — | 15.86 | 2.61 | **3.77** | +44.4% | **PASS** |
| **PB7 Sage 4-Turn Step Storage** | `bytes` | 179831 | 52774 | 52699 | 84218 | 52870 | **52871** | 0% | **PASS** |
| **PB8 Query Builder + Strategist Storage** | `bytes` | 172499 | 119464 | 119588 | 126565 | 126526 | **110357** | -12.8% | **PASS** |
| **PB9 Research Agent + Writer Storage** | `bytes` | 157183 | 103911 | 104050 | 104158 | 104119 | **120560** | +15.8% | **FAIL** |
| **Calibrated Aggregate Primitives Ratio (suite_ms / cal_ms)** | `x` | — | — | — | — | 4.25x | **15.27x (3.59x vs baseline)** | +259% | **FAIL** |
| **PB4 TemplateEngine Calibrated Ratio (pb4_ms / cal_ms)** | `x` | — | — | — | — | 0.63x | **0.82x (1.3x vs baseline)** | +30% | **WARN** |
| **PB13 datestamps_only 10x Saves Calibrated Ratio (pb13_ms / cal_ms)** | `x` | — | — | — | — | 1.13x | **6.73x (5.96x vs baseline)** | +496% | **FAIL** |
| **PB16 Narrow Search RunView Calibrated Ratio (pb16_ms / cal_ms)** | `x` | — | — | — | — | 1.42x | **6.5x (4.58x vs baseline)** | +358% | **FAIL** |
| **Calibrated Aggregate Agent Framework Ratio (suite_ms / cal_ms)** | `x` | — | — | — | — | 17.22x | **15.39x (0.89x vs baseline)** | -11% | **IMPROVED** |
| **PB7 Sage Calibrated Framework Ratio (pb7_ms / cal_ms)** | `x` | — | — | — | — | 6.62x | **5.02x (0.76x vs baseline)** | -24% | **IMPROVED** |
| **PB8 Query Builder Calibrated Framework Ratio (pb8_ms / cal_ms)** | `x` | — | — | — | — | 7.85x | **5.31x (0.68x vs baseline)** | -32% | **IMPROVED** |
| **PB9 Research Agent Calibrated Framework Ratio (pb9_ms / cal_ms)** | `x` | — | — | — | — | 2.76x | **5.06x (1.83x vs baseline)** | +83% | **FAIL** |
| **PB16 Narrow Search SQL Columns Projected** | `cols` | — | — | — | 37 | 2 | **2** | 0% | **PASS** |
| **PB16 MJ: Record Changes Count Targets Base Table** | `bool` | — | — | — | false | true | **true** | — | **PASS** |
| **PB15 BaseEngine PKMap vs Linear Speedup Ratio** | `x` | — | — | — | 1.0 | 99.3x | **106.4x** | — | **PASS** |
| **PB15 UserCache.UserByEmail vs Linear Speedup Ratio** | `x` | — | — | — | 1.0 | 54.1x | **44.2x** | — | **PASS** |
| **PB17 FrozenRow WeakMap vs JSON.stringify Speedup** | `x` | — | — | — | 1.0 | 6.23x | **5.5x** | — | **PASS** |
