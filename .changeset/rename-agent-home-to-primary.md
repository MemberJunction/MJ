---
"@memberjunction/core": minor
"@memberjunction/ai-agents": minor
"@memberjunction/core-actions": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/ng-conversations": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/scheduling-engine": minor
"@memberjunction/server": minor
---

Rename user-facing agent "Home Thread" / "Home Conversation" terminology to "Primary Thread" / "Primary Conversation" across conversation UI badges/actions/modals (also replacing the `fa-house` icon with `fa-star`), Chief of Staff prompts and metadata descriptions, server/agent/action status and error messages, and documentation guides to avoid confusion with MemberJunction's Home application. Underlying database columns (`HomeConversationID`), GraphQL operations, Remote Operation payload keys (`DeleteHomeThreadNotes`), and exported TypeScript symbols are preserved unchanged for backwards compatibility.
