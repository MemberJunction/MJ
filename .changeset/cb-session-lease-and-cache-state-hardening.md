---
"@memberjunction/ai-control-security-core": patch
"@memberjunction/ai-core-plus": patch
"@memberjunction/ai-mcp-client": patch
"@memberjunction/ai-mcp-server": patch
"@memberjunction/ai-realtime-client": patch
"@memberjunction/core-entities": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/ng-auth-services": patch
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/realtime-runtime": patch
---

Improve state-management, resource-lifecycle, and concurrency consistency across lease, cache, OAuth/MCP session, auth provider, realtime, and database transaction modules:

- Advance lease generation counters on policy adjustments, denials, and lease replacements in `ControlLeaseManager`, reject duplicate or overlapping pending lease requests, end a lease request that nobody answers within 2 minutes, and preserve persisted checkpoint metadata in `ValidateRunawayCheckpoint`.
- Serialize OAuth token refreshes and revocations with per-connection state epochs in `TokenManager`, let its read and refresh methods take the same optional `provider` as its write methods, coordinate discovery cache writes against concurrent invalidations in `AuthServerDiscovery`, isolate per-request MCP session contexts via `AsyncLocalStorage` in `SessionAccess`/`Server`, and register streamable HTTP sessions during initialization in `StreamableHttpHandler`.
- Coordinate concurrent credential refreshes with monotonic session epochs and sequence numbers in `BaseRealtimeClient`, serialize frame captures with post-await lifecycle checks in `VisualPerceptionPump`, and make claim redemption, revocation and expiry in `IdentityClaimEngineServer` change the status at most once (`RevokeClaim` returns whether it revoked the claim) and let users with only the UI role redeem claims.
- Guard memoized permission writes against concurrent invalidations in `ArtifactPermissionDelegate`, ensure in-flight read and probe caches recover cleanly on errors and maintain caller-scope isolation in `GraphEngine` and `SearchEngineBase`, and order full reloads against newer per-user removal tombstones in `UserCache`.
- Coalesce concurrent initialization and token refresh flows with proper teardown cleanup across `MJAuth0Provider`, `MJMSALProvider`, and `MJOktaProvider`, and ensure `PostgreSQLDataProvider` rejects ambient queries on doomed transactions, releases failed-rollback clients with error flags, and preserves statement timeouts under own-connection execution.
