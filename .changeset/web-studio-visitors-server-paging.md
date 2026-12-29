---
"@memberjunction/ng-dashboards": patch
"@memberjunction/server": patch
---

Replace full-table `LoadAllWithKeyset` scans in Web Studio → Visitors (`VisitorsResourceComponent`) with true server-side paging (`MaxRows`/`StartRow`, `OrderBy: 'OccurredAt DESC, ID DESC'`), cross-dialect parameterized `ExtraFilter` search (`LIKE @pattern ESCAPE '!'`), a dedicated all-`count_only` coalesced KPI/breakdown batch, narrow per-page visitor/user hydration, and single-visitor inspector hydration. Adds an execution-backed SQL screening test in `MJServer` verifying all generated Visitors filter clauses against `ResolverBase`, `SQLServerDataProvider`, and `PostgreSQLDataProvider`.
