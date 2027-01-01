# @memberjunction/ng-forms

## 6.3.0-edge.9

### Patch Changes

- Updated dependencies [7b03e2c]
- Updated dependencies [b50cb91]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [0f4c647]
- Updated dependencies [5bed7dd]
- Updated dependencies [ca5e5af]
- Updated dependencies [bb702c3]
- Updated dependencies [d2c28ec]
- Updated dependencies [b70c735]
- Updated dependencies [8cb6ecf]
- Updated dependencies [ff885d9]
  - @memberjunction/ai-core-plus@6.3.0-edge.9
  - @memberjunction/ng-ui-components@6.3.0-edge.9
  - @memberjunction/ng-markdown@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- 7d98275: Migrate all 102 legacy `mjUILayer` declarations (`runtime`, `widgets`, `surface`, `shell`) to the canonical `L0`–`L5` framework-suffix taxonomy (`L0`, `L1`, `L1A`, `L1R`, `L1RN`, `L2`, `L2A`, `L3`, `L3A`, `L4A`, `L5A`, `L5R`) based on an explicit dependency and source-import audit (`scripts/audit-ui-layers.mjs` + `plans/archive/UI_LAYER_MIGRATION_TABLE.md`). Adds per-subpath `mjUILayerExports` to `@memberjunction/ui-primitives-core` and updates `UI_LAYERING_GUIDE.md`, `CLAUDE.md`, `AGENTS.md`, and Angular nested guides.
- Updated dependencies [d0ba4d4]
- Updated dependencies [29a9a26]
- Updated dependencies [3aa674d]
- Updated dependencies [60cb5c3]
- Updated dependencies [6588fbe]
- Updated dependencies [53de261]
- Updated dependencies [f226e57]
- Updated dependencies [e7e0848]
- Updated dependencies [ab6c3ca]
- Updated dependencies [b3db50e]
- Updated dependencies [5ff32e5]
- Updated dependencies [9be51bb]
- Updated dependencies [cab949c]
- Updated dependencies [788fd55]
- Updated dependencies [cc3d62a]
- Updated dependencies [a0a744f]
- Updated dependencies [43a2a7c]
- Updated dependencies [77e8490]
- Updated dependencies [a7c4ce5]
- Updated dependencies [02ec209]
- Updated dependencies [7d98275]
  - @memberjunction/ai-core-plus@6.3.0-edge.8
  - @memberjunction/ng-ui-components@6.3.0-edge.8
  - @memberjunction/ng-markdown@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- Updated dependencies [a9792ef]
- Updated dependencies [08ca097]
- Updated dependencies [735d927]
- Updated dependencies [1056b62]
- Updated dependencies [c4d4cf1]
- Updated dependencies [5fdec2c]
- Updated dependencies [bdedecb]
- Updated dependencies [f64e92d]
  - @memberjunction/ng-ui-components@6.3.0-edge.7
  - @memberjunction/ai-core-plus@6.3.0-edge.7
  - @memberjunction/ng-markdown@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [4763f00]
- Updated dependencies [608ba57]
- Updated dependencies [e055a4f]
- Updated dependencies [77c7987]
- Updated dependencies [0c72686]
  - @memberjunction/ai-core-plus@6.3.0-edge.6
  - @memberjunction/ng-ui-components@6.3.0-edge.6
  - @memberjunction/ng-markdown@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- Updated dependencies [583550d]
- Updated dependencies [8bd7a1d]
- Updated dependencies [30e7f45]
- Updated dependencies [e566359]
- Updated dependencies [f06203a]
- Updated dependencies [3d22d7c]
  - @memberjunction/ng-ui-components@6.3.0-edge.5
  - @memberjunction/ai-core-plus@6.3.0-edge.5
  - @memberjunction/ng-markdown@6.3.0-edge.5

## 6.3.0-edge.4

### Patch Changes

- d0fb2e8: Filled `mjButton` labels, and solid status badges and chips, now pass WCAG AA (4.5:1) in both themes at rest, hover and press (MJ#3372). New tokens `--mj-status-on-success`, `--mj-status-on-error` and `--mj-status-on-info` are near-black in both themes, like the existing `--mj-status-on-warning`. They replace `--mj-text-inverse` and literal `white` labels on solid `--mj-status-*` fills; together with brand fills that had a literal white label, 140 rules now use their fill's own on-color. `--mj-brand-on-primary` is now near-black in dark mode, because the dark primary fill gets lighter on hover and press. New `--mj-status-{success,warning,error}-hover` fills make status buttons lighter on hover; 29 hover and press rules that darkened a fill under its label now use the paired hover fill. The stock press no longer composites through `opacity: .9`. ThemeEngine's contrast report checks every button label at 4.5:1 instead of 3:1. A new `check:on-color-pairing` gate rejects a label that is not paired with its solid status or brand fill, in CSS, SCSS, TS styles and `.html` inline styles, including `-hover` fills, gradients and `var()` fallbacks, and a hover that darkens a brand or status fill with `color-mix(..., black)`. Skill chips with a custom color (composer and saved messages) now pick a white or near-black label from the fill's luminance through the new ThemeEngine helper `ReadableLabelOnFill` and `ResolveSkillChipColors` in `ng-composer`. The `MJDialogService` danger button has a hover fill. `BuildContrastReport` skips the new pairs when a partial token map does not carry them, instead of throwing.
- Updated dependencies [7bbef32]
- Updated dependencies [662eb16]
- Updated dependencies [b1d94ee]
- Updated dependencies [24fdcd5]
- Updated dependencies [bed927d]
- Updated dependencies [879b310]
- Updated dependencies [b09a7c5]
- Updated dependencies [6e30e7a]
- Updated dependencies [480934f]
- Updated dependencies [d0fb2e8]
- Updated dependencies [b122654]
- Updated dependencies [6c35549]
- Updated dependencies [a337cd9]
- Updated dependencies [f0e2e42]
- Updated dependencies [a02f882]
- Updated dependencies [311bca9]
- Updated dependencies [8e8b713]
- Updated dependencies [590017c]
- Updated dependencies [35a7a9b]
- Updated dependencies [611f4a4]
  - @memberjunction/ai-core-plus@6.3.0-edge.4
  - @memberjunction/ng-ui-components@6.3.0-edge.4
  - @memberjunction/ng-markdown@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- Updated dependencies [574531f]
- Updated dependencies [00cb061]
- Updated dependencies [746f69d]
- Updated dependencies [1be3deb]
- Updated dependencies [f1c190c]
- Updated dependencies [bed80a1]
- Updated dependencies [c0a0ef2]
- Updated dependencies [77de7d0]
- Updated dependencies [5f12dcd]
- Updated dependencies [619fbbd]
- Updated dependencies [005b4e6]
  - @memberjunction/ai-core-plus@6.3.0-edge.3
  - @memberjunction/ng-markdown@6.3.0-edge.3
  - @memberjunction/ng-ui-components@6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- Updated dependencies [4d51997]
- Updated dependencies [c6b3913]
- Updated dependencies [2f41586]
- Updated dependencies [916fe91]
- Updated dependencies [dfc0449]
- Updated dependencies [1b3ae5f]
- Updated dependencies [2122c07]
- Updated dependencies [0711e70]
- Updated dependencies [90174df]
- Updated dependencies [7df9dfd]
- Updated dependencies [59afb5f]
- Updated dependencies [8369c1c]
- Updated dependencies [6e740d7]
- Updated dependencies [3d5adab]
- Updated dependencies [62f6560]
- Updated dependencies [346795c]
- Updated dependencies [b7ee801]
- Updated dependencies [93dbc99]
- Updated dependencies [193d979]
- Updated dependencies [49a5866]
- Updated dependencies [66258b1]
- Updated dependencies [6cd3f38]
  - @memberjunction/ai-core-plus@6.3.0-edge.2
  - @memberjunction/ng-ui-components@6.3.0-edge.2
  - @memberjunction/ng-markdown@6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- Updated dependencies [13a71da]
- Updated dependencies [ae69eec]
- Updated dependencies [a1d83dc]
- Updated dependencies [49731ee]
- Updated dependencies [b5c4a3c]
- Updated dependencies [5c0fba9]
- Updated dependencies [44b885a]
- Updated dependencies [bc39181]
- Updated dependencies [09cdf29]
- Updated dependencies [1864853]
- Updated dependencies [cdcbfd1]
- Updated dependencies [9066253]
- Updated dependencies [e781aec]
- Updated dependencies [44f7869]
  - @memberjunction/ai-core-plus@6.3.0-edge.1
  - @memberjunction/ng-markdown@6.3.0-edge.1
  - @memberjunction/ng-ui-components@6.3.0-edge.1

## 6.3.0-edge.0

### Patch Changes

- Updated dependencies [1b282a0]
- Updated dependencies [63636e0]
- Updated dependencies [4884a47]
- Updated dependencies [31cc053]
- Updated dependencies [6fd9fb7]
- Updated dependencies [b9fda3f]
- Updated dependencies [d87bb40]
  - @memberjunction/ng-ui-components@6.3.0-edge.0
  - @memberjunction/ai-core-plus@6.3.0-edge.0
  - @memberjunction/ng-markdown@6.3.0-edge.0

## 6.2.0

### Patch Changes

- Updated dependencies [622f166]
- Updated dependencies [f555162]
- Updated dependencies [043f418]
- Updated dependencies [1419ba7]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [96d6ec2]
- Updated dependencies [39b35f1]
- Updated dependencies [0eeb89d]
- Updated dependencies [37891d3]
- Updated dependencies [0581392]
- Updated dependencies [b14c72f]
- Updated dependencies [81aea34]
- Updated dependencies [7384dd6]
- Updated dependencies [eb3a8d3]
- Updated dependencies [0b509c0]
- Updated dependencies [953086f]
- Updated dependencies [bb3028a]
- Updated dependencies [6dc3aa9]
- Updated dependencies [28fdf22]
- Updated dependencies [f3c6161]
- Updated dependencies [8b62f8c]
- Updated dependencies [490cd8d]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [a65dfb8]
- Updated dependencies [56d7614]
- Updated dependencies [26c0178]
- Updated dependencies [594f2e0]
- Updated dependencies [9ce7cf4]
- Updated dependencies [0fb3649]
- Updated dependencies [5fed75a]
- Updated dependencies [96daca8]
- Updated dependencies [aa912ca]
- Updated dependencies [1d43161]
- Updated dependencies [09c7d57]
- Updated dependencies [c271ddf]
- Updated dependencies [ae0a662]
- Updated dependencies [e69634e]
- Updated dependencies [7110019]
- Updated dependencies [6779eed]
- Updated dependencies [1141164]
- Updated dependencies [80905a1]
- Updated dependencies [7e72c86]
- Updated dependencies [5fed75a]
- Updated dependencies [ce758af]
- Updated dependencies [975948b]
- Updated dependencies [22c9074]
- Updated dependencies [88b85fc]
- Updated dependencies [5e1e343]
- Updated dependencies [8420f36]
- Updated dependencies [f0c78c3]
- Updated dependencies [02bb563]
- Updated dependencies [db4e210]
- Updated dependencies [1d29837]
- Updated dependencies [bea2386]
- Updated dependencies [9a2d7cc]
- Updated dependencies [0cc6b08]
- Updated dependencies [539dfe3]
- Updated dependencies [5931f0d]
- Updated dependencies [920bef8]
- Updated dependencies [60bd774]
- Updated dependencies [5b41d48]
- Updated dependencies [369e229]
- Updated dependencies [d13cf6b]
- Updated dependencies [aca4317]
- Updated dependencies [e7b2ebc]
- Updated dependencies [e0cf9ed]
- Updated dependencies [b0b2cc9]
  - @memberjunction/ai-core-plus@6.2.0
  - @memberjunction/ng-ui-components@6.2.0
  - @memberjunction/ng-markdown@6.2.0

## 6.2.0-edge.8

### Patch Changes

- Updated dependencies [0b509c0]
- Updated dependencies [56d7614]
- Updated dependencies [9ce7cf4]
- Updated dependencies [e69634e]
- Updated dependencies [539dfe3]
  - @memberjunction/ng-markdown@6.2.0-edge.8
  - @memberjunction/ai-core-plus@6.2.0-edge.8
  - @memberjunction/ng-ui-components@6.2.0-edge.8

## 6.2.0-edge.7

### Patch Changes

- Updated dependencies [1419ba7]
- Updated dependencies [953086f]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [0fb3649]
- Updated dependencies [6779eed]
- Updated dependencies [9a2d7cc]
- Updated dependencies [aca4317]
- Updated dependencies [b0b2cc9]
  - @memberjunction/ai-core-plus@6.2.0-edge.7
  - @memberjunction/ng-markdown@6.2.0-edge.7
  - @memberjunction/ng-ui-components@6.2.0-edge.7

## 6.2.0-edge.6

### Patch Changes

- Updated dependencies [622f166]
- Updated dependencies [0581392]
- Updated dependencies [a65dfb8]
- Updated dependencies [09c7d57]
- Updated dependencies [1141164]
- Updated dependencies [db4e210]
- Updated dependencies [5931f0d]
- Updated dependencies [5b41d48]
  - @memberjunction/ai-core-plus@6.2.0-edge.6
  - @memberjunction/ng-ui-components@6.2.0-edge.6
  - @memberjunction/ng-markdown@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [39b35f1]
- Updated dependencies [b14c72f]
- Updated dependencies [81aea34]
- Updated dependencies [8b62f8c]
- Updated dependencies [5fed75a]
- Updated dependencies [c271ddf]
- Updated dependencies [7e72c86]
- Updated dependencies [5fed75a]
- Updated dependencies [ce758af]
- Updated dependencies [8420f36]
- Updated dependencies [1d29837]
- Updated dependencies [0cc6b08]
  - @memberjunction/ai-core-plus@6.2.0-edge.5
  - @memberjunction/ng-ui-components@6.2.0-edge.5
  - @memberjunction/ng-markdown@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- Updated dependencies [96d6ec2]
- Updated dependencies [7384dd6]
- Updated dependencies [bb3028a]
- Updated dependencies [6dc3aa9]
- Updated dependencies [490cd8d]
- Updated dependencies [ae0a662]
- Updated dependencies [975948b]
- Updated dependencies [22c9074]
- Updated dependencies [88b85fc]
- Updated dependencies [5e1e343]
- Updated dependencies [f0c78c3]
- Updated dependencies [02bb563]
- Updated dependencies [e7b2ebc]
- Updated dependencies [e0cf9ed]
  - @memberjunction/ai-core-plus@6.2.0-edge.4
  - @memberjunction/ng-ui-components@6.2.0-edge.4
  - @memberjunction/ng-markdown@6.2.0-edge.4

## 6.2.0-edge.3

### Patch Changes

- Updated dependencies [bea2386]
- Updated dependencies [60bd774]
  - @memberjunction/ai-core-plus@6.2.0-edge.3
  - @memberjunction/ng-ui-components@6.2.0-edge.3
  - @memberjunction/ng-markdown@6.2.0-edge.3

## 6.2.0-edge.2

### Patch Changes

- Updated dependencies [f555162]
- Updated dependencies [043f418]
- Updated dependencies [28fdf22]
- Updated dependencies [f3c6161]
- Updated dependencies [26c0178]
- Updated dependencies [594f2e0]
- Updated dependencies [96daca8]
- Updated dependencies [aa912ca]
- Updated dependencies [369e229]
- Updated dependencies [d13cf6b]
  - @memberjunction/ai-core-plus@6.2.0-edge.2
  - @memberjunction/ng-ui-components@6.2.0-edge.2
  - @memberjunction/ng-markdown@6.2.0-edge.2

## 6.2.0-edge.1

### Patch Changes

- Updated dependencies [0eeb89d]
- Updated dependencies [eb3a8d3]
- Updated dependencies [1d43161]
- Updated dependencies [7110019]
- Updated dependencies [80905a1]
- Updated dependencies [920bef8]
  - @memberjunction/ai-core-plus@6.2.0-edge.1
  - @memberjunction/ng-markdown@6.2.0-edge.1
  - @memberjunction/ng-ui-components@6.2.0-edge.1

## 6.2.0-edge.0

### Patch Changes

- Updated dependencies [37891d3]
  - @memberjunction/ai-core-plus@6.2.0-edge.0
  - @memberjunction/ng-markdown@6.2.0-edge.0
  - @memberjunction/ng-ui-components@6.2.0-edge.0

## 6.1.0

### Patch Changes

- b915983: Align the Angular toolchain on the current 21.x patch line: framework packages 21.1.3 → 21.2.22,
  CLI/builders 21.1.3 → 21.2.23, CDK 21.1.3 → 21.2.14, ng-packagr → 21.2.7, PrimeNG 21.1.1 → 21.1.9.

  This is a patch-level move inside the supported Angular 21 LTS line, not a framework migration.
  It closes every open Angular security advisory on the repository — fifteen distinct GHSAs
  (i18n and template-sanitizer XSS bypasses, service-worker header leakage and credential
  stripping, HttpTransferCache cross-request leakage, and formatDate/number-format DoS), all fixed
  in 21.2.19 or earlier — which together accounted for 438 of the 749 open Dependabot alerts.

  Every published `@memberjunction/ng-*` package's `@angular/*` peer range moves from `^21.1.3`
  (or `^21.0.0`) to `^21.2.22`, so consumers must be on at least that patch. The era-6 platform
  manifest in `release-lines.json` records the new pin; era 5 (the certified 5.51 line) is
  unchanged.

  Also moves the exact `@angular/*` runtime pins that 23 libraries carried in `dependencies`
  into caret `peerDependencies` (adding the missing peers on `ng-react`), so a consumer on any
  in-range Angular 21.2.x build gets a single Angular copy instead of a nested second runtime, and
  drops the unused `primeng` peer from `ng-base-forms` (nothing in the repo imports PrimeNG).

- 3c591a3: Stop the chat-embedded interactive form from clipping long text. Agent-authored labels are routinely sentence-length, and the form's layout sized every option to its content width with no ability to shrink — so anything wider than the card ran off the edge and was silently chopped by the card's `overflow: hidden` (no ellipsis, no scrollbar, just missing words).
  - **Radio and checkbox options now wrap.** Options size to their content and share a row when they fit, but an option too wide for the row takes the row to itself and wraps its label rather than overflowing. Options and labels are top-aligned so the control lines up with the first line of a multi-line label.
  - **Dropdowns size to their widest option** (bounded by the card) instead of a fixed 350px cap that truncated the selected label. `widthHint: 'auto'` is legal on any question type, so text controls under that hint keep their previous bound — only the select needed the extra room.
  - **The form card allows more room** before its contents have to wrap (600px → 720px), and the default text-field width follows (450px → 560px).
  - **Button groups wrap to a second row** instead of scrolling horizontally. The previous `overflow-x` scroller sat inside a vertically-scrolling chat column, where overlay scrollbars hid the overflowing options entirely rather than signalling them; it also clipped the buttons' focus ring. Now consistent with `.footer-choice-button` and `.choice-button`, the sibling button paths in the same form.
  - **Radio/checkbox option labels are 14px**, matching every other control in the form. They were the only text here with no size of their own, so they inherited the host app's body size (~16px) and rendered larger than the question they answer.
  - **Single-line controls degrade to an ellipsis** rather than a mid-word cut when a value or placeholder still exceeds the field.
  - **The submitted-answer pill wraps too** — it was `white-space: nowrap` with no max-width, so a sentence-length answer ran past the message.
  - **The multi-field answer card no longer overflows a narrow message column.** Its `min-width: 400px` unconditionally beat its own `max-width: min(800px, 100%)` (min-width always wins), and the guards below it key off the viewport rather than the column — so a narrow chat panel on a wide screen never reached them. Now `min(400px, 100%)`.

- 394d276: Declare @angular/\* peer dependencies as ranges (^21.1.3) instead of exact pins across all Angular library packages. Peer declarations are compatibility claims, not install instructions: the exact pins falsely claimed incompatibility with every other Angular 21.x build, produced 502 peer-resolution errors under strict pnpm workspaces, and structurally blocked Angular security patches behind a full republish. Installed versions remain pinned by consuming apps and the era platform manifest; dependencies/devDependencies keep their exact pins.
- Updated dependencies [394d276]
- Updated dependencies [634aa8c]
- Updated dependencies [b915983]
- Updated dependencies [b895f92]
- Updated dependencies [b895f92]
- Updated dependencies [22ec804]
- Updated dependencies [4c1de04]
- Updated dependencies [199eb2b]
- Updated dependencies [1940a4d]
- Updated dependencies [e7f1f88]
- Updated dependencies [c09c818]
- Updated dependencies [59def38]
- Updated dependencies [b9de989]
- Updated dependencies [d907a1b]
- Updated dependencies [e93f221]
- Updated dependencies [10cbc60]
- Updated dependencies [d26e202]
- Updated dependencies [076fa5d]
- Updated dependencies [394d276]
- Updated dependencies [6ecfaa0]
- Updated dependencies [9a29da4]
- Updated dependencies [cf2484c]
- Updated dependencies [f5ec13b]
- Updated dependencies [7a630ba]
- Updated dependencies [0db6105]
- Updated dependencies [d7feeae]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [1bd9674]
- Updated dependencies [9f6a53b]
- Updated dependencies [6d7d3da]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [ca4feb4]
- Updated dependencies [394d276]
- Updated dependencies [1c0d586]
  - @memberjunction/ng-ui-components@6.1.0
  - @memberjunction/ai-core-plus@6.1.0
  - @memberjunction/ng-markdown@6.1.0

## 6.1.0-edge.7

### Patch Changes

- Updated dependencies [076fa5d]
- Updated dependencies [cf2484c]
  - @memberjunction/ai-core-plus@6.1.0-edge.7
  - @memberjunction/ng-ui-components@6.1.0-edge.7
  - @memberjunction/ng-markdown@6.1.0-edge.7

## 6.1.0-edge.6

### Patch Changes

- b915983: Align the Angular toolchain on the current 21.x patch line: framework packages 21.1.3 → 21.2.22,
  CLI/builders 21.1.3 → 21.2.23, CDK 21.1.3 → 21.2.14, ng-packagr → 21.2.7, PrimeNG 21.1.1 → 21.1.9.

  This is a patch-level move inside the supported Angular 21 LTS line, not a framework migration.
  It closes every open Angular security advisory on the repository — fifteen distinct GHSAs
  (i18n and template-sanitizer XSS bypasses, service-worker header leakage and credential
  stripping, HttpTransferCache cross-request leakage, and formatDate/number-format DoS), all fixed
  in 21.2.19 or earlier — which together accounted for 438 of the 749 open Dependabot alerts.

  Every published `@memberjunction/ng-*` package's `@angular/*` peer range moves from `^21.1.3`
  (or `^21.0.0`) to `^21.2.22`, so consumers must be on at least that patch. The era-6 platform
  manifest in `release-lines.json` records the new pin; era 5 (the certified 5.51 line) is
  unchanged.

  Also moves the exact `@angular/*` runtime pins that 23 libraries carried in `dependencies`
  into caret `peerDependencies` (adding the missing peers on `ng-react`), so a consumer on any
  in-range Angular 21.2.x build gets a single Angular copy instead of a nested second runtime, and
  drops the unused `primeng` peer from `ng-base-forms` (nothing in the repo imports PrimeNG).

- Updated dependencies [634aa8c]
- Updated dependencies [b915983]
- Updated dependencies [4c1de04]
- Updated dependencies [b9de989]
- Updated dependencies [10cbc60]
- Updated dependencies [0db6105]
  - @memberjunction/ai-core-plus@6.1.0-edge.6
  - @memberjunction/ng-markdown@6.1.0-edge.6
  - @memberjunction/ng-ui-components@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- 3c591a3: Stop the chat-embedded interactive form from clipping long text. Agent-authored labels are routinely sentence-length, and the form's layout sized every option to its content width with no ability to shrink — so anything wider than the card ran off the edge and was silently chopped by the card's `overflow: hidden` (no ellipsis, no scrollbar, just missing words).
  - **Radio and checkbox options now wrap.** Options size to their content and share a row when they fit, but an option too wide for the row takes the row to itself and wraps its label rather than overflowing. Options and labels are top-aligned so the control lines up with the first line of a multi-line label.
  - **Dropdowns size to their widest option** (bounded by the card) instead of a fixed 350px cap that truncated the selected label. `widthHint: 'auto'` is legal on any question type, so text controls under that hint keep their previous bound — only the select needed the extra room.
  - **The form card allows more room** before its contents have to wrap (600px → 720px), and the default text-field width follows (450px → 560px).
  - **Button groups wrap to a second row** instead of scrolling horizontally. The previous `overflow-x` scroller sat inside a vertically-scrolling chat column, where overlay scrollbars hid the overflowing options entirely rather than signalling them; it also clipped the buttons' focus ring. Now consistent with `.footer-choice-button` and `.choice-button`, the sibling button paths in the same form.
  - **Radio/checkbox option labels are 14px**, matching every other control in the form. They were the only text here with no size of their own, so they inherited the host app's body size (~16px) and rendered larger than the question they answer.
  - **Single-line controls degrade to an ellipsis** rather than a mid-word cut when a value or placeholder still exceeds the field.
  - **The submitted-answer pill wraps too** — it was `white-space: nowrap` with no max-width, so a sentence-length answer ran past the message.
  - **The multi-field answer card no longer overflows a narrow message column.** Its `min-width: 400px` unconditionally beat its own `max-width: min(800px, 100%)` (min-width always wins), and the guards below it key off the viewport rather than the column — so a narrow chat panel on a wide screen never reached them. Now `min(400px, 100%)`.

- Updated dependencies [22ec804]
- Updated dependencies [1940a4d]
- Updated dependencies [c09c818]
- Updated dependencies [e93f221]
- Updated dependencies [d7feeae]
  - @memberjunction/ai-core-plus@6.1.0-edge.5
  - @memberjunction/ng-ui-components@6.1.0-edge.5
  - @memberjunction/ng-markdown@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- @memberjunction/ai-core-plus@6.1.0-edge.4
- @memberjunction/ng-markdown@6.1.0-edge.4
- @memberjunction/ng-ui-components@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- Updated dependencies [199eb2b]
- Updated dependencies [e7f1f88]
- Updated dependencies [d907a1b]
- Updated dependencies [6ecfaa0]
- Updated dependencies [f5ec13b]
- Updated dependencies [7a630ba]
- Updated dependencies [1bd9674]
- Updated dependencies [9f6a53b]
- Updated dependencies [6d7d3da]
  - @memberjunction/ai-core-plus@6.1.0-edge.3
  - @memberjunction/ng-ui-components@6.1.0-edge.3
  - @memberjunction/ng-markdown@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- Updated dependencies [59def38]
- Updated dependencies [9a29da4]
- Updated dependencies [ca4feb4]
- Updated dependencies [1c0d586]
  - @memberjunction/ai-core-plus@6.1.0-edge.2
  - @memberjunction/ng-markdown@6.1.0-edge.2
  - @memberjunction/ng-ui-components@6.1.0-edge.2

## 6.1.0-edge.1

### Patch Changes

- 394d276: Declare @angular/\* peer dependencies as ranges (^21.1.3) instead of exact pins across all Angular library packages. Peer declarations are compatibility claims, not install instructions: the exact pins falsely claimed incompatibility with every other Angular 21.x build, produced 502 peer-resolution errors under strict pnpm workspaces, and structurally blocked Angular security patches behind a full republish. Installed versions remain pinned by consuming apps and the era platform manifest; dependencies/devDependencies keep their exact pins.
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
  - @memberjunction/ng-ui-components@6.1.0-edge.1
  - @memberjunction/ng-markdown@6.1.0-edge.1
  - @memberjunction/ai-core-plus@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- Updated dependencies [b895f92]
- Updated dependencies [b895f92]
- Updated dependencies [d26e202]
  - @memberjunction/ng-ui-components@6.1.0-edge.0
  - @memberjunction/ng-markdown@6.1.0-edge.0
  - @memberjunction/ai-core-plus@6.1.0-edge.0

## 6.0.0

### Patch Changes

- @memberjunction/ai-core-plus@6.0.0
- @memberjunction/ng-markdown@6.0.0
- @memberjunction/ng-ui-components@6.0.0

## 5.51.0

### Patch Changes

- @memberjunction/ai-core-plus@5.51.0
- @memberjunction/ng-markdown@5.51.0
- @memberjunction/ng-ui-components@5.51.0

## 5.50.0

### Patch Changes

- Updated dependencies [623dfc5]
  - @memberjunction/ai-core-plus@5.50.0
  - @memberjunction/ng-markdown@5.50.0
  - @memberjunction/ng-ui-components@5.50.0

## 5.49.0

### Patch Changes

- Updated dependencies [c5e4b9e]
- Updated dependencies [b52ffa8]
  - @memberjunction/ai-core-plus@5.49.0
  - @memberjunction/ng-markdown@5.49.0
  - @memberjunction/ng-ui-components@5.49.0

## 5.48.0

### Patch Changes

- @memberjunction/ai-core-plus@5.48.0
- @memberjunction/ng-markdown@5.48.0
- @memberjunction/ng-ui-components@5.48.0

## 5.47.0

### Patch Changes

- @memberjunction/ai-core-plus@5.47.0
- @memberjunction/ng-markdown@5.47.0
- @memberjunction/ng-ui-components@5.47.0

## 5.46.0

### Patch Changes

- @memberjunction/ai-core-plus@5.46.0
- @memberjunction/ng-markdown@5.46.0
- @memberjunction/ng-ui-components@5.46.0

## 5.45.1

### Patch Changes

- Updated dependencies [572d219]
  - @memberjunction/ai-core-plus@5.45.1
  - @memberjunction/ng-markdown@5.45.1
  - @memberjunction/ng-ui-components@5.45.1

## 5.45.0

### Patch Changes

- Updated dependencies [13716e4]
- Updated dependencies [6125dcd]
- Updated dependencies [ad9f4a3]
- Updated dependencies [c1f2d3d]
  - @memberjunction/ng-ui-components@5.45.0
  - @memberjunction/ai-core-plus@5.45.0
  - @memberjunction/ng-markdown@5.45.0

## 5.44.0

### Patch Changes

- Updated dependencies [3633fbb]
- Updated dependencies [1367fbb]
- Updated dependencies [5396d90]
- Updated dependencies [f8be8a0]
- Updated dependencies [1e5e449]
- Updated dependencies [0476455]
  - @memberjunction/ai-core-plus@5.44.0
  - @memberjunction/ng-ui-components@5.44.0
  - @memberjunction/ng-markdown@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [9f6aa87]
- Updated dependencies [54183aa]
  - @memberjunction/ai-core-plus@5.43.0
  - @memberjunction/ng-ui-components@5.43.0

## 5.42.0

### Patch Changes

- Updated dependencies [313c1c5]
- Updated dependencies [256ab06]
- Updated dependencies [e7c2437]
  - @memberjunction/ng-ui-components@5.42.0
  - @memberjunction/ai-core-plus@5.42.0

## 5.41.0

### Patch Changes

- Updated dependencies [cc604aa]
- Updated dependencies [15b743b]
- Updated dependencies [a5f5472]
- Updated dependencies [4b3fb9d]
  - @memberjunction/ai-core-plus@5.41.0
  - @memberjunction/ng-ui-components@5.41.0

## 5.40.2

### Patch Changes

- @memberjunction/ai-core-plus@5.40.2
- @memberjunction/ng-ui-components@5.40.2

## 5.40.1

### Patch Changes

- @memberjunction/ai-core-plus@5.40.1
- @memberjunction/ng-ui-components@5.40.1

## 5.40.0

### Patch Changes

- @memberjunction/ai-core-plus@5.40.0
- @memberjunction/ng-ui-components@5.40.0

## 5.39.0

### Patch Changes

- Updated dependencies [bd95e83]
- Updated dependencies [3b29882]
- Updated dependencies [d1cc0ad]
  - @memberjunction/ng-ui-components@5.39.0
  - @memberjunction/ai-core-plus@5.39.0

## 5.38.0

### Patch Changes

- Updated dependencies [6b6c321]
- Updated dependencies [8bd97f3]
  - @memberjunction/ai-core-plus@5.38.0
  - @memberjunction/ng-ui-components@5.38.0

## 5.37.0

### Patch Changes

- Updated dependencies [22b775f]
  - @memberjunction/ai-core-plus@5.37.0
  - @memberjunction/ng-ui-components@5.37.0

## 5.36.0

### Patch Changes

- Updated dependencies [1c0fce9]
  - @memberjunction/ng-ui-components@5.36.0
  - @memberjunction/ai-core-plus@5.36.0

## 5.35.0

### Patch Changes

- Updated dependencies [ee380f7]
- Updated dependencies [32c4a02]
- Updated dependencies [ac4b9a5]
  - @memberjunction/ng-ui-components@5.35.0
  - @memberjunction/ai-core-plus@5.35.0

## 5.34.1

### Patch Changes

- Updated dependencies [5abf790]
  - @memberjunction/ai-core-plus@5.34.1
  - @memberjunction/ng-ui-components@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [7d8a0f9]
  - @memberjunction/ai-core-plus@5.34.0
  - @memberjunction/ng-ui-components@5.34.0

## 5.33.0

### Patch Changes

- @memberjunction/ai-core-plus@5.33.0
- @memberjunction/ng-ui-components@5.33.0

## 5.32.0

### Patch Changes

- @memberjunction/ai-core-plus@5.32.0
- @memberjunction/ng-ui-components@5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- Updated dependencies [7ed7a4b]
  - @memberjunction/ai-core-plus@5.31.0
  - @memberjunction/ng-ui-components@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ai-core-plus@5.30.1
- @memberjunction/ng-ui-components@5.30.1

## 5.30.0

### Patch Changes

- Updated dependencies [4729398]
  - @memberjunction/ai-core-plus@5.30.0
  - @memberjunction/ng-ui-components@5.30.0

## 5.29.0

### Patch Changes

- @memberjunction/ai-core-plus@5.29.0
- @memberjunction/ng-ui-components@5.29.0

## 5.28.0

### Patch Changes

- @memberjunction/ai-core-plus@5.28.0
- @memberjunction/ng-ui-components@5.28.0

## 5.27.1

### Patch Changes

- @memberjunction/ai-core-plus@5.27.1
- @memberjunction/ng-ui-components@5.27.1

## 5.27.0

### Patch Changes

- @memberjunction/ai-core-plus@5.27.0
- @memberjunction/ng-ui-components@5.27.0

## 5.26.0

### Patch Changes

- Updated dependencies [55de456]
  - @memberjunction/ng-ui-components@5.26.0
  - @memberjunction/ai-core-plus@5.26.0

## 5.25.0

### Patch Changes

- @memberjunction/ai-core-plus@5.25.0
- @memberjunction/ng-ui-components@5.25.0

## 5.24.0

### Patch Changes

- Updated dependencies [c318a0c]
  - @memberjunction/ai-core-plus@5.24.0
  - @memberjunction/ng-ui-components@5.24.0

## 5.23.0

### Patch Changes

- Updated dependencies [58af481]
- Updated dependencies [fb0c69f]
- Updated dependencies [1d1e02e]
  - @memberjunction/ng-ui-components@5.23.0
  - @memberjunction/ai-core-plus@5.23.0

## 5.22.0

### Patch Changes

- Updated dependencies [0b23772]
- Updated dependencies [cf91278]
  - @memberjunction/ai-core-plus@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [76cd2bc]
  - @memberjunction/ai-core-plus@5.21.0

## 5.20.0

### Patch Changes

- @memberjunction/ai-core-plus@5.20.0

## 5.19.0

### Patch Changes

- @memberjunction/ai-core-plus@5.19.0

## 5.18.0

### Patch Changes

- Updated dependencies [322dac6]
  - @memberjunction/ai-core-plus@5.18.0

## 5.17.0

### Patch Changes

- @memberjunction/ai-core-plus@5.17.0

## 5.16.0

### Patch Changes

- @memberjunction/ai-core-plus@5.16.0

## 5.15.0

### Patch Changes

- Updated dependencies [c3e8b94]
  - @memberjunction/ai-core-plus@5.15.0

## 5.14.0

### Patch Changes

- @memberjunction/ai-core-plus@5.14.0

## 5.13.0

### Patch Changes

- @memberjunction/ai-core-plus@5.13.0

## 5.12.0

### Patch Changes

- @memberjunction/ai-core-plus@5.12.0
