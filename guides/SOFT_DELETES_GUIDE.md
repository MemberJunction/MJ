# Soft Deletes Guide

MemberJunction supports **soft deletes** as a per-entity metadata setting. When enabled, calling `entity.Delete()` marks the row as deleted instead of physically removing it, and the rest of the framework transparently hides the deleted rows from queries.

This is a CodeGen-managed feature — you turn it on by changing one field on the entity, and the framework adds the column, rewrites the view, and rewrites the delete stored procedure for you.

## TL;DR

| | Hard delete (default) | Soft delete |
|---|---|---|
| Entity field | `DeleteType = 'Hard'` | `DeleteType = 'Soft'` |
| Column added by CodeGen | — | `__mj_DeletedAt DATETIMEOFFSET NULL` |
| `spDelete<Entity>` body | `DELETE FROM ...` | `UPDATE ... SET __mj_DeletedAt = GETUTCDATE()` |
| Base view WHERE clause | none | `WHERE __mj_DeletedAt IS NULL` |
| Required for `AllowRecordMerge` | no | **yes** |

You write `await entity.Delete()` in TypeScript either way — the framework hides which mode the entity is in.

---

## How to enable soft delete on an entity

1. **Update the entity's metadata.** Set `DeleteType = 'Soft'` on the row in `${flyway:defaultSchema}.Entity`. Do this via a metadata sync file or a one-line migration — don't hand-edit production data.
2. **Run CodeGen.** This will:
   - Add a `__mj_DeletedAt DATETIMEOFFSET NULL` column to the base table (via [`ensureDeletedAtFieldsExist()`](../packages/CodeGenLib/src/Database/manage-metadata.ts#L2605)).
   - Regenerate the base view with a `WHERE __mj_DeletedAt IS NULL` filter.
   - Regenerate `spDelete<Entity>` to do an UPDATE instead of a DELETE.
   - Regenerate the TypeScript entity subclass.
3. **Done.** Existing app code that calls `entity.Delete()` now soft-deletes. RunView, BaseEntity loads, and FK joins through the base view all automatically skip soft-deleted rows.

You never write the `__mj_DeletedAt` column in a migration yourself. It's in the same category as `__mj_CreatedAt` / `__mj_UpdatedAt` — CodeGen owns it.

### If the entity has a layered base view

With a [layered base view](../packages/CodeGenLib/README.md#base-views-generated-custom-or-layered) (`GeneratedBaseViewName` set), the soft-delete predicate lives in the **inner**, CodeGen-owned view. The application's wrapper does `SELECT g.* FROM <inner> g` and inherits the filter, so it needs no `WHERE` clause of its own — and enabling soft delete later requires no edit to the custom layer at all.

Two things follow. Don't add a second `__mj_DeletedAt IS NULL` predicate to the wrapper; it's redundant and reads as though the inner filter were untrusted. And if the wrapper adds its own `JOIN`, remember that joined table isn't soft-delete filtered unless you filter it — the inner view only filters its own base table.

Note that `AllowDirectSQLDelete` is refused on any soft-delete entity by a CHECK constraint: a direct `DELETE` removes the row rather than setting `__mj_DeletedAt`, defeating the whole mechanism.

### If the entity has Alternate Base Views

An [Alternate Base View](ALTERNATE_BASE_VIEWS_GUIDE.md) (`MJ: Entity Alternate Base Views`) always selects from the entity's canonical `BaseView` (or from a parent Alternate Base View on the same entity) using `SELECT v.*`. Because `BaseView` already filters `WHERE __mj_DeletedAt IS NULL`, every Alternate Base View inherits soft-delete filtering automatically — never repeat `__mj_DeletedAt IS NULL` in an Alternate Base View's `WHERE` clause.

---

## What CodeGen actually generates

### Base view (SQL Server)
[`SQLServerCodeGenProvider.ts:79-80`](../packages/CodeGenLib/src/Database/providers/sqlserver/SQLServerCodeGenProvider.ts#L79-L80):

```sql
CREATE VIEW [schema].[vwMyEntity]
AS
SELECT m.*
FROM [schema].[MyEntity] AS m
WHERE
    m.[__mj_DeletedAt] IS NULL
```

### Base view (PostgreSQL)
[`PostgreSQLCodeGenProvider.ts:2044`](../packages/CodeGenLib/src/Database/providers/postgresql/PostgreSQLCodeGenProvider.ts#L2044) — same pattern with quoted identifiers.

### Delete stored procedure (SQL Server)
[`SQLServerCodeGenProvider.ts:307-316`](../packages/CodeGenLib/src/Database/providers/sqlserver/SQLServerCodeGenProvider.ts#L307-L316):

```sql
-- For DeleteType='Soft':
UPDATE [schema].[MyEntity]
SET __mj_DeletedAt = GETUTCDATE()
WHERE [ID] = @ID
  AND __mj_DeletedAt IS NULL  -- don't re-delete an already soft-deleted row
```

### Delete function (PostgreSQL)
[`PostgreSQLCodeGenProvider.ts:2182-2184`](../packages/CodeGenLib/src/Database/providers/postgresql/PostgreSQLCodeGenProvider.ts#L2182-L2184) — same pattern, `NOW() AT TIME ZONE 'UTC'`.

---

## Implications for app code

### You don't need to filter on `__mj_DeletedAt` anywhere
Every RunView, every `BaseEntity.Load()`, every join in a generated view goes through the base view, which already filters out soft-deleted rows. **Never add `__mj_DeletedAt IS NULL` to an `ExtraFilter`** — it'll fail because RunView queries the view, not the base table, and the view doesn't expose the column.

### You can't "see deleted records" through the normal API
If you need to inspect or restore soft-deleted rows, you have to query the base table directly (raw SQL or a custom view). There is no built-in "include deleted" flag on RunView.

### Restoring a soft-deleted record
Set `__mj_DeletedAt = NULL` on the base table with raw SQL. The framework intentionally does not expose a Restore API for soft-deleted records — once `Delete()` runs, the entity object can no longer be loaded through normal channels because the view filters it out.

For other restore scenarios (`Status='Inactive'` flags etc.), see [`plans/record-changes-restore/plan.md`](../plans/record-changes-restore/plan.md) — those go through the normal Record Changes restore flow.

### Record Changes still tracks the delete
The audit trail (Record Changes) captures the soft-delete event the same way it captures a hard delete. You get full history.

### AllowRecordMerge requires soft delete
The Entity metadata enforces this rule via [`ValidateAllowRecordMergeForSoftDeleteAPI`](../packages/MJCoreEntities/src/generated/entity_subclasses.ts#L63312):

> For `AllowRecordMerge` to be enabled, the entity must have `AllowDeleteAPI=1` and `DeleteType='Soft'`.

This is because merging needs to preserve the "merged-away" record for audit / reference purposes, which soft delete provides naturally.

### IS-A (Table-Per-Type) inheritance and soft deletes
- **Ancestor filtering in child base views**: When any ancestor in an IS-A child's `ParentChain` has `DeleteType = 'Soft'`, CodeGen appends `__mj_isa_p<N>.[__mj_DeletedAt] IS NULL` (SQL Server) / `__mj_isa_p<N>."__mj_DeletedAt" IS NULL` (PostgreSQL) to the child's base view `WHERE` clause. Soft-deleting an IS-A parent therefore hides all of its descendants from their base views, even if the child entity itself is `DeleteType = 'Hard'`.
- **Structural integrity checks see soft-deleted subtype rows**: Parent-delete protection (`BaseEntity.Delete()`), disjoint sibling enforcement (`BaseEntity.EnforceDisjointSubtype()`), overlapping-subtype parent preservation (`shouldDeleteParentAfterChildDelete()`), and `DatabaseProviderBase.MergeRecords()` all probe child base tables (`FindISAChildEntity` / `FindISAChildEntities` with `{ includeDeleted: true }`). A soft-deleted subtype row still blocks deleting or merging its parent and still blocks creating a conflicting disjoint sibling with the same primary key. Normal `Load()` subtype discovery continues reading `BaseView` so soft-deleted subtypes are not hydrated as live children.

---

## When to choose soft delete

**Good candidates:**
- Entities that participate in record merging.
- Entities referenced by long-lived foreign keys where dangling references would be a problem.
- Entities where audit / "who deleted what" matters and Record Changes alone isn't enough.
- User-facing records where "undo delete" is a plausible feature.

**Stick with hard delete for:**
- High-volume transactional / log tables where you actually want rows gone.
- Junction / link tables where the row has no meaning on its own.
- Tables where FK constraints already make orphaning impossible.

---

## Anti-patterns

```typescript
// ❌ WRONG — never query the base table or filter on __mj_DeletedAt yourself
await rv.RunView({
    EntityName: 'My Entity',
    ExtraFilter: '__mj_DeletedAt IS NULL'  // The view already does this!
});

// ❌ WRONG — never write __mj_DeletedAt in a migration
CREATE TABLE ${flyway:defaultSchema}.MyEntity (
    ID UNIQUEIDENTIFIER NOT NULL DEFAULT NEWSEQUENTIALID(),
    ...
    __mj_DeletedAt DATETIMEOFFSET NULL  -- CodeGen adds this!
);

// ❌ WRONG — never bypass Delete() to "really" delete a soft-delete entity
await dataSource.query(`DELETE FROM MyEntity WHERE ID = '${id}'`);
// You'll skip Record Changes, skip event publication, skip cache invalidation,
// and break any code that holds a stale BaseEntity reference.

// ✅ CORRECT — just call Delete()
const deleted = await entity.Delete();
if (!deleted) {
    LogError(`Delete failed: ${entity.LatestResult?.CompleteMessage}`);
}
```

---

## Delete Indicator Columns (`Entity.DeleteIndicatorFieldID`)

An entity with `DeleteType = 'Soft'` can optionally declare one of its own physical columns as a **delete indicator** — useful for replicated/mirror tables (e.g. NetForum `cst_delete_flag = '1'`) where an external system or direct SQL writer flips a native flag column.

`__mj_DeletedAt` remains the **only** column MemberJunction reads to decide whether a row is soft-deleted. Core keeps the indicator column and `__mj_DeletedAt` in sync automatically:

| Entity Column | Purpose |
|---|---|
| `DeleteIndicatorFieldID` | FK to the physical `EntityField` on this entity (must not be virtual, PK, auto-increment, or a special date field). Only allowed when `DeleteType = 'Soft'`. |
| `DeleteIndicatorDeletedValue` | Value representing a deleted row (e.g. `'1'`, `'Y'`, `'Deleted'`). Required for non-boolean columns; defaults to `1`/`TRUE` for `bit`/`boolean`. |
| `DeleteIndicatorLiveValue` | Optional value written on `Restore()` / `spCreate` (e.g. `'0'`, `'N'`). When `NULL`, `Restore()` sets the column to `NULL` (or `0`/`FALSE` for non-nullable `bit`/`boolean`). |

### How Sync Works

1. **`spDelete`** stamps `__mj_DeletedAt = GETUTCDATE()` (or `NOW() AT TIME ZONE 'UTC'` on PostgreSQL) **and** sets `[IndicatorCol] = <DeletedValue>` in the same `UPDATE`.
2. **`spCreate` / `spUpdate`** exclude the indicator column from caller parameters (`EntityFieldInfo.ReadOnly === true`, `IsSPParameter === false`), so `BaseEntity.Save()` never fights with the indicator lifecycle.
3. **Trigger** (`AFTER INSERT, UPDATE` on SQL Server; `BEFORE INSERT OR UPDATE` on PostgreSQL) keeps `__mj_DeletedAt` in step whenever direct SQL sets or clears the indicator column — including direct `INSERT` arriving already flagged — without touching `__mj_DeletedAt` on updates that do not modify the indicator column.
4. **CodeGen Backfill** (`BuildDeleteIndicatorBackfillSQL`) idempotently stamps `__mj_DeletedAt` on pre-existing rows whose indicator already holds the deleted value.
5. **Reconcile CLI** (`mj codegen reconcile-soft-deletes [--entity "<Name>"] [--repair]`): detects drift between the indicator column and `__mj_DeletedAt` (report-only by default). With `--repair`, aligns `__mj_DeletedAt` to the indicator column in both directions (indicator wins).

---

## Server-Side `IncludeDeleted` Reads & `Restore()`

Both reading soft-deleted rows and restoring them are **server-side only** — neither is exposed over GraphQL or client transports:

- **Companion unfiltered view**: CodeGen emits `<GeneratedViewName>_All` (e.g. `vwProducts_All`) for every `DeleteType = 'Soft'` entity (and IS-A children with a soft-delete ancestor), with the exact same `SELECT`/`JOIN` list and no `__mj_DeletedAt IS NULL` filter.
- **Querying deleted rows**: pass `IncludeDeleted: true` to `RunView` (cannot be combined with `AlternateBaseView` or `DataSource: 'Materialized'`).
- **Loading a single deleted row**: call `await entity.LoadIncludeDeleted(compositeKey)`.
- **Restoring a soft-deleted row**: call `await entity.Restore()`.
  - Requires `Delete` permission on the entity.
  - Refuses restoring an IS-A child while any `DeleteType = 'Soft'` ancestor is still soft-deleted.
  - Clears `__mj_DeletedAt = NULL`, resets the delete indicator column (if configured) to `DeleteIndicatorLiveValue` (or `NULL`/false), and logs a `RecordChange` entry with `Type = 'Update'` when `TrackRecordChanges` is enabled.

---

## Integration Engine Soft-Delete Lifecycle

For destination entities with `DeleteType = 'Soft'` and `DeleteBehavior = 'SoftDelete'`:
- Source deletes and orphan sweeps call `entity.Delete()` (and stamp `__mj_integration_*` tombstone columns when present) — no tombstone columns are required.
- Key matching (`MatchEngine`), content-hash prefetch, and sync loads pass `IncludeDeleted: true` / `LoadIncludeDeleted` so soft-deleted rows are found instead of creating duplicates.
- When a source delete flag clears on a soft-deleted row that carries an integration tombstone, the engine calls `entity.Restore()` and writes updates. Rows soft-deleted in MJ **without** an integration tombstone (e.g. manual MJ delete or record merge loser) are left deleted with a `SOFT_DELETED_IN_MJ` warning.
- Never-seen records arriving already flagged deleted are created and soft-deleted in a single database transaction (rolling back both if either half fails).
- `SchemaBuilder` supports opt-in `EnableDeleteIndicator: true` with `TargetTableConfig.DeleteIndicator` to emit `DeleteType = 'Soft'` and indicator metadata for newly built mirror entities (off by default).

---

## Related

- [BaseEntity Server-Side Patterns](BASE_ENTITY_SERVER_PATTERNS.md) — for `ValidateAsync` cross-record invariants and FK cleanup before delete.
- [Caching & Real-Time Synchronization Guide](CACHING_AND_PUBSUB_GUIDE.md) — soft deletes go through the same `BaseEntity.Delete()` path and trigger the same cache invalidation events as hard deletes.
- `migrations/CLAUDE.md` — general migration rules; `__mj_DeletedAt` is in the "CodeGen handles this — don't write it yourself" bucket.
