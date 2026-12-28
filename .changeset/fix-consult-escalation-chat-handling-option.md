---
"@memberjunction/ai-agents": patch
---

Allow parent agents with open sub-agent consultations (`OpenSubAgentConsults.size > 0`) to escalate via a `Chat` step without being remapped by the parent agent's own `Failed`/`Retry`/`Success` `ChatHandlingOption`, while preserving normal remapping when no sub-agent consults are open.
