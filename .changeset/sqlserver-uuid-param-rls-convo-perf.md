---
"@memberjunction/generic-database-provider": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/core-entities": patch
"@memberjunction/ng-conversations": patch
"@memberjunction/ng-artifacts": patch
---

Eliminate SQL Server query compilation spikes, RLS scalar UDF cascades, and redundant client/engine waterfalls when loading conversations and data artifacts:

- Parameterize SQL Server small UUID `IN`/`NOT IN` filters using scalar `=`/`<>` (1 UUID) and power-of-2 padded scalar parameter buckets (`2, 4, 8, 16, 32`) instead of `OPENJSON`, preserving `OPENJSON` only above 32 distinct UUIDs, plus reversed comparisons (`'<uuid>' = col`) and `CAST`/`CONVERT` UUID literals.
- Gate MSTVF role branches (`fn_mj_rls_user_effective_principals`) behind `RoleMatchExpr` and lazy `CASE WHEN` barrier UDFs so non-member roles short-circuit with zero `#temp` scans, unify Strategy 1 parent wrappers into a single `EXISTS`, promote compact `< 6 SELECT` disjuncts inline within per-entity budgets, and bump `RLS_RULE_HASH_FORMAT_VERSION` to `v8-ss-inline-compact-rolematch`.
- Narrow `ConversationEngine` window peripheral reads (`MJ: AI Agent Runs`, `MJ: Conversation Detail Ratings`, `MJ: Conversation Detail Artifacts`, `MJ: Artifact Versions`, `MJ: Artifacts`) to explicit `Fields` with `ResultType: 'simple'`, parallelize independent window/chat/artifact-viewer fetches, and skip redundant full-Content version preloads when scoped `VisibleVersionNumbers` are already supplied.
