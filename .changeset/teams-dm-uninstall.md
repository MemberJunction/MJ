---
"@memberjunction/messaging-adapters": patch
---

Teams: the saved DM conversation of a user is deleted when the user removes the app, and when Teams answers a DM with 403 `MessageWritesBlocked` because the user blocked or removed the app. `TeamsConversationReferenceStore` has a new `Delete` method. The setup guide now lists the `TeamsServiceUrl`, `JobAlertChannelID` and `ForwardNotificationsToDM` settings, and says that saved DM conversations are kept in `MJ: User Settings`.
