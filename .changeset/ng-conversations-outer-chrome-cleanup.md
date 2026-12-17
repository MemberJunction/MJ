---
"@memberjunction/ng-composer": patch
"@memberjunction/ng-conversations": patch
---

Clean up the outer bounding chrome (top header and bottom composer) of `@memberjunction/ng-conversations` while keeping the inner message list and message item rendering unchanged:

- **Top header declutter**: Suppress the redundant `with <Agent>` chip when the compact `Primary` badge is shown; subtly reveal the title rename button on header hover/focus-within; replace the permanent second thread-source filter bar with a progressive `Filter` header toggle that appears only when a thread has both interactive chat turns and proactive/routed turns (or an active non-`all` filter) and opens a collapsible inline filter strip on demand; consolidate secondary actions (`Export`, `Set as primary`) into an accessible `⋯` CDK overlay overflow menu; add `@container` responsiveness for narrow overlays (`<= 520px`).
- **Bottom composer chrome**: Add an optional `[mjComposerLeft]` content-projection slot to `@memberjunction/ng-composer`'s `<mj-message-input-box>` (forwarded through `<mj-ai-composer>`); dock `<mj-conversation-agent-picker>` and `<mj-conversation-mode-picker>` into the composer bottom-left toolbar as compact borderless ghost pills with upward-opening CDK overlays so popovers never clip in narrow overlays; hide the redundant `Replying to <Agent>` banner above the composer when routing matches the conversation's default/primary agent and show it only on handoff or `@mention` override; default uncustomized composer placeholders to `Message <AgentName>…`.
