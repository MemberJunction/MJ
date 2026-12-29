---
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/mobile-app": patch
---

Smoke-test UX polish across Inbox and MobileApp: elevate Teams/Slack multi-party group-chat titles as primary in thread list rows with vendor channel icon badge, unread count pill, and speaker-prefixed snippets; allow Teams re-sync to upgrade legacy `"Teams: ..."` / generic thread subjects to clean chat topics or non-self participant titles; add a 250ms hover-close grace timer and popover hover bridge to slim-rail flyouts (`Accounts`, `Views`, `Channels & Folders`); and register native `InboxResource`, `ChatConversationsResource`, and `ChatCollectionsResource` drivers in MobileApp so **Apps → Inbox** and **Apps → Chat** open natively instead of falling back to "opens on desktop".
