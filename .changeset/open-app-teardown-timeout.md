---
"@memberjunction/open-app-engine": patch
"@memberjunction/integration-test-suite": patch
---

Fix `mj app remove` timing out on SQL Server while it clears an app's entity metadata. The removal batch ran an UPDATE or DELETE for every table that references an entity, and SQL Server compiled all of them, and fired and compiled their triggers, even when no row matched. As the schema grew, that came close to the driver's 15-second limit, and slower servers exceeded it. The batch now checks for matching rows first and skips the statements that have nothing to do. What gets removed, the order, and the single all-or-nothing transaction are unchanged. PostgreSQL runs the same batch as before.
