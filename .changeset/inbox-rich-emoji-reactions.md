---
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox": patch
"@memberjunction/ng-inbox-workspace": patch
---

Add clickable reaction pill toggling across all full-Unicode providers (including Microsoft Teams chats and channel-thread replies), expose provider-level `SupportsFullUnicodeReactions` and `QuickReactions` capabilities, fix Microsoft Teams Channels `setReaction`/`unsetReaction` to send literal Unicode emojis, and ship a reusable searchable Emoji Picker popover (`MJInboxEmojiPickerController` + `<mj-inbox-emoji-picker>`) with category tabs, inline and hover `+` triggers, viewport-aware positioning, and `UserInfoEngine`-persisted recently used emojis.
