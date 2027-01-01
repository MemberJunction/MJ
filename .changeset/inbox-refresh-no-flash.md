---
"@memberjunction/inbox-core": patch
"@memberjunction/ng-inbox": patch
"@memberjunction/ng-inbox-workspace": patch
---

Eliminate visual refresh flashes across Unified Inbox, Calendar, Scheduling, and Record Timeline by adopting stale-while-revalidate refresh semantics: stop eager thread scrubbing on routine `MJ: Inbox Accounts` `remote-invalidate` sync heartbeats (while keeping fail-closed invalidation on account deletion, local deactivation saves, or remote deactivation/revocation), preserve hydrated thread/message/slot state during `Refresh()` and quiet/user-view refreshes (while stripping cached bodies on non-selected threads during manual `Refresh()` for fail-closed re-authorization), update the left-rail sync button icon in place without tearing down the sidebar DOM, skip full-screen calendar loading overlays on same-window refreshes (except post-revocation reloads), guard scheduling refreshes by query scope, and prevent duplicate trailing refreshes after manual sync while preserving queued forced-refresh intent.
