# Slice 0 Report — Performance, Query-Plan & Classifier Proof Spike

**Parent Plan:** [`plans/mj-core-record-access-framework.md`](./mj-core-record-access-framework.md)  
**Scope:** Slice 0 acceptance gates (`{{IsAnonymous}}` token support, `SQLParser` / `ScreenRoleRowFilterText` verification, dual-DB 100k+-grant live execution plans, and schema design validation before Slice 1 migration freeze).

---

## 1. Track A — `{{IsAnonymous}}` Token & Dual-Dialect Classifier Proof

### 1.1 Code Changes Shipped in Slice 0
- **`@memberjunction/core`**:
  - Added `RLS_SESSION_KEYS.IsAnonymous = 'mj.is_anonymous'`, nullable `RLSSessionStamp.IsAnonymous: boolean | null` (`null` on `EMPTY_RLS_SESSION_STAMP` so unstamped pooled connections preserve SQL `NULL` semantics), `BuildRLSSessionStamp` (`true` when `IsMagicLinkAnonymous || WidgetGuestContext`, else `false`), and `ValidateRLSSessionStampLengths` in `packages/MJCore/src/generic/rlsSessionIdentity.ts`.
  - Updated `RowLevelSecurityFilterInfo.substituteTokens` / `scalarTokenValue` in `packages/MJCore/src/generic/securityInfo.ts` (`''` when user ID is blank, `'1'` when `IsMagicLinkAnonymous || WidgetGuestContext`, else `'0'`).
- **`@memberjunction/sqlserver-dataprovider` & `@memberjunction/postgresql-dataprovider`**:
  - Added 11th session key parameter `__mj_rls_is_anonymous` (`mj.is_anonymous`) in `BuildSQLServerSessionStampPrefix` (`packages/SQLServerDataProvider/src/rlsSessionStamping.ts`) and updated `POSTGRESQL_RLS_STAMP_SQL` (`$1..$11`, `$12`) in `packages/PostgreSQLDataProvider/src/rlsSessionStamping.ts`.
- **`@memberjunction/core-entities-server`**:
  - Registered `'IsAnonymous'` in `EXACT_REGISTERED_TOKENS` (`packages/MJCoreEntitiesServer/src/custom/rowFilterValidation.ts`).
- **`@memberjunction/sql-parser`**:
  - Registered `IsAnonymous: { SessionKey: 'mj.is_anonymous', ValueKind: 'text' }` in `RLS_STAMPED_TOKEN_MAP` (`packages/SQLParser/src/rlsFilterClassifier.ts`).
  - Extended `analyzeTokenComparisonContexts` (`equalityOpLhsEndBefore` / `equalityOpRhsStartAfter`) so:
    1. Adjacent two-token `<>` and `!=` operators produced by `LexSQL` (`'<'` + `'>'`, `'!'` + `'='`) are recognized cleanly across all equality/inequality comparisons; and
    2. Comparisons of `'{{IsAnonymous}}'` strictly against `'0'` / `'1'` (`'{{IsAnonymous}}' <> '1'`, `'1' != '{{IsAnonymous}}'`) validate as `{ Kind: 'text' }` (`Native`), while arbitrary literals (`'abc'`) or bare tokens remain `'Application'`.

### 1.2 Classifier & Validator Proof
- **`SQLParser` (`ClassifyRowLevelSecurityFilter`):** Verified `Native / Native` with empty `Reasons` on both SQL Server and PostgreSQL for:
  - Standalone `{{IsAnonymous}}` predicates (and `Application / Application` rejection on `'{{IsAnonymous}}' <> 'abc'`);
  - Canonical **Example A (`Deal`)** with `vwUserEffectivePrincipals` join + separate `Everyone` / `Public` broadcast `EXISTS` branch;
  - Canonical **Example B (`Activity` + `ActivityLink`)** including `RecordUUID` / `RecordKey`, `RecordHierarchyClosure` containment branch, broadcast branch, and `'Catalog'` `EntityPermission` branch; and
  - Standalone **Task Containment (`ParentInherit`)** with `RecordHierarchyClosure` + `RecordAccessGrant` + `vwUserEffectivePrincipals`.
- **`ScreenRoleRowFilterText`:** Verified `[]` (zero validation issues) for `{{IsAnonymous}}`, Example A (`Deal`), and Example B (`Activity` + `ActivityLink`).

---

## 2. Track B — Live Dual-DB 100k+-Grant Benchmark & Matrix Proof

Isolated containers on dedicated non-standard ports (`SQL Server 2022` and `PostgreSQL 16`, torn down after capture) were seeded identically with:
- `105,011` `RecordAccessGrant` rows,
- `5,044` `RecordHierarchyClosure` rows (10-level `Reporting` chain Depth `0..9` + `Containment` subtree),
- `50,004` `Deal` rows, `10,006` `Activity` + `ActivityLink` rows (`ID|<UUID>`, raw UUID, and composite `'ORD-99|1'`), and `5,003` `Task` rows (`T0(Team) -> T1(Private) -> T2(Team)` with `T1` subtree ancestors cut off).

### 2.1 Security Matrix Parity (SQL Server `EXECUTE AS USER = 'mj_app'` + `CREATE SECURITY POLICY`, PostgreSQL `FORCE ROW LEVEL SECURITY` + `security_invoker = true` under `NOBYPASSRLS` `mj_app`)
All assertions passed on both engines:
1. `vwUserEffectivePrincipals` returned `0` rows for `ANONYMOUS_USER_ID` (`273910df-28f1-45c1-a8f8-6e9ad8e5f008`) even when assigned `UI` in `UserRole` (`R3` fix).
2. Unstamped sessions returned `0` rows across `Deal`, `Activity`, and `Task`.
3. Owner (`Bob`) saw `D1`, `D2`, `A1`, `A2`, `A3 ('ID|...')`, `N1`, `Mixed`, `T0`, `T1`, `T2`.
4. Hierarchy (`Manager M` hop-1, `Director D` hop-2) inherited `D1`, `D2`, `A1`, `A2`, `A3`, `T0`, `T1`, `T2`, and remained denied `N1` (`InheritUpHierarchy = 0`).
5. Peer (`Peer P`) saw `D1`, `A2`, `A3` (`ID|<UUID>` via computed `RecordUUID`), `ACT_COMP_KEY` (`ORD-99|1` via `RecordKey`), and `T0`; remained denied `D2`, Private `A1`, Private `T1`, and Grandchild `T2` (`R2` subtree cut-off).
6. Unrelated `Colleague Q` saw only broadcast `Everyone`/`Public` deals and was denied `ACT_MIXED_CAT` (linked to both `Catalog` `Product` and restricted `Deal D2`).
7. Anonymous guest (`mj.user_id = ANON_USER_ID`, `mj.is_anonymous = '1'`) saw `Deal Public` only and was denied `Deal Everyone`.

### 2.2 Latency & Query-Plan Summary (`15` runs after warmup)

| Query | SQL Server 2022 p50 / p95 | SQL Server Plan & Logical Reads | PostgreSQL 16 Exec / Client p50 / Client p95 | PostgreSQL Plan Highlights |
|---|---|---|---|---|
| `Q1_Deal_PointLookup` (`Peer` reads `D1`) | `7.03 ms` / `11.16 ms` | `Deal` `3`, `RAG` `6` (`IDX_RAG_TargetUUID_Read` Seek), `RHC` `7`, `User` `18` | `0.113 ms` / `8.86 ms` / `28.16 ms` | `Index Scan Deal_pkey`; `Index Only Scan IDX_RAG_TargetUUID_Read` (`Heap Fetches: 0`); `Index Only Scan IDX_RHC_AncestorUUID` (`Heap Fetches: 0`) |
| `Q2_Deal_Feed50` (`Bob` ~10k deals) | `12.40 ms` / `20.89 ms` | `Deal` `7`, `RAG` `1,565`, `RHC` `816` (`IDX_PGM_*`, `IDX_RHC_*`, `IDX_RAG_TargetUUID_Read` Seeks) | `5.508 ms` / `9.39 ms` / `25.46 ms` | `Limit` -> `Index Scan Deal_pkey` + `hashed SubPlan` via `Index Only Scan IDX_RAG_Principal_Read` (`Heap Fetches: 0`) |
| `Q3_Deal_TopExec_Depth9` (50k subordinate grants) | `5.04 ms` / `8.03 ms` | `Deal` `5`, `RAG` `297`, `RHC` `156` (early `Top` termination) | `16.637 ms` / `20.65 ms` / `28.48 ms` | `Index Only Scan IDX_RAG_Principal_Read` (`50,003` rows into `hashed SubPlan`, `Heap Fetches: 0`) |
| `Q4_Activity_PolyFeed50` (`Peer` polymorphic links) | `29.00 ms` / `37.18 ms` | `Activity` `5`, `ActivityLink` `681` (`IDX_ActivityLink_Activity`), `RAG` `3,397` (`IDX_RAG_TargetUUID_Read` + `IDX_RAG_TargetKey_Read`) | `30.122 ms` / `35.15 ms` / `43.23 ms` | `Index Only Scan IDX_ActivityLink_Activity` (`Heap Fetches: 0`) + `BitmapOr` (`IDX_RAG_TargetUUID_Read` + `IDX_RAG_TargetKey_Read`) |
| `Q5b_Task_Containment50_Colleague` (typical density) | `6.77 ms` / `38.31 ms` | `Task` `3`, `RAG` `162`, `RHC` `325` (`IDX_RHC_DescendantUUID`, `IDX_RAG_TargetUUID_Read` Seeks) | `8.597 ms` / `13.78 ms` / `19.85 ms` | Inverted `Index Only Scan IDX_RAG_Principal_Read` -> `IDX_RHC_AncestorUUID` (`Heap Fetches: 0`) |
| `Q5_Task_Containment50_SparseBob` (3 / 5,003 tasks) | `106.14 ms` / `124.51 ms` | `Top(50)` walks `Task` PK (`54` reads) -> `5,004` `RAG` & `10,006` `RHC` seeks | `1.440 ms` / `8.15 ms` / `32.82 ms` | Inverted `Index Only Scan IDX_RAG_Principal_Read` (`13` buffers) -> `IDX_RHC_AncestorUUID` (`5` buffers, `Heap Fetches: 0`) |

---

## 3. Schema Findings Carried Forward into Slice 1 & Later Slices

1. **SQL Server Computed-Column Filtered-Index Restriction (`Msg 10609`):** Live SQL Server 2022 rejects `CREATE INDEX [IDX_*] ON [schema].[Table]([EntityID], [RecordUUID]) WHERE [RecordUUID] IS NOT NULL` because `RecordUUID` is a persisted computed column.
   - **Slice 1/4/5 DDL Adjustment:** On SQL Server, omit `WHERE [RecordUUID] IS NOT NULL` from indexes keyed by computed `RecordUUID` (use `CREATE INDEX [IDX_*] ON [schema].[Table]([EntityID], [RecordUUID]) INCLUDE ([RecordID])`); keep the partial `WHERE "RecordUUID" IS NOT NULL` predicate on PostgreSQL where `GENERATED ALWAYS AS (...) STORED` columns are valid in partial index predicates.
2. **PostgreSQL `Q4` Polymorphic `SubPlan` Evaluation:** PostgreSQL `Q4_Activity_PolyFeed50` still finishes in `30.1 ms` execution (`35.15 ms` client p50), though the planner re-evaluates `Append` (`vwUserEffectivePrincipals`) inside `ActivityLink` loops (`463 loops`). Slice 4/5 can evaluate whether an additional index or CTE hint helps under larger activity link counts without blocking Slice 1.
3. **SQL Server Sparse `TOP (50)` Containment Row-Goal:** When a caller sees fewer than `50` tasks out of `5,000+` (`0.06%` selectivity), SQL Server's `TOP (50)` row-goal drives from `Task` PK (`106 ms`), whereas typical users finish in `6.77 ms` (`p50`) and PG inverts to `IDX_RAG_Principal_Read` (`1.44 ms`). Noted for Slice 3/5 containment views if sparse users hit large task tables.
