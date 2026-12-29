---
"@memberjunction/ai-agents": patch
---

Propagate explicit `userID` attribution and contain persistence errors in `RealtimeClientSessionService.createCoAgentPromptRun` under sensitive row-level security, ensuring co-agent `AIPromptRun` usage and cost persist cleanly across elevated and caller-scoped sessions without SQL schema changes.
