---
"@memberjunction/ng-conversations": patch
"@memberjunction/ng-dashboards": patch
---

Hide generic suggested conversation topic cards in the Workflows Studio right-hand Agent Manager slide-in by binding `[ShowSuggestedPrompts]="false"` and `[OverlayMode]="true"` on `<mj-conversation-chat-area>`, and refine `<mj-conversation-empty-state>` so its subtitle omits suggested-prompt copy when `ShowSuggestedPrompts` is disabled.
