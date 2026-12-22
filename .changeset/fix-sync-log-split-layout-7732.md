---
"@memberjunction/sql-converter": patch
"@memberjunction/cli": patch
---

Fix `mj migrate convert --split` dropping mj-sync log save blocks when comments contain apostrophes, `EXEC` mentions, or trailing notes, or when multi-line string literals contain `GO` lines (#7732).
