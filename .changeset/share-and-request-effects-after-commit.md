---
"@memberjunction/core-entities": patch
"@memberjunction/ai-agents": patch
---

Shares, access requests and agent request answers saved inside a larger transaction now wait for it to commit before they notify anyone, start an agent or withdraw a task from another system. A rolled-back save no longer does any of these.
