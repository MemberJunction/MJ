---
"@memberjunction/sql-parser": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/codegen-lib": patch
"@memberjunction/cli": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Implement Slice 3 declarative record access compilers, validation, and template verification:
- Add fail-closed `recordAccessPolicyValidation` + `MJEntityAccessPolicyEntityServer` validation (`ConditionRulesJSON` scalar AST, `VisibilityTierMapJSON` 0..3 validation, `MaintainClosure` hierarchy metadata validation) and register in `ServerBootstrap` / `ServerBootstrapLite` manifests.
- Implement dual-dialect `MaintainClosure` (`ClosureInheritanceColumn` and structured subtree-cutting `ClosureInheritanceCondition`) and consolidated Tier-1 `EntityAccessPolicy` (`Owner`, `Company`, `Organization`, `TeamJoin`) trigger compilation, hash-based warm-twice drift checking, and `HasContainmentClosure` syncing in `@memberjunction/codegen-lib` (`ReconcileDeclarativeRecordAccess` wired into `ReconcileRLSEnforcement`).
- Add canonical `GeneratePolymorphicAttachmentFilter` / `CompileRecordGrantAccessPredicate` compilers and `--check-rls-templates` verification flag to `mj rls reconcile` with query-time `Containment` and cross-entity `ParentInherit` predicates classified `Native / Native` on SQL Server and PostgreSQL.
