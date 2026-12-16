---
"@memberjunction/installer": patch
---

test(installer): the cross-platform smoke script is launched with `node --import tsx` instead of `npx tsx`, which stopped working on Windows runners with npm 11.21.2 and later. No change to the published package.
