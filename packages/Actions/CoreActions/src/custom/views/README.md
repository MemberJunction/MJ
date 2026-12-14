# User View Actions (`MJ: User Views`)

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/views/`)

Typed server-side actions for discovering, creating, and updating **`MJ: User Views`** with strict enforcement of `ContextUser`, entity `CanRead` / `CanCreate` / `CanUpdate`, `UI: Own Rows by UserID` ownership, owner-only `CustomWhereClause`, field-level security (`GetDeniedReadFields`), mandatory dry-run `RunView` validation, and read-only agent policy ceiling safety.

> **User Views vs. Stored Queries:** Use these actions for single-entity interactive views (filtered tables, cards, timelines, maps, calendars, clusters, tag clouds) opened in Data Explorer or `/resource/view/:viewId`. Use [`data/`](../data/README.md) (`Run Ad-hoc Query`, `Run Stored Query`) for multi-entity joins, aggregations, and analytical SQL queries.

---

## Action Catalog (3 actions)

| Action Name (`DriverClass`) | Class Name | Side-Effect Level | Key Inputs | Key Outputs |
|---|---|---|---|---|
| `Create User View` | `CreateUserViewAction` | `write-recoverable` | `Name`, `EntityName`/`EntityID`, `Description`, `CategoryID`, `Columns`, `SortBy`, `FilterStateJson`, `DisplayStateJson`, `ViewTypeName`/`ViewTypeID`, `WhereClause`, `CustomWhereClause`, `SmartFilterEnabled`, `SmartFilterPrompt`, `IsShared`, `IsDefault` | `ViewID`, `ViewName`, `EntityName`, `ViewTypeName`, `SampleTotalRowCount`, `DeepLinkUrl`, `DirectViewUrl`, `OpenResourceCommand` (or `DraftViewSpec` when blocked by read-only policy) |
| `Update User View` | `UpdateUserViewAction` | `write-recoverable` | `ViewID`, plus any mutable view fields (`Name`, `Description`, `CategoryID`, `Columns`, `SortBy`, `FilterStateJson`, `DisplayStateJson`, `ViewTypeName`/`ViewTypeID`, `WhereClause`, `CustomWhereClause`, `SmartFilterEnabled`, `SmartFilterPrompt`, `IsShared`, `IsDefault`) | `ViewID`, `ViewName`, `EntityName`, `ViewTypeName`, `SampleTotalRowCount`, `DeepLinkUrl`, `DirectViewUrl`, `OpenResourceCommand` (or `DraftViewSpec` when blocked by read-only policy) |
| `List User Views` | `ListUserViewsAction` | `read` | `EntityName`/`EntityID`, `IncludeShared`, `SearchText`, `MaxRows` | `Views` (FLS-scrubbed DTOs with deep links and `OpenResourceCommand`), `TotalCount` |

---

## Security & Validation Pipeline

All three actions declare `AuthorizesCaller = true` and extend `BaseUserViewAction` (`base-user-view.action.ts`):

1. **Caller & Provider Isolation:** Requires a non-null `params.ContextUser.ID` and resolves metadata and `RunView` through `params.Provider` when provided.
2. **Entity & Row-Level Permissions:** Verifies `MJ: User Views` `CanCreate`/`CanUpdate`/`CanRead` and target entity `CanRead`. `Create User View` pins `UserID = ContextUser.ID`, and `Update User View` enforces `UI: Own Rows by UserID` ownership (`UUIDsEqual(view.UserID, ContextUser.ID)`).
3. **Owner-Only `CustomWhereClause`:** Only `Owner`-type users may enable `CustomWhereClause` or supply raw SQL `WhereClause` predicates.
4. **Field-Level Security (`GetDeniedReadFields`):** Blocks any field denied to `ContextUser` (by role FLS or active agent policy `deniedFieldPatterns`) across `Columns`, `SortBy`, `FilterStateJson`, `DisplayStateJson`, and `WhereClause`, and scrubs denied fields from default column sets and `List User Views` projections.
5. **Mandatory Dry-Run `RunView`:** Executes a single-row `RunView` (`MaxRows: 1`) against the compiled filter, sort, and alternate base view before calling `.Save()`, aborting persistence with `ResultCode: 'INVALID_FILTER'` if execution fails.
6. **Read-Only Agent Policy Ceiling:** Under `ToolPolicy: 'read-only'` or a read-only agent user policy, `Create User View` and `Update User View` refuse `.Save()`, return `ResultCode: 'POLICY_DENIED'`, and emit a sanitized `DraftViewSpec` output parameter.

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
- Related: [User Views & Data Explorer Architecture Guide](../../../../../../guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md) | [Data & Query Actions](../data/README.md) | [CRUD & Policy Guard Actions](../crud/README.md)
