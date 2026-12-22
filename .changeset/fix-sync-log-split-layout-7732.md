---
"@memberjunction/sql-converter": patch
"@memberjunction/cli": patch
---

Fix `mj migrate convert --split` dropping mj-sync log save blocks when comments contain apostrophes, `EXEC` mentions, trailing notes, or block comments between `-- Save` and `DECLARE`, when multi-line string literals contain `GO` lines, or when stored query literals mention `sp_executesql` or `SERVERPROPERTY` (#7732).
