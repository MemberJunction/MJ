---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/server": minor
"@memberjunction/ai-engine-base": minor
"@memberjunction/aiengine": minor
"@memberjunction/ai-agents": minor
"@memberjunction/core-actions": minor
"@memberjunction/ng-agents": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/sql-converter": minor
---

Add `AIAgentPermission.CanInstantiate` schema column (SQL Server + PostgreSQL migrations and RLS filter update), RBAC helper/engine/server/action enforcement, and UI permission toggles with a public-root lockdown safeguard offering an automatic `UI` baseline (`View + Run`, `CanInstantiate = Off`) row.
