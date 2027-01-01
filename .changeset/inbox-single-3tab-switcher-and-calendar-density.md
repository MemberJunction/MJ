---
"@memberjunction/calendar-core": patch
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-react": patch
"@memberjunction/ng-inbox": patch
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/ng-dashboards": patch
---

Unify Unified Inbox, Calendar, and Scheduling into a single-row 3-tab Option C morphing workspace switcher (`Inbox | Calendar | Scheduling`), removing the redundant outer `.mj-inbox-mode-strip` header while preserving single-click transitions, URL query-param round-trips, and `UserInfoEngine` preference persistence. Also add adaptive density formatting in `@memberjunction/calendar-core` so short (`<= 40 min`) timed calendar cards render as a crisp single horizontal row with comfortable `64px/hour` slot heights and automatic narrow-width title priority.
