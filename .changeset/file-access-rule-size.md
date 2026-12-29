---
"@memberjunction/core": minor
"@memberjunction/codegen-lib": minor
---

On PostgreSQL, the "UI: Accessible Files" row filter now contains the artifact access rule once instead of four times, which brings its compiled function back under the size limit that the nightly RLS performance test enforces. On SQL Server, each route from a file to an artifact is its own branch again, because the combined branch was very slow with many files. Who can see which files is unchanged on both databases. The record-access template compiler accepts `LinkPaths` for several routes, of one or more tables each, that lead to the same target, and the filter generator now runs the save-time screen on every filter it writes.
