---
"@memberjunction/core": minor
"@memberjunction/core-actions": minor
"@memberjunction/ai-agents": minor
"@memberjunction/ai-core-plus": minor
"@memberjunction/ng-dashboards": minor
---

Fix delegated OAuth binding/scope denial errors so unbound agents, paused bindings, and scope denials never fall through to misleading "token is currently refreshing or unavailable" messages (including deterministic multi-account denial ranking); emit truthful `AGENT_NOT_BOUND` / `INSUFFICIENT_PROVIDER_SCOPES` errors with ready-to-use `ActionableCommandJSON` 1-click Explorer navigation CTAs across email, calendar, and connected chat actions; preserve explicit `?tab=` deep-link query parameters over saved preferences in My Agents (`ChiefOfStaffGovernanceComponent`); instruct Loop and Chief of Staff agents to emit verified `open:resource` 1-click navigation buttons whenever directing users to MJ Explorer apps or pages; and remove stray third-party brand prefixes from Strategic Planning Coach references.
