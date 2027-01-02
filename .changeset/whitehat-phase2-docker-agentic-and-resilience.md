---
"@memberjunction/core": minor
"@memberjunction/testing-engine": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

Add White-Hat Security Verification Phase 2: air-gapped `internal: true` Docker verification sandbox (`docker/security-verification/`), fail-closed local/private-network DNS sandbox enforcement (`ValidateLocalSandboxTargetAsync`), defensive `ResourceLimitVerificationProbe` (`@RegisterClass(BaseSecurityProbe, 'ResourceLimitVerification')`), and Tier 2 multi-model `AgenticSecurityAuditTestDriver` (defaulting to Claude Opus 5.6 XHigh + Gemini 4 Neon XHigh, extensible to N models) with declarative `MJ: Test Types`, `MJ: Tests` (`IT-SEC-0006`–`IT-SEC-0008`), and `MJ: Test Suites` metadata.
