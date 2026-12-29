---
"@memberjunction/core": minor
"@memberjunction/codegen-lib": minor
---

The "UI: Accessible Files" row filter no longer contains the artifact access rule twice. The record-access template compiler accepts `AlternateSingleJoins`, which combines several link tables that lead to the same target, so the target's rule is written once. Access is unchanged; the filter is about a fifth smaller and back under the size limit that the nightly RLS performance test enforces.
