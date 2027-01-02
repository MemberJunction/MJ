---
"@memberjunction/sql-converter": patch
---

Port `BuildDependentRebuildBlock` onto `AlterTableRule` so `ALTER COLUMN ... TYPE` and `DROP COLUMN` statements restore dependent views (transitively), dependent functions/procedures, and their grants after a `CASCADE` drop (#5539).
