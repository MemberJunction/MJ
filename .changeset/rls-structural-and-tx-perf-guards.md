---
"@memberjunction/generic-database-provider": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/integration-test-suite": patch
---

Add permanent Tier 1 structural unit-test regression guards (SQL Server inline TVF SELECT/size ratchets, compile-barrier UDF guards, helper drop ordering, PostgreSQL PL/pgSQL IF-ladder short-circuit checks, RequiredIndexes selectivity ratchet, zero MSTVF checks, double-RLS prevention, and UUID auto-parameterization plan-cache stability) and Tier 2 live dual-database transaction-speed & cold-compile integration regression guards (`IT233`, `rls-transaction-perf-guards`).
