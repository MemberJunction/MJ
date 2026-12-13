---
"@memberjunction/ai-agents": patch
---

Fix two core agent execution bugs in `@memberjunction/ai-agents`:

1. **`AgentMessagingHelper.ConvertUIMarkupInMessages()`**: Switch from `ConversationUtility.ToPlainText()` to `ConversationUtility.ToAgentContext()` so structured approval form tokens preserve `ConfirmedApprovalRequestID` (preventing `APPROVAL_REQUIRED` loops) and record/query mentions preserve entity keys and IDs in LLM input, while capturing the pre-conversion opening request text so agent `@mention` detection for decision discovery continues to recognize UI mention tokens.
2. **`LoopAgentType.DetermineNextStep()`**: Defer `taskComplete: true` and execute with `terminate: false` whenever `response.nextStep` carries concrete pending executable work (`Actions`, `Sub-Agent`, `Skill`, `ForEach`, `While`, `Tasks`, `Plan`, message-expanding `Retry`, or registered custom loop steps), while still completing cleanly when `nextStep` is absent, empty/no-op, or `Chat`.
