---
"@memberjunction/metadata-sync": patch
---

`mj sync validate` warns when an `MJ: AI Agents` record sets a column and its matching `Configuration` key to different values (for example `AllowMemoryWrite: false` with `memory.allowMemoryWrite: true`). Push stores only one of the two.
