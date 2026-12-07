---
"@memberjunction/ai-agents": patch
"@memberjunction/integration-test-suite": patch
---

Allow inline read-tool calls (`artifactToolCalls`, `conversationToolCalls`, `memoryToolCalls`) in `LoopAgentResponse` without requiring `nextStep`, matching `buildReadToolPreemptionStep` behavior, and align `IT57` (`AT10`–`AT13`) checks with versioned artifact persistence and v2 whiteboard JSON.
