---
"@memberjunction/server": patch
---

Magic-link redemption no longer creates an application's first Application Roles row, so an application open to everyone stays open; an allowlisted application still gets the invited role once. The role lookup filter is escaped. Backport of the #3537 part of #6295.
