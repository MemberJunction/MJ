---
"@memberjunction/core": minor
"@memberjunction/ai-agents": minor
"@memberjunction/ai-mcp-server": minor
"@memberjunction/core-actions": minor
"@memberjunction/code-execution": minor
---

Add governed `RuntimeActionBridge` support to `Execute Code` with declared action metadata parameters, explicit language/bridge validation, and `AbortSignal` propagation; wire `actorJwt` verification into `MCPServer` `AuthGate`; and add the typed `includeRuntimeMeter` trailing-message readout backed by `AgentTreeBudget`, `ResolveEffectiveWorkflowCostCap`, `ResolveCumulativeWorkflowCostUsd`, and per-turn conversation context token accounting.
