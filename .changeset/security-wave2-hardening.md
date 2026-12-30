---
"@memberjunction/core": patch
"@memberjunction/ai-core-plus": patch
"@memberjunction/ai-agents": patch
"@memberjunction/computer-use": patch
"@memberjunction/ai-mcp-client": patch
"@memberjunction/core-actions": patch
"@memberjunction/server": patch
"@memberjunction/search-engine": patch
"@memberjunction/theme-engine": patch
"@memberjunction/ng-dashboards": patch
---

Wave 2/3 security hardening: harden `ThemeEngine` custom CSS scoping against string-newline, semicolon-splice, and escape breakouts; fix `RESTEndpointHandler` FLS case-insensitive field filtering; memoize GraphQL depth/alias validation rules and remove bare `cors()` overrides; harden `ScopeDimensionResolver` provider threading and pinned primary scope propagation; strip target sub-agent `AdditionalReservedRunDataKeys` across `AgentRunner` and sub-agent execution; enforce RLS read verification on cached MCP connections, normalized connection keys, and scoped OAuth token eviction; intercept WebSockets and non-HTTP schemes in `PlaywrightBrowserAdapter`; enforce WebSocket role-demotion detection and periodic re-validation; and verify `GetMagicLinkIssuer()` in `EvaluateExternalEmailVerification`.
