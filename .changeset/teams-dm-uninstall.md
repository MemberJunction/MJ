---
"@memberjunction/messaging-adapters": patch
---

Teams: the saved DM conversation of a user in `MJ: Messaging App User Conversations` is deleted when the user removes the app, and when Teams answers a DM with 403 `MessageWritesBlocked` because the user blocked or removed the app. `TeamsConversationReferenceStore` has a new `Delete` method.
