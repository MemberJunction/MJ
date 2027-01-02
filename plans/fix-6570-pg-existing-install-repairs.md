# #6570 — PostgreSQL: existing installs need six data repairs

Working notes. Branch `fix/6570-pg-existing-install-repairs` from `origin/next` @ `e2e3ca37d0` (2026-12-13).
Reproduced on a throwaway PostgreSQL 17 container with private databases.

## 1. Understand

The issue (filed 2026-11-11 against 6.3.0-edge.0) lists six repairs that a PostgreSQL database
*upgraded* from an earlier 6.x needs, because the code fixes for those bugs only stop new damage.
Its premise was "feature PRs cannot ship `migrations-pg/**`". That premise is out of date on `next`:
`migrations/CLAUDE.md` now requires a PR that adds a migration to ship its PG counterpart, and
hand-written `.pg-only.sql` repairs ship in normal PRs (precedent: PR #6565,
`V202612101000__v6.3.x__Restore_Pruned_Virtual_EntityFields.pg-only.sql`).

## 2–3. Locate + history (per item)

| # | Item | Linked issue | State on `next` (to verify live) |
|---|---|---|---|
| 1 | `vw*Active` alternate views frozen | #6539 (closed by #6572) | `vwAIAgentsActive` rebuilt in v6.3.0-edge.1 PG counterparts (PR #6741). Others: audit live. |
| 2 | `vwSQLColumnsAndEntityFields` reports generated-column expr as default | #6511 (closed by #6572) | Fixed in CodeGen's support objects only; shipped view last defined in a migration — check live. |
| 3 | `UQ_EntityFormContribution_*` NULLs distinct | #5194 (open) | No repair found yet. |
| 4 | `R__RefreshMetadata` has no field sync | #5650, #6538 item 6 (open) | `migrations-pg/v5/R__RefreshMetadata.pg-only.sql` still syncs AllowsNull only. |
| 5 | `vwEntities` / `vwEntityFields` missing columns | #5649 (closed 2026-12-07) | `V202612041030__v6.3.x__PG_Recreate_vwEntities_And_vwEntityFields_FLS.pg-only.sql`. Verify live. |
| 6 | `V202609031400` PG counterpart has literal `Sequence`s | #4385 (open) | Still literal — check. |

## 4. Reproduce (live, 2026-12-13)

Three private databases (PG 17, `max_locks_per_transaction=2048` — the 5.46 baseline
runs out of lock slots at the default when three migrates run at once):

| DB | Path | History rows |
|---|---|---|
| `mj_fresh` | empty → `next` `migrations-pg` | 268 |
| `mj_up626` | empty → `v6.2.6` `migrations-pg` (git archive) → `next` | 270 |
| `mj_upedge0` | empty → `v6.3.0-edge.0` → `next` | 269 |

Checks were ad-hoc catalog queries; the durable form is `scripts/pg-migrate-only-invariants.sql`.

| # | Result on all three DBs |
|---|---|
| 1 | **Already fixed.** All 6 alternate views have the same column count as their base view (`vwAIAgentsActive` 112 = 112). |
| 2 | **Still broken.** Shipped `vwSQLColumnsAndEntityFields` = v5.46 baseline copy: `DefaultValue = fnMapPGDefaultToMJ(pg_get_expr(...))` with no generated-column guard. (First check was wrong: `attgenerated` only appears in `IsComputed`.) |
| 3 | **Still broken.** Both `UQ_EntityFormContribution_*` have `indnullsnotdistinct = false`. |
| 4 | `AIModelCost.PriceTypeID` default is present (edge.4 one-field repair). Only `EntityIndex.NativeType` (`''`) lacks its default. But see the Sequence finding below. |
| 5 | **Already fixed** (V202612041030): no table column missing from `vwEntities`/`vwEntityFields`; 85 = 85 and 81 = 81 rows. |
| 6 | Literal sequences in `V202609031400` are harmless on their own (entity is new in that file; existing rows are parked first). **But** `MJ: Conversation Skills` ends with its 8 real fields at `Sequence` 100001–100008, behind its 3 virtual fields — on fresh installs too. |

New findings:

- **Parked Sequences (fresh and upgraded):** 37 entities, 419 EntityField rows at `Sequence >= 100000`
  (e.g. `MJ: AI Prompt Runs` 107 of 111). CodeGen's baked SQL parks existing fields at +100000 before
  inserting new ones and relies on R__RefreshMetadata to renumber (`manage-metadata.ts:642`,
  `:7354`). SQL Server's R__ does (`spUpdateExistingEntityFieldsFromSchema`); PostgreSQL's does not.
  `providerBase.ts:7947` sorts `EntityInfo.Fields` by `Sequence`, so field order is wrong at runtime.
- **8 EntityField rows missing on upgraded DBs only:** hierarchy fields of `MJ: AI Agent Categories`
  and `MJ: Artifact Types` (`ParentIDDepth/Path/IsLeaf/ChildCount`). Inserted by `V202608201800`,
  pruned by R__ in 6.1/6.2/edge.0 because those views lacked the columns, columns re-added by
  `V202611131724` (vwArtifactTypes) and `V202611271804` (vwAIAgentCategories) without the rows.
  #6565 restored the other 36 rows of this class; its list predates these two views.
- **Migrate-only DBs run stale CodeGen support routines:** `spUpdateExistingEntityFieldsFromSchema(text,text)`
  etc. are the v5.46 baseline copies; `spRecompileAllViews` does not exist, so R__'s stale-view
  warning never runs on a migrate-only install. The Open App refresh (`open-app-metadata-refresh.ts`)
  calls these same stale routines — which is why #6511 still fails on migrate-only installs.

## 5. Root cause

One cause behind items 2, 4, 6 and the parked Sequences: CodeGen's PostgreSQL metadata support
objects (`metadataSupportObjects.ts`) are refreshed only when `mj codegen` runs. A migrate-only PG
install (the supported production path) keeps the v5.46-baseline copies forever, and PG's
`R__RefreshMetadata` calls only a subset (AllowsNull + prune), while CodeGen-emitted migration SQL
assumes R__ renumbers every field as SQL Server's does.

Item 3: converted before the converter learned `NULLS NOT DISTINCT` (it emits it now,
`SQLConverter/src/rules/ExpressionHelpers.ts:1039`).

## 6. Spread

- Unique indexes with a nullable key column, NULLs distinct, predicate not excluding the NULLs:
  ~23 in `__mj` besides the two named (same predicates as SQL Server, so SS refuses duplicates PG accepts).
- Dry run of CodeGen's current field sync on `mj_fresh` (rolled back): Sequence 1272 rows,
  IsUnique 329 (composite-key columns wrongly unique), Type 76 (PG-native names `UUID`/`TEXT`/`TIMESTAMPTZ`
  in metadata), Description 39, Length 17, DefaultValue 11, IsVirtual 8, Precision 8, RelatedEntity* 4
  (`MJ: Identity Claims` FKs), Scale 3. Some are lossy PG mappings (char(64)→nchar(128),
  tinyint→smallint, `AI Agents.LogoURL` 510→-1 because PG column is TEXT, cost precision 18,6→19,8).

## 7. Gap

- No upgrade-path test for PostgreSQL (fresh vs upgraded parity). PR #6565 said the same.
- No check that migrate-only PG metadata matches what the field sync would produce.

## 8–9. Fix (decisions: item 4 = full sync like SQL Server; item 3 = all 25, skip + warn on duplicates)

- **R__RefreshMetadata.pg-only.sql** installs CodeGen's metadata support objects (generated section,
  `scripts/sync-pg-metadata-support-objects.mjs`, `--check` in CI), then runs the SQL Server order:
  spRecompileAllViews → spUpdateExistingEntitiesFromSchema → spUpdateSchemaInfoFromDatabase →
  spDeleteUnneededEntityFields → spUpdateExistingEntityFieldsFromSchema → spSetDefaultColumnWidthWhereNeeded.
  Fixes items 2 (#6511 view), 4 and 6 (parked Sequences renumbered), and the stale baseline routines.
  The old AllowsNull UPDATE is gone: the field sync does it for real columns. It skipped nothing for
  virtual entities, so it had set `MJ: Latest Feature Values` view columns to AllowsNull = true
  (PG views always report is_nullable = YES); SQL Server's and CodeGen's sync skip virtual entities.
- **V202612131200__v6.3.x__PG_Existing_Install_Repairs.pg-only.sql**: (1) restore the 8 hierarchy rows
  (values from a fresh install, apply-time Sequence, skip if present); (2) 25 unique indexes/constraints
  → NULLS NOT DISTINCT, skipped with a WARNING (server log) when duplicates exist; (3) Latest Feature
  Values AllowsNull back to the inserted false.
- Shipped V202609031400 (literal Sequences, #4385) not edited: an edit does not reach existing installs;
  the R__ renumbering fixes the outcome.
- Skyway (separate repo) does not print server NOTICE/WARNING messages; the WARNING is in the PG server
  log (`log_min_messages = warning` by default — seen in `docker logs`). Follow-up for Skyway.

## 10. Tests

- `scripts/pg-migrate-only-invariants.sql` — red on unfixed next (parked Sequences in 37 entities;
  spRecompileAllViews missing; 25 NULLS-DISTINCT indexes; the stale baseline sync itself fails with
  `value too long for type character varying(255)`), green after the fix.
- CI (`pg-migrations.yml`): generator `--check`; invariants after the fresh apply; upgrade leg from the
  latest stable tag (vX.Y.Z) that must match the fresh install's EntityField metadata (rows and every
  schema-derived attribute) and pass the invariants.

## 11. Review round 1 (PR #7674)

Reproduced and fixed: `UQ_OpenApp_Schema` folded to lower case on pre-v5.34 installs (case-insensitive
match); a foreign key on one of the 25 constraints aborted the migrate (now a WARNING); a write between
the duplicate check and the new index aborted it (table locked first); the shape guard missed DESC,
opclass, collation, method and deferrable (now checked); R__ dropped the grants on the objects it
recreates (ACL saved and restored); invariant check 3 flagged INCLUDE columns and trusted OR
predicates; check 4 was one-directional; check 5 omitted three columns the sync writes; the 6c diff
compared row names only; `push.paths` missed the CodeGen PG provider; the generator accepted any flag;
the Open App AllowsNull heal had the same virtual-entity defect as the old R__.

## 12. Review round 2 (mj-maintainer)

- Changeset `minor` (precedent #6565). `check:changeset` counts only `migrations/`, so it flags it locally.
- Why the full refresh: measured on a fresh migrate-only `next` in a rolled-back transaction; the
  numbers are in the R__ header. Every change is a correction toward what `mj codegen` writes.
- Unique-index loop moved from the versioned migration to R__ section 4, so a skipped index is
  retried on every migrate (verified: delete the duplicate, plain `mj migrate` rebuilds it).
- Grant restore matches by OID: verified with schema default privileges, a revoked PUBLIC, a
  default ACL, and a same-named overload that section 1 does not recreate.
- Generated-section parity is now a CodeGenLib unit test (required `Run unit tests` check).
