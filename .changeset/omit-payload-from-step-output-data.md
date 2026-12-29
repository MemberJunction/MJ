---
"@memberjunction/ai-agents": patch
---

Omit `newPayload` and `previousPayload` when persisting `AIAgentRunStep.OutputData.nextStep` in `AgentPromptExecutionHelper.ExecutePromptStep` so unsummarized or redacted payload data is never leaked past `SerializePayloadAtStart`/`SerializePayloadAtEnd` or duplicated alongside `PayloadAtStart`/`PayloadAtEnd` (#7558).
