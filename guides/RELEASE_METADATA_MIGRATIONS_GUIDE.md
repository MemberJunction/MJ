# Release Metadata Migrations

How curated metadata reaches a MemberJunction install — for MJ core and for every Open App. This guide states the architecture and release contract. The step-by-step operator checklist lives in one place per package, linked below, so it cannot drift.

---

## 1. The Model

```mermaid
flowchart LR
    PR["Feature PR (declarative metadata/*.json only)"] -->|"Merged to next"| REL["Release Prep (Build Engineer)"]
    REL -->|"Fresh DB + mj migrate + logged mj sync push"| SQL["Single *__Metadata_Sync.sql (+ .pg.sql via pg-migrate-v2)"]
    SQL -->|"Committed in release"| INS["mj migrate / mj app install / upgrade"]
    INS --> DB["Deployed SQL Server & PostgreSQL DBs"]
```

Three rules govern the entire lifecycle:

1. **Install and upgrade run migrations only.** `mj migrate`, and `mj app install` / upgrade for Open Apps, run the package's migrations folder and nothing else. There is no "metadata phase", by design, and none should be added. A record that exists only as JSON under `metadata/` (or an app's other sync directories) is not on anyone else's database until a release materializes it as SQL.
2. **Individual PRs never ship metadata migration SQL.** A PR that changes metadata contributes the declarative JSON only: fields, `@lookup` / `@file` / `@parent` references, a `primaryKey` from `uuidgen`, and no `sync` block. Turning that JSON into SQL is a separate release-time step. So a PR that changes metadata JSON without a `*__Metadata_Sync.sql` file is correct, and neither human nor AI reviewers should flag the missing file as a defect.
3. **The build engineer produces one metadata migration per release.** It holds the net change relative to the last release, for MJ and for each Open App. One generation per release: split the file into parts only when it is too large for a single file, never into one delta per PR.

---

## 2. The Recipe: Core vs. Open Apps

### MJ Core

Follow [`DEPLOYMENT.md`](../DEPLOYMENT.md), **Step 3: Handle Metadata Changes**. That is the canonical process the build engineer executes for every release (including Step 8 for the PostgreSQL counterpart produced via `pg-migrate-v2`).

### Open Apps

Follow the app repo's own recipe, linked from its `CLAUDE.md` (for example, `bizapps-common`'s `migrations/README.md`, "Regenerating the metadata seed"). The shape matches core — a fresh database plus a logged `mj sync push` — with **three critical differences** (the raw push log is **not** shippable as-is):

1. **Migrate the app's schema, not core.** Run:
   ```bash
   mj migrate --schema __mj_<App> --dir ./migrations
   ```
   (Most Open Apps wrap this as `pnpm run mj:migrate`.) Plain `mj migrate` migrates core.
2. **Hold back any unreleased `Metadata_Sync`** before migrating the generation database. Otherwise its records already match the JSON, the push emits nothing for them, and they end up in no migration.
3. **Fix the schema references in the log.** The SQL logger writes core stored-procedure calls as `${flyway:defaultSchema}`, which in an app migration resolves to the app's schema (`__mj_<App>.spCreateAction`, which does not exist). Apply both substitutions:

| Reference in raw SQL log | Replace with | Why |
|---|---|---|
| Core SP calls logged as `${flyway:defaultSchema}.sp*` | `${mjSchema}.sp*` | Core procedures live in MJ's schema, not `__mj_<App>` |
| App SP calls logged as literal `__mj_<App>.sp*` | `${flyway:defaultSchema}.sp*` | Allows deployment to a custom schema name |

### CodeGen at Release Time

CodeGen is **not needed** to generate the metadata seed, because `mj migrate` on a fresh database already replays every `CodeGen_Run_*.sql`. Running `mj codegen` afterwards is an optional drift check: it should produce nothing, and any output means something is wrong.

---

## 3. Diagnosing Rows Missing After a Fresh Install

Usually the cause is **not** the installer:

1. **Check for a deliberate exception first.** Some apps leave specific directories out of their seed on purpose for operators to push after install. BizApps Caliber's `bundles/` and `task-types/` are an example, documented in the header of its seed migration. Missing rows from a directory like that are expected, and a post-install push is the documented step — not a workaround. Read the app's seed header and its `CLAUDE.md` before calling it a missed seed.
2. **Otherwise, find the missed release.** Identify the releases of the package that shipped no `Metadata_Sync` migration after the missing records were added. The fix is a new release of that package with its net metadata migration, owned by its build engineer. State it plainly: *"vX.Y shipped without its metadata migration."*
3. **Do not propose an installer change or a workaround script.**

---

## 4. Dual-Platform Checklist (SQL Server + PostgreSQL)

When a release ships a `*__Metadata_Sync.sql` migration, its PostgreSQL counterpart (`migrations-pg/vN/*.pg.sql`) **must** ship in the same release:

- Convert deterministically using `mj migrate convert --split --bake-codegen` (never freehand translation or comment-only marker files).
- Verify on a fresh PostgreSQL database so migrate-only deployments stay in parity with SQL Server.
- Understand the failure modes and remediation vocabulary in the [PG Migration Glossary](PG_MIGRATION_GLOSSARY.md).

---

## Related Guides & Package References

- [PG Migration Glossary](PG_MIGRATION_GLOSSARY.md) — Terminology for SQL Server → PostgreSQL metadata-sync releases, marker files, and reseed migrations
- [Release Engineering Runbook](RELEASE_ENGINEERING_RUNBOOK.md) — Full release operations and cutover procedures
- [Migration and CodeGen Workflow Guide](MIGRATION_CODEGEN_WORKFLOW_GUIDE.md) — Ordering rules for migrations, `mj sync push`, and CodeGen
- [Postgres Schema Casing Guide](POSTGRES_SCHEMA_CASING_GUIDE.md) — Identifier casing rules for PostgreSQL migrations
- [`DEPLOYMENT.md`](../DEPLOYMENT.md) — Step 3 (Handle Metadata Changes) and Step 8 (PG counterparts)
- [`metadata/CLAUDE.md`](../metadata/CLAUDE.md) — Declarative metadata authoring rules for MJ core
- [`migrations/CLAUDE.md`](../migrations/CLAUDE.md) — Migration layout and dual-platform rules
- [`packages/MJCLI/README.md`](../packages/MJCLI/README.md) — `mj migrate`, `mj sync`, and `mj migrate convert` CLI reference
