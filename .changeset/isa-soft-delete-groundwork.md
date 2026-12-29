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
- **Ancestor soft-delete filtering in CodeGen child base views**: IS-A child base views continue to `INNER JOIN` each ancestor's `BaseTable` directly (`__mj_isa_p1`, `__mj_isa_p2`, ...) and now emit explicit `<alias>.__mj_DeletedAt IS NULL` predicates for every soft-delete ancestor in the `WHERE` clause, hiding descendants of soft-deleted parents without the PostgreSQL planner penalty of composing recursive/lateral parent views.
- **Core Conversations family soft-delete alignment**: Switch `MJ: Comments`, `MJ: Field Suggestions`, and `MJ: Agent Channels` to `DeleteType = 'Soft'` with `AllowRecordMerge = true`, `__mj_DeletedAt`, `SubtypeSelector.RequireResolvedSubtype = true` on `MJ: Conversations` and `MJ: Comments`, and regenerated base views and soft-delete `spDelete` routines across SQL Server and PostgreSQL.
- **View-only IS-A child discovery & secured `ISAEntityResolver`**: Child discovery always queries child `BaseView`s directly (no `_IncludeDeleted` companion views). `ISAEntityResolver` now enforces caller authentication, parent and child `CanRead` permissions, row-level visibility when read filters apply, and sanitized error messages. `DeleteOptionsInput.SanitizeFromWire` strips both `IsChildCascadeDelete` and `IsParentEntityDelete` from wire requests.
- **Role-model IS-A delete semantics, `CascadeDeletes`, & `RequireResolvedSubtype`**:
  - Deleting a role-model parent entity honors `Entity.CascadeDeletes`: when `CascadeDeletes = true`, it cascades downward through all live IS-A descendants bottom-up in a single transaction (discovering live children without caller RLS hiding them, then running each child's own permissions, RLS, validation, and actions so unreadable children fail and roll back rather than skipping); when `CascadeDeletes = false`, deleting a role-model parent while live child records exist is refused.
  - Deleting a child entity removes only that child by default, leaving the parent intact unless the disjoint parent declares `SubtypeSelector.RequireResolvedSubtype: true` — meaning whenever the selector resolves to a subtype entity, that subtype is required on save (and in `MjFoldedSubtypeSectionComponent` when `BaseEntity` will not resolve it automatically), deleting a child directly cascades upward to delete its parent, and deleting the parent cascades downward to its child regardless of `CascadeDeletes` (so `MJ: Conversations` parent deletes such as `ConversationEngine.DeleteConversation` continue to work for Comment/Agent Channel conversations while `MJ: Conversations.CascadeDeletes` remains `false`).
  - Mixed Hard-parent → Soft-child hierarchies emit bottom-up physical purge of already soft-deleted Soft descendants inside the Hard parent's generated `spDelete`.
  - CodeGen validates IS-A hierarchy rules (`ValidateISAHierarchyRules`): warns on mixed Hard/Soft delete types and parent/child delete-permission mismatches, and fails CodeGen on invalid `RequireResolvedSubtype` declarations.
