---
"@memberjunction/core": minor
"@memberjunction/core-actions": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

Add `Create User View`, `Update User View`, and `List User Views` actions in `@memberjunction/core-actions` with caller `ContextUser` and `MJ: User Views` RLS enforcement, owner-only `CustomWhereClause` gating, field-level security (`GetDeniedReadFields`) scrubbing/blocking across columns/filter/sort/display state, mandatory dry-run `RunView` validation prior to save, read-only agent policy ceiling handling with `DraftViewSpec` emission, Data Explorer deep-link/`OpenResourceCommand` outputs, and declarative action, Query Builder agent, and prompt decision-matrix metadata.
