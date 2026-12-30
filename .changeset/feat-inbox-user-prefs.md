---
"@memberjunction/core-entities": patch
"@memberjunction/inbox-core": patch
"@memberjunction/ng-inbox": patch
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/inbox-server": patch
---

Persist all Unified Inbox and Calendar per-user UI preferences inside the strongly-typed `InboxUserSettings` JSON document stored in `MJ: User Settings` (`Inbox/UserSettings`) via `UserInfoEngine`:

- Add `Stream` (`UnreadOnly`, `HasAttachmentsOnly`, `ActiveView`, `ActiveUserViewID`, `ChannelTypeID`), `Calendar` (`ViewMode`, `ShowMyDayRail`, `HiddenCalendarSourceIDs`, `SchedulingOpen`, `SchedulingSubView`), and `Layout.ListCollapsed` to `InboxUserSettings` and `InboxWorkspaceLayoutPrefs`, and fix `ParseInboxUserSettings` / `SerializeInboxUserSettings` so `ShowMyDayRail` and `CalendarViewMode` are no longer dropped on serialize/parse.
- Wire every Inbox & Calendar UI toggle in `MJInboxWorkspaceController` and `MJInboxConnectedWorkspaceComponent` to persist via `UserInfoEngine` with JSON deduplication, synchronous-when-loaded hydration before initial fetch, `pagehide`/`visibilitychange`/`ngOnDestroy` flush via `FlushPendingSettings()`, explicit URL deep-link precedence, and graceful handling of stale saved IDs.
- Delegate server-side `InboxUserSettings` parsing/serialization in `@memberjunction/inbox-server` to `@memberjunction/inbox-core` so server-side triage steering updates never strip client UI preferences.
