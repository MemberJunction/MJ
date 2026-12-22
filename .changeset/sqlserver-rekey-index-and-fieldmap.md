---
"@memberjunction/integration-schema-builder": patch
"@memberjunction/server": patch
---

Drop dependent SQL Server indexes before `ALTER COLUMN`, rebuild soft-PK indexes when a table is re-keyed, and sync `IsKeyField` on existing `CompanyIntegrationFieldMap` rows during integration schema evolution.
