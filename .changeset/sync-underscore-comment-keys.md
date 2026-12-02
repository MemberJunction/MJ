---
"@memberjunction/metadata-sync": patch
---

`mj sync validate` and `mj sync push` accept a top-level record key that starts with `_` (for example `_comment`) as a comment, as the README says. Keys that start with `__mj_` stay reserved, and other unknown top-level keys are still errors.
