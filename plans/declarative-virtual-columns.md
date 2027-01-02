# Declarative virtual columns

**Status:** the design is approved by RK and waits for maintainer. The implementation is in the same PR, [#8243](https://github.com/MemberJunction/MJ/pull/8243).
**Replaces:** the design in [#8224](https://github.com/MemberJunction/MJ/pull/8224), following the review there.

**In short:** an entity can declare extra view columns, each defined by an SQL expression, in its own metadata. CodeGen adds them to the base view and creates their `EntityField` rows. Naming a record that has no name column becomes one such declaration with `IsNameField: true`, so `Entity` gets no new column and the framework gets nothing specific to record names.

All of it ships as one PR. [§10](#10-choices-the-reviews-left-open) lists the choices the reviews left open, what we chose and why.

| Point from the review | Answered in |
|---|---|
| Store the setting in `Configuration`, not a new column | §2, §3 |
| Never set metadata values in a migration; use `/metadata` | §6 |
| Declare virtual columns by any valid SQL expression | §3, §4 |
| State the SQL language of each expression, with an array of alternatives for other databases (maintainer) | §3, §4 |
| Put the expression inline in the view, with no second layer (maintainer) | §4 |
| Prefer IS-A for extending an entity you do not own (maintainer) | §7 |
| Put `additionalSchemaInfo` in `Configuration`, with the external file as fallback | §3, §7 |
| `newColumns` can set any `EntityField` property | §3 |
| Computed columns in SQL Server and PostgreSQL (maintainer and RK) | §4 |
| Each column lists what it reads from other records, so MJ can withhold it (RK) | §3, §5 |
| Pull forward what is worth keeping from #8224 | §8 |

Decisions are marked **[Proposed in review]** or **[Added]**. File references are to `next` at `bd3b2469cc`.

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
            "Expressions": [
              {
                "Platform": "sqlserver",
                "SQL": "NULLIF(CONCAT_WS(' · ', NULLIF(TRIM(Application), ''), NULLIF(TRIM(Role), '')), '')"
              }
            ],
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

**One JSON file per entity [Proposed in review].** All of an entity's `Configuration` settings go in one metadata file. Two files would be confusing, and because `mj sync push` writes the whole field, one would overwrite the other. This is the existing rule (`metadata/CLAUDE.md:436`, enforced by `ShippedCloneConfigurations.test.ts:174`). The file holds normal, formatted JSON, and the push escapes it. `MJ: User Roles`, `MJ: Task Dependencies` and `MJ: Action Execution Logs` are already in `.clone-configurations.json`, so their declarations go there, beside `Clone`.

## 3. Metadata shape

```ts
// IEntityConfiguration.AdditionalSchemaInfo
export interface IEntityAdditionalSchemaInfo {
    NewColumns?: IDeclaredColumn[];
    /** Properties to set on fields the entity already has. */
    Fields?: IFieldSettings[];
    // Today's file sections, minus the schema and table names (§7)
    PrimaryKey?: ISoftPrimaryKeyDeclaration[];
    ForeignKeys?: ISoftForeignKeyDeclaration[];
    OrganicKeys?: IOrganicKeyDeclaration[];
    ValueLists?: ISoftValueListDeclaration[];
    ProposedIndexes?: IProposedIndexDeclaration[];
    /** Replaces an ISARelationships entry. */
    ParentEntity?: string;
    /** Replaces a MaterializedBaseViews entry. */
    MaterializedBaseView?: IMaterializedBaseViewDeclaration;
}

export interface IFieldSettings {
    Name: string;
    /** Any EntityField property, as for a new column. */
    Field: IDeclaredColumnField;
}

export interface IDeclaredColumn {
    Name: string;
    /** The expression, with the SQL language it is written in. The first entry is the main one; the rest are alternatives for other databases. */
    Expressions: IColumnExpression[];
    /** Make it a real computed column on the table instead of calculating it in the view (§4). */
    Computed?: boolean;
    /** What the expression reads. Needed only when CodeGen cannot work it out (§4). */
    Sources?: IColumnSource[];
    /** Any EntityField property. */
    Field?: IDeclaredColumnField;
}

export interface IColumnExpression {
    /** The keys of MJ's DatabasePlatform. */
    Platform: 'sqlserver' | 'postgresql';
    SQL: string;
}

export interface IColumnSource {
    Entity: string;
    Field: string;
    /** True when the field may be read from other records of the column's own entity, as a subquery on its table does (§5). */
    OtherRows?: boolean;
}

// IEntityFieldConfiguration.DeclaredColumn: written by CodeGen on the generated field, never by hand
export interface IDeclaredColumnRecord {
    /** The entry as applied, unchanged. Each database picks its own entry from `Expressions`. Absent on a foreign-key name that copies a declared column. */
    Declaration?: IDeclaredColumn;
    /** Where the entry came from. Only that place can remove the column (§7). */
    DeclaredIn?: 'Metadata' | 'File';
    /** True only while CodeGen adds this column to the table. A stopped run leaves it (§4). */
    EnteringTable?: boolean;
    /** Every field the column reads directly, on this entity and on related ones. */
    Sources: IColumnSource[];
}
```

**`Field` can set any `EntityField` property [Proposed in review].** `EntityID` and `Name` come from the entry itself.

- JSONType files are self-contained and cannot import, so `IDeclaredColumnField` lists the properties itself, and a test compares it with the generated `EntityField` class in both directions. The section types (`ISoftForeignKeyDeclaration` and the others) are likewise declared there, the lowest layer, and a compile-time check in CodeGen fails when one stops matching the type CodeGen uses for the same section.
- Some properties describe the column the view really has: `Type`, `Length`, `Precision`, `Scale`, `AllowsNull`, `Sequence`, `IsVirtual`, `IsComputed` and `AllowUpdateAPI`. CodeGen fills these in from the view. If an entry sets one and the finished view disagrees, the run fails and shows both values, and the field keeps the real one, so metadata never claims something untrue. When a changed expression gives another type, CodeGen first updates the field from the view, on both engines, and then compares. `ID` can be set, and is used when the row is created, for a computed column too. To change a type, use `CAST` in the expression.
- Setting a property that has an `AutoUpdate*` flag, such as `IsNameField` or `Description`, also turns the flag off, so CodeGen's own guesses never overwrite it.
- For a property set here, the declaration wins over an edit made directly on the `EntityField` row.
- Two declared name fields on one entity are an error.
- **A name pinned by hand stays the name.** When a person has already set `IsNameField` on another field and turned `AutoUpdateIsNameField` off, the declared name yields to it: the column is created without the name mark, and CodeGen warns, names both fields and says how to switch. A name CodeGen only guessed is released, as before. The SQL that CodeGen logs makes the same choice again in the database it runs in, because a customer's database can have such a pin when the one that wrote the migration does not. So an upgrade always ends with one name field, and the next run changes nothing. `"IsNameField": false` for the pinned field under `Fields` gives the name to the declared column.

**`Fields` does the same for existing fields [Added].** Two of the names need a setting on a foreign-key field, such as `IncludeRelatedEntityNameFieldInBaseView` on `EntityActionID`. Declared here, CodeGen writes the setting itself, so it is part of CodeGen's output and reaches a new database in the migration, beside the view that depends on it. If the declaration is missing, or an entry is taken out of a list that is present, CodeGen leaves the setting as it is: a setting has no earlier value to go back to, so to undo one, declare the value you want. Setting a foreign key's related-entity properties, such as `IncludeRelatedEntityNameFieldInBaseView`, turns off `AutoUpdateRelatedEntityInfo`, by the same rule as above.

**`DeclaredColumn` is CodeGen's record of what it applied [Added].** The review points out that a declaration cannot live in `EntityField`, because that table holds the result of CodeGen's introspection. That still holds: the declaration lives on `Entity`, and this is a generated copy, written as part of the result. It lives in the existing `EntityField.Configuration`, so it needs no new database column. It gives the server the source list RK asked for (§5), and lets CodeGen keep the column when the declaration has not reached the database yet (§6). CodeGen works the source list out from the expression wherever it can, so in most cases nobody maintains it by hand. `EntityField.Configuration` also holds `Hierarchy` and `Clone`, and a customer's row can hold settings ours does not, so CodeGen and its migrations change only the `DeclaredColumn` key and leave the rest of the value alone.

Both interfaces are edited in `metadata/entities/JSONType-interfaces/`; the copies in `packages/MJCore` are generated. The comment at `IEntityConfiguration.ts:13` ("Anything the engine filters, sorts, or joins on stays a **column**") needs rewording: the declaration sits in the JSON, but the column it produces is a real view column.

## 4. What CodeGen does

1. Read every declaration, or the record where the declaration is missing (§6).
2. Validate all of them before writing any view.
3. Apply `Fields` settings, and add computed columns to their tables.
4. Write the views, with the declared columns.
5. Create the `EntityField` rows through the normal view introspection, then apply `Field`.

**Any valid SQL expression is accepted [Proposed in review].** There is no list of allowed functions, and subqueries are fine. The one condition is that MJ must know what the expression reads: where CodeGen cannot work that out, the author lists it. Most expressions need only columns the view already has, including foreign-key names such as `Application`: nine of the 11 entities from #8224 do. The other two need a setting in `Fields` first (§9). The database decides what is valid, and a rejected expression changes nothing (see "A failed view loses nothing").

**Which expression runs [Proposed in review].** Every expression states its SQL language, using the platform keys that `PlatformVariants` already uses for queries and row filters.

- CodeGen uses the entry for the database it is running on.
- If there is none, it reads the first entry in that entry's own language and writes it out for this database. This works when every function and operator in it means the same on both, as in all 11 names, so those need one entry each. `+` between text values does not qualify: it joins text in SQL Server only. Use `CONCAT` or `CONCAT_WS`, or add an entry. A function that depends on how many bytes a text takes needs one too, and on SQL Server a `CAST` of a `varchar` text to `varchar`: the `N` prefix below makes the text `nvarchar`, which changes `HASHBYTES('SHA2_256', 'x')` and `DATALENGTH('x')`.
- Otherwise it stops and says which `Platform` entry to add. It never runs SQL written for another database unchanged.
- An empty list, or two entries for one platform, is an error.

CodeGen's job is to know what each expression reads, because the security rule depends on it **[Added]**:

| Expression | Sources | SQL that is used |
|---|---|---|
| The parser can read it, and it calls only functions known to read no tables | Worked out by CodeGen, including fields read in subqueries | Written out again from the parsed form, with column names quoted for each engine and the `N` prefix on SQL Server text. PostgreSQL needs the quotes for mixed-case names such as `Application`; without the prefix, SQL Server can lose characters such as `→` |
| The parser can read it, but it calls a custom function or one CodeGen does not know | The columns CodeGen can see, plus what the function itself reads, listed by the author in `Sources` | Written out again from the parsed form, for its own database only |
| The parser cannot read it | The columns the author marks as `{{Application}}`, plus anything else it reads, listed in `Sources` | As written, with each marker replaced, for its own database only |

The author must list `Sources` in the last two cases, even as an empty list, to confirm that nothing else is read.

**A forgotten marker stops the run (raised by RK).** When the parser cannot read the text, CodeGen also searches it for the names of the view's columns, as whole words in any case. If it finds one that is neither marked nor covered by `Sources`, it stops and names it, because the SQL could still run while nothing protects that column. The search cannot tell a column from the same word inside quoted text, so it can stop on a harmless match. Listing the column in `Sources` clears it, and at worst hides the name from more users than needed.

This extends `StrictFragmentValidator` (`packages/SQLParser`), which already parses aggregate expressions, checks them against a list of known functions and writes them out again (`aggregateRenderer.ts:13`). Reading sources out of subqueries is new work, and `CONCAT_WS` joins the list.

CodeGen stops before changing any view when a declaration cannot work:

- the text is not an expression, such as a statement or a write;
- it reads a field that does not exist, or `Sources` is needed and missing;
- the parser cannot read it, and it contains a column name that is neither marked nor listed;
- no entry in `Expressions` can be used on this database;
- its name matches an existing column (#8224 renamed it silently; this does not);
- it reads the entity's own view, which cannot read itself. A subquery on the entity's own table works;
- it would remove a column the view has today (see "An entity that links to itself");
- the view is one CodeGen does not own, such as a custom view or a virtual entity. The message says to add the column to that view. Layered views work, because CodeGen writes the inner one.

An expression may use a foreign-key name that is itself a declared column on the other entity. It then takes on that column's sources. SQL does not let it use another column declared on the same entity.

**Where the expression goes [Proposed in review].** It goes straight into the view's SELECT list, so the view keeps one layer. SQL does not let an expression use an alias from its own SELECT list, and `Application` is one, so CodeGen replaces each column name with the SQL behind it:

```sql
NULLIF(CONCAT_WS(N' · ', NULLIF(TRIM(MJApplication_ApplicationID.[Name]), N''),
                         NULLIF(TRIM(MJRole_RoleID.[Name]), N'')), N'') AS [RecordName]
```

CodeGen writes that SELECT list itself, so it can record the SQL behind every column as it goes: the table's own columns, foreign-key names, IS-A parent fields and the rest.

- **Every column gets its table alias,** including the entity's own. A bare `Name` would be ambiguous once other tables are joined.
- **Inside a subquery,** a bare name belongs to the subquery's own table if that table has it, as in SQL. If CodeGen does not know the table's columns, the name must be qualified, or CodeGen stops. It also stops when a bare name belongs to an outer subquery's table and a nearer table goes by the same name.
- **Custom functions work.** `dbo.fnLabel(Application, 2)` parses, so its columns are replaced like any others.
- **Where the parser cannot read the syntax,** the author marks each column as `{{Application}}`. Organic keys already use this kind of marker in `CustomNormalizationExpression`.

We ran the inlined form on both engines, and it gives the right names.

**User search on PostgreSQL [Added].** User search skips text columns of unlimited length, because a pattern search on a large stored column is slow. A text expression has no length on PostgreSQL, so that rule would leave out every declared name. The PostgreSQL provider therefore searches a declared column, and a foreign-key name that copies one, whatever its recorded length. CodeGen does not suggest such a field for search; mark it with `IncludeInUserSearchAPI`.

**View order [Added].** When an entity gains a name, every foreign key that points at it and has `IncludeRelatedEntityNameFieldInBaseView` on gains a name column too, so its view must be written after the target's. PostgreSQL orders by foreign key by default, though not with a batch size of 1 (`sql_codegen.ts:897`). SQL Server goes alphabetically (`:802`). CodeGen also looks for the name field only in rows that already exist (`:4387`), so it would miss a name declared in the same run. We use one order on both engines, built from the joins the views contain and the sources of their declared columns, and take the name field from the declaration as well. One run is then enough, and a second run changes nothing. The order follows chains of any length. If views need each other in a loop, CodeGen stops and names them all. In core, the four `EntityAction` columns in §9 need this.

**An entity that links to itself (raised by RK).** Take an Employees table with a `SupervisorID`, whose name becomes a declared `FirstName + ' ' + LastName`. Its view cannot join to itself, and today CodeGen skips the join in that case (`sql_codegen.ts:4277`), so the existing `Supervisor` column would disappear along with its field and permission rules. Instead:

- If the expression reads only the entity's own table, CodeGen joins that table, as it does today when the name is a real column, and calculates the name from it: `LEFT OUTER JOIN Employee s ON e.SupervisorID = s.ID`, with `CASE WHEN s.ID IS NULL THEN NULL ELSE <expr on s> END AS Supervisor`. The `CASE` is needed because functions such as `CONCAT_WS` turn missing values into an empty string, so an employee with no supervisor would get a blank name instead of NULL. We ran this on both engines.
- Otherwise, if the view has that column today, CodeGen stops and names it. The author can accept the loss by turning off `IncludeRelatedEntityNameFieldInBaseView` on that foreign key in `Fields`.
- Otherwise there is nothing to lose: CodeGen skips the join, as it does today, and logs it.

None of the 11 names needs this.

**A failed view loses nothing [Added].** SQL that parses can still be rejected by the database. On `next`, SQL Server drops a view before creating it (`SQLServerCodeGenProvider.ts:238`). If the create fails, the later cleanup deletes the entity's virtual fields, and their permission rules go with them (`ON DELETE CASCADE`). We keep #8224's protection: `CREATE OR ALTER` on SQL Server, a zero-row trial run on PostgreSQL, and no field cleanup for an entity whose view failed.

**The early recompile writes what is applied.** At the start of a run, `RecompileAllBaseViews` rewrites views that miss a table column, before declarations are validated. It writes the declared columns from CodeGen's records, not from the declarations: a new column gets its record first, and a run that stops there loses nothing. If a recorded column cannot be written, the view stays as it is and the run reports it.

**Computed columns [Proposed in review].** With `Computed: true`, CodeGen adds the column to the table instead of the view: a computed column in SQL Server, a stored generated column in PostgreSQL. MJ already recognizes such columns (`IsComputed`), so the rest of the design does not change. The limits come from the databases:

- The expression may read only the entity's own table. SQL Server computed columns use "other columns in the same table" and cannot be a subquery ([docs](https://learn.microsoft.com/en-us/sql/relational-databases/tables/specify-computed-columns-in-a-table?view=sql-server-ver16)). PostgreSQL generated columns cannot "reference anything other than the current row" and need immutable functions ([docs](https://www.postgresql.org/docs/16/ddl-generated-columns.html)), which rules out `CONCAT_WS`. An entry that breaks these rules is an error that says to drop `Computed`.
- Changing the expression means dropping the column and adding it again, in one transaction. In PostgreSQL that rewrites the table, so on a large table it takes time and locks it.
- **Adding or changing one updates the views in the same transaction as the table.** The base view selects `alias.*`, and the new column is at the end of the table. On SQL Server an existing view keeps its old column names over the new order until it is refreshed, so values appear under the wrong names. We reproduced it: a column built from a restricted field showed up under an unrestricted name. The transaction therefore refreshes every view that reads the table, directly or through another view, inner views first. PostgreSQL refuses to drop a column that a view reads, so there a changed column's transaction saves the dependent views and functions with their grants, comments, owners and options, drops them, changes the column, and puts them back. Adding a column needs none of that on PostgreSQL.
- **It is all or nothing.** The column keeps its name, so every view can come back. If one cannot, for example because the column's type changed under it, the whole change rolls back and the error names the view. The same happens, before anything is dropped, when a dependent object is one the transaction cannot put back in full: on PostgreSQL a materialized view, or a view with its own triggers, rules or column grants. The same goes for anything other than a view that depends on the column, such as an index, a constraint, statistics or a grant on the column itself. PostgreSQL would drop those with the column and report nothing; we ran it, and an index and a two-column `UNIQUE` constraint were gone. SQL Server already refuses to drop a column with an index or constraint on it, or one under a schema-bound view. On both engines the author drops the object first and creates it again after.
- **Removing one, or turning `Computed` off, goes the other way: views first, then the table.** The old base view cannot come back without the column. So the order is:
  1. Check that nothing but views CodeGen writes depends on the column. If something does, stop and name it; nothing has changed.
  2. Write the entity's view, and the views of its IS-A children, with every column of the table listed except this one. A child leaves it out of the columns it inherits (`InheritedParentColumns`). This uses the code that lists a view's columns (`baseTableSelectList`), given this column as well as any that `baseViewExcludedFields` already leaves out. It does not go through that setting, which is off by default and which SQL Server always declines. Today that function also leaves out every other computed column of the table, because MJ marks those as virtual. We fix that in the function itself: a site that uses the setting loses those columns in the same way, although `alias.*` would return them.
  3. If those views were written, drop the column from the table, refreshing the other views on SQL Server as above.
  4. Write the views once more in their normal form. After a successful drop, a second run then changes nothing. If the drop failed, a removed column is back in the view, still with its record, and the entity reads as before. When the drop failed while turning `Computed` off, this step is skipped: the views from step 2 already have the column, from its expression, and the normal form would have it twice.
- **Turning `Computed` on for a column the view already calculates goes the same way backwards.** On SQL Server, `p.*` would give the new table column a second time beside the expression, and the view would fail. So the views are first written with the table's columns listed by name, then the column is added to the table, then the views are written in their normal form. If the add fails, the view still calculates the column, the record still says so, and the next run tries again.
- **The table decides whose column it is.** A computed column under a declared name is CodeGen's only when its record says `Computed`, or carries the mark of a stopped run (next point). The record of a view column proves nothing, even with the same expression: the author may have added that column to the table to replace the declaration. A column that is not CodeGen's is accepted when it is declared `Computed` and the database stores the same expression for it as for the declared one, with a warning that this run's log does not add it; from then on it is CodeGen's, and removing the declaration drops it. Otherwise the run reports the name clash and changes nothing. If the declaration is gone, the column stays. To compare, CodeGen adds the declared expression to an empty copy of the table, reads how the database stores it, and rolls back.
- **A stopped run can be recognized.** Before a column enters the table, its record gets the new declaration, not yet `Computed`, with the old and new sources and the mark `EnteringTable`. After the table change `Computed` is recorded and the mark goes. If the table refuses the column, the mark goes too, but only once the catalog shows that the table does not have it: a replacement that failed leaves the earlier column there, still CodeGen's, so its record gets the earlier declaration back. So the next run knows whose column it is, also when the declaration has changed since. One case remains: a run that stops after adding a brand-new column, before its field row exists. If the declaration is then removed, the column stays as an ordinary computed column of the table, and nothing hides it. If the expression is changed, the next run reports a name clash, and the error says to drop the column. If nothing changed, the next run accepts the column and warns that its own log does not add it.

  If a step fails, the error names the cause and the next run tries again. No view is ever missing.
- **The logged SQL is the SQL that ran,** not a shorter copy of it. An Open App ships the log as its migration, and the views on a customer's database differ from the developer's, so the statement looks up the dependent views itself when it runs. On PostgreSQL that is one `DO` block, which CodeGen runs and logs unchanged. There is no second implementation in TypeScript.
- **The record goes first.** The new expression is live as soon as the table changes, so the combined source list (§5) is saved before each column's change, and narrowed only after the view is written. One failed change does not skip the records of the others.
- If the declaration is missing, the column is already in the table, so CodeGen leaves it alone.

As RK noted, all 11 names read linked records, so they are calculated in the view and none uses this. The core migration therefore contains no change to any table. The option is opt-in, because only the author knows whether the table can take the change.

## 5. Security

**The rule [Proposed in review].** A user cannot read a declared column if any of its sources is closed to them:

- a field on the entity itself that they are denied;
- a related entity they have no permission to read;
- a related entity where they can read only some records, because of a row filter or a server-side record check;
- a field on a related entity that they are denied;
- the entity itself, when they can read only some of its records and the column may read others. A subquery on the entity's own table does, such as a count of its children, and so may a custom function or marked text whose author lists a field of the entity in `Sources`. CodeGen marks those sources `OtherRows`. A column that reads only its own record stays visible: whoever reads the record may read it.

The third case hides the whole column from that user, not just the rows they cannot see. Blanking single rows would still leak: a filter, a sort or a search on the column could reveal the hidden text. #8224 made the same choice for its view column, and `UserReadsEveryRecord` (`recordReadability.ts:66`) already answers the question on `next`. The cost is that a user with a row filter on `MJ: AI Agents` sees no declared names built from agents. The record-name API follows the same rule. It answers a refusal with "no name", so the record is shown the way a nameless one is today, with no error and no Retry (§8). #8224's API could still show the permitted parts; that needed its template grammar, because an arbitrary expression cannot be split into parts.

**What this means when you name an entity.** The rule also covers every entity that links to it. Say Accounts gets a declared name built from its own `Name` and `City`, and a salesperson has a row filter on Accounts. They no longer see the `Account` column on any entity that links to Accounts, even for accounts they can read. With a real name column, they see it today. CodeGen warns when it applies a declared name to an entity that has row filters, and the field-security guide will say so.

**The rule follows every link.** A source can itself be a declared column, or a foreign-key name that copies one, on an entity that others point to in turn. Each such column has its own record of what it reads directly. The server follows those records to the end, however many links there are, and hides the column if anything along the way is closed. It hides the column from everyone if the chain loops or a record is missing. Following the records, instead of storing one flattened list, means a change in the middle of a chain takes effect everywhere once metadata refreshes. Cached results work the same way: saving or deleting a record clears cached results for every entity whose declared columns read it, through any number of links.

**IS-A children follow the parent's column (raised by RK).** A child's view includes a column its parent declares with `Computed: true` (§7). The child's copy needs no record of its own: if the column is hidden on the parent, it is hidden on every child below it. MJ already applies a parent's field rules to the child's copy of the same field (`guides/FIELD_LEVEL_SECURITY_GUIDE.md`, §1.6), and hiding by source joins that check, including the gate and the caches below. A child's declared column that reads an inherited field follows the parent's rules for that field in the same way.

**What has to change.** `GetDeniedReadFields` looks only at the entity and its IS-A ancestors (`entityInfo.ts:4693`). A rule that hides `Name` on `MJ: AI Agents` therefore does not reach the `Agent` column on `MJ: AI Agent Skills`, and extending that method alone is not enough:

- **The gate.** `FieldLevelSecurityApplies` (`entityInfo.ts:4607`) is false when the entity has no field security of its own, and most callers then skip the check. We add a second gate that is also true when a declared column has a source with field security, a row filter or restricted read access, and move the callers that filter output to it. #8224 took this approach. The existing gate keeps its meaning, so no other field on the entity starts being denied. Sign-in asks the gate about every entity, so asking it must not build an entity's fields, which MJ builds only when first read. Only an entity with a declaration, a record, or a foreign-key name or join that leads to one can have a declared column, and the stored field rows say which those are. That shortcut must never say no where building the fields would find a column: a stored row is read by the same code as a built field, and the kept answer is dropped on a metadata refresh, a change of the entity list or `InvalidateFieldSecurityCache()`, which code that edits metadata in place must call.
- **The caches.** The stored denied-field set (`entityInfo.ts:4826`) and the RunView cache key (`providerBase.ts:4330`) must change when a source's field rules, row filters or permissions change. Otherwise a restricted user could be served a result cached for someone else.

**Ordinary foreign-key names keep their own rules.** `Agent` and `Skill` on `MJ: AI Agent Skills` are fields that an admin can already restrict directly. The field-security guide calls that "one of the main things field security is for" (`guides/FIELD_LEVEL_SECURITY_GUIDE.md:182`). So in a grid, a user may see `Agent` in one column while the declared name is hidden, until the admin restricts `Agent` too. Changing the default for every foreign-key name in MJ is a separate behavior change that nobody asked for here. The exception is a foreign-key name that copies a declared column, such as `EntityAction` (§9): it follows the rule from the start, using the declared column's sources.

**Keeping the source list true.** CodeGen writes views before field rows (`sql_codegen.ts:967`, `:1037`). When an expression changes, CodeGen first saves the old and new sources together, then writes the view, and removes the old sources only if that worked. If the view fails, the old declaration and the combined list stay. For a new column, the record is part of the `EntityField` insert. The same order applies when a computed column's expression changes, where the table change takes the place of the view write (§4).

**Removing a column keeps its protection to the end.** The view can go on returning a removed column if the run stops or the view fails. So its record stays unchanged until the view has been written without the column. Only then does CodeGen clear it, just before the cleanup that deletes the field row. For a computed column, that is also after the column has left the table. If a step fails, the record stays, the column stays protected, and the next run sees the same removal again.

**Declarations apply only in the schemas CodeGen manages (raised by RK).** A run leaves alone every entity in `excludeSchemas`, or outside `includeSchemas`: its table, its field rows and its declarations, and an error there does not stop the run. The same holds for the other sections of §7: a value list, a materialized base view or a removed entry is written only for an entity in those schemas. Such an entity can still be read or joined, by the columns already applied to it. `__mj` is excluded by default, so a customer's file that declares a column on a core entity takes effect only once `__mj` is taken out of `excludeSchemas`. A record on an excluded entity stays and goes on hiding its column.

**Records are found by entity and name, not by field ID.** The SQL that CodeGen logs for a record names the field by `EntityID` and `Name`. A customer whose file already declared the same column has it under another ID, and an update by ID would change nothing there and report no error. For a new column, the log also saves the record before the view changes on any database that already has a field of that name, because the insert that carries it is skipped there. So when a release takes over a customer's column, the new sources are in place before the new expression is. The feature's own first migration does not need this extra step: no database can hold a file-declared column before that release.

**A logged update works on the value it finds.** The customer's row can hold other keys and other sources than the developer's. So the statement never writes the whole `Configuration`. It adds the new sources to the stored ones before a view or table changes, and replaces the record only after the view was written. Text that is not a JSON object is left as it is, and the server hides that column from everyone.

**When in doubt, hide it [Added].** The server hides a declared column from everyone if its record is missing or unreadable, or names an entity or field that no longer exists, for example after a rename. The next CodeGen run rebuilds the record.

**A known limit.** A running server uses its loaded metadata until it refreshes. In that window it applies the old sources. It does not know a new column yet, but still returns it to a user with no denied fields on that entity, because RunView then selects every column (`GenericDatabaseProvider.ts:7107`). It needs CodeGen or a migration to run under a live server, and refreshing the metadata or restarting the server ends it. Likewise, if CodeGen crashes after writing a view with a new column but before inserting its field row, that column stays unprotected until the next run. These are the places where the design does not fail closed.

**Who may write `AdditionalSchemaInfo` [Added, widened after RK's review].** All of it may come only from a metadata push, not just `NewColumns`. Expressions there are SQL that runs on every read, `OrganicKeys` carries SQL too (`CustomNormalizationExpression`, `manage-metadata.ts:465`), and `Fields` would let someone who may edit `MJ: Entities` change fields they may not edit directly. `MJEntityEntityServer` refuses any other save that adds, changes or removes any part of it, using the existing `IsMetadataPushInProgress` check. That includes creating an entity with it set, and adding it to an entity that has none. The check also covers saves that skip validation (`ReplayOnly`) and values set inside a transaction, as the field-security check in that class already does. It compares parsed values, so reformatting the JSON is not a change, and it refuses a value it cannot parse. Edits to other `Configuration` settings still save.

Metadata overrides cannot get around this. `MJ: Entities` is on the hardcoded list of entities that can never be overridden (`MetadataOverrideSecurityPolicy.ts:20`), so no customer can have an override on its `Configuration`.

A new server class for `MJ: Entity Fields` refuses every save that changes `DeclaredColumn`, even during a push, because only CodeGen writes it. The error says to put other `Configuration` keys for that field in the declaration's `Field`.

## 6. Shipping and upgrades

**Values are written only in `/metadata` [Proposed in review].** The feature's versioned migration is CodeGen output only, on both engines: views, `EntityField` rows, the settings from `Fields` and the `DeclaredColumn` records. The one hand-written change is to the procedure that prunes fields (§7). On PostgreSQL the procedure is already in the repeatable `R__RefreshMetadata` script. On SQL Server its definition moves there from the versioned migrations, which may no longer name it. The declarations reach customers in the release's `Metadata_Sync` migration, like all other metadata. No migration in this design sets a metadata value by hand; the records it carries are copies CodeGen generated.

**Released databases need nothing special.** `mj migrate` brings the views and the declarations together, so CodeGen always finds both.

**Unreleased `next` has a gap.** Between the merge and the next release, a new database gets the views from the migrations but not the declarations. The Docker image test runs `mj migrate` then `mj codegen` with no push (`docker/MJAPI/entrypoint.sh:37-40`), and `bootstrap-clean-db` runs CodeGen before the push. In #8224's clean-build test, CodeGen dropped every such column in that order.

**The answer [Added].** CodeGen treats a missing declaration as "not pushed yet":

| `NewColumns` on the entity | What CodeGen does |
|---|---|
| Missing, but a field has a `DeclaredColumn` record that came from metadata | Build the column from the record, warn, and succeed |
| Present | Follow it: add, change, or drop the columns that came from metadata to match |
| Present and empty (`[]`) | Drop all columns that came from metadata |

This costs almost nothing, because the record has to exist anyway to hold the source list.

- **What it does not cover.** If an entity already has a released declaration and a second change to it merges before the next release, a new `next` database follows the older one until the push. A column added by that second change is dropped, along with any permission rules on it, and comes back with a new field ID when CodeGen's database step runs after the push. Released databases are not affected. We accept this rather than add a version number that every author must remember to raise: until a push, any unreleased database holds older metadata, and the push that fixes the rest fixes this too.
- **Removing a column** means leaving it out of a list that is present. By default, CodeGen only reports what has gone from the external file, and removes it if `retractRemovedSoftKeys` is on (`config.ts:848`). That file is often written by tools and can be partial. A metadata file is reviewed in a pull request, so following it directly is safe.
- **Changing or removing a shipped column is a breaking change.** The [no-break policy](../packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md) covers Open Apps. We propose the same rule for core declared columns.

**Order for developers.** The new keys change two JSONType definitions, and CodeGen reads those from the database. Push metadata before generating code, or CodeGen silently drops the new properties from the generated types. This is the existing rule in `migrations/CLAUDE.md`.

## 7. Moving `additionalSchemaInfo` into metadata

The sections of today's file become properties of `AdditionalSchemaInfo` (§3) **[Proposed in review]**. They keep the types CodeGen uses now, minus the schema and table names, which the entity already supplies.

| Section of today's file | Goes to | Written today by |
|---|---|---|
| Soft primary and foreign keys | `PrimaryKey`, `ForeignKeys` | DBAutoDoc, Integration's schema builder, SchemaEngine, by hand |
| `OrganicKeys`, value lists, `ProposedIndexes` | `OrganicKeys`, `ValueLists`, `ProposedIndexes` | DBAutoDoc, by hand |
| `ISARelationships` | `ParentEntity`, on the child | By hand |
| `MaterializedBaseViews` | `MaterializedBaseView`, on the source entity | By hand |
| `Entities[]` (entity attributes) | The `Entity` columns themselves, which metadata files can already set | By hand |
| `Schemas[]` (entity name prefixes and suffixes) | `MJ: Schema Info` metadata, because it describes a schema. It needs no new code: CodeGen already reads those columns and uses the file only for a schema that has neither set | DBAutoDoc, by hand |

**The external file stays as the fallback [Proposed in review].** The file is still needed for what must be known before the entity exists, since there is no `Entity` row yet to hold a `Configuration`: `VirtualEntities[]`, which creates the entity, `AutoAddPermissions`, which applies only at that moment, and keys for tables CodeGen has not seen. Tools that write the file keep working as they are.

**When both declare something, they are merged entry by entry.** Entries match on their own key: column or field name, organic key name, index name, and the field a foreign key or value list belongs to. Entries that appear in only one place all apply. For the same entry in both, `Configuration` wins as a whole and CodeGen logs it. `PrimaryKey`, `ParentEntity` and `MaterializedBaseView` are single entries. An entry moved from the file to `Configuration` is still declared, so `retractRemovedSoftKeys` neither reports nor removes it.

**Adding a column to an entity you do not own (raised by RK).**

**Preferred: extend it with IS-A [Proposed in review].** An app that needs its own columns creates its own entity that IS-A the other one, such as `Cat` IS-A `Pet`. `Cat` inherits `Pet`'s fields, and its declarations live in the app's own metadata file, so no release can overwrite them. Its expressions can use the inherited fields. See `packages/MJCore/docs/isa-relationships.md`.

`Cat` does not inherit a column that `Pet` declares in its view, because a child's view copies only the columns on its parents' tables (`InheritedParentColumns`, `sql_codegen.ts:321`). It does inherit one declared with `Computed: true`, and that copy is hidden whenever the parent's is (§5). Otherwise `Cat` declares its own.

**Less common: the external file.** Use it when the column must be on the original entity itself. The file can also declare `NewColumns` and `Fields`, listed under the table as today's sections are. A release writes `Configuration` whole, so anything a customer added there would be overwritten, but it never touches their file.

- **Each place removes only its own columns**, using `DeclaredIn`. A core release cannot drop a customer's column. A column gone from the file is reported, and removed only when `retractRemovedSoftKeys` is on.
- **After an upgrade that rewrites the core view,** the customer's column is missing from it until they run CodeGen, as with any name column their own file adds to a core view today. Two cleanups would delete the field, and its permission rules with it, in that window: CodeGen's own, which runs before it rebuilds views, and `spDeleteUnneededEntityFields`, which `R__RefreshMetadata` runs on every `mj migrate`. CodeGen does not remove a field that is still declared. The procedure cannot read the file, so on both engines it keeps every field whose record has a `Declaration`, wherever it was declared. CodeGen clears the record when a removal is complete, and only then does the field go. This also covers a run that stops halfway through removing a computed column (§4): without it, `mj migrate` would delete the field and its record while the column is still in the table, and the next CodeGen run would bring the column back with no record to protect it. A field with no `Configuration`, or with text that is not valid JSON, must not stop the migration: it is treated as having no such record. SQL Server therefore reads the value inside a `CASE` on `ISJSON`, because the order of conditions joined by `AND` is not guaranteed.
- **Run CodeGen before starting the server on the new version.** Until then the field row names a column the view does not have, and reads that list columns by name fail with "invalid column name". This already holds for any site whose file adds columns to core views; the CodeGen README says so.
- **If a core release later declares the same column name,** `Configuration` wins and CodeGen logs that the file's entry is no longer used. The field keeps the customer's ID and permission rules, and the release's migration updates its record by entity and name (§5). This does not hold for a column in the table (`Computed`): the migration's `ADD` fails on the existing column and changes nothing, so the customer removes their declaration and runs CodeGen before the upgrade. No core column is `Computed`.
- **An Open App** uses IS-A. Only if the column must be on the core entity itself does whoever installs the app add it to their file.

## 8. What we keep from #8224

| From #8224 | Plan |
|---|---|
| Template grammar, compiler and SQL builder | Drop. Expressions over existing columns replace them |
| `Entity.RecordNameTemplate`, the migration's `UPDATE`s | Drop |
| Names for 11 entities | Keep all 11, rewritten as expressions (§9) |
| `EntityAction` name columns on four entities | Keep, declared in `Fields` |
| One query per batch in `GetEntityRecordNames`, instead of one per record (`databaseProviderBase.ts:2512`) | Keep |
| A failed name lookup is reported as failed, not as "no name", with Retry in forms and links | Keep for real failures only. A user who may not read the record or its sources gets "no name" and sees what a nameless record shows, with no Retry. #8224 offered them a Retry that could never work |
| Predictive Studio's grid shows record names instead of guessing from a list of column names | Keep |
| Hiding a name from users who may not read its parts, in views, REST, GraphQL, search, templates and exports | Keep, reduced to following the recorded sources. The record-name API no longer shows partial names (§5) |
| Protection against failed views (§4) | Keep |
| Fixes unrelated to names: stale titles on record tabs, a metadata refresh that ran after its provider was closed, one integration test's prompt (IT17), a flaky workbook test | Keep |

## 9. Delivery and tests

One PR, which replaces #8224 and contains:

- **Declared columns:** `NewColumns`, `Fields` and `Computed`, with the CodeGen and security work in §4 and §5.
- **All 11 names.** Nine need only an expression: Application Roles, User Roles, AI Agent Skills, AI Agent Personas, AI Model Personas, AI Skill Actions, Test Suite Tests, Task Dependencies and Entity Actions. Two also need a `Fields` entry: Entity Field Permissions needs the field's entity name (`RelatedEntityJoinFields`), and Entity Action Invocations needs `EntityAction`.
- **The four `EntityAction` columns**, through `Fields`, on Entity Action Invocations, Entity Action Filters, Entity Action Params and Action Execution Logs.
- **The rest of `additionalSchemaInfo`** (§7), read from `Configuration` first and the external file second.
- **What we keep from #8224** (§8).
- **A changeset**, `minor`, because the PR changes migrations and metadata.
- **Docs:** the IS-A pattern in `guides/BUILDING_APPS_ON_MJ.md`, and declared columns in the CodeGen README and the field-security guide.

It must have these tests:

- Each error in §4, two declared names, a `Field` value the view disagrees with, and two views that need each other.
- Sources are right for plain columns, a subquery, and a foreign-key name that is a declared column. A custom function without listed `Sources` is an error, and with them it works. The same for syntax the parser cannot read, with `{{…}}` markers. There, a column name that is neither marked nor listed is refused and named, and listing it clears the error.
- The entry for the running database is used. A missing one is written out from the first entry. One that cannot be, such as text joined with `+`, is refused, and the message names the missing platform. An empty list and duplicate platforms are refused.
- A column name that two joined tables share, and a bare name inside a subquery, each resolve to the right table. The view still has one layer.
- A child's declared column can read an inherited field. A parent's `Computed` column reaches the child, and its view-only one does not. A user denied a field that the parent's `Computed` column reads cannot read that column on the child or on a grandchild, with field security off on both.
- CodeGen warns when a declared name is applied to an entity with row filters.
- A name field pinned by hand before the upgrade, on both engines: one name field afterwards, and the next CodeGen run succeeds and changes nothing.
- A run writes no value list, materialized base view or retraction for an entity outside its schemas.
- On PostgreSQL, an expression that changes type under the same name: the field keeps its ID and gets the new type before its settings are checked.
- A computed column's field is created with the `ID` and `Configuration` its declaration sets, like a view column's.
- A condition used as a value is refused for SQL Server, and accepted inside `CASE WHEN` and `WHERE`.
- A column that reads an encrypted field the API may not decrypt is hidden from everyone.
- A column that reads a server-only field (`RegisterServerOnlyEntityFields`) is hidden from everyone.
- One declaration gives the same names on both engines. Adding a name and the columns that point at it takes one run; a second run changes nothing.
- SQL that parses but the database rejects leaves the old view, fields and permission rules in place.
- A new database on both engines: migrate, CodeGen, push, CodeGen. For an entity with no released declaration, the column, its field ID and its permission rules survive each step. The same holds for settings made through `Fields`. One case has an entry for each database, with the PostgreSQL migration converted from the SQL Server one.
- `Computed: true` creates the column on both engines, changes it when the expression changes, and is refused when the expression reads another table.
- Replacing a computed column in the middle of a table, with the run stopping before the view is written: every column read through the old view, and through a view on top of it, still has its own value.
- A crash after a computed column's table change, and the second of two changes failing: a user denied a field that the new expression reads cannot read the column.
- The SQL logged for a changed computed column runs on a second database, on both engines, that has the old column, its view and a dependent view of its own. That view, its grants, comment and owner survive. With a materialized view on the column instead, PostgreSQL refuses the change, names the view, and leaves everything as it was.
- Removing a computed column, and turning `Computed` off, while another view column still reads it: the old view stays readable when the new one is rejected, on both engines, and the column stays in the table. The next successful run removes both, and the run after that changes nothing.
- A release migration that declares a name the customer's file already declared, under another field ID, with a source the old expression did not have: after `mj migrate` and before CodeGen, a user denied that source cannot read the column. The same again for a second release that changes the expression.
- A changed or removed computed column with an index, a two-column `UNIQUE` constraint or a grant on it: refused with the object's name on both engines, and nothing has changed.
- A run that stops between writing the view without a computed column and dropping it, then `mj migrate`, then CodeGen: a user denied a source cannot read the column at any point, and that CodeGen run completes the removal. The table has a second computed column that nobody declared, with a permission rule and a custom view that reads it: its field ID, its rule and that view survive, for an IS-A child as well.
- Turning `Computed` on for a column already in the view, on both engines: it moves to the table in one run, it is readable throughout, and the run after that changes nothing. When the add fails, the view stays as it was and the next run finishes.
- Turning `Computed` off when the drop fails: the entity stays readable, the only error is the cause of the failed drop, and the next run finishes.
- A declaration in an excluded schema changes no table and no field row there, and an error in it does not stop the run for the managed schema.
- `baseViewExcludedFields` leaves out only the columns it names, on a table that also has a computed column.
- The prune procedure finishes when a field's `Configuration` is not valid JSON.
- Removing a column whose view then fails: a user closed to its sources still cannot read it, and the next run that succeeds removes the field.
- Each section in §7 gives the same result from `Configuration` as from the external file, and `Configuration` wins when both are set. A name prefix in `MJ: Schema Info` wins over the file's.
- Leaving a column out of a present list drops it. A missing `NewColumns` does not.
- Names in mixed case and text with `·` and `→` come out right on both engines.
- Each closed source in §5, including a row filter on a related entity, through RunView (reading, filtering, sorting and searching) and the record-name API, with field security off on the declaring entity, and with an allowed user reading first so the cache is warm. The same for a foreign-key name that copies a declared column. A missing or unreadable record hides the column.
- For an existing column: a crash between the view and the record, and a failed view whose new expression stops reading a restricted field. Neither shows a denied value.
- A save outside a push is refused if it creates an entity with `AdditionalSchemaInfo`, adds it to an entity without one, or changes or removes any part of it, including `Fields` and an organic key's expression. A save that changes another setting succeeds.
- An entity that links to itself: a name read from its own table keeps the `Supervisor` column, its field ID and its permission rules on both engines, and is NULL for an employee with no supervisor. A name that reads other records is refused when that column exists, and the message names it.
- Three linked entities, where the last one's name is built from the middle one's, which is built from the first one's: closing the first hides the name on all three, renaming a record in the first shows up in the third, and one CodeGen run is enough.
- A user refused the linked entity sees a nameless record without Retry in the form field, the record link and the field link. A lookup that really failed shows Retry.
- A column declared in the external file on a core entity: a release that sets `Configuration` on that entity and rewrites its view, followed by CodeGen, keeps the column, its field ID and its permission rules. The field ID and rules are checked after `mj migrate` as well, before CodeGen runs. The same column name in both places follows `Configuration`. An entry moved from the file to `Configuration` is not reported as removed.
- With `Sources` listed by the author but incomplete, columns the parser can see are added.
- Writing `DeclaredColumn` leaves `Hierarchy`, `Clone` and unknown keys in the same value unchanged.

## 10. Choices the reviews left open

| Choice | Decision | Why |
|---|---|---|
| Wrap the view or inline the expression (§4) | Inline | maintainer preference: one layer is simpler and avoids problems with view selection |
| Row filters on related records (§5) | A filtered source hides the column | RK asked that MJ withhold the name from anyone who cannot read its sources. maintainer blocked [#7319](https://github.com/MemberJunction/MJ/pull/7319#issuecomment-7493704375) for a similar gap, where a linked record's own row filters were skipped |
| Ordinary foreign-key names (§5) | Unchanged | Admins can already restrict them field by field |
| Keeping columns on unreleased `next` (§6) | CodeGen's own record, with no version number | It covers every released database, and a push repairs the one remaining case |
| Columns on an entity you do not own (§7) | IS-A first; the external file when the column must be on that entity itself | maintainer preference: the app's changes stay in its own entity and metadata |
| Several settings in one `Configuration` (§2) | One JSON file per entity | maintainer confirmed it. It is the existing rule, and a test enforces it for `metadata/entities` |
