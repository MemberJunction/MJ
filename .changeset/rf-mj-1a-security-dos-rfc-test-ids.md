---
"@memberjunction/ai-agents": patch
"@memberjunction/ai-core-plus": patch
"@memberjunction/server": patch
---

Harden `ClientToolRequestResolver` and `ClientToolRequestManager` with fail-closed authentication and mandatory session/request owner enforcement (rejecting unowned, unauthenticated, and cross-user calls with coded `GraphQLError` `UNAUTHENTICATED`/`FORBIDDEN`) across subscription filtering, tool responses, and tool definition updates; add auth, null-safety, SQL escaping, `EntityByName`, and UUID-comparison fixes plus unit test coverage for 10 previously untested core resolvers; add an opt-in warn-only GraphQL DoS telemetry Apollo plugin (`GRAPHQL_DOS_TELEMETRY_ENABLED=true`) and RFC; add the append-only `check:test-ids` guard and baseline.
