---
"@memberjunction/ui-primitives-core": patch
---

Add sized public tokens for `mj-stat-tile` (`padding`, `gap`, `min-height`) and `mj-metric` (`min-height`, compact `xs` `gap`), fix `mj-stat-tile` `min-height` at `md` so public tokens always override size defaults across `xs`, `sm`, `md`, and `lg`, align `mj-stat-tile` `lg` default gap to `--mj-space-4` (16px, matching the core size map instead of falling back to 8px), and stop spreading inner metric CSS variables onto the outer stat-tile host.
