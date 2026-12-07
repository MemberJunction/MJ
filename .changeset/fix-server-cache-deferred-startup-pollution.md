---
"@memberjunction/core": patch
"@memberjunction/testing-integration": patch
"@memberjunction/testing-cli": patch
---

Add `StartupOptions.awaitDeferred` and `StartupManager.FlushDeferredEngines()` so deterministic integration test harnesses (`BootstrapIntegrationServer`, `IntegrationTestDriver`, and the testing CLI under `MJ_INTEGRATION_TEST=1`) execute and await all deferred startup sinks before running checks, preventing delayed `ConversationsRuntime` / `AIEngine` background startup timers from polluting `InstrumentedLocalStorageProvider.SetCount('RunViewCache')` during `server-cache.S18` and `server-cache.S22`.
