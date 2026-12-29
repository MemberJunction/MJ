---
"@memberjunction/core": minor
"@memberjunction/codegen-lib": minor
---

On PostgreSQL, the "UI: Accessible Files" row filter no longer contains the artifact access rule twice, which brings its compiled function back under the size limit that the nightly RLS performance test enforces. Who can see which files is unchanged, and so is the SQL Server filter. The record-access template compiler accepts `AlternateSingleJoins` for several link tables that lead to the same target, and the filter generator now runs the save-time screen on every filter it writes.
