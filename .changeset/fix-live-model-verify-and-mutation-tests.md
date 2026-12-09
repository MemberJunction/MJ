---
"@memberjunction/ai-agents": patch
"@memberjunction/ai-lmstudio": patch
"@memberjunction/testing-integration": patch
"@memberjunction/integration-test-suite": patch
---

Fix live-model verification defects (L1–L3) and nightly mutation test drift (D2, D4, D5):

- **L1 (`@memberjunction/testing-integration`, `@memberjunction/integration-test-suite`)**: Allow empty `Result` in `VerifyPromptRun` for legitimate native tool-call turns (`ToolCallingMode` in `Native` / `NativeImplicit` / `NativeRecovered` with no `ErrorMessage`), while still failing empty non-tool-call runs.
- **L2 (`@memberjunction/ai-agents`)**: Filter and order `ManagedPromptCanonReplayJudge` and `ManagedPromptCanonReplayResponder` candidates via `PreviewModelSelection` credentials + cross-vendor exclusion, forward `vendorId` in `promptParams.override`, and continue to subsequent candidates if runtime failover hits an excluded vendor.
- **L3 (`@memberjunction/ai-lmstudio`)**: Lazily construct `LMStudioClient` with an explicit normalized `ws://`/`wss://` `baseUrl` (defaulting to `ws://127.0.0.1:1234` or `LMSTUDIO_BASE_URL`) so `@lmstudio/sdk`'s constructor-time `guessBaseUrl()` never leaks unhandled promise rejections when no local LM Studio daemon is running.
- **D2 (`@memberjunction/integration-test-suite`)**: Retarget cache mutation checks (`S17`/`S23`/`S34`, `CG1`–`CG8`, `CA4`/`CA7`/`CA8`) from `AllowCaching=0` RLS entities (`MJ: User Settings`, `MJ: AI Agent Notes`) to `MJ: AI Prompt Categories` (`AllowCaching=1`, non-RLS, cached by `AIEngineBase`).
- **D4 (`@memberjunction/integration-test-suite`)**: Update `graph-runtime.GR9` to verify Frozen Test #8 (`EntityGraphOverlayStore.UpsertConcept` refuses `'Approved'` writes) and assert re-ingest preservation against the steward-approved concept.
- **D5 (`@memberjunction/integration-test-suite`)**: Update `task-graph-security.TGS7` to create the unrelated `MJ: AI Agent Requests` fixture in `'Requested'` status before approving it under direct client CRUD authority.
