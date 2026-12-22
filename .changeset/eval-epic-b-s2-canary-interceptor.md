---
"@memberjunction/ai-core-plus": patch
"@memberjunction/ai-prompts": patch
"@memberjunction/ai-agents": patch
"@memberjunction/server": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/testing-engine": patch
---

Implement Contract B Slice B/S-2 for live production AI canary experiments:

- Add browser-safe `IAIExperimentInterceptor` contract, `AIExperimentContextManager`, `AIExperimentInterceptorRegistry`, origin-exclusion helpers, and error-code sanitization to `@memberjunction/ai-core-plus` (100% model-agnostic, zero hardcoded models).
- Instrument root `AgentRunner.RunAgent()` and `AIPromptRunner.ExecutePrompt()` to invoke the optional interceptor cleanly (preserving normal behavior when absent, excluding nested/child/test executions, and swallowing telemetry failures without blocking production AI runs).
- Install `NodeAsyncAIExperimentContextTracker` (`AsyncLocalStorage`) and `ServerAIExperimentInterceptor` in `@memberjunction/server` with authoritative `BypassCache: true` kill-switch checks and `ServerOperationScopeManager.Instance.RunWithAuthority(...)` for all `MJ: Split Test Run Observations` writes.
- Register `Testing.CreateCanaryDraft` and `Testing.ControlCanary` as `BaseRemotableOperation` classes in `@memberjunction/server` (`DisallowMagicLinkScope: true`, explicit `Authorize()`, fail-closed `GetScopeResourceIds()`, zero custom GraphQL resolvers).
