---
"@memberjunction/mobile-app": patch
---

Upgrade Mobile Unified Inbox, Calendar, and Scheduling to parity with web L0 primitives: wire instance-scoped `CalendarWindowCache` with debounced adjacent prefetch (`ComputeAdjacentPrefetchWindows`) and mutation/refresh/unmount/user-switch invalidation; persist Inbox and Calendar preferences (`UnreadOnly`, `HasAttachmentsOnly`, `Density`, `ActiveView`, `CalendarViewMode`, `HiddenCalendarSourceIDs`, `SchedulingOpen`) via `UserInfoEngine.Instance` (`INBOX_USER_SETTINGS_KEY`); introduce a single 3-way `Inbox | Calendar | Scheduling` switcher with crisp single-line 30-minute calendar event rendering across Agenda, Day, Week, and Month views; add a live Mobile Scheduling tab backed by `Inbox.GetUnifiedAvailability` and `MJ: Scheduling Event Types` with Copy/Share booking links and honest empty states; and add `guides/MOBILE_APP_GUIDE.md` alongside updated `packages/MobileApp/README.md`.
