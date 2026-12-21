# MemberJunction Platform Performance Assessment & Next-Wave Roadmap (Waves 7–11)

> **Status:** Wave 7 Unified Platform Optimizations shipped (`perf/wave-7-unified-platform-optimizations`). Items completed in Wave 7 are marked `[x]` below with verified before/after measurements; deferred items remain tracked for Wave 8+.

---

## Wave 7 Shipped Results (Verified Before/After)

| Workstream | Status | Verified Before → After Metrics |
|---|---|---|
| **1. Composite & Filtered DB Indexes (SS + PG via `pg-migrate-v2`)** | `[x]` Shipped | 4 non-redundant composite/filtered indexes (`UserNotification`, `ConversationDetail`, `AIAgentRunStep`, `AIAgentRun` active filtered) applied cleanly to both SQL Server and PostgreSQL (`V202612090600__v6.3.x__Performance_Wave7_Composite_Indexes`). |
| **2A. Columnar `RunViews` / `RunViewsWithCacheCheck` Wire Format** | `[x]` Shipped | Live 100-row `MJ: Entities` `RunViews`: **280,415 B → 95,248 B (-66.0% wire bytes)** with **100% byte-for-byte decoded parity** and FLS key-omission preservation (`__MJ_COLUMNAR_OMITTED__`). |
| **2B. Brotli + Pre-Compressed Buffer Cache + HTTP `ETag`/`304` + `GetDatasetItemsByCode`** | `[x]` Shipped | Live `GetDatasetItemsByCode("MJ_Metadata", ["Entities"])`: **1,483,572 B → 93,011 B (`br`, -93.7%)**; warm `If-None-Match` → **`304 Not Modified` (0 bytes)**; warm-stale `GetAndCacheDatasetByName` fetches only changed item codes. |
| **3. `SaveReturnMode: 'datestamps_only_on_update'` + Metadata Rollout** | `[x]` Shipped | `MJ: Conversations`, `MJ: Conversation Details`, `MJ: User Notifications` keep full `vw*` virtual-field hydration on `Create` (`spCreate*`) while skipping 8–13 JOIN / 3× recursive CTE view re-reads on `Update` (`spUpdate*` returns PK + datestamps only, SQL Server + PG parity). `MJ: Audit Logs`, `MJ: Record Changes`, `MJ: Error Logs`, `MJ: AI Agent Runs` remain `datestamps_only`. |
| **4. Azure OpenAI `PrefixPromptCache: true`** | `[x]` Shipped | Enabled `Configuration.ModelDefaults.LLM.PrefixPromptCache: true` on `Azure` vendor metadata (`metadata/ai-vendors/.ai-vendors.json`). |
| **5. Default Telemetry `broadcast.excludedEntities` + Extensibility** | `[x]` Shipped | Default excludes 8 pure telemetry/log entities (`DEFAULT_BROADCAST_EXCLUDED_ENTITIES`); adds `broadcast.additionalExcludedEntities` config union + `RegisterBroadcastExcludedEntities()` programmatic hook for downstream Open Apps. |
| **6. Server CPU Hotspots + `Server-Timing`** | `[x]` Shipped | `uuidFilterParameterizer` WeakMap relation cache + O(1) `FieldByName`; deduplicated double `GetEffectiveRowFilterWhereClause`; precomputed SHA-256 token digest `Map` in `GetDataResolver`; shared `FieldMapper` & batched `ResolvePermissionsBatch` in `ResolverBase`; strictly user-keyed request-scoped `ArtifactPermissionEngine` memoization + in-flight coalescing; `Server-Timing` HTTP header (`auth`, `rls`, `sql`, `serialize`, `total`). |
| **7. SharedWorker Diet (`@memberjunction/graphql-dataprovider/worker`)** | `[x]` Shipped | Built `MJExplorer` SharedWorker chunk: **5.74 MB → 275.33 KB (-95.3%)**, 1 self-contained chunk with zero `core-entities` / `ai-*` / `theme-engine` duplication. |
| **8. Explorer Lazy Loading + Post-First-Paint Idle Background Prefetch** | `[x]` Shipped | `ConversationsModule` & `CoreGeneratedFormsModule` removed from eager `AppModule` + excluded from `BootstrapLite`; wildcard `LazyModuleRegistry` + `requestIdleCallback` idle background prefetch wired in `ShellComponent`. Initial `AppModule` boot closure: **29.67 MB → 21.08 MB (-8.59 MB / -29.0%)**. |
| **9. Remove Legacy Per-Entity GraphQL Read Operations + Root-Only Directives** | `[x]` Shipped | `packages/MJServer/src/generated/graphql-schemas/__mj.ts`: **130,623 → 102,374 LOC (-21.6%)**, **3,730 → 1,558 operations (-2,172 legacy read queries / -58.2%, 0 per-entity `@Query` left, all 1,558 `@Mutation` preserved)**. `GetEntityRecord` generic resolver replaces per-entity PK queries; `ApplyBuiltInDirectivesTransformer` scoped to `MapperKind.ROOT_FIELD` + `@RequireSystemUser`-annotated fields only. |

---

## 1. Executive Summary & Prior Performance Baseline (Zero Duplication)

Prior performance waves already harvested major micro-CPU, prompt-cache, multi-tab, and read-side RLS wins. Verified baseline on `next` prior to Wave 7:

| Prior Wave / PR | Already Shipped (Verified Baseline) | Concrete Verified Metrics (`wave4-baseline.json`, `IT128`, `IT219`, `IT233`) |
|---|---|---|
| **Waves 1–3 & PR `#2839`** | O(1) `EntityInfo.FieldByName` / `BaseEngine` PK & `UserByEmail` indexes, `SaveReturnMode: 'datestamps_only'` (25 entities), `CanCountFromBaseTable` (504 SS / 505 PG), single-write `spUpdate*`, `RecordChangePayload` skip, `LazyEntityInfo` + `_raw` lazy hydration (non-IS-A `BaseEntity`), `CreateSharedMetadataShell`, `FrozenRowSerializationCache` | `PB1–PB6` primitives `337.06ms → 87.65ms` (SS) / `74.57ms` (PG); `PB15` `99.3×` / `54.1×`; `PB17` Frozen row wire `6.23×`; `PB19` RecordChange skip `54.45×` SS / `64.22×` PG; `PB20` `LazyEntityInfo` `7.73ms` construct / `0.02ms` 5-field touch |
| **Wave 4 & Benchmarks (`IT128` PB7–PB23)** | Step payload dedup pointers, L1 frozen CoW + Redis row-hash cache (`TwoTierCacheStorageProvider`), PG read-only pool scaling (`PgReadOnlyPoolMax: 50`), Explorer `FastStartupMode` + `PreloadActiveAuthProvider` + `preValidateAndRefresh` + `GetMultipleDatasetStatusByName`, `LAZY_FEATURE_CONFIG` (`ng-dashboards`, `ng-explorer-settings`, LiveKit) | `PB7` Sage step payload `179.8 KB → 52.9 KB` (`76.5%` saved); `PB13` 25 datestamps-only entities; `PB21` frozen subset wire `5.34×`; `PB22` 10-tab shared cache (`1` WS, `1` RunView) |
| **Wave 6B / 6C (`PB22`, `PB23`)** | `SharedTabKernel` (single-origin WS/L1/IDB multiplexing), Edge AI Omnibox Float32 local embeddings | `PB22` `0` tab 2–10 IDB reads, `9` dedup IDB writes saved; `PB23` `0.300ms`/query |
| **AI Prompt Caching (`PR #4508`)** | Trailing `<mj-runtime-state>`, Anthropic `cache_control` breakpoint split, append-only vs replace-in-place, action-failure circuit breaker | Iter 3+ cache hit rates: Sonnet 4.6 `89.9%` (`-80.1%` cost), Opus 5.5 `78.9%`, Grok 4.7 `90.5%`, GPT 5.6 `78.4%`, Gemini 2.5 `74.8%`, Cerebras `95.7%` |
| **4-Pillar RLS Perf (`#7461`/`#7465`/`#7462`, `IT219`/`IT233`)** | UEP materialization (`V202612082100`), SQL compile-barrier UDFs (`_b`, `_l`, `_s` + `@__mj_nb`), `AutoParameterizeLiteralUUIDs`, `OPENJSON`/`ANY(uuid[])` batched queries, targeted RLS composite indexes | `IT219` `≤22` SS / `≤100` PG reads on 5k details; `IT233` guards: warm write `≤150ms`, view select `≤100ms`, cold-compile `<300ms / <50MB` SS & `<150ms` PG |

---

## 2. Roadmap Checklist (Wave 7 Completed + Wave 8+ Deferred Items)

### Wave 7 — Unified Platform Optimizations *(SHIPPED)*
- [x] Ship smart default `excludedEntities` in `MJServer/src/config.ts` (`DEFAULT_BROADCAST_EXCLUDED_ENTITIES`), `additionalExcludedEntities`, and `RegisterBroadcastExcludedEntities(...)`.
- [x] Add `SaveReturnMode: 'datestamps_only_on_update'` across `MJCore`, providers, and `CodeGenLib` (SQL Server + PG); enable on `MJ: Conversations`, `MJ: Conversation Details`, `MJ: User Notifications` (keeping full view hydration on Create, datestamps-only on Update).
- [x] Set `PrefixPromptCache: true` on Azure OpenAI vendor metadata (`metadata/ai-vendors/.ai-vendors.json`).
- [x] Core CPU hotspots: WeakMap entity relation lookup cache + `FieldByName()` in `uuidFilterParameterizer.ts`; deduplicate `GetEffectiveRowFilterWhereClause` in `GenericDatabaseProvider.ts`; precompute SHA-256 token digest `Map` in `GetDataResolver.ts`; shared `FieldMapper` & batched `ResolvePermissionsBatch` in `ResolverBase.ts`; request-scoped user-keyed memoization + in-flight coalescing on `ArtifactPermissionEngine`.
- [x] Composite & filtered DB indexes (SQL Server + PostgreSQL via `pg-migrate-v2`) on `UserNotification`, `ConversationDetail`, `AIAgentRunStep`, `AIAgentRun` (`RecordChange` and `AIAgentRun(AgentID, StartedAt)` already existed).
- [x] Emit `Server-Timing` headers (`auth`, `rls`, `sql`, `serialize`, `total`) from `MJServer`.
- [x] Export `@memberjunction/graphql-dataprovider/worker` subpath, shrinking SharedWorker from **5.74 MB → 275.33 KB (-95.3%)**.
- [x] Remove eager `ConversationsModule` and `CoreGeneratedFormsModule` from `AppModule` / `BootstrapLite`; add wildcard `LazyModuleRegistry` + `requestIdleCallback` post-first-paint idle background prefetch, shrinking `AppModule` boot closure from **29.67 MB → 21.08 MB (-29.0%)**.
- [x] Columnar `RunViews` / `RunViewsWithCacheCheck` wire format (`Columns`, `PrimaryKeyColumnIndices`, `RowsJSON`) cutting live wire bytes **-66.0%** with 100% parity.
- [x] Negotiated Brotli (`br`) + bounded LRU pre-compressed `Buffer` cache + HTTP `ETag`/`304` + `GetDatasetItemsByCode` warm-stale delta sync.
- [x] Stop emitting legacy per-entity GraphQL read operations (`All<E>s`, `Find<E>ByID`, `Run<E>View*`) in `graphql_server_codegen.ts` (`__mj.ts`: **130,623 → 102,374 LOC**, **3,730 → 1,558 operations**, **0** legacy reads left); add generic `GetEntityRecord`; scope `ApplyBuiltInDirectivesTransformer` to `MapperKind.ROOT_FIELD` + `@RequireSystemUser` fields only.

### Wave 8+ — Deferred Structural Bets (Future Roadmap)
- [ ] **Explorer Deeper Bundle Diet (Target `21.08 MB → 4–5 MB`)**:
  - Dynamic-import heavy viewers (`ag-grid-enterprise`, `xlsx`, `pdfjs-dist`, `pptx`, `mermaid`, `three`, `@memberjunction/ng-artifacts` viewers, `@memberjunction/ng-react` runtime, Krisp WASM) on viewer activation rather than static `ExplorerCoreModule` imports.
  - Flatten Explorer post-auth boot waterfall (batch `InstanceConfigEngine` + `UserInfoEngine` + Home widgets into one `RunViewsWithCacheCheck`; defer `UserViewEngine` / `ActionEngineBase` until Add-Pin opens).
  - Tighten `packages/MJExplorer/angular.json` budgets (`initial ≤ 6 MB`, `anyChunk ≤ 2 MB`) + add `check:explorer-bundle-budget` CI gate.
- [ ] **MJAPI Async Readiness & Server Cache Harmonization**:
  - Move `SweepInterruptedRuns`, non-critical `StartupManager` engines, and advisory probes off the critical `MarkReady()` path; batch RLS runtime health introspection into a single catalog query.
  - Harmonize `LocalCacheManager` (150 MB) vs `TwoTierCacheStorageProvider` L1 (128 MB), adopt binary/compressed buffers in `RedisLocalStorageProvider`, and replace `SCAN` loops with Redis Sets.
  - Add `MJ_SCHEMA_PROFILE=1` CI gate (`objectTypeCount`, `fieldCount`, `schemaBuildMs`, `rssDeltaMB`).
- [ ] **Write-Side RLS Consolidation & IS-A Lazy Hydration**:
  - JS-side fail-closed fast-path for simple `CheckCreateRLS` / `CheckUpdateRLSPostImage` predicates (0 DB round-trips); project only RLS-referenced columns in `BuildRLSSyntheticRowProjectionsParameterized`; fold remaining write-RLS SQL into the same batch/CTE as DML (`3–4 → 1` DB round-trip).
  - Enable `_raw` lazy hydration for read-only IS-A `BaseEntity` instances (`baseEntity.ts`).
- [ ] **`_Lean` `AlternateBaseViews` & Structural Telemetry Ratchets**:
  - Ship `vwConversationDetails_Lean`, `vwAIAgentRuns_Lean`, `vwAIAgentRunSteps_Lean`, `vwAIPromptRuns_Lean` via `MJ: Entity Alternate Base Views` (omitting 3× recursive hierarchy CTEs and `NVARCHAR(MAX)` LOBs on list views; SQL Server + PG parity via `pg-migrate-v2`).
  - Extend `ProviderCallProfiler` (`perf-profiler.ts`) with `HeapUsedDeltaBytes`, `RssPeakBytes`, `WirePayloadBytes`, and `MaxLogicalReads` ratchets across `IT128`, `IT219`, and `IT233` (`PB24` index-scan & ring-buffer churn, `PB25` wire-byte & delta-sync ceilings).
