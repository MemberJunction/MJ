---
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/server": minor
"@memberjunction/ai-agents": minor
"@memberjunction/scheduling-engine": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
---

Implement Section 8A Wave 9 (first work surfaces & work activity): add `WorkSurfaceType`, owner-only `UserWorkSurfacePreference`, and owner-only observed-reference `WorkActivity` tables with Native DB RLS (`sensitive`) and SQL Server + PostgreSQL migrations, `BaseWorkSurfaceSource` with `MicrosoftMailSurface`, `GmailSurface`, `MicrosoftCalendarSurface`, and `GoogleCalendarSurface`, the disabled-by-default `WorkActivityAttentionPassDriver` scheduled job, disconnect/switch-off purge hooks, and the Chief of Staff "What Is Followed" dashboard page.
