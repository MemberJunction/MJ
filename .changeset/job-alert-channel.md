---
"@memberjunction/core-entities": minor
"@memberjunction/server": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-scheduling": minor
"@memberjunction/messaging-adapters": minor
---

A scheduled job can name the chat channel that gets its failed and timed-out runs. New column: `AlertChannel` on `MJ: Scheduled Jobs`. The value names the chat app, then the channel, for example `teams:19:abc@thread.tacv2`. The job editor has a "Post failures to chat channel" field in its Notifications section. The Teams extension posts to the job's channel, and uses `JobAlertChannelID` only for a job with no channel. It now watches for failed runs also when `JobAlertChannelID` is not set. A value that does not start with `teams:` logs a warning and the run goes to `JobAlertChannelID`. The PostgreSQL migration is made at release time.
