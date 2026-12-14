---
"@memberjunction/cli": patch
---

`mj app install` and `mj app upgrade` now rebuild the security MJ derives from entity permissions after a successful run: field-permission rows on field-level-security entities, and the compiled native Row-Level Security policies. An Open App grants its roles in SQL migrations, and neither artifact is built from a SQL grant; only the entity layer or CodeGen builds them, and the app commands run no CodeGen. So on a fresh host a role the app had just granted was refused every field of a field-security entity, or blocked by the RLS predicate. The pass is idempotent, uses the configured `rlsEnforcement` mode (it compiles nothing and drops nothing when the mode is `off`), and does not fail the command: a problem is reported as a warning that names `mj rls reconcile` and `mj codegen` as the recovery commands. `mj rls reconcile` now shares the same policy-compile step.
