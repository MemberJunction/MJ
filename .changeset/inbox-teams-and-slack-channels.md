---
"@memberjunction/inbox-core": minor
"@memberjunction/inbox-server": minor
"@memberjunction/scheduling-engine": minor
"@memberjunction/connected-accounts-core": minor
"@memberjunction/ng-connected-accounts": minor
"@memberjunction/ng-inbox-workspace": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

Add Microsoft Teams Channels inbox provider (`TeamsDelegatedChannels`), declarative `Teams Channels` channel type metadata, unified provider-agnostic `ChannelSubscriptionConfig` (`all_except_suppressed` / `selected_only` / `none` + `FilterMode`) across Teams Channels and Slack (with live Slack inbound sync and channel discovery), graceful Entra Admin Consent scope degradation, `WorkSurfacePollScheduledJob` Teams channel overlap fix, `Inbox.ListDiscoverableChannels` / `Inbox.UpdateChannelSubscription` remotable operations, and the Inbox Channel Subscription Picker UI.
