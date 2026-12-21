---
"@memberjunction/code-execution": patch
"@memberjunction/ai-agent-harness": patch
---

Harden sandbox execution and agent harness credential resolution:

- Isolate code-execution worker environments and enforce stricter execution limits in `@memberjunction/code-execution`.
- Harden `DockerSandboxProvider` defaults and host environment handling in `@memberjunction/ai-agent-harness`, fail loudly on unknown `sandbox.provider` values, and fail closed on inactive or expired credential grants resolved via `CredentialEngine` without falling back to `process.env`.
