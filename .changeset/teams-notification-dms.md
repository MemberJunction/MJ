---
"@memberjunction/messaging-adapters": patch
---

Teams: new MJ user notifications can now be sent to the user's Teams DM. Set `ForwardNotificationsToDM: true` in the Teams extension settings. Each new `MJ: User Notifications` record created in the server process is sent as an Adaptive Card with its title and message, to users whose DM conversation the bot saved (they sent the bot a DM or installed the app). Users without a saved DM are skipped without a log line unless verbose logging is on.
