---
"@memberjunction/core": minor
"@memberjunction/ai": minor
"@memberjunction/ai-cli-harnesses": minor
"@memberjunction/ai-engine-base": minor
"@memberjunction/ai-prompts": minor
"@memberjunction/ai-provider-bundle": minor
"@memberjunction/aiengine": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

Add AI Configuration ranked vendor preference (`VendorPreferenceOrder`, `VendorPreferenceMode`, and `OverridePinnedVendors` with `ParentID` inheritance), keyless/explicit-opt-in LLM driver capabilities (`RequiresAPIKey`, `RequiresExplicitVendorOptIn`), the `@memberjunction/ai-cli-harnesses` provider package for local CLI subscription harnesses (Antigravity CLI, Claude Code CLI, Codex CLI, Grok Build CLI) with immediate vendor-level failover to cloud APIs, corresponding declarative AI metadata, server bootstrap registrations, and deterministic integration test bundle `IT239` (`ai-config-vendor-ranking`).
