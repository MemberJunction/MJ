---
"@memberjunction/computer-use": patch
"@memberjunction/computer-use-engine": patch
"@memberjunction/remote-browser-cdp": patch
"@memberjunction/ai-agents": patch
---

Phase 1A/1B ComputerUse core engine convergence and honest result reporting (PR #7982): capture fresh post-action observation before judge and FinalScreenshot construction (G3), add explicit AdapterOwnershipMode (owned/borrowed/pooled) so live watched CDP pages survive across goals and human takeover (G17), enable scoped ElementGrounding by default across CdpRemoteBrowserSession and ComputerUseAction with private password/OTP value redaction and zero-pixel structured_only ObservationMode (G19), attach versioned CompletionEvidence and SafeProjection on ComputerUseResult and ComputerUseAction outputs, reject mixed tool+action controller responses in StrictControlPolicy, preserve safe structured Result payloads on failed client tool outcomes in FormatClientToolResults (G15), repair HeadlessBrowserEngine connect integration test setup, and add Suite A deterministic Playwright fault-injection E2E tests.
