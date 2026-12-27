---
"@memberjunction/ai-agents": patch
---

Route non-`Consult` and over-cap `Consult` parallel sub-agent `Chat` results through `ValidateChatNextStep` (and `RaiseFeedbackRequest` at root depth when propagating `Chat`) in `AgentParallelSubAgentHelper`, preserving validator-modified payloads across branches and running parent `Success` validation at most once per parallel batch (skipping it when a sibling failed or holds an active `Consult`).
