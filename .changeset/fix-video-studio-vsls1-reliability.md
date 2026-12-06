---
"@memberjunction/core": minor
"@memberjunction/video-studio": minor
"@memberjunction/video-studio-render-worker": minor
---

Harden Video Studio end-to-end render reliability: reserve AAC true-peak headroom during loudnorm normalization for un-narrated/hot SFX mixes, inject exact deliverable `targetFormatSpecs` into the Motion Engineer prompt template, and convert `GEOMETRY_MISMATCH` lint check errors into repairable lint-fix issues carrying exact root attribute hints.
