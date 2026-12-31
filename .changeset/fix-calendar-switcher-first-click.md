---
"@memberjunction/inbox-core": patch
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/ng-dashboards": patch
---

Fix top-left Calendar workspace switcher pill requiring two clicks on initial transition from Inbox. Clear the active Inbox thread selection when entering Calendar mode (and restore it on return to Inbox), prevent `ApplyNavigationState` and async initial data settlement from snapping Calendar back to a thread view via `ThreadMatchesView`, keep `MJInboxConnectedWorkspaceComponent` input trackers aligned with emitted view state while skipping thread queries in Calendar mode, and clear `?thread=` query parameters for Calendar view in `InboxDashboardResourceComponent`.
