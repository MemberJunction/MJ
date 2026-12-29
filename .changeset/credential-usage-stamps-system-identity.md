---
"@memberjunction/core": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/credentials": patch
"@memberjunction/ai-mcp-client": patch
"@memberjunction/feature-pipelines": patch
"@memberjunction/integration-test-suite": patch
---

Record credential usage for callers who may not edit credentials (#7920). `LastUsedAt`, `LastValidatedAt`, the credential access audit row, MCP tool execution logs and feature cache hit counts are now saved as the MJ system user instead of the caller, and a failed credential stamp is attempted at most once per interval instead of on every read. Adds `StampRecordAsSystem` and `WellKnownUserSource.GetSystemUserOr` to `@memberjunction/core`. The system user is now also found when the caller passes `new Metadata()` as the provider.
