---
"@memberjunction/ai-agents": patch
---

Route non-`Consult` and over-cap `Consult` parallel sub-agent `Chat` results through `ValidateChatNextStep` (and `RaiseFeedbackRequest` at root depth when propagating `Chat`) in `AgentParallelSubAgentHelper` so parallel child `AwaitingFeedback` steps are no longer silently swallowed as `Success`.
