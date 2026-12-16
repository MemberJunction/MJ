---
"@memberjunction/server": patch
---

Security fix in agent runs. `RunAIAgent` and `RunAIAgentSystemUser` no longer accept a `conversationDetailId`; run an agent in a conversation with `RunAIAgentFromConversationDetail`.
