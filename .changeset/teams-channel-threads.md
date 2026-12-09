---
"@memberjunction/messaging-adapters": patch
---

Teams: the bot can now start a new thread in a channel. `TeamsAdapter.StartChannelThread(channelId, markdown)` posts an Adaptive Card as the first message of a new thread and returns the thread ID and message ID. Replies in that thread carry the same thread ID. The app must be installed in the channel's team. The new `TeamsServiceUrl` setting sets the Teams service URL for a government cloud; the default is the public-cloud global URL.
