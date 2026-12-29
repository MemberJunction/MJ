---
"@memberjunction/ai-agents": patch
"@memberjunction/integration-test-suite": patch
---

Allow inline tool calls (`artifactToolCalls`, `conversationToolCalls`, `memoryToolCalls`, `decisions`) in `LoopAgentResponse` without requiring `nextStep` (bounded by `MaxConsecutiveReadToolPreemptions` and logged), and align `IT57` (`AT10`–`AT13`) checks with versioned artifact persistence and v2 whiteboard JSON.
