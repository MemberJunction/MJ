# MemberJunction Performance & Agent Overhead Benchmark Report

- **Timestamp**: `2026-12-30T04:41:27.920Z`
- **Database**: `MJ_SecHarden_M4`
- **Primitives Total CPU Time (PB1–PB6)**: **125.42 ms**
- **`SaveReturnMode: 'datestamps_only'` Entities Active (PB13)**: **25** (`{"__mj":25}`)
- **Median of 10x `ErrorLog` Saves with `datestamps_only` (PB13)**: **35.02 ms**

## 1. Core, Cache & SQL Primitive Microbenchmarks (PB1–PB6, PB13, PB15–PB17)

| Check | Benchmark | Elapsed / Value |
|---|---|---:|
| **PB1** | `ClassFactory` (`GetRegistration` + `GetAllRegistrations`) & `ObjectCache.Find` (10k iters / 450 classes) | 5.01 ms |
| **PB2** | `EntityInfo.ChildEntities` + `BaseEntity` Hydration (`LoadFromData`/`SetMany`/`GetAll`) + FLS (2,000 rows x 25 fields) | 26.19 ms |
| **PB3** | `LocalCacheManager` `SetRunViewResult` + `SetDataset` + `GetStats` (80 large entries) | 1.07 ms |
| **PB4** | `TemplateEngineServer.RenderTemplateSimple` + `NunjucksSandbox` (1,000 renders) | 67.71 ms |
| **PB5** | `RedactParamsToJSON` + `AIEngineBase` permissions & catalog lookup (500 iters) | 15.24 ms |
| **PB6** | `PayloadManager.applyAgentChangeRequest` + `DeepDiffer` (50 turns) | 10.2 ms |
| **PB13** | `SaveReturnMode: 'datestamps_only'` 10x `MJ: Error Logs` SQL roundtrips (25 entities configured) | 35.02 ms |
| **PB15** | `LocalCacheManager.ApplyRowChanges` CoW (50 updates on 5,000 rows) | 36.84 ms |
| **PB15** | `BaseEngine` `PKMap` O(1) row-delta merge (100 deltas on 2,000 rows) | 0.1 ms (171.8x vs linear) |
| **PB15** | `GetEntityObjectWithOptions({ SkipNewRecord: true })` (500 calls) | 3.11 ms (vs 3.81 ms default) |
| **PB15** | `UserCache.UserByEmail` secondary index (10,000 lookups across 500 users) | 1.4 ms (38.8x vs linear) |
| **PB16** | Narrow `Fields: ['ID', 'Name']` + `UserSearchString` `RunView` (10 calls on `MJ: Actions`) | 77.86 ms (2 cols vs 41 wide) |
| **PB16** | `CanCountFromBaseTable` entities & `MJ: Record Changes` base-table `COUNT(*)` | 570 entities (`baseTable=true`) |
| **PB17** | `TwoTierCacheStorageProvider` L1 frozen CoW (200 reads + 50 row deltas) | 1.21 ms (`zeroClone=true`) |
| **PB17** | `FrozenRowSerializationCache` `WeakMap` wire serialize (5,000 rows x 20 responses) | 3.02 ms (5.72x vs `JSON.stringify`) |
| **PB19** | `BuildRecordChangePayload` `skipFullRecordJSON` (500 x 32 KB rows) | 0.06 ms (vs 6.27 ms unskipped, 104.5x faster) |
| **PB19** | `CanCountFromBaseTable` subqueries & PG temporal + `EXISTS` `count_only` | 3/3 filters, 9.17 ms (`baseTable=true`) |
| **PB20** | `EntityInfo` lazy `Fields` construction (all 51.72 ms) & 5-entity access | 0.41 ms (storage roundtrip: 231.59 ms, structuredClone=true) |
| **PB21** | Wave 6A frozen `Fields` wire cache (5,000 rows x 20), PG pools, BGE worker cap, `UserByID` (10k) | 6.06 ms (4.58x), RO=50/Adhoc=10, BGE=100, `UserByID`=2.63 ms |
| **PB22** | Wave 6B `SharedTabKernel` (10 tabs: single WS, RunView coalescing, single-IDB L1 & write dedup) | WS=1, RV backend=1, IDB reads=0, dedup writes=9 (70.54 ms) |
| **PB23** | Wave 6C edge hint permission sanitization & `SimpleVectorService` float32 lookup (1,000 x 384d, 100 queries) | Discarded=3, Conf=0.9089, `Float32`=30.55 ms (0.3055 ms/query) |

## 2. Multi-Turn Agent Loop & SQL Server Footprint Benchmarks (PB7–PB12)

| Check / Agent | Mode | Wall Time (ms) | LLM Time (ms) | Framework Overhead (ms) | Runs | Steps | Total Step DB Bytes | Pointer Steps (Start / End) | Est. Dedup Savings |
|---|---|---:|---:|---:|---:|---:|---:|---|---:|
| **PB7: Sage (4-turn deterministic)** | `deterministic-testllm` | 294.69 | 169 | 125.69 | 1 | 8 | 52,870 B | 6 / 5 | 76.5% |
| **PB8: Query Builder + Query Strategist (deterministic)** | `deterministic-testllm` | 551 | 167 | 384 | 2 | 10 | 110,353 B | 4 / 3 | 50.6% |
| **PB9: Research Agent + Report Writer (deterministic)** | `deterministic-testllm` | 246.7 | 122 | 124.7 | 2 | 6 | 104,118 B | 2 / 1 | 32.1% |
| **PB10: Sage (live-model)** | `live-model` | 2137.56 | 1753 | 384.56 | 1 | 5 | 2,867 B | 0 / 0 | 0% |
| **PB11: Query Builder (live-model)** | `live-model` | 27545.99 | 27001 | 544.99 | 2 | 20 | 61,591 B | 13 / 9 | 28.7% |
| **PB12: Research Agent (live-model)** | `live-model` | 1863.13 | 1780 | 83.13 | 1 | 2 | 656 B | 0 / 0 | 0% |

## 3. Longitudinal Waves 1–4 & Baseline Regression Comparison (PB18)

| Metric | Unit | Pre-Wave-1 | Wave 2 | Wave 3 | Pre-Wave-4 | Wave 4 Baseline | Current | Delta vs Baseline | Status |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| **Aggregate Suite: Core/Cache/SQL Primitives (PB1–PB6, PB13, PB15–PB17) [informational ms]** | `ms` | — | — | — | 433.97 | 287.87 | **223.84** | -22.2% | **IMPROVED** |
| **Same-Run Calibration: Primitives Workload (median of bracketed samples) [informational ms]** | `ms` | — | — | — | — | 67.67 | **54.74** | -19.1% | **IMPROVED** |
| **Aggregate Suite: Deterministic Agent Framework Overhead (PB7–PB9) [informational ms]** | `ms` | — | 790.43 | 727.45 | 691.47 | 1491.08 | **634.39** | -57.5% | **IMPROVED** |
| **Same-Run Calibration: Agent Framework Workload (median of bracketed samples) [informational ms]** | `ms` | — | — | — | — | 86.59 | **75.7** | -12.6% | **IMPROVED** |
| **PB1–PB6 Primitives Total CPU** | `ms` | 337.06 | 52.5 | 66.04 | 69.68 | 87.65 | **65.28** | -25.5% | **IMPROVED** |
| **PB1 ClassFactory & ObjectCache (10k)** | `ms` | 53.68 | 2.57 | 3.01 | 2.38 | 3.28 | **5.01** | +52.7% | **PASS** |
| **PB2 BaseEntity Hydration & FLS (2k rows)** | `ms` | 75.39 | 6.68 | 18.3 | 18.95 | 27.53 | **26.19** | -4.9% | **PASS** |
| **PB3 LocalCacheManager Writes & Stats** | `ms` | 42.9 | 1.18 | 0.72 | 0.74 | 1.43 | **1.07** | -25.2% | **IMPROVED** |
| **PB4 TemplateEngine RenderSimple (1k)** | `ms` | 44.11 | 33.79 | 30.88 | 34.48 | 42.67 | **7.57** | -82.3% | **IMPROVED** |
| **PB5 Action Snapshot & AI Perms (500)** | `ms` | 112.9 | 4.58 | 8.7 | 7.77 | 7.72 | **15.24** | +97.4% | **WARN** |
| **PB6 PayloadManager & DeepDiffer (50)** | `ms` | 8.08 | 3.7 | 4.43 | 5.36 | 5.02 | **10.2** | +103.2% | **WARN** |
| **PB13 datestamps_only 10x Saves (median)** | `ms` | — | — | — | 32.39 | 76.79 | **35.02** | -54.4% | **IMPROVED** |
| **PB15 ApplyRowChanges CoW (50 on 5k rows)** | `ms` | — | — | — | 60.89 | 20.92 | **36.84** | +76.1% | **WARN** |
| **PB15 BaseEngine PKMap 100 Row Deltas** | `ms` | — | — | — | 69.84 | 0.16 | **0.1** | -37.5% | **IMPROVED** |
| **PB15 GetEntityObject SkipNewRecord (500)** | `ms` | — | — | — | 2.85 | 1.71 | **3.11** | +81.9% | **PASS** |
| **PB15 UserCache.UserByEmail (10k lookups)** | `ms` | — | — | — | 44.66 | 0.78 | **1.4** | +79.5% | **PASS** |
| **PB16 Narrow Search RunView (10 calls)** | `ms` | — | — | — | 105.1 | 95.9 | **77.86** | -18.8% | **IMPROVED** |
| **PB17 TwoTier L1 CoW (200 reads + 50 deltas)** | `ms` | — | — | — | 32.18 | 1.35 | **1.21** | -10.4% | **IMPROVED** |
| **PB17 FrozenRow WeakMap Wire (5k x 20)** | `ms` | — | — | — | 15.86 | 2.61 | **3.02** | +15.7% | **PASS** |
| **PB7 Sage 4-Turn Step Storage** | `bytes` | 179831 | 52774 | 52699 | 84218 | 52870 | **52870** | 0% | **PASS** |
| **PB8 Query Builder + Strategist Storage** | `bytes` | 172499 | 119464 | 119588 | 126565 | 126526 | **110353** | -12.8% | **PASS** |
| **PB9 Research Agent + Writer Storage** | `bytes` | 157183 | 103911 | 104050 | 104158 | 104119 | **104118** | 0% | **PASS** |
| **Calibrated Aggregate Primitives Ratio (suite_ms / cal_ms)** | `x` | — | — | — | — | 4.25x | **4.09x (0.96x vs baseline)** | -4% | **PASS** |
| **PB4 TemplateEngine Calibrated Ratio (pb4_ms / cal_ms)** | `x` | — | — | — | — | 0.63x | **0.17x (0.27x vs baseline)** | -73% | **IMPROVED** |
| **PB13 datestamps_only 10x Saves Calibrated Ratio (pb13_ms / cal_ms)** | `x` | — | — | — | — | 1.13x | **0.64x (0.57x vs baseline)** | -43% | **IMPROVED** |
| **PB16 Narrow Search RunView Calibrated Ratio (pb16_ms / cal_ms)** | `x` | — | — | — | — | 1.42x | **1.42x (1x vs baseline)** | 0% | **PASS** |
| **Calibrated Aggregate Agent Framework Ratio (suite_ms / cal_ms)** | `x` | — | — | — | — | 17.22x | **8.38x (0.49x vs baseline)** | -51% | **IMPROVED** |
| **PB7 Sage Calibrated Framework Ratio (pb7_ms / cal_ms)** | `x` | — | — | — | — | 6.62x | **1.66x (0.25x vs baseline)** | -75% | **IMPROVED** |
| **PB8 Query Builder Calibrated Framework Ratio (pb8_ms / cal_ms)** | `x` | — | — | — | — | 7.85x | **5.07x (0.65x vs baseline)** | -35% | **IMPROVED** |
| **PB9 Research Agent Calibrated Framework Ratio (pb9_ms / cal_ms)** | `x` | — | — | — | — | 2.76x | **1.65x (0.6x vs baseline)** | -40% | **IMPROVED** |
| **PB16 Narrow Search SQL Columns Projected** | `cols` | — | — | — | 37 | 2 | **2** | 0% | **PASS** |
| **PB16 MJ: Record Changes Count Targets Base Table** | `bool` | — | — | — | false | true | **true** | — | **PASS** |
| **PB15 BaseEngine PKMap vs Linear Speedup Ratio** | `x` | — | — | — | 1.0 | 99.3x | **171.8x** | — | **PASS** |
| **PB15 UserCache.UserByEmail vs Linear Speedup Ratio** | `x` | — | — | — | 1.0 | 54.1x | **38.8x** | — | **PASS** |
| **PB17 FrozenRow WeakMap vs JSON.stringify Speedup** | `x` | — | — | — | 1.0 | 6.23x | **5.72x** | — | **PASS** |
