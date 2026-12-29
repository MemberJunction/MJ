# PostgreSQL Migration Sync

Fully automated, unattended pipeline that converts SQL Server migrations to PostgreSQL, validates them, and produces a comprehensive parity report. Designed to run overnight without user interaction.

## New Tooling (Phase A/B/C — April 2026)

The following tools are now available and should be used instead of manual conversion steps:

### CLI Commands
- **`mj migrate convert`** — Batch-converts T-SQL migrations to PG using the rule-based SQLConverter pipeline. Auto-runs `deduplicateEntityFieldSequences()` as a post-step to fix `UQ_EntityField_EntityID_Sequence` collisions.
- **`mj migrate create "Description"`** — Scaffolds a new migration file with proper naming. Detects `dbPlatform` from config to produce `.pg.sql` or `.sql` with platform-idiomatic templates.
- **`mj migrate`** — Runs migrations via Skyway. When `dbPlatform: 'postgresql'`, automatically uses `PostgresProvider` and reads from `migrations-pg/`.

### Programmatic API
```typescript
import { convertFile, getRulesForDialects, deduplicateEntityFieldSequences, generateParityReport } from '@memberjunction/sql-converter';

// Convert a single file
const rules = getRulesForDialects('tsql', 'postgres');
convertFile({ Source: 'migrations/v5/V*.sql', SourceIsFile: true, OutputFile: 'migrations-pg/v5/V*.pg.sql', Rules: rules, IncludeHeader: false });

// Fix sequence collisions across all converted files
deduplicateEntityFieldSequences('migrations-pg/v5');

// Generate parity report
const report = generateParityReport('migrations/v5', 'migrations-pg/v5');
console.log(`Parity: ${report.parity}, Coverage: ${report.coveragePercent}%`);
```

### CI Workflow
`.github/workflows/pg-migrations.yml` — Triggered on PRs to `next` that change migrations, SQLConverter, or CodeGenLib. Spins up a PG 17 container, converts T-SQL→PG, applies migrations, verifies schema counts, and generates a parity report in GitHub Step Summary.

### Two-Pass Migration Workflow
Fresh PG installs require: `mj migrate` (DDL) → `mj codegen` → `mj migrate` (Metadata_Sync). This is because Metadata_Sync migrations call stored procs whose signatures are updated by CodeGen. The CI workflow handles this automatically.

### Reference Docs
- `plans/pg-migration-architecture/DEV_ON_PG_GUIDE.md` — Developer guide for running MJ on PG
- `plans/pg-migration-architecture/PG_MANUAL_FIXES_CATALOG.md` — Comprehensive catalog of every manual fix and automation status
- `migrations-pg/TESTING_GUIDE.md` — Reviewer guide for validating migration files

**You (local Claude Code) are the orchestrator.** You manage Docker, delegate all heavy work to Claude Code running autonomously inside the `claude-dev` container, and report results to the user. You NEVER manually edit migration files or fix SQL — all fixes go through the toolchain. If the toolchain can't handle a pattern, you document it for user review.

## Database Naming Convention

All PostgreSQL databases follow a **versioned naming convention** to avoid confusion about which schema version a database contains:

- **`MJ_PG_X_Y_Z`** — The primary versioned database created by each migration run (e.g., `MJ_PG_5_11_0`, `MJ_PG_5_12_0`). The version comes from the latest migration file's version tag (e.g., `v5.11.x` → `5_11_0`).
- **`MJ_PG_Migrate_Test`** — Scratch database for Phase 2 migration testing (dropped/recreated each run).
- **`MJ_PG_Compare_SQL`** — SQL Server comparison database for Phase 3 parity checks.

### Determining the Version
At the start of each run, determine the target version from the latest migration file:
```bash
# Get version from the latest migration filename (e.g., V202603111750__v5.11.x__... → 5_11_0)
LATEST_VERSION=$(ls migrations/v5/*.sql migrations-pg/v5/*.pg.sql migrations-pg/v5/*.pg-only.sql 2>/dev/null | sort | tail -1 | grep -oP 'v(\d+)\.(\d+)' | sed 's/v//' | sed 's/\./_/')
PG_DB_NAME="MJ_PG_${LATEST_VERSION}_0"
echo "Target PG database: $PG_DB_NAME"
```

This version is used throughout all phases. Pass it to CC in Docker task prompts as `{{PG_DB_NAME}}`.

## Delegation Pattern

All heavy work runs inside Docker via Claude Code with `--dangerously-skip-permissions`. The pattern for delegating a task:

1. **Write a task prompt** to a temp file on the host
2. **Copy it into the container**: `docker cp /tmp/pg-migrate-task.txt claude-dev:/tmp/task.txt`
3. **Launch CC in Docker**: `docker exec -d claude-dev bash -c 'cd /workspace/MJ && claude --dangerously-skip-permissions -p "$(cat /tmp/task.txt)" > /tmp/result.txt 2>&1 && echo __DONE__ >> /tmp/result.txt'`
4. **Poll for completion**: Check for `__DONE__` marker in `/tmp/result.txt` every 30 seconds via `docker exec claude-dev bash -c "tail -1 /tmp/result.txt 2>/dev/null"`
5. **Read the result**: `docker exec claude-dev bash -c "cat /tmp/result.txt"`

Use unique filenames per phase (e.g., `/tmp/task-phase2.txt`, `/tmp/result-phase2.txt`) to avoid collisions.

**IMPORTANT**: Each task prompt you send to CC in Docker must be fully self-contained — include all context, file paths, exact commands, and expected outcomes. CC in Docker has no memory of previous phases.

---

## Phase 0: Environment Setup

### Step 0a: Start Docker workbench with PostgreSQL

```bash
cd docker/workbench && docker compose --profile postgres up -d --build
```

Wait for both databases to be healthy:
```bash
# SQL Server
docker exec sql-claude bash -c 'until /opt/mssql-tools18/bin/sqlcmd -S localhost -U sa -P "$SA_PASSWORD" -C -Q "SELECT 1" &>/dev/null; do sleep 2; done'
# PostgreSQL
docker exec postgres-claude bash -c 'until pg_isready -U mj_admin; do sleep 2; done'
```

### Step 0b: Initialize the container environment

The container entrypoint is `tail -f /dev/null` (keeps it alive). Run essential setup:
```bash
docker exec claude-dev bash -c "npm update -g @anthropic-ai/claude-code @memberjunction/cli 2>/dev/null || true"
```

### Step 0c: Sync the repo inside Docker on a dedicated branch

Docker always works on a **dedicated branch** named `pg-migrate/<source-branch>` to keep the local branch clean. All conversion work, toolchain fixes, and test databases happen on this branch. Files are copied back to the host repo in Phase 5.

```bash
CURRENT_BRANCH=$(git rev-parse --abbrev-ref HEAD)
CURRENT_SHA=$(git rev-parse HEAD)
PG_BRANCH="pg-migrate/${CURRENT_BRANCH}"

# If /workspace/MJ doesn't exist yet, clone it
docker exec claude-dev bash -c "test -d /workspace/MJ/.git || git clone https://github.com/MemberJunction/MJ.git /workspace/MJ"

# Fetch, checkout source branch to get latest code, then create/reset the pg-migrate branch
docker exec claude-dev bash -c "cd /workspace/MJ && git fetch origin && git stash 2>/dev/null; git checkout $CURRENT_BRANCH 2>/dev/null || git checkout -b $CURRENT_BRANCH origin/$CURRENT_BRANCH; git reset --hard $CURRENT_SHA; git checkout -B $PG_BRANCH"
```

### Step 0d: Check Claude Code authentication inside Docker

```bash
docker exec claude-dev bash -c 'echo "Reply with exactly: AUTH_OK" | claude --dangerously-skip-permissions -p 2>&1 | head -20'
```

**If the output contains `AUTH_OK`**: CC is authenticated, continue.

**If not**: Stop and tell the user:
> Claude Code inside Docker is not authenticated. Please run:
> ```
> docker exec -it claude-dev claude
> ```
> Complete OAuth login, then run `/pg-migrate` again.

**Do NOT proceed past this point if CC in Docker is not authenticated.** This is a hard gate.

### Step 0e: Build required packages inside Docker

```bash
docker exec claude-dev bash -c "cd /workspace/MJ && npm install && npx turbo build --filter=@memberjunction/sql-converter --filter=@memberjunction/cli --filter=@memberjunction/sqlglot-ts --filter=@memberjunction/sql-dialect"
```

Verify the build succeeded before continuing.

---

## Phase 1: Discover Missing Migrations

Run this locally (on the host) since it's just file comparison. A T-SQL source
file is "covered" when a `.pg.sql` **OR** a hand-authored `.pg-only.sql` of the
same basename exists — you must subtract BOTH, or you will falsely flag V-files
that ship only as a `.pg-only.sql` override. Baselines (`B*`) and versioned
migrations (`V*`) are discovered separately because they are converted by
different phases.

```bash
# Basenames already covered on the PG side (.pg.sql OR .pg-only.sql)
PG_COVERED=$( { ls migrations-pg/v5/*.pg.sql      2>/dev/null | xargs -n1 basename | sed 's/\.pg\.sql$//';
                ls migrations-pg/v5/*.pg-only.sql 2>/dev/null | xargs -n1 basename | sed 's/\.pg-only\.sql$//'; } | sort -u )

# Versioned migrations (V*) needing PG conversion → handled by Phase 2
comm -23 <(ls migrations/v5/V*.sql | xargs -n1 basename | sed 's/\.sql$//' | sort) <(echo "$PG_COVERED")

# Baselines (B*) needing PG conversion → handled by Phase 2.5 (NOT Phase 2)
comm -23 <(ls migrations/v5/B*.sql | xargs -n1 basename | sed 's/\.sql$//' | sort) <(echo "$PG_COVERED")
```

Also note PG-only files (in `migrations-pg/v5/` with no SQL Server source) — these are intentional PG-specific patches; preserve them.

Report: "Found N versioned migrations and M baselines needing PG conversion" with the full lists.

**Phase 2.5, Phase 3, Phase 4, and Phase 4b ALWAYS run** — even when zero files are missing, Phase 2.5 still validates the active baseline and the later phases confirm the full migration stack works end-to-end.

---

## Phase 2: Convert and Validate (Delegated to CC in Docker)

This is the core phase. Build the task prompt below, substituting `{{MISSING_FILES_LIST}}` with the numbered list from Phase 1. Send to CC in Docker using the delegation pattern.

### Phase 2 Task Prompt

```
You are running inside the claude-dev Docker container with the MJ repo at /workspace/MJ.

Your job: Convert SQL Server migrations to PostgreSQL and validate them. Work through each file in order. Never manually edit converted files — always fix the toolchain and re-convert.

CRITICAL: ONLY convert the files listed below. Do NOT re-convert any existing .pg.sql files that are already present in migrations-pg/v5/. Even if the toolchain has improved, re-converting old migrations is a breaking change. Only new/missing migrations should be converted.

CRITICAL: Your converted output MUST NOT contain any "-- TODO:" comments, nor any "-- SKIPPED" comment that is NOT tagged "(INTENTIONAL)". Both represent unconverted SQL that will be silently dropped. A bare "-- SKIPPED: ..." means a rule gave up on a pattern — that is a toolchain bug: fix the relevant rule in packages/SQLConverter/src/rules/, rebuild, and re-convert. The ONLY acceptable skips are tagged "-- SKIPPED (INTENTIONAL): <reason>" (e.g. GRANT CONNECT with no PG equivalent, or a CRUD sproc for a deprecated entity whose return view no longer exists) — these are reviewed, justified, and emitted deliberately by the rules. Never hand-edit a skip tag; if a bare SKIPPED is actually justified, encode that in the rule so it emits the (INTENTIONAL) tag.

## Database Connections
- PostgreSQL: host=postgres-claude, port=5432, user=mj_admin, password=Claude2Pg99 (use PGPASSWORD env var)
- SQL Server: host=sql-claude, port=1433, user=sa, password=Claude2Sql99
  - sqlcmd: /opt/mssql-tools18/bin/sqlcmd -S sql-claude -U sa -P Claude2Sql99 -C

## Files to Convert (in order)
{{MISSING_FILES_LIST}}

## For Each File

### Step 1: Convert
```bash
pnpm mj sql-convert migrations/v5/FILENAME.sql --from tsql --to postgres --output migrations-pg/v5/FILENAME.pg.sql --schema __mj --verbose
```

### Step 2: Inspect
Read the converted file. Check for:
- Empty output or very small output relative to input
- `-- TODO:` comments (UNACCEPTABLE — fix the toolchain rule and re-convert)
- Unconverted T-SQL syntax (remaining [brackets], NVARCHAR, sp_addextendedproperty)
- Missing semicolons or malformed PL/pgSQL

### Step 3: Test on fresh PG database
Drop and recreate a test database, then run ALL PG v5 migrations via Skyway
(`mj migrate`) — same code path real installs use. Skyway handles placeholder
substitution, history tracking, and apply ordering automatically; we only
need to bootstrap the `cdp_*` roles that GRANT statements target (Skyway
doesn't create those).

```bash
export PGPASSWORD=Claude2Pg99

# Drop & recreate the test DB
psql -h postgres-claude -U mj_admin -d postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'MJ_PG_Migrate_Test' AND pid <> pg_backend_pid();" 2>/dev/null
psql -h postgres-claude -U mj_admin -d postgres -c "DROP DATABASE IF EXISTS \"MJ_PG_Migrate_Test\";"
psql -h postgres-claude -U mj_admin -d postgres -c "CREATE DATABASE \"MJ_PG_Migrate_Test\";"

# Bootstrap CREATE ROLE — Skyway doesn't create these but migrations GRANT to them
psql -h postgres-claude -U mj_admin -d MJ_PG_Migrate_Test <<BOOT
DO \$boot\$ BEGIN CREATE ROLE "cdp_UI" NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END \$boot\$;
DO \$boot\$ BEGIN CREATE ROLE "cdp_Developer" NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END \$boot\$;
DO \$boot\$ BEGIN CREATE ROLE "cdp_Integration" NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END \$boot\$;
GRANT USAGE ON SCHEMA public TO "cdp_UI", "cdp_Developer", "cdp_Integration";
BOOT

# Apply migrations via Skyway. DB_PLATFORM=postgresql triggers the PG provider
# AND the migrationsLocation auto-swap (`migrations` → `migrations-pg`), so
# Skyway applies migrations-pg/v5/B*.pg.sql + V*.pg.sql + V*.pg-only.sql in
# order and writes its history into __mj.flyway_schema_history.
cd /workspace/MJ
DB_PLATFORM=postgresql \
DB_HOST=postgres-claude \
DB_PORT=5432 \
DB_DATABASE=MJ_PG_Migrate_Test \
DB_ENCRYPT=false \
DB_TRUST_SERVER_CERTIFICATE=true \
CODEGEN_DB_USERNAME=mj_admin \
CODEGEN_DB_PASSWORD=Claude2Pg99 \
pnpm mj migrate --verbose
```

### Step 4: Handle failures
If migration fails:
1. Capture the exact error
2. Identify which SQLConverter rule should handle the pattern
3. Fix the rule in packages/SQLConverter/src/rules/ or ExpressionHelpers.ts or PostProcessor.ts
4. Rebuild: cd packages/SQLConverter && npm run build
5. Run tests: cd packages/SQLConverter && npm run test (ALL tests must pass)
6. Re-convert the file (back to Step 1)
7. Re-test migrations (back to Step 3)
8. If still failing after 3 attempts for the same pattern, log it as MANUAL_REVIEW_NEEDED and move on

### Step 5: Log result
For each file, record: filename, status (PASS/FAIL), error details if any, toolchain fixes applied

## After All Files

Verify zero TODO comments and zero non-intentional SKIPPED comments. The gate
allows only skips tagged `(INTENTIONAL)`:
```bash
# Prints offending lines. Empty output = gate passes.
grep -nE -- '-- (TODO:|SKIPPED)' /workspace/MJ/migrations-pg/v5/*.pg.sql | grep -v 'INTENTIONAL'
```
If any lines print, fix the toolchain rule (so it either converts the pattern or
emits a justified `-- SKIPPED (INTENTIONAL): <reason>`) and re-convert the
affected files.

Write a JSON summary to /tmp/phase2-result.json:
{
  "files": [
    {"name": "filename.sql", "status": "PASS|FAIL", "attempts": N, "error": "...", "toolchainFixes": ["description"]},
    ...
  ],
  "toolchainChanges": [
    {"file": "path/to/changed/file", "description": "what was changed and why"},
    ...
  ],
  "manualReviewNeeded": [
    {"file": "migration.sql", "error": "...", "pattern": "the SQL pattern that failed", "attempts": ["what was tried"]},
    ...
  ]
}

Also write a human-readable summary to /tmp/phase2-summary.txt.

IMPORTANT: When you are completely finished, write the word PIPELINE_DONE as the very last line of your output.
```

After sending this task, poll for completion. When done, read `/tmp/phase2-result.json` and `/tmp/phase2-summary.txt` from the container. Report progress to the user.

**Orchestrator validation after Phase 2**: Before proceeding, the orchestrator MUST verify the gate is clean by running `docker exec claude-dev bash -c "grep -nE -- '-- (TODO:|SKIPPED)' /workspace/MJ/migrations-pg/v5/*.pg.sql | grep -v 'INTENTIONAL'"`. Any output means an unconverted TODO or a non-intentional SKIPPED remains — send a follow-up fix task to CC in Docker.

---

## Phase 2.5: Baseline Conversion & Validation (Delegated to CC in Docker)

**ALWAYS run this phase.** Baselines (`B*__Baseline.sql`) are huge consolidated schema dumps that Skyway applies first on a fresh DB. This phase (a) converts any T-SQL baseline that has no PG counterpart (Phase 1's baseline list) through the SAME rule pipeline as every other migration, and (b) PROVES the active PG baseline reproduces the T-SQL baseline's schema. This is the step that answers "did the rules actually work on the baseline?" — the generic Phase 3 compare can't, because it builds each side from its own baseline, so a shared gap looks like a match.

Build the task prompt below, substituting `{{MISSING_BASELINES}}` with the baseline list from Phase 1 (may be empty) and `{{LATEST_TSQL_BASELINE}}` / `{{LATEST_PG_BASELINE}}` with the highest-versioned `B*` filenames. Send to CC in Docker using the delegation pattern.

### Phase 2.5 Task Prompt

```
You are running inside the claude-dev Docker container with the MJ repo at /workspace/MJ.

Your job: Convert any missing T-SQL baseline to PostgreSQL using the SAME rule
pipeline as other migrations, then PROVE the active PG baseline reproduces the
T-SQL baseline's schema. Never hand-edit converted SQL — fix the rule and re-convert.

## Database Connections
- PostgreSQL: host=postgres-claude, port=5432, user=mj_admin, password=Claude2Pg99 (use PGPASSWORD)
- SQL Server: host=sql-claude, port=1433, user=sa, password=Claude2Sql99
  - sqlcmd: /opt/mssql-tools18/bin/sqlcmd -S sql-claude -U sa -P Claude2Sql99 -C

## Missing baselines to convert (may be empty)
{{MISSING_BASELINES}}

## Step 1: Convert each missing baseline (same command as V-files)
For each missing baseline FILENAME:
```bash
pnpm mj sql-convert migrations/v5/FILENAME.sql --from tsql --to postgres \
  --output migrations-pg/v5/FILENAME.pg.sql --schema __mj --verbose
```
Do NOT re-convert a baseline that already has a .pg.sql — those are immutable
(only validated in Step 3).

## Step 2: Quality gate (zero TODO, zero non-intentional SKIPPED)
```bash
grep -nE -- '-- (TODO:|SKIPPED)' migrations-pg/v5/B*.pg.sql | grep -v 'INTENTIONAL'
```
Empty output = pass. Any line = fix the rule in packages/SQLConverter/src/rules/
(convert the pattern, or emit a justified `-- SKIPPED (INTENTIONAL): <reason>`),
rebuild (cd packages/SQLConverter && npm run build), run tests (npm run test),
then re-convert. Never edit the .pg.sql by hand.

## Step 3: Validate the active baseline (convert -> apply -> compare)
Latest T-SQL baseline: {{LATEST_TSQL_BASELINE}}
Latest PG baseline:    {{LATEST_PG_BASELINE}}

### 3a. Apply the PG baseline ALONE to a fresh PG DB (fail loudly on first error)
```bash
export PGPASSWORD=Claude2Pg99
psql -h postgres-claude -U mj_admin -d postgres -c "DROP DATABASE IF EXISTS \"MJ_PG_Baseline_Test\";"
psql -h postgres-claude -U mj_admin -d postgres -c "CREATE DATABASE \"MJ_PG_Baseline_Test\";"
psql -h postgres-claude -U mj_admin -d MJ_PG_Baseline_Test <<BOOT
DO \$b\$ BEGIN CREATE ROLE "cdp_UI" NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END \$b\$;
DO \$b\$ BEGIN CREATE ROLE "cdp_Developer" NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END \$b\$;
DO \$b\$ BEGIN CREATE ROLE "cdp_Integration" NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END \$b\$;
GRANT USAGE ON SCHEMA public TO "cdp_UI", "cdp_Developer", "cdp_Integration";
BOOT
psql -h postgres-claude -U mj_admin -d MJ_PG_Baseline_Test -v ON_ERROR_STOP=1 \
  -f migrations-pg/v5/{{LATEST_PG_BASELINE}} 2>&1 | tee /tmp/pg-baseline-apply.log
```
A non-zero exit = the converted baseline has a real apply error (e.g. a sproc
returning a missing view, or an invalid GRANT). Treat it like a failed gate:
fix the rule, re-convert, re-apply.

### 3b. Apply the T-SQL baseline ALONE to a fresh SS DB
```bash
/opt/mssql-tools18/bin/sqlcmd -S sql-claude -U sa -P Claude2Sql99 -C -Q "IF DB_ID('MJ_SS_Baseline_Test') IS NOT NULL BEGIN ALTER DATABASE MJ_SS_Baseline_Test SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE MJ_SS_Baseline_Test; END; CREATE DATABASE MJ_SS_Baseline_Test;"
/opt/mssql-tools18/bin/sqlcmd -S sql-claude -U sa -P Claude2Sql99 -C -d MJ_SS_Baseline_Test -I -i migrations/v5/{{LATEST_TSQL_BASELINE}} -b 2>&1 | tee /tmp/ss-baseline-apply.log
```

### 3c. Compare schemas (counts + object lists)
Run the same comparison queries as Phase 3 Step 3 (tables, views, routines,
foreign keys, column-count-per-table, objects-in-one-not-the-other) against
MJ_SS_Baseline_Test vs MJ_PG_Baseline_Test. EVERY difference must be explained by
a documented `-- SKIPPED (INTENTIONAL)` (e.g. the EntityBehavior sprocs / GRANT
CONNECT). Any UNEXPLAINED difference is a converter bug — fix the rule and redo.

### 3d. Completeness + diff scripts
```bash
PGHOST=postgres-claude PGPORT=5432 PGUSER=mj_admin PGPASSWORD=Claude2Pg99 \
  PGDATABASE=MJ_PG_Baseline_Test node scripts/audit-baseline-completeness.mjs
node scripts/pg-diff-regenerated.mjs   # only if applicable to the active baseline
```

## Step 4: Write results
Write /tmp/phase2_5-result.json:
{
  "baselinesConverted": ["B....pg.sql"],
  "gateClean": true,
  "pgBaselineApplied": true,
  "ssBaselineApplied": true,
  "schemaParity": {"tables": [N,N], "views": [N,N], "routines": [N,N], "foreignKeys": [N,N]},
  "intentionalSkips": ["spCreateEntityBehavior -> vwEntityBehaviors", "GRANT CONNECT MJ_CodeGen ..."],
  "unexplainedDifferences": [],
  "toolchainFixes": []
}
Also write /tmp/phase2_5-summary.txt.

IMPORTANT: When completely finished, write PIPELINE_DONE as the very last line.
```

After sending, poll for completion. The orchestrator MUST verify `gateClean === true`, `pgBaselineApplied === true`, and `unexplainedDifferences` is empty before proceeding to Phase 3. If not, re-send with fixes.

---

## Phase 3: Full Parity Comparison

### Phase 3 Task Prompt

```
You are running inside the claude-dev Docker container with the MJ repo at /workspace/MJ.

Your job: Run a schema parity comparison between SQL Server and PostgreSQL using ONLY v5 migrations.

## Database Connections
- PostgreSQL: host=postgres-claude, port=5432, user=mj_admin, password=Claude2Pg99 (use PGPASSWORD)
- SQL Server: host=sql-claude, port=1433, user=sa, password=Claude2Sql99
  - sqlcmd: /opt/mssql-tools18/bin/sqlcmd -S sql-claude -U sa -P Claude2Sql99 -C

## Step 1: Fresh SQL Server database with v5 migrations

Drop & recreate the SS comparison DB, then apply all v5 SS migrations via
Skyway (`mj migrate`). Skyway handles baseline detection, ordering,
placeholder substitution, and history tracking — same code path real installs
use.

```bash
# Drop & recreate
/opt/mssql-tools18/bin/sqlcmd -S sql-claude -U sa -P Claude2Sql99 -C -Q "IF DB_ID('MJ_SQL_Compare') IS NOT NULL BEGIN ALTER DATABASE MJ_SQL_Compare SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE MJ_SQL_Compare; END; CREATE DATABASE MJ_SQL_Compare;"

# Create __mj schema (Skyway expects target schema to exist on SS for the
# history table). `-I` enables QUOTED_IDENTIFIER which several migrations
# require for indexed-view / sproc creation.
/opt/mssql-tools18/bin/sqlcmd -S sql-claude -U sa -P Claude2Sql99 -C -d MJ_SQL_Compare -I -Q "CREATE SCHEMA __mj;"

# Apply via Skyway
cd /workspace/MJ
DB_PLATFORM=sqlserver \
DB_HOST=sql-claude \
DB_PORT=1433 \
DB_DATABASE=MJ_SQL_Compare \
DB_ENCRYPT=false \
DB_TRUST_SERVER_CERTIFICATE=true \
CODEGEN_DB_USERNAME=sa \
CODEGEN_DB_PASSWORD=Claude2Sql99 \
pnpm mj migrate --verbose
```

## Step 2: Fresh PostgreSQL database with v5 PG migrations

The database name uses the versioned convention: `{{PG_DB_NAME}}` (e.g., `MJ_PG_5_33_0`).

```bash
export PGPASSWORD=Claude2Pg99

# Drop & recreate the parity DB
psql -h postgres-claude -U mj_admin -d postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '{{PG_DB_NAME}}' AND pid <> pg_backend_pid();" 2>/dev/null
psql -h postgres-claude -U mj_admin -d postgres -c "DROP DATABASE IF EXISTS \"{{PG_DB_NAME}}\";"
psql -h postgres-claude -U mj_admin -d postgres -c "CREATE DATABASE \"{{PG_DB_NAME}}\";"

# Bootstrap CREATE ROLE — Skyway doesn't create these but migrations GRANT to them
psql -h postgres-claude -U mj_admin -d {{PG_DB_NAME}} <<BOOT
DO \$boot\$ BEGIN CREATE ROLE "cdp_UI" NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END \$boot\$;
DO \$boot\$ BEGIN CREATE ROLE "cdp_Developer" NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END \$boot\$;
DO \$boot\$ BEGIN CREATE ROLE "cdp_Integration" NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END \$boot\$;
GRANT USAGE ON SCHEMA public TO "cdp_UI", "cdp_Developer", "cdp_Integration";
BOOT

# Apply via Skyway. DB_PLATFORM=postgresql auto-swaps migrations →
# migrations-pg so Skyway picks up B*.pg.sql + V*.pg.sql + V*.pg-only.sql in
# order.
cd /workspace/MJ
DB_PLATFORM=postgresql \
DB_HOST=postgres-claude \
DB_PORT=5432 \
DB_DATABASE={{PG_DB_NAME}} \
DB_ENCRYPT=false \
DB_TRUST_SERVER_CERTIFICATE=true \
CODEGEN_DB_USERNAME=mj_admin \
CODEGEN_DB_PASSWORD=Claude2Pg99 \
pnpm mj migrate --verbose
```

NOTE: Some PG migrations may produce errors for columns/tables that already exist from the baseline. Skyway treats these as migration-level failures and stops; check Skyway's error output, classify the failure (idempotency-safe vs real bug), and decide whether to mark the file as deserving a fix or accept the baseline overlap.

## Step 3: Compare schemas

Run these comparison queries:

### Tables
SQL Server: SELECT COUNT(*) FROM MJ_SQL_Compare.INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = '__mj' AND TABLE_TYPE = 'BASE TABLE'
PostgreSQL: SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '__mj' AND table_type = 'BASE TABLE'

### Views
SQL Server: SELECT COUNT(*) FROM MJ_SQL_Compare.INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = '__mj' AND TABLE_TYPE = 'VIEW'
PostgreSQL: SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '__mj' AND table_type = 'VIEW'

### Routines
SQL Server: SELECT COUNT(*) FROM MJ_SQL_Compare.INFORMATION_SCHEMA.ROUTINES WHERE ROUTINE_SCHEMA = '__mj'
PostgreSQL: SELECT COUNT(*) FROM information_schema.routines WHERE routine_schema = '__mj'

### Tables in one but not the other
Get table lists from both and compare.

### Column count per table
SQL Server: SELECT TABLE_NAME, COUNT(*) FROM MJ_SQL_Compare.INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = '__mj' GROUP BY TABLE_NAME ORDER BY TABLE_NAME
PostgreSQL: SELECT table_name, COUNT(*) FROM information_schema.columns WHERE table_schema = '__mj' GROUP BY table_name ORDER BY table_name

### Foreign keys
SQL Server: SELECT COUNT(*) FROM MJ_SQL_Compare.INFORMATION_SCHEMA.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = '__mj' AND CONSTRAINT_TYPE = 'FOREIGN KEY'
PostgreSQL: SELECT COUNT(*) FROM information_schema.table_constraints WHERE table_schema = '__mj' AND constraint_type = 'FOREIGN KEY'

## Step 4: Write results

Write to /tmp/phase3-result.json:
```json
{
  "sqlServer": {"tables": N, "views": N, "routines": N, "foreignKeys": N},
  "postgres": {"tables": N, "views": N, "routines": N, "foreignKeys": N},
  "tablesOnlyInSqlServer": [],
  "tablesOnlyInPostgres": [],
  "viewsOnlyInSqlServer": [],
  "viewsOnlyInPostgres": [],
  "columnMismatches": [{"table": "name", "sqlServer": N, "postgres": N}],
  "migrationErrors": {"sqlServer": [], "postgres": []}
}
```

Also write to /tmp/phase3-summary.txt.

IMPORTANT: When you are completely finished, write the word PIPELINE_DONE as the very last line of your output.
```

Poll for completion, read results, report to user.

---

## Phase 4: Smoke Testing (Full Stack)

**ALWAYS run this phase** regardless of Phase 3 results. This phase validates the FULL application stack — API server, frontend UI, and browser interaction — all running against the PostgreSQL database.

Phase 4 has two tiers:
- **Tier 1 (API)**: Build and start MJAPI, run GraphQL smoke tests via curl
- **Tier 2 (Browser)**: Build and start MJExplorer, run Playwright headless browser tests

Both tiers MUST run. If Tier 1 fails (MJAPI won't start), skip Tier 2 but report the failure.

### Phase 4 Task Prompt

```
You are running inside the claude-dev Docker container with the MJ repo at /workspace/MJ.

Your job: Run FULL STACK smoke tests against the PostgreSQL database — both API-level and browser-level. This validates that the PG migration stack works end-to-end with the complete application.

## Database
The Phase 3 database {{PG_DB_NAME}} on postgres-claude already has all v5 migrations applied. Use it.

- PostgreSQL: host=postgres-claude, port=5432, user=mj_admin, password=Claude2Pg99, database={{PG_DB_NAME}}

## ================================================================
## TIER 1: API Smoke Tests
## ================================================================

## Step 1: Build MJAPI and dependencies

```bash
cd /workspace/MJ
npx turbo build --filter=@memberjunction/server --filter=@memberjunction/server-bootstrap --filter=@memberjunction/mjapi
```

## Step 2: Configure and start MJAPI for PostgreSQL

Read the existing .env at /workspace/MJ/packages/MJAPI/.env to understand the variable names. Override database connection settings to point to PostgreSQL ({{PG_DB_NAME}}). Also check mj.config.cjs at the repo root.

Key settings (adapt variable names to match what the .env uses):
- DB_HOST=postgres-claude / PG_HOST=postgres-claude
- DB_PORT=5432 / PG_PORT=5432
- DB_USERNAME=mj_admin / PG_USERNAME=mj_admin
- DB_PASSWORD=Claude2Pg99 / PG_PASSWORD=Claude2Pg99
- DB_DATABASE={{PG_DB_NAME}} / PG_DATABASE={{PG_DB_NAME}}
- DB_PLATFORM=postgresql
- GRAPHQL_PORT=4000

Start MJAPI and wait up to 120 seconds for it to be listening:
```bash
cd /workspace/MJ/packages/MJAPI
npm run start > /tmp/mjapi.log 2>&1 &
MJAPI_PID=$!
for i in $(seq 1 60); do
  sleep 2
  curl -s http://localhost:4000/ > /dev/null 2>&1 && break
done
```

If MJAPI fails to start, capture /tmp/mjapi.log — that IS a Tier 1 failure. Skip to results.

## Step 3: API Smoke Tests via curl

### Test API_INTROSPECTION: GraphQL schema available
```bash
curl -s -X POST http://localhost:4000/ \
  -H "Content-Type: application/json" \
  -d '{"query":"{ __schema { queryType { name } mutationType { name } } }"}'
```
Expected: Returns schema with query and mutation types.

### Test API_ENTITY_METADATA: Entity metadata loads
```bash
curl -s -X POST http://localhost:4000/ \
  -H "Content-Type: application/json" \
  -d '{"query":"{ GetEntityByName(EntityName: \"Actions\") { ID Name SchemaName } }"}'
```
Expected: Returns entity metadata for Actions.

### Test API_RUN_VIEW: Data queries work
```bash
curl -s -X POST http://localhost:4000/ \
  -H "Content-Type: application/json" \
  -d '{"query":"{ RunViewByName(input: { ViewName: \"All Actions\", MaxRows: 5 }) { TotalRowCount Results } }"}'
```
Expected: Returns rows from the Actions table.

### Test API_LIST_ENTITIES: Full entity list
```bash
curl -s -X POST http://localhost:4000/ \
  -H "Content-Type: application/json" \
  -d '{"query":"{ AllEntities { ID Name Description } }"}'
```
Expected: Returns list of all entities.

### Test API_MULTI_VIEW: Multiple entity views
```bash
for entity in "Users" "Entities" "Applications" "AI Models"; do
  echo "--- Testing: $entity ---"
  curl -s -X POST http://localhost:4000/ \
    -H "Content-Type: application/json" \
    -d "{\"query\":\"{ RunViewByName(input: { ViewName: \\\"All ${entity}\\\", MaxRows: 3 }) { TotalRowCount } }\"}"
  echo
done
```

NOTE: Some queries may require authentication. Document which need auth and which work without it.

## ================================================================
## TIER 2: Browser Smoke Tests (Playwright) — MANDATORY, NO SKIPPING
## ================================================================

Only proceed to Tier 2 if MJAPI started successfully in Tier 1.

**🚨 CRITICAL: SKIPPING IS NOT ALLOWED 🚨**
- Every test in Tier 2 MUST be attempted and result in PASS or FAIL
- SKIP status is NOT acceptable for any test
- Auth0 login MUST be completed — it is a standard HTML form that Playwright can fill
- If login fails after genuine attempts, mark as FAIL with detailed error, NOT SKIP
- The orchestrator MUST reject any Phase 4 result containing SKIP statuses and re-run

## Step 4: Ensure Playwright browsers are installed

```bash
npx playwright install chromium 2>/dev/null || npx playwright install --with-deps chromium
```

## Step 5: Ensure da-robot-tester has roles in PG database

Before browser testing, verify the test user has all required roles. Run this SQL against postgres-claude:
```bash
psql -h postgres-claude -U mj_admin -d {{PG_DB_NAME}} -c "
INSERT INTO __mj.\"UserRole\" (\"UserID\", \"RoleID\")
SELECT '3e5ac17f-0b2c-4aca-878f-9f744f2168f4', \"ID\"
FROM __mj.\"Role\"
ON CONFLICT DO NOTHING;"
```
If the user ID differs, look it up: `SELECT "ID" FROM __mj."User" WHERE "Email" = 'da-robot-tester@bluecypress.io';`

## Step 6: Build and start MJExplorer (if not already running)

```bash
cd /workspace/MJ
npx turbo build --filter=@memberjunction/ng-explorer
cd /workspace/MJ/packages/MJExplorer
# --configuration=development is REQUIRED — it triggers Angular's
# fileReplacements to swap environment.ts → environment.development.ts.
# Without it, MJExplorer loads environment.ts (hardcoded AUTH_TYPE: 'msal'
# with a 00000000-... placeholder Microsoft App ID) and the Playwright
# login flow lands on a Microsoft AAD error page (AADSTS700038). The dev
# Auth0 config lives in environment.development.ts (already committed,
# Auth0 SPA client IDs ship in every browser bundle by design — not a
# secret). Port 4200 keeps the skill consistent with the rest of Phase 4
# (npm run start defaults to 4201 per package.json which would cause the
# port-4200 health check below to time out).
NODE_OPTIONS=--max-old-space-size=16384 npx ng serve --port 4200 --host 0.0.0.0 --configuration=development > /tmp/mjexplorer.log 2>&1 &
EXPLORER_PID=$!
```

Wait for MJExplorer to be ready (compilation complete, serving on port 4200):
```bash
for i in $(seq 1 90); do
  sleep 2
  if curl -s http://localhost:4200/ > /dev/null 2>&1; then break; fi
done
```

If MJExplorer fails to compile/start, capture /tmp/mjexplorer.log and report as Tier 2 failure.

## Step 7: Playwright browser smoke tests

Use playwright-cli for all browser interactions:
```bash
npx playwright-cli open http://localhost:4200
npx playwright-cli snapshot
npx playwright-cli click <ref>
npx playwright-cli fill '<selector>' '<value>'
npx playwright-cli type '<text>'
npx playwright-cli press Enter
npx playwright-cli screenshot /tmp/screenshot.png
npx playwright-cli console error
npx playwright-cli console info
npx playwright-cli close
```

Also available: Playwright MCP tools (browser_navigate, browser_snapshot, browser_click, browser_fill_form, browser_type, browser_press_key, browser_take_screenshot, browser_console_messages, browser_wait_for).

Run these tests IN ORDER:

### Test BROWSER_LOAD: App loads in browser
Navigate to http://localhost:4200. Take a snapshot. Verify the page loads (login page or app shell).

### Test BROWSER_LOGIN: Authentication works (MANDATORY — DO NOT SKIP)
Auth0 login credentials (read from environment variables):
- Email: `<MJ_TEST_USER_EMAIL>`
- Password: `<MJ_TEST_USER_PASSWORD>`

Auth0 Universal Login is a STANDARD HTML FORM. Playwright CAN and MUST fill it:
1. Open http://localhost:4200 — you'll see MJExplorer's login page
2. Click the "Log In" button to initiate Auth0 redirect
3. Auth0 Universal Login page loads — take a snapshot to see the form fields
4. Auth0 login flow (may be single-page or multi-step):
   a. Find the email input field (name="email" or similar). Fill it with: `<MJ_TEST_USER_EMAIL>`
   b. Find the password input (name="password" or similar). Fill it with: `<MJ_TEST_USER_PASSWORD>`
   c. NOTE: Auth0 may show email first, then password after clicking Continue
   d. Click the submit/continue/login button
5. Wait for redirect back to http://localhost:4200
6. Take a snapshot to confirm logged-in app shell (NOT login page)

If Auth0 shows a consent/authorize screen, click Accept/Authorize.

### Test BROWSER_DATA_EXPLORER: Data Explorer loads
Navigate to Data Explorer (look for nav item or route). Verify a grid/list loads with data.

### Test BROWSER_ENTITY_LIST: Entity lists render
Navigate to 2-3 different entity lists. Verify grids render with rows.

### Test BROWSER_OPEN_RECORD: Record form loads
Open any record from a list. Verify form fields display correctly.

### Test BROWSER_ADMIN: Admin area accessible
Navigate to Admin area. Verify it loads (ERD diagram, settings, or entity management).

### Test BROWSER_CONSOLE: No critical JS errors
Check browser console for JavaScript errors throughout all tests.
Report any errors found.

## Step 7: Cleanup

```bash
kill $MJAPI_PID $EXPLORER_PID 2>/dev/null
npx playwright-cli close 2>/dev/null
```

## Step 9: Write Results

Write to /tmp/phase4-result.json:
```json
{
  "tier1": {
    "mjapiStarted": true/false,
    "startupError": "error message if failed",
    "tests": [
      {"name": "API_INTROSPECTION", "status": "PASS|FAIL", "details": "..."},
      {"name": "API_ENTITY_METADATA", "status": "PASS|FAIL", "details": "..."},
      {"name": "API_RUN_VIEW", "status": "PASS|FAIL", "details": "..."},
      {"name": "API_LIST_ENTITIES", "status": "PASS|FAIL", "details": "..."},
      {"name": "API_MULTI_VIEW", "status": "PASS|FAIL", "details": "..."}
    ]
  },
  "tier2": {
    "explorerStarted": true/false,
    "startupError": "error message if failed",
    "loginSucceeded": true/false,
    "tests": [
      {"name": "BROWSER_LOAD", "status": "PASS|FAIL", "details": "..."},
      {"name": "BROWSER_LOGIN", "status": "PASS|FAIL", "details": "..."},
      {"name": "BROWSER_DATA_EXPLORER", "status": "PASS|FAIL", "details": "..."},
      {"name": "BROWSER_ENTITY_LIST", "status": "PASS|FAIL", "details": "..."},
      {"name": "BROWSER_OPEN_RECORD", "status": "PASS|FAIL", "details": "..."},
      {"name": "BROWSER_ADMIN", "status": "PASS|FAIL", "details": "..."},
      {"name": "BROWSER_CONSOLE", "status": "PASS|FAIL", "details": "..."}
    ],
    "consoleErrors": ["error1", "error2"],
    "screenshots": ["/tmp/screenshot-login.png", "/tmp/screenshot-app.png"]
  },
  "overallPass": true/false,
  "notes": "any additional observations"
}
```

**IMPORTANT: Status must be PASS or FAIL only. SKIP is NOT allowed.**

Also write human-readable summary to /tmp/phase4-summary.txt.
Take screenshots at key points and save to /tmp/screenshot-*.png.

IMPORTANT: When you are completely finished, write the word PIPELINE_DONE as the very last line of your output.
```

### Orchestrator Validation (CRITICAL)

After reading Phase 4 results, the orchestrator (local Claude Code) MUST validate:

1. **No SKIP statuses**: Parse phase4-result.json and check every test status. If ANY test has status "SKIP", reject the result and re-send the Phase 4 task with explicit instructions to complete skipped tests.
2. **Login succeeded**: tier2.loginSucceeded must be true. If false, debug why (check MJAPI logs, Auth0 config, user roles in PG) and re-run.
3. **All tests attempted**: Every test in the schema must be present in results. Missing tests = incomplete run = re-run required.

```bash
# Validation check
docker exec claude-dev bash -c 'python3 -c "
import json
r = json.load(open(\"/tmp/phase4-result.json\"))
skips = []
for tier in [\"tier1\", \"tier2\"]:
    for t in r.get(tier, {}).get(\"tests\", []):
        if t[\"status\"] == \"SKIP\":
            skips.append(t[\"name\"])
if skips:
    print(f\"REJECTED: {len(skips)} tests were skipped: {skips}\")
    exit(1)
else:
    print(\"VALIDATED: All tests attempted (no skips)\")
"'
```

If validation fails, do NOT proceed to Phase 5. Re-run Phase 4 with fixes.

Poll for completion, read results.

---

## Phase 4b: Deep CRUD Workflow Testing

**ALWAYS run this phase** after Phase 4 passes. Phase 4 validates that the app loads and renders; Phase 4b validates that **data mutation, navigation, and audit tracking** work correctly against PostgreSQL. This catches subtle issues like trigger failures, Record Changes tracking, and save/update operations that smoke tests miss.

Phase 4b reuses the MJAPI and MJExplorer instances started in Phase 4. If they were stopped, restart them with the same configuration.

### Phase 4b Task Prompt

```
You are running inside the claude-dev Docker container with the MJ repo at /workspace/MJ.

Your job: Run a DEEP CRUD workflow test against the PostgreSQL database {{PG_DB_NAME}} using Playwright. MJAPI and MJExplorer should already be running from Phase 4. If not, start them.

## Prerequisites Check

Check if MJAPI is running on port 4000 and MJExplorer on port 4200:
```bash
curl -s http://localhost:4000/ > /dev/null 2>&1 && echo "MJAPI: UP" || echo "MJAPI: DOWN"
curl -s http://localhost:4200/ > /dev/null 2>&1 && echo "Explorer: UP" || echo "Explorer: DOWN"
```

If either is down, start them:
- MJAPI: `cd /workspace/MJ/packages/MJAPI && DB_PLATFORM=postgresql PG_HOST=postgres-claude PG_PORT=5432 PG_USERNAME=mj_admin PG_PASSWORD=Claude2Pg99 PG_DATABASE={{PG_DB_NAME}} DB_HOST=postgres-claude DB_PORT=5432 DB_USERNAME=mj_admin DB_PASSWORD=Claude2Pg99 DB_DATABASE={{PG_DB_NAME}} GRAPHQL_PORT=4000 npm run start > /tmp/mjapi.log 2>&1 &`
- MJExplorer: Kill port 4200 first (`fuser -k 4200/tcp 2>/dev/null`), then `cd /workspace/MJ/packages/MJExplorer && NODE_OPTIONS=--max-old-space-size=16384 npx ng serve --port 4200 --host 0.0.0.0 --configuration=development > /tmp/mjexplorer.log 2>&1 &` (the `--configuration=development` flag is REQUIRED — see Phase 4 Step 6 for the full explanation)
- Wait for both to be ready before proceeding.

## Auth0 Credentials
- Email: `<MJ_TEST_USER_EMAIL>`
- Password: `<MJ_TEST_USER_PASSWORD>`

## Database
- PostgreSQL: host=postgres-claude, port=5432, user=mj_admin, password=Claude2Pg99, database={{PG_DB_NAME}}

## Playwright Tools
Use Playwright MCP tools (browser_navigate, browser_snapshot, browser_click, browser_fill_form, browser_type, browser_press_key, browser_take_screenshot, browser_console_messages, browser_wait_for) for all browser interactions.

## ================================================================
## DEEP CRUD WORKFLOW TESTS
## ================================================================

### Test CRUD_LOGIN: Log in to the app
1. Navigate to http://localhost:4200
2. Complete Auth0 login (email first, then password, click Continue/Submit)
3. Wait for redirect back to app
4. Verify logged-in state (greeting message or app shell)

### Test CRUD_NAVIGATE_TO_ACTIONS: Navigate to Data Explorer → Actions
1. From the home page, navigate to the "Data Explorer" application (click on it)
2. In Data Explorer, find and navigate to the "Actions" entity list
3. Take a snapshot — verify a grid/table of Action records is displayed
4. Note how many rows are showing

### Test CRUD_OPEN_ACTION_RECORD: Open an Action record
1. Click on the first Action record in the grid to open its detail form
2. Take a snapshot — verify the form loaded with fields populated
3. Note the record's Name and other key fields
4. Note the Action's Category field value

### Test CRUD_NAVIGATE_TO_CATEGORY: Navigate to the Action's Category
1. From the Action record, find and click on the Action Category link/reference
   - This might be a clickable link on the Category field, or you may need to navigate to "Action Categories" entity list and find it there
2. Take a snapshot — verify the Action Category record loaded
3. Note the current Name of the category

### Test CRUD_EDIT_CATEGORY_NAME: Edit the Category name
1. Find the "Name" field on the Action Category form
2. Append " - PG Test" to the existing name (e.g., "My Category" → "My Category - PG Test")
3. Save the record (click Save button or use keyboard shortcut)
4. Wait for save confirmation
5. Take a snapshot — verify the save succeeded (no error messages)
6. Note the new name

### Test CRUD_VERIFY_NAME_CHANGED: Verify the name change persisted
1. Navigate away from the record (go back to the Action Categories list)
2. Find the record you just edited
3. Verify the updated name shows in the grid with " - PG Test" appended
4. Take a snapshot

### Test CRUD_CHECK_RECORD_CHANGES: Verify Record Changes tracked the edit
1. Go back to the Action Category record you edited
2. Look for a "Record Changes" or "History" or "Audit" tab/section on the record
   - In MJ, record changes are tracked automatically. Look for a tab, panel, or link that shows change history
3. Take a snapshot — verify that a Record Change entry exists showing:
   - The Name field was changed
   - The old and new values are visible
   - The timestamp is recent

### Test CRUD_REVERT_NAME: Revert the category name (cleanup)
1. Edit the Name field again — remove " - PG Test" to restore the original name
2. Save the record
3. Verify the original name is restored
4. Take a snapshot

### Test CRUD_CONSOLE_CHECK: Check for critical errors
Check browser console for any critical JavaScript errors during the entire workflow.
Critical errors include: _mj__CreatedAt, Cannot return null, non-nullable field, save failures.

## Write Results

Write to /tmp/phase4b-result.json:
```json
{
  "tests": [
    {"name": "CRUD_LOGIN", "status": "PASS|FAIL", "details": "..."},
    {"name": "CRUD_NAVIGATE_TO_ACTIONS", "status": "PASS|FAIL", "details": "..."},
    {"name": "CRUD_OPEN_ACTION_RECORD", "status": "PASS|FAIL", "details": "..."},
    {"name": "CRUD_NAVIGATE_TO_CATEGORY", "status": "PASS|FAIL", "details": "..."},
    {"name": "CRUD_EDIT_CATEGORY_NAME", "status": "PASS|FAIL", "details": "..."},
    {"name": "CRUD_VERIFY_NAME_CHANGED", "status": "PASS|FAIL", "details": "..."},
    {"name": "CRUD_CHECK_RECORD_CHANGES", "status": "PASS|FAIL", "details": "..."},
    {"name": "CRUD_REVERT_NAME", "status": "PASS|FAIL", "details": "..."},
    {"name": "CRUD_CONSOLE_CHECK", "status": "PASS|FAIL", "details": "..."}
  ],
  "overallPass": true/false,
  "categoryEdited": {"original": "...", "modified": "...", "reverted": true/false},
  "recordChangeDetected": true/false,
  "consoleErrors": [],
  "notes": "any additional observations"
}
```

**IMPORTANT: Status must be PASS or FAIL only. SKIP is NOT allowed.**

Also write human-readable summary to /tmp/phase4b-summary.txt.

IMPORTANT: When you are completely finished, write the word PIPELINE_DONE as the very last line of your output.
```

### Orchestrator Validation

After reading Phase 4b results:
1. **No SKIP statuses**: All 9 tests must be PASS or FAIL
2. **Record Changes detected**: `recordChangeDetected` must be true — this validates PG triggers and audit tracking
3. **Category reverted**: `categoryEdited.reverted` must be true — test data was cleaned up
4. **No critical console errors**: No `_mj__CreatedAt`, `Cannot return null`, or save-related errors

If validation fails, debug and re-run before proceeding to Phase 5.

---

## Phase 5: Report Generation and File Sync

### Step 5a: Copy converted migrations back to host

The Docker workspace is a named volume, so files don't automatically appear on the host. Copy them:

```bash
# Copy only NEW .pg.sql files (don't overwrite existing ones unless they were converted this run)
docker cp claude-dev:/workspace/MJ/migrations-pg/v5/ /path/to/host/MJ/migrations-pg/v5/
```

Use the actual host repo path. Only copy `.pg.sql` files that are new or changed.

Also copy any toolchain changes (SQLConverter rule fixes) back:
```bash
# Copy individual changed files, not the whole directory (to avoid nested directory issues)
for f in $(docker exec claude-dev bash -c "ls /workspace/MJ/packages/SQLConverter/src/rules/"); do
  docker cp "claude-dev:/workspace/MJ/packages/SQLConverter/src/rules/$f" "/path/to/host/MJ/packages/SQLConverter/src/rules/$f"
done
```

### Step 5b: Generate the final report

Assemble results from all phases into a comprehensive markdown report. Save to `migrations-pg/PG_MIGRATION_REPORT.md` on the **host** repo.

**Report structure:**

```markdown
# PostgreSQL Migration Parity Report
Generated: [timestamp]
Branch: [current branch]
Host: Docker workbench (claude-dev)

## Summary
- Total SQL Server v5 migrations: X
- Previously converted: Y
- Newly converted this run: Z
- Conversion failures (manual review): N
- TODO comments remaining: 0 (MUST be zero)
- SQLConverter tests: N/N passing
- Schema parity: Tables X/X, Views X/X
- Column mismatches: N tables (see details)
- Smoke tests: X/Y passed

## Migration Conversion Results
| # | Migration File | Status | Attempts | Notes |
|---|---------------|--------|----------|-------|

## Toolchain Fixes Applied
[List any changes made to SQLConverter rules, with file paths and descriptions]

## Schema Parity Comparison
| Metric | SQL Server | PostgreSQL | Match |
|--------|-----------|-----------|-------|

## Column Mismatches
| Table | SQL Server | PostgreSQL | Cause |
|-------|-----------|-----------|-------|

## Known Migration Errors (non-blocking)
**PostgreSQL:** [list]
**SQL Server:** [list]

## Smoke Test Results (Phase 4)
| Test | Result | Details |
|------|--------|---------|

## CRUD Workflow Results (Phase 4b)
| Test | Result | Details |
|------|--------|---------|

## PG-Only Migrations (Preserved)
[List any migrations in migrations-pg/ that have no SQL Server source]

## Action Items
[Prioritized list of issues to resolve]
```

### Step 5c: Present summary to user

Print a concise summary in chat with:
- How many migrations were converted
- Any failures requiring manual review
- Schema parity status
- Smoke test results
- Path to the full report
- Reminder that user can review and then ask you to commit/push

---

## Important Rules

1. **NEVER manually edit converted `.pg.sql` files** — always fix the toolchain and re-convert
2. **NEVER skip a migration** — process them in strict version order
3. **Always use a fresh database** for migration testing — drop and recreate each time
4. **All heavy work happens inside Docker** — never run migrations, SQL, or conversion on the host
5. **Preserve existing PG-only migrations** — files in `migrations-pg/v5/` with no SQL Server source are intentional
6. **NEVER re-convert existing migrations without explicit user approval** — Only convert NEW migrations (those discovered in Phase 1 as missing PG equivalents). Existing `.pg.sql` files that already work MUST NOT be re-run through the toolchain, even if the toolchain has improved. Re-converting old migrations is a breaking change once they've been deployed to any environment. If toolchain improvements would benefit old files, flag this to the user and let them decide.
   - **Baseline carve-out (convert-if-missing, never silently overwrite):** A T-SQL baseline (`B*__Baseline.sql`) with NO `.pg.sql` counterpart is a *missing* migration — Phase 2.5 converts it through the same rule pipeline as any other file (a baseline is a regenerable consolidation artifact, so producing a missing one is expected). But an **existing** committed baseline `.pg.sql` is still immutable under this rule: Phase 2.5 only *validates* it (convert→apply→compare), never overwrites it. If validation shows a committed baseline diverges from what the current rules now produce, flag it to the user rather than re-converting.
7. **Copy results back to host** — Docker uses a named volume, so `docker cp` is needed to get files onto the host filesystem
8. **Discover CLI syntax dynamically** — if `mj sql-convert` or `mj migrate` flags differ from examples, use `--help` first
9. **Run SQLConverter unit tests** after any toolchain fix to prevent regressions
10. **Idempotent** — running again only processes migrations still missing PG equivalents
11. **Log everything** — all command output feeds into the final report
12. **Auth gate** — if CC in Docker isn't authenticated, stop immediately and tell the user how to fix it
13. **Self-contained task prompts** — each prompt sent to CC in Docker must include ALL context; it has no memory between phases
14. **Poll patiently** — CC in Docker may take hours for large conversion runs; poll every 30-60 seconds without timeout

## Quality Gates (CRITICAL)

### Zero TODO and Zero Non-Intentional SKIPPED Comments Allowed
**Converted `.pg.sql` files MUST NOT contain any `-- TODO:` comments, nor any `-- SKIPPED` comment lacking the `(INTENTIONAL)` tag.** Both indicate the SQLConverter failed to convert a SQL pattern and commented it out — silently dropping SQL. The ONLY permitted skips are reviewed, rule-emitted `-- SKIPPED (INTENTIONAL): <reason>` lines (e.g. `GRANT CONNECT` with no PG equivalent, or a CRUD sproc for a deprecated entity whose return view no longer exists — see `GrantRule` and `ProcedureToFunctionRule`'s `ORPHANED_RETURN_VIEWS`).

**After Phase 2 conversion, the orchestrator (you) MUST run this validation (empty output = pass):**
```bash
docker exec claude-dev bash -c "grep -nE -- '-- (TODO:|SKIPPED)' /workspace/MJ/migrations-pg/v5/*.pg.sql | grep -v 'INTENTIONAL'"
```

If ANY lines print:
1. **Do NOT proceed to Phase 3** — the conversions are incomplete
2. Identify the SQLConverter rule producing the TODO/SKIPPED (search `packages/SQLConverter/src/rules/` for the text)
3. Fix the rule so it either converts the pattern OR emits a justified `-- SKIPPED (INTENTIONAL): <reason>`. Never hand-edit the tag into a converted file.
4. Re-convert ALL affected files
5. Re-run the full migration set on a fresh PG database
6. Re-run the gate
7. Only proceed when the gate is clean

### Full Migration Stack Validation
After all conversions pass the TODO check, the full PG migration set (baseline + all migrations) must run on a fresh database as part of Phase 3. Phase 3 ALWAYS runs, even when Phase 2 has zero new files.
