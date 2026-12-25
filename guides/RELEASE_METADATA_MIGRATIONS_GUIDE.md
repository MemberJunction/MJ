# Release Metadata Migrations

How curated metadata reaches a MemberJunction install — for MJ core, for MemberJunction BizApps, and for any external third-party Open App. This guide states the architecture, per-repo release contract, and CLI automation (`mj release metadata-migration` and `mj sync push --app-schema`).

---

## 1. The Model

```mermaid
flowchart LR
    PR["Feature PR (declarative metadata/*.json only)"] -->|"Merged to next"| REL["Release Prep (Build Engineer)"]
    REL -->|"mj release metadata-migration (Fresh DB + migrate + logged push)"| SQL["Single *__Metadata_Sync.sql (+ .pg.sql via convert --split)"]
    SQL -->|"Committed in release"| INS["mj migrate / mj app install / upgrade"]
    INS --> DB["Deployed SQL Server & PostgreSQL DBs"]
```

Three rules govern the entire lifecycle:

1. **Install and upgrade run migrations only.** `mj migrate`, and `mj app install` / upgrade for Open Apps, run the package's migrations folder and nothing else. There is no "metadata phase", by design, and none should be added. A record that exists only as JSON under `metadata/` (or an app's other sync directories) is not on anyone else's database until a release materializes it as SQL.
2. **Individual PRs never ship metadata migration SQL.** A PR that changes metadata contributes the declarative JSON only: fields, `@lookup` / `@file` / `@parent` references, a `primaryKey` from `uuidgen`, and no `sync` block. Turning that JSON into SQL is a separate release-time step. So a PR that changes metadata JSON without a `*__Metadata_Sync.sql` file is correct, and neither human nor AI reviewers should flag the missing file as a defect.
3. **The build engineer produces one metadata migration per release.** It holds the net change relative to the last release, for MJ and for each Open App. One generation per release: split the file into parts with distinct ascending Flyway timestamps (`+1 min` per part) only when it exceeds `splitMaxLines` (at top-level `GO` batch boundaries), never into one delta per PR.

---

## 2. Canonical Per-Repo Release Contract (`mj-release.json` / `mj-app.json`)

Every repository — Core MJ, MemberJunction BizApps, and any external third-party Open App — declares its release metadata-sync, certification, publish, and backport configuration in one machine-readable contract conforming to [`schemas/mj-release.schema.json`](../schemas/mj-release.schema.json):

- **Core MJ & tool repos:** root [`mj-release.json`](../mj-release.json).
- **Open Apps (first-party and third-party):** either an embedded `"release"` block in `mj-app.json` (conforming to `$defs.embeddedRelease`, automatically inheriting `appName`, `schema`, and `repoType: "open-app"` from `mj-app.json`, with `topoDependencies` defaulting to `[]`) or a self-contained standalone root `mj-release.json`.
- **Canonical slug namespace:** `appName` and `topoDependencies` use lowercase repository/app slugs matching `estate-certify` (`core-mj`, `mj-bizapps-common`, `acme-crm`). SQL `schema` names are capped at 63 characters for PostgreSQL portability.
- **Zero org hardcoding:** any third-party schema name (e.g. `acme_crm`), custom `topoDependencies`, custom test suites, and opaque `credentialRef` work out of the box.
- **Safety latch:** `publish.dryRunOnly` defaults to `true`, and `publish.hitlPolicy.lts` is always `"github-issue"`. This contract flag is read by the SWF `build-engineer` dry-run orchestrator (GitHub `publish.yml` enforcement is a separate follow-up after dry-run rehearsal sign-off).

Validate locally and in CI (`pnpm run check:guards` runs it automatically):

```bash
pnpm run check:release-contract
```

---

## 3. Native `--app-schema` SQL Rewriting & `mj release metadata-migration`

Historically, generating an Open App `Metadata_Sync` migration required manual post-processing of raw SQL logs (risking corrupted string literals, missed schema references, or forgotten holdbacks). MJ CLI handles these steps natively:

### Automated One-Command Recipe (`mj release metadata-migration`)

Inside the Core MJ monorepo, invoke the workspace CLI via `node packages/MJCLI/bin/run.js` (or `pnpm run mj`); inside an Open App repo with `@memberjunction/cli` installed, invoke `pnpm exec mj`:

```bash
# Preview the exact plan with zero side effects (Core MJ repo root)
node packages/MJCLI/bin/run.js release metadata-migration --dry-run --json

# Run live generation against a fresh throwaway database
node packages/MJCLI/bin/run.js release metadata-migration \
  --dir . \
  --holdback-unreleased \
  --check-codegen-drift \
  --json
```

What `mj release metadata-migration` executes deterministically from `mj-release.json` / `mj-app.json`:

1. **Fresh-DB preflight & crash-recoverable holdback of added-since-tag `*__Metadata_Sync*.sql` files:** First refuses to run if an unfinished crash journal exists under `.mj-release/holdback/` (run `--recover-holdback` to restore) OR if `<appSchema>.flyway_schema_history` already has applied migrations (bypass only with `--allow-nonfresh-db`). Discovers newly added (`git diff --relative --no-renames --diff-filter=A`) or untracked files matching `metadataSync.holdbackUnreleasedGlob` since `LastReleaseTag` (resolved via `metadataSync.tagPattern`, default `v*`). Fails closed if no prior tag exists, and refuses `--initial-release` whenever any git tag already exists. Signal handlers (`SIGINT`, `SIGTERM`, `SIGHUP`) are registered **before** moving files into `.mj-release/holdback/<runId>/` (journal path printed to stderr first); backups are NEVER deleted if any restore fails; default mode restores superseded files with `RequiresAction: true` and `git rm` / `rm` guidance (or keeps them in a preserved archive when `--replace-held-back` is passed).
2. **Migrate the target schema:** Runs `mj migrate --schema <appSchema> --dir <migrationsDir>` for Open Apps, or plain `mj migrate` for Core MJ (preserving `mj.config.cjs`'s `migrationsLocation` across baselines).
3. **Run SQL-logged `mj sync push` with `--log-sql --sql-log-dir <tmp>` and `--app-schema` / `--core-schema`:** Pushes every directory in `metadataSync.includedDirs` with `--ci --format json --log-sql --sql-log-dir <tempDir>` (and `--app-schema <appSchema> --core-schema <coreSchema>` for Open Apps). Strictly validates `{ success: true, data: { ... } }` JSON output, fails closed if mutations occurred without a non-empty SQL log OR if held-back files existed yet zero SQL was emitted, and cleans up the temp log directory in `finally`.
4. **SQL-lexical placeholder verification & splitting:** When `--app-schema` (or `schemaPlaceholders`) is active, `SqlLoggingSessionImpl` writes `-- mj-app-schema: <appSchema>` in the log header and rewrites core references to `${mjSchema}` and app references to `${flyway:defaultSchema}` via the canonical single-pass SQL lexical scanner (`@memberjunction/generic-database-provider`). The runner verifies zero literal `__mj.` or `<appSchema>.` references leaked into executable SQL code (without remapping already-placeholdered `${flyway:defaultSchema}` app calls), and splits large scripts at top-level `GO` boundaries with distinct ascending Flyway timestamps (`+1 min` per part) when `metadataSync.splitMaxLines` is exceeded.
5. **Convert PostgreSQL counterpart (`pgConvert: true`):** Snapshots `metadataSync.pgMigrationsDir` recursively before conversion and invokes `mj migrate convert --split` (inline `mj-sync` conversion without needing a live PG DB; skip with `--skip-pg`, or opt into `--bake-codegen` only with `--pg-env-file <path>`). On any downstream failure, newly created `.pg.sql` files are deleted and any overwritten pre-existing `.pg.sql` files are restored to their exact prior bytes.
6. **Verify zero CodeGen drift (`verifyCodeGenNoDrift: true`):** Captures a `git status --porcelain -z` SHA-256 working-tree snapshot resolved against `git rev-parse --show-toplevel` (works in subdirectory apps too) before and after `mj codegen`, failing closed outside git or on any file mutation and rolling back SQL Server and PostgreSQL outputs.
7. **Emit structured JSON (`--json`):** Returns a deterministic machine-readable summary for the Build Engineer workflow (`SWF build-engineer`) and human reviewers.

### Native `--app-schema`, `--auto-app-schema`, and `--log-sql` on `mj sync push`

When running `mj sync push` directly in an Open App repository:

```bash
# Explicit Open App schema rewriting (forces migration-formatted SQL logging)
pnpm exec mj sync push --dir metadata --ci --log-sql --app-schema __mj_BizAppsCommon --format json

# Auto-discover schema from mj-release.json or mj-app.json
pnpm exec mj sync push --dir metadata --ci --log-sql --auto-app-schema --format json
```

> **Prerequisite:** Passing `--app-schema` or `--auto-app-schema` requires migration SQL logging to be enabled — either pass `--log-sql` (optionally with `--sql-log-dir <dir>` and `--core-schema <schema>`) or configure `sqlLogging.enabled: true` and `sqlLogging.formatAsMigration: true` in `.mj-sync.json`. Without it, `mj sync push` fails closed rather than silently skipping schema rewriting.

| Reference in SQL code (with `--app-schema` / `schemaPlaceholders` active) | Rewritten to | Why |
|---|---|---|
| Core MJ calls (`[__mj].`, `__mj.`, or legacy `${flyway:defaultSchema}.` core logs) | `${mjSchema}.` (preserving brackets/quotes) | Core procedures and tables live in MJ's schema, not `<appSchema>` |
| App schema calls (`[<appSchema>].`, `<appSchema>.`, case-insensitive) | `${flyway:defaultSchema}.` (preserving brackets/quotes) | Allows deployment to any custom schema name |
| Single-quoted strings (`'...'`, `N'...'`, `E'...'`), comments (`--`, nested `/* ... */`), non-qualifier identifiers (`[User's Name]`) | **Unchanged** | String data, comments, and column names are never corrupted |
| PostgreSQL dollar-quoted code blocks (`$$...$$`) | **Scanned as SQL code** | `DO $$` / function bodies rewrite schema qualifiers while still protecting `'...'` literals inside them |

*(Note: Core MJ `mj sync push` invoked without `schemaPlaceholders` or `--app-schema` retains the legacy `defaultSchemaName` single-schema rewrite for backward compatibility.)*

### Manual Reference: Core vs. Open Apps

- **MJ Core:** Follow [`DEPLOYMENT.md`](../DEPLOYMENT.md), **Step 3: Handle Metadata Changes** (and Step 8 for PG counterparts via `pg-migrate-v2`), or run `node packages/MJCLI/bin/run.js release metadata-migration --dry-run --json` from the repo root.
- **Open Apps:** Follow the app repo's `docs/RELEASE_RUNBOOK.md` (shipped by `open-app-template`) and its `mj-app.json` `"release"` block.

### CodeGen at Release Time

CodeGen is **not needed** to generate the metadata seed, because `mj migrate` on a fresh database already replays every `CodeGen_Run_*.sql`. Running `mj codegen` afterwards (automated via `verifyCodeGenNoDrift: true` / `--check-codegen-drift`) is a zero-drift verification check: it should produce nothing, and any diff means migrations and committed generated code have drifted.

---

## 4. Diagnosing Rows Missing After a Fresh Install

Usually the cause is **not** the installer:

1. **Check for a deliberate exception first.** Some apps leave specific directories out of their seed on purpose for operators to push after install (documented in `metadataSync.excludedOptionalDirs` in the release contract and in the seed header). BizApps Caliber's `bundles/` and `task-types/` are an example. Missing rows from a directory like that are expected, and a post-install push is the documented step — not a workaround.
2. **Otherwise, find the missed release.** Identify the releases of the package that shipped no `Metadata_Sync` migration after the missing records were added. The fix is a new release of that package with its net metadata migration, owned by its build engineer. State it plainly: *"vX.Y shipped without its metadata migration."*
3. **Do not propose an installer change or a workaround script.**

---

## 5. Dual-Platform Checklist (SQL Server + PostgreSQL)

When a release ships a `*__Metadata_Sync.sql` migration, its PostgreSQL counterpart (`migrations-pg/vN/*.pg.sql`) **must** ship in the same release:

- Convert `Metadata_Sync` migrations deterministically with `mj migrate convert --split` (inline `mj-sync` conversion, automatically invoked by `mj release metadata-migration` when `metadataSync.pgConvert: true`; never freehand translation or comment-only marker files). For DDL migrations that also require baked PG CodeGen views/procs, run `mj migrate convert --split --bake-codegen` against a live PostgreSQL working DB (or pass `--bake-codegen --pg-env-file <path>`).
- Verify on a fresh PostgreSQL database so migrate-only deployments stay in parity with SQL Server.
- Understand the failure modes and remediation vocabulary in the [PG Migration Glossary](PG_MIGRATION_GLOSSARY.md).

---

## Related Guides & Package References

- [PG Migration Glossary](PG_MIGRATION_GLOSSARY.md) — Terminology for SQL Server → PostgreSQL metadata-sync releases, marker files, and reseed migrations
- [Release Engineering Runbook](RELEASE_ENGINEERING_RUNBOOK.md) — Full release operations, Release Fortress certification, and cutover procedures
- [Migration and CodeGen Workflow Guide](MIGRATION_CODEGEN_WORKFLOW_GUIDE.md) — Ordering rules for migrations, `mj sync push`, and CodeGen
- [Postgres Schema Casing Guide](POSTGRES_SCHEMA_CASING_GUIDE.md) — Identifier casing rules for PostgreSQL migrations
- [`schemas/mj-release.schema.json`](../schemas/mj-release.schema.json) — Canonical JSON Schema for `mj-release.json` and `mj-app.json` `"release"` blocks
- [`DEPLOYMENT.md`](../DEPLOYMENT.md) — Step 3 (Handle Metadata Changes) and Step 8 (PG counterparts)
- [`metadata/CLAUDE.md`](../metadata/CLAUDE.md) — Declarative metadata authoring rules for MJ core
- [`migrations/CLAUDE.md`](../migrations/CLAUDE.md) — Migration layout and dual-platform rules
- [`packages/MJCLI/README.md`](../packages/MJCLI/README.md) — `mj release`, `mj migrate`, `mj sync`, and `mj migrate convert` CLI reference
