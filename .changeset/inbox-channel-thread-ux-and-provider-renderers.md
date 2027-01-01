---
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox": patch
"@memberjunction/ng-inbox-workspace": patch
---

Add provider-agnostic Channel Thread UX (`ConversationModel = 'channel-threaded'`) with structured channel container metadata (`ContainerName`, `SubContainerName`, `ContainerDeepLinkUrl`), graceful legacy `(Team / #Channel)` subject parsing, channel-first middle-column eyebrow + `#` badge, right-pane channel breadcrumb + left-aligned root post card + threaded replies, safe public-channel composer hint, and optional per-provider row and detail preview renderer override registries (`InboxProviderRendererRegistry` and `@RegisterClass` `BaseInboxProviderRowRenderer` / `BaseInboxProviderDetailRenderer`).
