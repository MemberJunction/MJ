---
"@memberjunction/generic-database-provider": patch
---

Guard `UserCache` full reloads against torn reads between the separate `vwUsers` and `vwUserRoles` queries: when a `vwUserRoles` array contains fewer rows than the pre-read database stamp reported, re-check the database stamp to distinguish a genuine role deletion from an incomplete snapshot, retry once if still inconsistent, and abort without overwriting warm cached roles or advancing `_lastStamp` if the read remains incomplete (#6173).
