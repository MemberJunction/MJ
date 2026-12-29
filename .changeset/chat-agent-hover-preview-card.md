---
"@memberjunction/ng-conversations": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/ng-explorer-core": patch
---

Add reusable `@Agent` hover/focus preview card (`<mj-agent-preview-popover>`, `AgentPreviewPopoverService`, `AgentPreviewDataService`) in chat with live per-user connected account bindings, scope counts, 180ms open / 250ms hover-close grace timing, viewport clamping, and quick actions (`Configure Bindings` opening the Access & Bindings slide-in right over Chat without leaving the conversation, and `Agent Settings`). Also sync the composer bottom-left agent picker pill with the active replying agent when tagging or conversing with a non-default agent.
