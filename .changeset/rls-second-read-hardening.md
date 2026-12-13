---
"@memberjunction/generic-database-provider": minor
"@memberjunction/sqlserver-dataprovider": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/codegen-lib": minor
---

Harden Row-Level Security enforcement across SQL Server and PostgreSQL:
- Enforce database-layer ownership and parent-key immutability triggers across sensitive entities and tighten `UI: Own Conversation Details` update predicate.
- Clear SQL Server `SESSION_CONTEXT` keys on physical transaction commit/rollback before pooled connections return to the pool.
- Harden SQL comment and dollar-quote sanitization across RLS DDL generators and revoke `PUBLIC` `EXECUTE` privilege on PostgreSQL `fn_rls_*_check` helpers.
- Fix `VerifyRLSEnforcementRuntimeHealth` unstamped probe targeting for View-layer entities and add live-catalog view-body fallback in `ReconcileRLSEnforcement` when on-disk `.view.generated.sql` is absent.
- Expand live dual-database RLS integration, performance, and security regression suites (`IT218`, `IT219`, `IT220`).
