---
"@memberjunction/ai-agents": patch
---

Raise an `MJ: AI Agent Requests` feedback request whenever a root agent (`Depth === 0`) propagates a child sub-agent `Chat` step (`validatedStep.step === 'Chat'`), rather than only when `effectiveOption === 'Consult'`. Fixes root runs ending in `AwaitingFeedback` without a feedback request row under default `ChatHandlingOption = null` propagation.
