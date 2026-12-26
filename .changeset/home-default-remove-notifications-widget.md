---
"@memberjunction/ng-dashboards": patch
---

Remove the Notifications & Activity widget (`home-notifications-summary`) from the default out-of-the-box MJ Explorer Home screen Card Grid layout so users on the default layout get a cleaner Home experience showing Pinned and My applications. `HomeNotificationsSummaryWidget` remains registered in `ClassFactory` and `MJ: Components` so any user (including existing users who previously used it on Home) can add it on demand from the Part Gallery (`Customize` -> `+ Add Part`).
