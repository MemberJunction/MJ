---
"@memberjunction/ng-conversations": patch
---

Fix composer mode picker (`mj-conversation-mode-picker`) target agent resolution so explicit `@Agent` mentions in the composer draft override the host `ModePickerTargetAgentId` (and revert when removed), guard `ConversationModePickerComponent.refresh()` against stale async races/errors when switching agents, and apply the selected mode picker preset on `@Mention` turns when it belongs to the mentioned agent (while preserving explicit chip preset precedence).
