---
"@memberjunction/ng-conversations": patch
"@memberjunction/ng-explorer-core": patch
---

Show outgoing messages in their final transcript position as soon as the user sends them. Show the expected agent while it prepares to reply. Avoid reading empty history and checking for prior presets on the first turn in a new Explorer chat. Preserve drafts and files when delivery fails, offer retry and edit, and distinguish unavailable history from an empty conversation. Display messages before secondary reads finish and skip attachment lookups for local text-only sends.

Show the New Conversation title before the first message and let Explorer users start a new chat directly beside the sidebar toggle without opening the conversation list.
