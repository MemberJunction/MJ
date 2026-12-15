---
"@memberjunction/codegen-lib": patch
---

Class-registration manifests are written in chunks of 200 entries (backport d7354073d8). A single array of more than about 1,000 classes stops compiling with `TS2590: Expression produces a union type that is too complex to represent`. `CLASS_REGISTRATIONS` keeps the same contents in the same order.
