---
"@memberjunction/inbox-core": patch
"@memberjunction/ng-inbox-workspace": patch
---

Fix the two Inbox calendar-switch tests so they look for the shared calendar's `inbox-calendar-workspace` element. The `mj-cal-host` wrapper they used no longer exists.
