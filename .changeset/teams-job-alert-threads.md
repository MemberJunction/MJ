---
"@memberjunction/messaging-adapters": patch
---

Teams: failed scheduled job runs can now be posted to a Teams channel. Set `JobAlertChannelID` in the Teams extension settings. Each failed or timed-out run becomes a new thread, and the thread is saved as an `MJ: Conversations` record of the service account, linked to the run, with the alert text in `Description`. When someone mentions the bot in a reply in that thread, the agent gets the alert as the first message of the conversation. `BaseMessagingAdapter` has a new protected hook, `LoadThreadContext`, for messages the agent sees before the history on every turn of a thread.
