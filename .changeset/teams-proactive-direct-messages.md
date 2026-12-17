---
"@memberjunction/messaging-adapters": patch
---

Teams: the bot can now send a DM to an MJ user first. When a user sends the bot a DM or installs the app, the Teams extension saves the DM conversation reference in `MJ: Messaging App User Conversations` for that user, but only when the user's Teams email matches an active MJ user. `TeamsAdapter.SendDirectMessage(user, markdown)` sends an Adaptive Card to that DM. It works after a server restart and from any server, and returns `false` when the user has no saved DM.
