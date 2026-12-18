---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/sqlserver-dataprovider": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/graphql-dataprovider": minor
"@memberjunction/server": minor
"@memberjunction/ng-base-forms": minor
"@memberjunction/ng-core-entity-forms": minor
---

IS-A soft-delete groundwork and role-model delete semantics (#6805 PR 1, #3607):
- **Parent-view joins in CodeGen**: IS-A child base views now `INNER JOIN` their immediate parent's CodeGen-generated `BaseView` (`vwParent` as `__mj_isa_p1`) instead of walking raw ancestor base tables, automatically inheriting ancestor soft-delete filters and parent virtual/lookup fields without redundant ancestor joins. Entities whose parent uses a custom/non-generated base view fall back to joining `BaseTable` with explicit ancestor `__mj_DeletedAt IS NULL` predicates and a CodeGen warning.
- **Core Conversations family soft-delete alignment**: Switch `MJ: Comments`, `MJ: Field Suggestions`, and `MJ: Agent Channels` to `DeleteType = 'Soft'` with `__mj_DeletedAt` and regenerated parent-view-joining views and CRUD routines across SQL Server and PostgreSQL.
- **View-only IS-A child discovery & secured `ISAEntityResolver`**: Child discovery always queries child `BaseView`s directly (no `_IncludeDeleted` companion views). `ISAEntityResolver` now enforces caller authentication, parent and child `CanRead` permissions, row-level visibility when read filters apply, and sanitized error messages.
- **Role-model IS-A delete semantics & `RequireResolvedSubtype`**:
  - Deleting a parent entity cascades downward through all live IS-A descendants bottom-up in a single transaction (each child running its own permissions, RLS, validation, and actions).
  - Deleting a child entity removes only that child by default, leaving the parent intact unless the disjoint parent declares `SubtypeSelector.RequireResolvedSubtype: true` (in which case deleting the child also deletes the parent, and saving without a resolved subtype is refused in `BaseEntity` and in Angular `MjFoldedSubtypeSectionComponent`).
  - Mixed Hard-parent → Soft-child hierarchies emit bottom-up physical purge of already soft-deleted Soft descendants inside the Hard parent's generated `spDelete`.
  - CodeGen validates IS-A hierarchy rules (`ValidateISAHierarchyRules`): warns on mixed Hard/Soft delete types and parent/child delete-permission mismatches, and errors on invalid `RequireResolvedSubtype` declarations.
