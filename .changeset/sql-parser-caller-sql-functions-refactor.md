---
"@memberjunction/sql-parser": patch
---

Refactor `callerSqlFunctions.ts` into focused pure helpers under DesignQualityGate complexity bounds while preserving all public exports and behavior, add comprehensive parity unit tests in `callerSqlFunctionsParity.test.ts`, and document caller SQL screening helpers in `packages/SQLParser/README.md`.
