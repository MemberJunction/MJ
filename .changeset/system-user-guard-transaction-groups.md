---
"@memberjunction/core": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/integration-test-suite": patch
---

The guard that keeps the MJ system user's field access now holds between transaction groups. Two requests that each put one write into their own group (one gives the system user a role, the other adds a `Deny` rule to that role) could both commit, because a write in a group was only checked when it was queued. Saves and deletes of `MJ: User Roles` and `MJ: Entity Field Permissions` in a group are now checked again when the group is submitted, under the guard's database lock and inside the group's transaction. A refused check rolls the whole group back.

New extension point for entity classes: `BaseEntity.PrepareQueuedWriteCheck()`. A database provider calls it when a save or delete is queued into a transaction group and runs the returned check at `Submit()`, before any statement of the group.
