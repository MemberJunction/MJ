---
"@memberjunction/core": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/sqlserver-dataprovider": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/server": minor
"@memberjunction/testing-integration": minor
"@memberjunction/testing-cli": minor
---

Enable Phase 1b database-level Row-Level Security enforcement (`mode: 'sensitive'`) across the 14 sensitive conversation, comment, field-suggestion, agent-channel, and AI-run entities on both SQL Server and PostgreSQL, with apply-time compile rollback and downgrade in CodeGenLib, N-hop mutual policy cycle helper generation on PostgreSQL, complete PostgreSQL `PlatformVariants` for core RLS filters, base-view feedback stored queries, IS-A parent-field projection and parent-dirty tracking in synthetic-row write RLS checks, centralized rollout configuration on `GenericDatabaseProvider`, and dual-DB integration parity tests (`IT218`).
