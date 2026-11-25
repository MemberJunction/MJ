---
"@memberjunction/messaging-adapters": patch
---

Messaging adapters: delegation from an agent's reply now checks the live agent list, so an agent that was deactivated after the server started is not run. The `ALL_AVAILABLE_AGENTS` list given to an agent run now holds only the agents the sender may run. A rolling conversation now stays open for its full `ConversationIdleTimeoutMs`, also when that is longer than 24 hours. Slack slash command replies no longer name an agent or list the configured commands before the sender is checked, and the thread root shows the command as the user typed it.
