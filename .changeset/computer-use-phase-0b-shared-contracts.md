---
"@memberjunction/ai-control-security-core": patch
"@memberjunction/computer-use": patch
"@memberjunction/computer-use-engine": patch
"@memberjunction/browser-extension-core": patch
"@memberjunction/server": patch
---

Phase 0B shared ComputerUse contracts, controls, and data boundaries (PR #7982): export browser-safe @memberjunction/computer-use/contracts and @memberjunction/computer-use/controls subpaths with GuardedStepExecutor, InMemoryEffectStore, EvaluateCompletionEvidence, SafeEventProjector, and shared Core Conformance Fixtures; add Node-only SanitizedTrajectoryWriter; add host-owned PendingApprovalStore and synchronous lease Generation tracking in ControlSecurityCore; enforce PrivateMode/OmitResultAndMessagesInRunLog across MJComputerUse and RunAIPromptResolver; and block auto-resubmission of uncertain mutating actions in ExtensionBrowserAdapter and RemoteBrowserActionResolver.
