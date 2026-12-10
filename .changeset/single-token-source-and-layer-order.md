---
"@memberjunction/ng-explorer-app": patch
"@memberjunction/ng-shared-generic": patch
"@memberjunction/theme-engine": patch
"@memberjunction/ui-primitives-core": patch
---

Make `packages/Angular/Generic/shared/src/lib/_tokens.scss` the single source of truth for design tokens by moving the 21 missing tokens (`--mj-control-height-xs`, `--mj-icon-size-{xs..xl}`, and `--mj-tone-{neutral,success,warning,error,info}-{bg,text,border}`) into `_tokens.scss` (leaving `--mj-font-family-display` intentionally unset at `:root` — dropping it from `MJ_TOKENS_LIGHT` and the `MJDesignTokenName` union — so container-scoped `--mj-font-family` overrides work), compiling `packages/UI/primitives-core/styles/tokens.css` deterministically from `_tokens.scss` inside `@layer foundation` with Gate G2 drift verification (light status borders now align with Explorer's 500 step and dark status backgrounds with 15% tints), switching `.mj-badge-solid` text to `--mj-text-inverse` and stepping light `--mj-status-{success,warning}-text` to the 800 step (in lockstep with `@memberjunction/theme-engine`) so solid badges and selected-surface status text clear WCAG AA in both light and dark themes, and adding `foundation` to the `@layer` declaration in `@memberjunction/ng-explorer-app` `styles.scss`.
