---
"@memberjunction/ui-primitives-core": patch
---

Replace `outline: none` with `outline: 2px solid transparent; outline-offset: 2px;` on the five interactive primitive `:focus-visible` rules (`surface`, `row`, `badge`, `card`, `stat-tile`) so keyboard focus rings remain visible in `forced-colors: active` mode while keeping normal-mode `box-shadow` focus rings unchanged. Add a `@media (prefers-reduced-motion: reduce)` rule disabling primitive transitions and add Playwright forced-colors/reduced-motion verification.
