---
"@memberjunction/conversations-runtime": patch
"@memberjunction/ng-composer": patch
"@memberjunction/ng-conversations": patch
---

Fixes chat rendering, mention autocomplete/pills, and scroll stability for permission-constrained and scoped-agent conversation hosts:

- Guards `AIEngineBase` reads (`ReadableAgents`, `AgentConfigurations`, `AgentSupportsAttachments`, `GetAgentAttachmentLimits`) in `conversation-chat-area`, `conversation-list`, `message-item`, `tasks-full-view`, and `agent-handoff-map` so permission-constrained users (such as invited space participants without full AI Agent catalog read access) can view and use chat without `PermissionConstrainedError` crashes.
- Fixes `MentionAutocomplete`, `mention-editor`, and `mention-dropdown` when an agent scope is restricted (`HasMyAgentsInScope` evaluates the full scope, auto-resets stale `my-agents` filter, and `skillsForTarget` includes restricted-scope agents).
- Hardens `message-item` `@mention` chip rendering (case-insensitive `UUIDsEqual` preset comparison, raw preset label fallback for permission-constrained/restricted agents, safe `logoURL` scheme validation) and `message-list` host layout (`:host { display: block }`), view-ref lifecycle guards, and bottom-scroll tracking without yanking scrolled-up readers or jump targets.
