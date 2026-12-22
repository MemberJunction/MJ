# MemberJunction Migration Guide — End-to-End CodeGen Workflow

Every schema change in MemberJunction — whether you're creating new tables, adding columns, modifying constraints, or altering existing structures — follows the same end-to-end workflow: write DDL, apply it, run CodeGen, and consolidate the output into one replayable migration file. This guide covers that process for **any** migration type.

## What Kinds of Changes Require This Workflow?

- **New tables** — `CREATE TABLE` for entirely new entities
- **New columns** — `ALTER TABLE ... ADD` on existing tables
- **Constraint changes** — adding/modifying `CHECK`, `FOREIGN KEY`, or `UNIQUE` constraints
- **Column modifications** — changing types, defaults, nullability
- **Extended properties** — adding or updating `sp_addextendedproperty` descriptions

Any DDL that changes what CodeGen sees in the schema requires the full migrate → codegen → append cycle.

## Why a Single Replayable Migration?

When a customer or fresh install runs `mj migrate`, every migration file runs in timestamp order. If your DDL and the CodeGen output that follows from it are separate files, the ordering is fragile and the two pieces can drift apart. By consolidating everything into **one migration file**, you get:

- **Guaranteed replay order** — the DDL and its CodeGen output always apply together
- **Atomic review** — a reviewer sees the full picture in one diff
- **Consistent state** — any database replaying the migration sequence ends up identical

## Prerequisites

- A **dedicated development database** (e.g., `MJ_<feature_name>`). Never run experimental migrations against a shared database.
- Your local branch is up to date with `next` (pull latest before starting).
- `mj` CLI installed and configured (`mj.config.cjs` or `.env` pointing at your dev database).

---

## Step-by-Step Workflow

### 1. Write the Migration DDL

Create a new migration file in `migrations/v5/`:

```bash
# Generate a timestamp
date +"%Y%m%d%H%M"
# e.g., 202607011430

# Find the current version number (look at the most recent migration)
ls migrations/v5/ | tail -5
# e.g., latest is v5.44.x → your migration is v5.45.x
```

Name: `V202607011430__v5.45.x__My_New_Feature.sql`

**Your migration should contain ONLY:**

- `CREATE TABLE` statements (no `__mj_CreatedAt`/`__mj_UpdatedAt` — CodeGen adds those)
- `ALTER TABLE` statements (consolidated — one `ALTER TABLE` with multiple `ADD` clauses per table)
- Constraints (`PRIMARY KEY`, `FOREIGN KEY`, `CHECK`, `UNIQUE`)
- `sp_addextendedproperty` for every non-PK, non-FK column
- **NO** views, stored procedures, `EntityField` inserts, or FK indexes (all CodeGen's job)

#### Example: New Table

```sql
CREATE TABLE ${flyway:defaultSchema}.[Widget] (
    [ID] UNIQUEIDENTIFIER NOT NULL DEFAULT NEWSEQUENTIALID(),
    [Name] NVARCHAR(255) NOT NULL,
    [Description] NVARCHAR(MAX) NULL,
    [Status] NVARCHAR(20) NOT NULL DEFAULT 'Active',
    [CategoryID] UNIQUEIDENTIFIER NOT NULL,
    CONSTRAINT [PK_Widget] PRIMARY KEY ([ID]),
    CONSTRAINT [FK_Widget_Category] FOREIGN KEY ([CategoryID])
        REFERENCES ${flyway:defaultSchema}.[WidgetCategory]([ID]),
    CONSTRAINT [CK_Widget_Status] CHECK ([Status] IN ('Active', 'Inactive', 'Archived'))
);
GO

EXEC sp_addextendedproperty @name=N'MS_Description',
    @value=N'Display name of the widget',
    @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}',
    @level1type=N'TABLE',  @level1name=N'Widget',
    @level2type=N'COLUMN', @level2name=N'Name';
-- ... repeat for Description, Status, etc.
```

#### Example: Adding Columns to an Existing Table

```sql
-- Consolidate multiple columns into a single ALTER TABLE
ALTER TABLE ${flyway:defaultSchema}.[Order] ADD
    Priority INT NOT NULL DEFAULT 3,
    EstimatedDelivery DATE NULL,
    InternalNotes NVARCHAR(MAX) NULL;
GO

EXEC sp_addextendedproperty @name=N'MS_Description',
    @value=N'Priority level (1=highest, 5=lowest) for fulfillment ordering.',
    @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}',
    @level1type=N'TABLE',  @level1name=N'Order',
    @level2type=N'COLUMN', @level2name=N'Priority';
-- ... repeat for EstimatedDelivery, InternalNotes
```

#### Example: Modifying a CHECK Constraint (Value List Change)

```sql
-- Drop the old CHECK and add the new one in the same migration
ALTER TABLE ${flyway:defaultSchema}.[Widget]
    DROP CONSTRAINT [CK_Widget_Status];
GO

ALTER TABLE ${flyway:defaultSchema}.[Widget]
    ADD CONSTRAINT [CK_Widget_Status]
    CHECK ([Status] IN ('Active', 'Inactive', 'Archived', 'Draft'));
GO
```

> **If you also ALTER the same table you just created** (e.g., adding columns after the initial CREATE), consolidate those columns into the original `CREATE TABLE` instead. The migration should reflect the final desired state of the table, not the incremental steps you took to get there.

### 2. Apply the Migration

```bash
mj migrate --dir ./migrations
```

> **Important**: The `--dir ./migrations` flag tells the CLI to run YOUR local migration files. Without it, `mj migrate` fetches MJ-core migrations from GitHub instead.

Verify the changes took effect in your development database before proceeding.

### 3. Run CodeGen

```bash
mj codegen
```

CodeGen reads the updated schema and emits a SQL file:
```
migrations/v5/CodeGen_Run_2026-07-01_14-45-30.sql
```

This file contains everything CodeGen derived from your schema changes:
- `__mj_CreatedAt` / `__mj_UpdatedAt` columns + update triggers (for new tables)
- Entity and EntityField metadata rows (new or updated)
- Foreign-key indexes (`IDX_AUTO_MJ_FKEY_*`) for any new FK columns
- Base views with proper joins (created or refreshed)
- CRUD stored procedures (`spCreate*`, `spUpdate*`, `spDelete*`) — created or refreshed
- Value-list metadata (`EntityFieldValue` rows) synced from CHECK constraints

### 4. Append CodeGen Output to Your Migration

This is the key step that makes the migration replayable. Append the CodeGen output to the **end** of your original migration file:

```bash
# Add ~50 blank lines as visual separator
printf '\n%.0s' {1..50} >> migrations/v5/V202607011430__v5.45.x__My_New_Feature.sql

# Add a comment block marking the boundary
cat >> migrations/v5/V202607011430__v5.45.x__My_New_Feature.sql << 'COMMENT'
/**************************************************************************************************
 **************************************************************************************************
 **                                                                                              **
 **                          CODEGEN OUTPUT — My New Feature (v5.45.x)                            **
 **                                                                                              **
 **  Everything below this banner is generated by `mj codegen` AFTER the hand-authored DDL above **
 **  was applied and the schema introspected. DO NOT hand-edit below this line.                   **
 **                                                                                              **
 **************************************************************************************************
 **************************************************************************************************/
COMMENT

# Append the CodeGen SQL
cat migrations/v5/CodeGen_Run_2026-07-01_14-45-30.sql >> migrations/v5/V202607011430__v5.45.x__My_New_Feature.sql
```

### 5. Delete the Standalone CodeGen File

Now that the output is consolidated, remove the standalone file:

```bash
rm migrations/v5/CodeGen_Run_2026-07-01_14-45-30.sql
```

### 6. Apply the Combined Migration on a Clean Database

To verify replayability, reset your dev database and run the full migration sequence:

```bash
# Drop and recreate your dev database, then:
mj migrate --dir ./migrations
```

This proves that a fresh install running your single combined migration ends up in the correct state.

### 7. Commit

Commit the consolidated migration alongside the generated TypeScript files that CodeGen updated:

- `migrations/v5/V202607011430__v5.45.x__My_New_Feature.sql` (your combined file)
- `packages/MJCoreEntities/src/generated/entity_subclasses.ts` (updated entity classes)
- `packages/MJServer/src/generated/generated.ts` (updated server resolvers)
- `packages/MJExplorer/src/app/generated/generated-forms.module.ts` (updated Angular forms)
- Any other files CodeGen modified

---

## When You Need a Second CodeGen Pass (Metadata Sync)

Sometimes you need to set metadata that can only be configured **after** CodeGen has created the EntityField rows — for example, setting a `JSONType` on a field so CodeGen emits a strongly-typed accessor, or setting a `RecordNameTemplate` on an entity that references a column added in the same migration. This requires a second CodeGen pass:

### Record-Name Templates (`Entity.RecordNameTemplate`)

`RecordNameTemplate` values for core and real-table entities are authored as declarative metadata in `metadata/entities/*.json` (for example `metadata/entities/.record-name-templates.json`), which holds their current state in git. Because CodeGen reads `Entity.RecordNameTemplate` from the database:

- **The migration that ships a template column also sets the template.** When you append a `CodeGen_Run_*.sql` that creates a `RecordName` column (or inlines a template into a referrer view, or depends on an `IncludeRelatedEntityNameFieldInBaseView` change), put the same `UPDATE`s in the migration's hand-written section. A database built from migrations alone has no metadata yet, and the bootstrap order runs `mj codegen --skipfiles` before `mj sync push`; without the `UPDATE`s that CodeGen run sees `NULL` templates and drops the columns the migration just created. This is the "the migration itself needs the row" exception in [`metadata/CLAUDE.md`](../metadata/CLAUDE.md). `V202612211713__v6.3.x__Entity_RecordNameTemplate.sql` is the example.
- **Existing columns/entities**: Run `pnpm mj sync push --dir=metadata --ci` **before** `mj codegen` (using your CodeGen RLS-bypass credentials when RLS policies are active). A template that exists only in metadata is invisible to a CodeGen run before the push, which then removes its template columns and `EntityField` rows.
- **New columns/entities added in the same migration**:
  1. Run `mj migrate --dir ./migrations` to apply the DDL.
  2. Run `mj codegen --skipfiles` so CodeGen creates the new `Entity` and `EntityField` rows in the database without regenerating TypeScript files yet.
  3. Run `pnpm mj sync push --dir=metadata --ci` so the template (and any `IncludeRelatedEntityNameFieldInBaseView` or `JSONType` updates) lands in the database. During a metadata push, `MJEntityEntityServer` logs an unresolved-field warning rather than refusing the save if metadata has not caught up yet; CodeGen's pre-flight check remains the gate.
  4. Run `mj codegen` to compile the `RecordName` / `RecordName_Virtual` view column, inline template joins into same-schema referrers, sync and pin the template `EntityField`, and emit `CodeGen_Run_*.sql` plus updated TypeScript/Angular/GraphQL files.
- Append the final `CodeGen_Run_*.sql` to your migration, delete the standalone file, and revert any `sync` blocks written back to `metadata/**/*.json` before committing.

### The JSONType Pattern

If a column stores structured JSON (like a `Settings` or `Configuration` column), you can get CodeGen to emit a strongly-typed `*Object` accessor by:

1. **First pass**: Write the migration, run `mj migrate`, run `mj codegen` (creates the EntityField rows)
2. **Create a JSONType interface** in `metadata/entities/JSONType-interfaces/`:

   ```typescript
   // metadata/entities/JSONType-interfaces/IWidgetSettings.ts
   export interface IWidgetSettings {
       MaxRetries?: number;
       NotificationEmail?: string | null;
       Features?: Array<{
           Name: string;
           Enabled: boolean;
       }>;
   }
   ```

3. **Create a metadata file** to set the JSONType on the EntityField:

   ```json
   // metadata/entities/.entity-field-jsontype-widgets.json
   [
     {
       "fields": {
         "Name": "Widgets"
       },
       "relatedEntities": {
         "MJ: Entity Fields": [
           {
             "fields": {
               "JSONType": "IWidgetSettings",
               "JSONTypeIsArray": false,
               "JSONTypeDefinition": "@file:JSONType-interfaces/IWidgetSettings.ts"
             },
             "primaryKey": {
               "ID": "@lookup:MJ: Entity Fields.EntityID=@lookup:MJ: Entities.Name=Widgets&Name=Settings"
             }
           }
         ]
       },
       "primaryKey": {
         "ID": "@lookup:MJ: Entities.Name=Widgets"
       }
     }
   ]
   ```

4. **Push the metadata and re-run CodeGen**:

   ```bash
   pnpm mj sync push --dir=metadata --include="entities"
   mj codegen
   ```

5. **Append the second CodeGen output** to the same migration file:

   ```bash
   # Add separator for the second run
   cat >> migrations/v5/V202607011430__v5.45.x__My_New_Feature.sql << 'COMMENT'

   /********** CODE GEN RUN #2 - after mj sync push (JSONType metadata) *********/
   COMMENT

   cat migrations/v5/CodeGen_Run_2026-07-01_15-10-00.sql >> migrations/v5/V202607011430__v5.45.x__My_New_Feature.sql
   rm migrations/v5/CodeGen_Run_2026-07-01_15-10-00.sql
   ```

After this, the generated entity class will include a typed accessor like:
```typescript
get SettingsObject(): IWidgetSettings | null {
    return this.GetJSONFieldObject<IWidgetSettings>('Settings');
}
set SettingsObject(value: IWidgetSettings | null) {
    this.SetJSONFieldObject<IWidgetSettings>('Settings', value);
}
```

The accessor is a **live view** of the column: `rec.SettingsObject.Features.push(x)` or
`rec.SettingsObject.MaxRetries = 5` dirties the field and `Save()` persists it (earlier versions
parsed once and silently dropped in-place edits). Use `ToPlainJSON()` from `@memberjunction/core`
before `structuredClone`/`postMessage` of such a value.

**Optional validation.** Add a `@mjValidate` (or `@mjValidate warn`) JSDoc tag to the root interface
in the `JSONTypeDefinition` file to have CodeGen emit a structural Zod schema and a generated
`Validate()` check for the field; JSON-Schema-style tags (`@minimum`, `@pattern`, …) and
`@CHECK ts:(…)` / `@CHECK (SQL)` rules refine it. SQL `@CHECK` rules are LLM-translated and cached in
`__mj.GeneratedCode` (category `CodeGen: JSON Validators`) — run CodeGen with AI enabled once and
commit the resulting migration output. Untagged types are unchanged. Full reference:
[JSONType Guide](JSONTYPE_GUIDE.md).

---

## Seeding Lookup/Reference Data

If your new table is a lookup table (e.g., `WidgetCategory`), **do not seed it with SQL `INSERT` statements**. Use mj-sync metadata files instead:

1. Create `metadata/widget-categories/.mj-sync.json` with the entity configuration
2. Create `metadata/widget-categories/.widget-categories.json` with the seed data
3. Push: `pnpm mj sync push --dir=metadata --include="widget-categories"`

See [metadata/CLAUDE.md](../metadata/CLAUDE.md) for the full metadata file format.

---

## Quick Reference Checklist

Before considering your migration complete:

- [ ] Migration file follows naming convention: `V<TIMESTAMP>__v<VERSION>.x__<Description>.sql`
- [ ] Timestamp is newer than every existing migration in `v5/`
- [ ] All schema references use `${flyway:defaultSchema}` (no hardcoded `__mj.`)
- [ ] All `INSERT` UUIDs are hardcoded literals (no `NEWID()`)
- [ ] No `__mj_CreatedAt` / `__mj_UpdatedAt` in `CREATE TABLE` (CodeGen adds these)
- [ ] No manual FK indexes (CodeGen creates `IDX_AUTO_MJ_FKEY_*`)
- [ ] Every non-PK, non-FK column has `sp_addextendedproperty`
- [ ] Multiple columns on the same table use a single `ALTER TABLE` / `CREATE TABLE`
- [ ] `ALTER TABLE` additions are consolidated into the `CREATE TABLE` (don't create then immediately alter)
- [ ] Reference data uses mj-sync metadata files, not SQL `INSERT`
- [ ] Ran `mj migrate --dir ./migrations` successfully
- [ ] Ran `mj codegen` and appended output to migration file
- [ ] Deleted standalone `CodeGen_Run_*.sql` file after appending
- [ ] Verified on a clean database: drop → `mj migrate --dir ./migrations` → success
- [ ] Verified CodeGen idempotency: `node scripts/codegen-idempotency-check.mjs --stage warm-twice --no-ai` produces 0 diffs
- [ ] Committed migration + all generated TypeScript/Angular files CodeGen updated

---

## CodeGen Idempotency and Churn Verification

MemberJunction enforces strict CodeGen idempotency and minimal blast radius. When developing migrations or core engine features:

1. **Verify No-Churn / Warm Runs**:
   ```bash
   node scripts/codegen-idempotency-check.mjs --stage warm-twice --no-ai
   ```
   A second CodeGen run against an unchanged schema must result in **0 modified files**, **0 surviving SQL capture files**, and report `fieldsNew = 0, fieldsChanged = 0, decisionRecordsWritten = 0`.

2. **Verify Single-Column Blast Radius**:
   ```bash
   node scripts/codegen-idempotency-check.mjs --stage single-column --no-ai
   ```
   Adding a column to an entity must only touch that entity's files, leaving sibling fields, other entities, and `generated-forms.module.ts` unchanged.

---

## Common Mistakes

| Mistake | Why It's Wrong | Fix |
|---------|---------------|-----|
| Leaving `CodeGen_Run_*.sql` as a separate file | Ordering is fragile; DDL and CodeGen output can drift apart | Append to your migration, delete the standalone file |
| Adding `__mj_CreatedAt`/`__mj_UpdatedAt` to `CREATE TABLE` | CodeGen adds these; duplicates cause conflicts | Remove from DDL |
| Creating FK indexes manually | CodeGen creates `IDX_AUTO_MJ_FKEY_*`; duplicates cause errors | Remove from DDL |
| Using `NEWID()` for INSERT UUIDs | Different ID on every install; breaks cross-environment references | Use `uuidgen` once, hardcode the result |
| Writing code before running CodeGen | Entity classes don't have the new fields yet; leads to `.Set()` / `as any` hacks | Always: migration → `mj migrate` → `mj codegen` → then write code |
| Seeding lookup tables with SQL `INSERT` | Brittle, not idempotent, hard to maintain | Use mj-sync metadata files |
| Forgetting `--dir ./migrations` on `mj migrate` | Without it, CLI fetches MJ-core migrations from GitHub instead of running yours | Always include `--dir ./migrations` |
| Editing files in `generated/` folders | CodeGen overwrites them on next run | Fix the input (migration/metadata), not the output |

---

## Reference Examples

For real-world examples of this pattern in the codebase:

- **Large multi-table migration**: [`V202606271601__v5.44.x__Predictive_Studio.sql`](../migrations/v5/V202606271601__v5.44.x__Predictive_Studio.sql) — 10 tables, hand-authored DDL + CodeGen output + a second CodeGen pass after metadata sync
- **JSONType metadata**: [`metadata/entities/.entity-field-jsontype-agent-settings.json`](../metadata/entities/.entity-field-jsontype-agent-settings.json) + [`JSONType-interfaces/IAgentSettings.ts`](../metadata/entities/JSONType-interfaces/IAgentSettings.ts)
- **Lookup table seeding via metadata**: [`metadata/resource-types/`](../metadata/resource-types/)

---

## Related Guides & Package References
- [migrations/CLAUDE.md](../migrations/CLAUDE.md) — Migration content rules and checklist
- [metadata/CLAUDE.md](../metadata/CLAUDE.md) — Metadata file authoring (`@lookup`, `@file`, JSONType)
- [JSONType Guide](JSONTYPE_GUIDE.md) — live typed accessors and opt-in `@mjValidate` / `@CHECK` validation
- [templates/claude-pack/core/06-codegen-contract.md](../templates/claude-pack/core/06-codegen-contract.md) — What CodeGen owns vs. what you own
- [templates/claude-pack/core/07-migrations-basics.md](../templates/claude-pack/core/07-migrations-basics.md) — Migration formatting basics
- [Schema and Code Authoring Guide](SCHEMA_AND_CODE_AUTHORING_GUIDE.md) — Design guidelines for schema and code changes
- [PostgreSQL Migration Glossary](PG_MIGRATION_GLOSSARY.md) — SQL Server → PostgreSQL migration term and construct mapping
- [Release Metadata Migrations Guide](RELEASE_METADATA_MIGRATIONS_GUIDE.md) — Shipping `metadata/` changes as release migrations
- [PostgreSQL Schema Casing & Canonical Class Names](POSTGRES_SCHEMA_CASING_GUIDE.md) — Cross-dialect casing rules for CodeGen output
- [Serverless Database Auto-Pause Guide](SERVERLESS_DATABASE_AUTO_PAUSE_GUIDE.md) — Handling auto-paused databases during workflows
- [`packages/CodeGenLib/README.md`](../packages/CodeGenLib/README.md) — CodeGen package documentation
- [`packages/MetadataSync/README.md`](../packages/MetadataSync/README.md) — `mj sync push` / `pull` CLI reference
