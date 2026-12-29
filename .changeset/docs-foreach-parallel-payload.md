---
"@memberjunction/ai-agents": patch
---

Document the difference between sequential and parallel `ForEach` payload accumulation in `sub-agents-guide.md` and `guide-to-iterative-operations-in-agents.md` (#7434), explaining that parallel iterations start from the same `initialPayload` snapshot, that iterations without `outputMapping` folds (including `subAgent` bodies) replace the running payload so only the last changed iteration survives, and how to preserve all iteration results. Add a doc-contract test covering both the documentation wording and runtime behavior.
