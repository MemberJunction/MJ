# Plan: field-level security is not enforced on PostgreSQL

**Status:** fixed on `next` via `migrations-pg/v6/V202612041030__v6.3.x__PG_Recreate_vwEntities_And_vwEntityFields_FLS.pg-only.sql`, the PG base-view column parity CI gate in `.github/workflows/pg-migrations.yml`, removal of the Finding 310 workaround in `canon-wave2-security.fixtures.ts`, and end-to-end cross-DB check `IT226` (`fls-cross-db-enforcement`). Backport / release-note rollout remains tracked with the owner.
**Owner:** Jordan Fanapour (field-level security).
**Found by:** the Canon run (finding 310, wave 2; seen again in CI on wave 4, [MJ 7123](https://github.com/MemberJunction/MJ/pull/7123)).

## The problem

On PostgreSQL the view `__mj."vwEntities"` does not return `EnableFieldLevelSecurity`. Entity metadata is loaded from that view, so every `EntityInfo` on a PostgreSQL host has `EnableFieldLevelSecurity = false`, whatever the `Entity` row says. Every enforcement point checks that flag first, so **field-level security is switched off for every entity on PostgreSQL**. `EntityFieldPermission` rows are loaded but never applied. Nothing errors.

SQL Server is not affected: its `vwEntities` selects `e.*`, so a new column on `Entity` appears in the view when the view is refreshed.

## Evidence

Checked on `next` at `bf2ea8314`.

- `Entity.EnableFieldLevelSecurity` was added by `V202609111002__v6.1.x__Entity_Field_Permissions` (both dialects). The PostgreSQL file adds the column and does not recreate `vwEntities`.
- Four PostgreSQL migrations create or replace `__mj."vwEntities"`, each with an explicit column list. None of the four lists `EnableFieldLevelSecurity`:
  - `migrations-pg/v6/V202608202230__v6.1.x__PG_CodeGen_Regen.pg-only.sql`
  - `migrations-pg/v6/V202609081111__v6.1.x__Entity_SubtypeSelector.pg.sql`
  - `migrations-pg/v6/V202610291300__v6.2.x__Add_Entity_AutoUpdateDisplayName.pg.sql`
  - `migrations-pg/v6/V202611091235__v6.3.x__Store_Entity_Programmatic_Names.pg.sql` (line 182, the current definition)
- The SQL Server twin of the last one, `migrations/v6/V202611091235__v6.3.x__Store_Entity_Programmatic_Names.sql` line 265, is `CREATE OR ALTER VIEW … SELECT e.*, …`.
- So the PostgreSQL view has never returned the column since it was added in 6.1. The gap is in every release from 6.1 on, including `6.3.0-edge.3`.
- `AutoUpdateDisplayName` is present in the current PostgreSQL column list (line 263 of `V202611091235`, added by `V202610291300`). `EnableFieldLevelSecurity` is the only `Entity` column confirmed missing; step 1 below still compares the whole column list.
- CI evidence: `canon-wave2-authority.W2A3` asserts that a reader denied `AuthorityTierID` on `MJ: Graph Edges` does not get the tier. It passes on SQL Server. On PostgreSQL it passes only because the test fixture sets the flag on the loaded `EntityInfo` by hand (`packages/TestingFramework/integration-test-suite/src/checks/canon-wave2-security.fixtures.ts`, the block marked "Finding 310"). When a background metadata reload ran between two calls, the flag went back to false and the denied reader received the real tier ([job log](https://github.com/MemberJunction/MJ/actions/runs/46947318823/job/143701048147)).

Not verified: a manual check on a live PostgreSQL host with a real role and a denied field. The reading of the code and the CI run agree, but that check should be the first step of the work.

## Who is affected

Any host on PostgreSQL that has turned on field-level security for an entity and added field permissions. Their denied fields are readable and writable by the roles they were denied to, through every path that relies on the flag: entity loads, `RunView`, GraphQL, REST, MCP, agent data sources, record names, constraint error text. Hosts on SQL Server are not affected. A host that has never enabled field-level security sees no change.

## Proposed fix

1. **A new PostgreSQL migration that recreates `__mj."vwEntities"` with every column of `__mj."Entity"`**, adding `EnableFieldLevelSecurity` and any other `Entity` column a full comparison shows missing, and refreshes the views that read it (`vwEntityFields` joins it twice). The shipped migrations are not edited. Decide whether a SQL Server migration with the same version is needed as an empty twin, or whether this goes in as a `.pg-only.sql` file like `V202608202230`.
2. **Check `vwEntityFields` and the other app-owned views with explicit column lists on PostgreSQL** for the same drift, and fix what is found in the same migration.
3. **A gate so it cannot recur.** For each app-owned view that is `SELECT base.*` on SQL Server and an explicit list on PostgreSQL, compare the base table's columns with the view's columns after a fresh PostgreSQL apply, and fail when a table column is missing from the view. The "PG migration validation" job is the natural home.
4. **Fix the cause in the converter**, if `mj migrate convert` is what expands `e.*` into a frozen list: a later `ALTER TABLE … ADD` on the base table should cause the view to be re-emitted.
5. **Remove the test workaround** in `canon-wave2-security.fixtures.ts` (the hand-set flag and the patched `EntityByName`, `EntityByID` and `Refresh`), and let the field-security integration checks run on PostgreSQL against the real view.
6. **An integration check on PostgreSQL** that enables field-level security on one entity through the entity object, denies one field to one role, reloads metadata, and reads the row as that role through `RunView` and a single-record load.
7. **Release note and backport.** State plainly that field-level security was not enforced on PostgreSQL from 6.1 until the fix. Decide which release lines get the migration.

## Questions for the owner

- Is there any PostgreSQL deployment today with field-level security enabled? That sets the urgency and whether those hosts need telling directly.
- Should hosts be told to treat field permissions on PostgreSQL as not enforced until they have the fix?
- Does anything else read entity flags from a PostgreSQL view with a frozen column list (`vwEntityFields`, `vwEntityRelationships`, `vwApplications`)?
- Is the right long-term shape a generated PostgreSQL view (regenerated whenever the table changes), not a hand-maintained list?

## Out of scope

The Canon run does not fix this. Its branch carries a test-only workaround so that its own checks can run on PostgreSQL, and that workaround is listed above for removal.
