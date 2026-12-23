# Declarative virtual columns

**Status:** design for review by AN-BC and RK. No code until it is approved.
**Replaces:** the design in [#8224](https://github.com/MemberJunction/MJ/pull/8224), following the review there.

**In short:** an entity can declare extra view columns, each defined by an SQL expression, in its own metadata. CodeGen adds them to the base view and creates their `EntityField` rows. Naming a record that has no name column becomes one such declaration with `IsNameField: true`, so `Entity` gets no new column and the framework gets nothing specific to record names.

We need decisions on the seven questions in [§10](#10-questions-for-an-bc-and-rk). Question 3 matters most.

| Point from the review | Answered in |
|---|---|
| Store the setting in `Configuration`, not a new column | §2, §3 |
| Never set metadata values in a migration; use `/metadata` | §6, question 3 |
| Declare virtual columns by any valid SQL expression, with language variants | §3, §4 |
| Put `additionalSchemaInfo` in `Configuration`, with the external file as fallback | §7 |
| `newColumns` can set any `EntityField` property | §3 |
| Computed columns in SQL Server and PostgreSQL (AN-BC and RK) | §4, question 4 |
| Each column lists what it reads from other records, so MJ can withhold it (RK) | §3, §5 |
| Pull forward what is worth keeping from #8224 | §8 |

Decisions are marked **[Proposed in review]**, **[Added]** or **[Pushback]**. File references are to `next` at `bd3b2469cc`.

## 1. Problem

MJ labels a foreign key with the name of the record it points to. That works only if the target entity has a name field. Many junction entities have none: `MJ: Application Roles` has an `ApplicationID` and a `RoleID`, and its view already shows `Application` and `Role`, but nothing says which text names the row. So:

- `GetEntityRecordName` logs "does not have a NameField" and returns nothing (`databaseProviderBase.ts:2354`).
- Tabs, links and `RecordID` columns that point at such a record show its raw ID.
- CodeGen cannot pick a name by itself, because it does not accept a view-only column as a name field unless it is inherited from an IS-A parent (`isFieldEligibleForNameField`, `manage-metadata.ts:11287`).

Today the only fix is to hand-write the whole view, which takes it out of CodeGen's control.

**What #8224 did.** It added a `RecordNameTemplate` column to `Entity`, holding text such as `{ApplicationID} · {RoleID}`. CodeGen compiled that into a `RecordName` view column and marked it as the name field. It named 11 entities (listed in §9) and set the values in its migration as well as in `/metadata`.

## 2. Proposal

Declare the column in the entity's metadata file **[Proposed in review]**:

```json
{
  "fields": {
    "Name": "MJ: Application Roles",
    "Configuration": {
      "AdditionalSchemaInfo": {
        "NewColumns": [
          {
            "Name": "RecordName",
            "Expression": "NULLIF(CONCAT_WS(' · ', NULLIF(TRIM(Application), ''), NULLIF(TRIM(Role), '')), '')",
            "Field": { "IsNameField": true, "Description": "The application's name, then the role's name." }
          }
        ]
      }
    }
  },
  "primaryKey": { "ID": "@lookup:MJ: Entities.Name=MJ: Application Roles" }
}
```

The row is then named "Data Explorer · Developer". If one part is blank, its separator goes too. If both are blank, the name is NULL.

`Configuration` fits because it is already typed, and CodeGen already reads it to shape the database (`TrackUserAuditColumns`, `manage-metadata.ts:6829`).

**One cost.** `mj sync push` writes the whole `Configuration` field, so only one metadata file may set it for a given entity (`metadata/CLAUDE.md:436`, enforced by `ShippedCloneConfigurations.test.ts:174`). `MJ: User Roles` and `MJ: Task Dependencies` are already owned by `.clone-configurations.json`, so their declarations go there, beside `Clone`. Question 6 asks whether to lift this limit.

## 3. Metadata shape

```ts
// IEntityConfiguration.AdditionalSchemaInfo
export interface IEntityAdditionalSchemaInfo {
    NewColumns?: IDeclaredColumn[];
}

export interface IDeclaredColumn {
    Name: string;
    /** One expression for both engines, or one for each. */
    Expression: string | { SQLServer: string; PostgreSQL: string };
    /** Any EntityField property CodeGen does not own. */
    Field?: IDeclaredColumnFieldOverrides;
}

// IEntityFieldConfiguration.DeclaredColumn: written by CodeGen on the generated field, never by hand
export interface IDeclaredColumnRecord {
    /** The entry as applied, unchanged. Each engine picks its own expression. */
    Declaration: IDeclaredColumn;
    /** Every field the expression reads, on this entity and on related ones. */
    Sources: { Entity: string; Field: string }[];
}
```

**`Field` can set any `EntityField` property [Proposed in review]** except the ones CodeGen works out from the view: `ID`, `EntityID`, `Name`, `Sequence`, `Type`, `Length`, `Precision`, `Scale`, `AllowsNull`, `IsVirtual`, `IsComputed` and `AllowUpdateAPI`.

- Its type is derived from the generated `EntityField` type, minus those properties. If the JSONType files cannot import that type, a test compares the two.
- Setting a property that has an `AutoUpdate*` flag, such as `IsNameField` or `Description`, also turns the flag off, so CodeGen's own guesses never overwrite it.
- For a property set here, the declaration wins over an edit made directly on the `EntityField` row.
- A second pinned name field on the same entity is an error.

**`DeclaredColumn` is CodeGen's record of what it applied [Added].** It lives in the existing `EntityField.Configuration`, so it needs no new database column. It gives the server the source list RK asked for (§5), and lets CodeGen keep the column when the declaration has not reached the database yet (§6). CodeGen works the source list out from the expression, so nobody maintains it by hand and it cannot drift.

Both interfaces are edited in `metadata/entities/JSONType-interfaces/`; the copies in `packages/MJCore` are generated. The comment at `IEntityConfiguration.ts:13` ("Anything the engine filters, sorts, or joins on stays a **column**") needs rewording: the declaration sits in the JSON, but the column it produces is a real view column.

## 4. What CodeGen does

1. Read every declaration, or the record where the declaration is missing (§6).
2. Validate all of them before writing any view.
3. Write the views, with the declared columns.
4. Create the `EntityField` rows through the normal view introspection, then apply `Field`.

**What an expression may read [Added].** Only columns the entity's view already has, including foreign-key names such as `Application`. No subqueries, no joins of its own, and no other declared column, whether on the same entity or through a foreign key. Nine of the 11 entities from #8224 already have everything they need in their view; §9 covers the other two.

**Validation [Added].** The expression is SQL from metadata, so it is parsed and must be a single scalar expression that calls only allowed functions. `StrictFragmentValidator` (`packages/SQLParser`) checks filters, sort orders and aggregates today. We add a scalar check that reuses its function list (`aggregateRenderer.ts:13`) and add `CONCAT_WS` to that list. Like the aggregate check, it writes the SQL out again from the parsed form instead of passing the author's text through. Column names are then quoted for each engine, which PostgreSQL needs for mixed-case names such as `Application`, and text gets the `N` prefix on SQL Server, without which characters such as `→` can be lost.

These are errors that stop the run before any view changes:

- an unknown field, or SQL that is not one scalar expression;
- a name that matches an existing column (#8224 renamed it silently; this does not);
- a declaration on a view CodeGen does not own, such as a custom view or a virtual entity. The message says to add the column to that view. Layered views work, because CodeGen writes the inner one.

**Where the expression goes.** An expression cannot use an alias defined in its own SELECT list, and `Application` is such an alias. There are two ways around that:

| | How | Trade-off |
|---|---|---|
| **Wrapped** (recommended) | `SELECT g.*, <expr> AS RecordName FROM (<today's view body>) g` | Column names stay as they are. One extra level in the view |
| **Inlined** | Replace `Application` with its source, `MJApplication_ApplicationID.[Name]` | No nesting, but CodeGen must map each name to its joined table |

The first step of the build compares the two on both engines: the query plans, and on PostgreSQL that `security_invoker` and `security_barrier` still apply (`PostgreSQLCodeGenProvider.ts:388`). If wrapping costs anything there, we inline.

**View order [Added].** When an entity gains a name, every foreign key that points at it and has `IncludeRelatedEntityNameFieldInBaseView` on gains a name column too, so its view must be written after the target's. PostgreSQL orders by foreign key by default, though not with a batch size of 1 (`sql_codegen.ts:897`). SQL Server goes alphabetically (`:802`). CodeGen also looks for the name field only in rows that already exist (`:4387`), so it would miss a name declared in the same run. We use one order on both engines, built from the joins the views contain, and take the name field from the declaration as well. One run is then enough, and a second run changes nothing. If two views each need the other first, CodeGen stops and names both. No core view needs this until step 3 of §9, but an app can need it with its first declaration, so it ships with the feature.

**A failed view loses nothing [Added].** SQL that parses can still be rejected by the database. On `next`, SQL Server drops a view before creating it (`SQLServerCodeGenProvider.ts:238`). If the create fails, the later cleanup deletes the entity's virtual fields, and their permission rules go with them (`ON DELETE CASCADE`). We keep #8224's protection: `CREATE OR ALTER` on SQL Server, a zero-row trial run on PostgreSQL, and no field cleanup for an entity whose view failed.

**Computed columns.** RK's comment settles the main point: names built from linked records must be calculated in the view. SQL Server computed columns use "other columns in the same table" and cannot be a subquery ([docs](https://learn.microsoft.com/en-us/sql/relational-databases/tables/specify-computed-columns-in-a-table?view=sql-server-ver16)). PostgreSQL generated columns cannot "reference anything other than the current row" and need immutable functions ([docs](https://www.postgresql.org/docs/16/ddl-generated-columns.html)), which also rules out `CONCAT_WS`. An expression over the entity's own columns could become a computed column. We propose that for later (question 4), because the view already gives the right value.

## 5. Security

**The rule [Proposed in review].** A user cannot read a declared column if any of its sources is closed to them:

- a field on the entity itself that they are denied;
- a related entity they have no permission to read;
- a field on a related entity that they are denied.

**What has to change.** `GetDeniedReadFields` looks only at the entity and its IS-A ancestors (`entityInfo.ts:4693`). A rule on `MJ: Roles`.`Name` therefore does not reach other entities, and extending that method alone is not enough:

- **The gate.** `FieldLevelSecurityApplies` (`entityInfo.ts:4607`) is false when the entity has no field security of its own, and most callers then skip the check. We add a second gate that is also true when a declared column has a source with field security or restricted read access, and move the callers that filter output to it. #8224 took this approach. The existing gate keeps its meaning, so no other field on the entity starts being denied.
- **The caches.** The stored denied-field set (`entityInfo.ts:4826`) and the RunView cache key (`providerBase.ts:4330`) must change when a source's rules or permissions change. Otherwise a restricted user could be served a result cached for someone else.

**What the rule does not do:**

- **Ordinary foreign-key names stay visible.** In the same row, `Application` and `Role` are still shown to a user who is denied the source, as they are today. So the rule protects the name wherever it appears alone (tabs, links, the record-name API), but in a grid the same text can sit in the next column. Closing that means applying the rule to every foreign-key name in MJ. We suggest doing it as separate work (question 2). The exception is a foreign-key name that copies a declared column, such as `EntityAction` in step 3 of §9: it is new, so it follows the rule from the start, using the declared column's sources.
- **Row filters on the related entity are not applied.** If a user may read `MJ: Roles` but a row filter hides one role, they still see that role's name. This too matches foreign-key names today. #8224 was stricter: it withheld the name.

**Keeping the source list true.** CodeGen writes views before field rows (`sql_codegen.ts:967`, `:1037`). When an expression changes, CodeGen first saves the old and new sources together, then writes the view, and removes the old sources only if that worked. If the view fails, the old declaration and the combined list stay. For a new column, the record is part of the `EntityField` insert.

**A known limit.** A running server uses its loaded metadata until it refreshes. In that window it applies the old sources. For a new column it does not know the field yet, but still returns it to a user with no denied fields on that entity, because RunView then selects every column (`GenericDatabaseProvider.ts:7107`). Refresh metadata after CodeGen, as after any schema change.

**Who may write an expression [Added].** It is SQL that runs on every read, so it may come only from a metadata push. `MJEntityEntityServer` refuses any other save that changes or drops `AdditionalSchemaInfo`, using the existing `IsMetadataPushInProgress` check. Edits to other `Configuration` settings still save. A new server class for `MJ: Entity Fields` refuses every save that changes `DeclaredColumn`, even during a push, because only CodeGen writes it. The error says to put other `Configuration` keys for that field in the declaration's `Field`.

## 6. Shipping and upgrades

**Values live only in `/metadata` [Proposed in review].** The feature's migration is CodeGen output only, on both engines: views, `EntityField` rows and the `DeclaredColumn` records. The declarations reach customers in the release's `Metadata_Sync` migration, like all other metadata.

**Released databases need nothing special.** `mj migrate` brings the views and the declarations together, so CodeGen always finds both.

**Unreleased `next` has a gap.** Between the merge and the next release, a new database gets the views from the migrations but not the declarations. The Docker image test runs `mj migrate` then `mj codegen` with no push (`docker/MJAPI/entrypoint.sh:37-40`), and `bootstrap-clean-db` runs CodeGen before the push. In #8224's clean-build test, CodeGen dropped every such column in that order.

**The answer [Added].** CodeGen treats a missing declaration as "not pushed yet":

| `NewColumns` on the entity | What CodeGen does |
|---|---|
| Missing, but a field has a `DeclaredColumn` record | Build the column from the record, warn, and succeed |
| Present | Follow it: add, change, or drop columns to match |
| Present and empty (`[]`) | Drop all declared columns |

This costs almost nothing, because the record has to exist anyway to hold the source list.

- **What it does not cover.** If an entity already has a released declaration and a second change to it merges before the next release, a new `next` database follows the older one until the push. It then needs CodeGen's database step once more. Released databases are not affected. A version number on each declaration would close this (question 3).
- **Removing a column** means leaving it out of a list that is present. By default, CodeGen only reports what has gone from the external file, and removes it if `retractRemovedSoftKeys` is on (`config.ts:848`). That file is often written by tools and can be partial. A metadata file is reviewed in a pull request, so following it directly is safe.
- **Changing or removing a shipped column is a breaking change.** The [no-break policy](../packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md) covers Open Apps. We propose the same rule for core declared columns.

## 7. Moving `additionalSchemaInfo` into metadata

We agree with the direction and suggest a second delivery **[Pushback on order]**. `NewColumns` needs none of the existing sections, while moving those means changing every tool that writes the file.

| Section of today's file | Can it move to `Configuration`? | Written today by |
|---|---|---|
| Soft primary and foreign keys | Yes | DBAutoDoc, Integration's schema builder, SchemaEngine, by hand |
| `OrganicKeys`, value lists, `ProposedIndexes` | Yes | DBAutoDoc, by hand |
| `Entities[]` (entity attributes) | Not needed: these are `Entity` columns that metadata files can already set. The exception is `AutoAddPermissions`, which applies only when the entity is created, so it stays in the file | By hand |
| `ISARelationships`, `MaterializedBaseViews` | Yes, on the child or source entity | By hand |
| `VirtualEntities[]` | Not yet. It creates the entity, so there is no `Entity` row to hold it | By hand |
| `Schemas[]` (entity name prefixes and suffixes) | No. It describes a schema, not an entity. `MJ: Schema Info` metadata is the better home | DBAutoDoc, by hand |

The others share a smaller version of that last problem: tools often write the file before CodeGen has created the entity. The second delivery has to say where such a declaration waits.

While both sources exist, `Configuration` wins over the file, and CodeGen logs each conflict **[Proposed in review, made exact]**. The first delivery needs no fallback, because the file has no `NewColumns`.

## 8. What we keep from #8224

| From #8224 | Plan |
|---|---|
| Template grammar, compiler and SQL builder | Drop. Expressions over existing columns replace them |
| `Entity.RecordNameTemplate`, the migration's `UPDATE`s | Drop |
| Names for 11 entities | Keep, rewritten as expressions: nine first, two in the follow-up (§9) |
| `EntityAction` name columns on four entities | Keep, in the follow-up |
| One query per batch in `GetEntityRecordNames`, instead of one per record (`databaseProviderBase.ts:2512`) | Keep |
| A failed name lookup is reported as failed, not as "no name", with Retry in forms and links | Keep |
| Predictive Studio's grid shows record names instead of guessing from a list of column names | Keep |
| Hiding a name from users who may not read its parts, in views, REST, GraphQL, search, templates and exports | Keep what §5 needs, reduced to one lookup of the recorded sources |
| Protection against failed views (§4) | Keep |
| Fixes unrelated to names: stale titles on record tabs, a metadata refresh that ran after its provider was closed, one integration test's prompt (IT17), a flaky workbook test | Move to their own small PR now |

## 9. Delivery and tests

1. **Unrelated fixes** from #8224. Independent of this design.
2. **`NewColumns` and nine names:** Application Roles, User Roles, AI Agent Skills, AI Agent Personas, AI Model Personas, AI Skill Actions, Test Suite Tests, Task Dependencies and Entity Actions.
3. **The other two names and four `EntityAction` columns [Added].** `MJ: Entity Field Permissions` needs the field's entity name, and `MJ: Entity Action Invocations` needs the action's `Entity` and `Action`. Both come from `RelatedEntityJoinFieldsConfig`; the four columns come from `IncludeRelatedEntityNameFieldInBaseView`. Those settings are metadata as well, but CodeGen keeps no record of them, so a new `next` database would drop the columns. The settings therefore merge first, and the views after the next release has carried them in its `Metadata_Sync` migration. In between, a developer who pushes metadata and runs CodeGen will see these columns appear as uncommitted output.
4. **The rest of `additionalSchemaInfo`** (§7).

PR 2 must have these tests:

- Each validation error in §4, plus a disallowed function, a second pinned name, an expression that reads another declared column, and two views that need each other.
- One declaration gives the same names on both engines. Adding a name and the columns that point at it takes one run; a second run changes nothing.
- SQL that parses but the database rejects leaves the old view, fields and permission rules in place.
- A new database on both engines: migrate, CodeGen, push, CodeGen. The column, its field ID and its permission rules survive each step. One case uses separate expressions per engine, with the PostgreSQL migration converted from the SQL Server one.
- Leaving a column out of a present list drops it. A missing `NewColumns` does not.
- Names in mixed case and text with `·` and `→` come out right on both engines.
- Each closed source in §5, through RunView and the record-name API, with field security off on the declaring entity, and with an allowed user reading first so the cache is warm. The same for a foreign-key name that copies a declared column.
- A crash between the view and the record, and a failed view whose new expression stops reading a restricted field. Neither shows a denied value.
- A save outside a push that changes or drops `AdditionalSchemaInfo` is refused. One that changes another setting succeeds.

## 10. Questions for AN-BC and RK

1. **Is one level of nesting in the base view acceptable (§4)?** We recommend yes, if the comparison shows no cost.
2. **Is the security rule in §5 enough for now**, leaving ordinary foreign-key names and row filters as they are? We recommend yes, with foreign-key names as separate work, since that changes what users see across MJ.
3. **How should CodeGen handle a declaration that has not been pushed yet (§6)?** We recommend keeping the column from CodeGen's own record. It covers every released database and nearly every unreleased one. Two alternatives: add a version number to each declaration, which also covers a second change before a release but is one more thing to maintain; or let the feature's migration set the declaration too, which is simplest but keeps each value in two places. `metadata/CLAUDE.md` (rule 1b) allows that only when the migration itself needs the row.
4. **Computed columns for expressions over an entity's own columns: now or later (§4)?** We recommend later.
5. **Can the rest of `additionalSchemaInfo` move in a second delivery (§7)?** We recommend yes.
6. **Should `mj sync push` merge `Configuration` by top-level key (§2)**, so that several files can each own a part? We recommend yes, before the second delivery adds more to it.
7. **Can two of the 11 names wait for one release (§9)?** We recommend yes. Setting values in the migration (question 3) would remove the wait.
