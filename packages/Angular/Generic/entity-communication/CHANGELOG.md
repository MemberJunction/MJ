# Change Log - @memberjunction/ng-entity-communications

## 6.3.0-edge.9

### Patch Changes

- Updated dependencies [86b37a2]
- Updated dependencies [de4e013]
- Updated dependencies [7b03e2c]
- Updated dependencies [91c8f10]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [d131c0f]
- Updated dependencies [45830d2]
- Updated dependencies [2f3929d]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [ca5e5af]
- Updated dependencies [e4faf5f]
- Updated dependencies [5db905b]
- Updated dependencies [68dde59]
- Updated dependencies [49c0e2c]
- Updated dependencies [4213d60]
- Updated dependencies [79e78ad]
- Updated dependencies [bb702c3]
- Updated dependencies [5c4b582]
- Updated dependencies [f60591d]
- Updated dependencies [e2e3f20]
- Updated dependencies [f343fae]
- Updated dependencies [0fc1764]
- Updated dependencies [489bca4]
- Updated dependencies [89077b6]
- Updated dependencies [d2c28ec]
- Updated dependencies [6d352bd]
- Updated dependencies [08f9c75]
- Updated dependencies [8cb6ecf]
- Updated dependencies [d9f9681]
- Updated dependencies [024dae9]
- Updated dependencies [ff885d9]
- Updated dependencies [ff750f8]
- Updated dependencies [b1ad22f]
- Updated dependencies [fdd066b]
- Updated dependencies [bf182b1]
- Updated dependencies [14c53f6]
- Updated dependencies [c9e096d]
  - @memberjunction/communication-types@6.3.0-edge.9
  - @memberjunction/core-entities@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/ng-ui-components@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/ng-shared-generic@6.3.0-edge.9
  - @memberjunction/templates-base-types@6.3.0-edge.9
  - @memberjunction/entity-communications-base@6.3.0-edge.9
  - @memberjunction/entity-communications-client@6.3.0-edge.9
  - @memberjunction/ng-base-types@6.3.0-edge.9
  - @memberjunction/ng-container-directives@6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- 66701e9: Scrub sensitive QA credentials, personal/third-party email addresses, residual real thread fixtures, and local developer home paths across shipped runtime code, onboarding prompt metadata, test fixtures, scripts, and documentation. In `@memberjunction/ng-entity-communications`, derive the preview sender address from the active provider's current user email with a neutral `sender@example.com` fallback.

### Patch Changes

- 7d98275: Migrate all 102 legacy `mjUILayer` declarations (`runtime`, `widgets`, `surface`, `shell`) to the canonical `L0`–`L5` framework-suffix taxonomy (`L0`, `L1`, `L1A`, `L1R`, `L1RN`, `L2`, `L2A`, `L3`, `L3A`, `L4A`, `L5A`, `L5R`) based on an explicit dependency and source-import audit (`scripts/audit-ui-layers.mjs` + `plans/archive/UI_LAYER_MIGRATION_TABLE.md`). Adds per-subpath `mjUILayerExports` to `@memberjunction/ui-primitives-core` and updates `UI_LAYERING_GUIDE.md`, `CLAUDE.md`, `AGENTS.md`, and Angular nested guides.
- Updated dependencies [d0ba4d4]
- Updated dependencies [52a53a7]
- Updated dependencies [407583d]
- Updated dependencies [5f43cc0]
- Updated dependencies [4839ce4]
- Updated dependencies [1b361b0]
- Updated dependencies [29a9a26]
- Updated dependencies [d4e0d79]
- Updated dependencies [6f6c2ac]
- Updated dependencies [e778978]
- Updated dependencies [3aa674d]
- Updated dependencies [e40c625]
- Updated dependencies [077e75d]
- Updated dependencies [7ac5bb1]
- Updated dependencies [2ede1b6]
- Updated dependencies [40bc8ae]
- Updated dependencies [2d639a2]
- Updated dependencies [0eed551]
- Updated dependencies [71c6988]
- Updated dependencies [7b4afd3]
- Updated dependencies [f32b2cd]
- Updated dependencies [fa1e499]
- Updated dependencies [a62e908]
- Updated dependencies [23f4e2e]
- Updated dependencies [f185101]
- Updated dependencies [e46f23a]
- Updated dependencies [f6f497a]
- Updated dependencies [6588fbe]
- Updated dependencies [c83d105]
- Updated dependencies [bdff0b8]
- Updated dependencies [53de261]
- Updated dependencies [e8b98e6]
- Updated dependencies [2da739a]
- Updated dependencies [93dde1b]
- Updated dependencies [4af179c]
- Updated dependencies [0e177fd]
- Updated dependencies [eb48f51]
- Updated dependencies [5b4b46c]
- Updated dependencies [3a6128e]
- Updated dependencies [c31fdd7]
- Updated dependencies [85a5a81]
- Updated dependencies [424f1c8]
- Updated dependencies [71607a5]
- Updated dependencies [c14f0dd]
- Updated dependencies [302ac42]
- Updated dependencies [45b5871]
- Updated dependencies [7f52fcb]
- Updated dependencies [07f701b]
- Updated dependencies [e7e0848]
- Updated dependencies [ab6c3ca]
- Updated dependencies [ce90e62]
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [4a01865]
- Updated dependencies [27113b0]
- Updated dependencies [8d4c404]
- Updated dependencies [326b44a]
- Updated dependencies [9be51bb]
- Updated dependencies [cd5a96a]
- Updated dependencies [788fd55]
- Updated dependencies [cc3d62a]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [fd45e9d]
- Updated dependencies [e0e6006]
- Updated dependencies [5460078]
- Updated dependencies [5695bf3]
- Updated dependencies [b801051]
- Updated dependencies [a7c4ce5]
- Updated dependencies [9400d64]
- Updated dependencies [c0e888f]
- Updated dependencies [02ec209]
- Updated dependencies [9b5b044]
- Updated dependencies [05c4a9f]
- Updated dependencies [a9aeb09]
- Updated dependencies [e0b6b7c]
- Updated dependencies [86708c2]
- Updated dependencies [7d98275]
- Updated dependencies [e041051]
- Updated dependencies [22a2db3]
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/core-entities@6.3.0-edge.8
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/ng-base-types@6.3.0-edge.8
  - @memberjunction/communication-types@6.3.0-edge.8
  - @memberjunction/ng-ui-components@6.3.0-edge.8
  - @memberjunction/ng-shared-generic@6.3.0-edge.8
  - @memberjunction/ng-container-directives@6.3.0-edge.8
  - @memberjunction/entity-communications-base@6.3.0-edge.8
  - @memberjunction/entity-communications-client@6.3.0-edge.8
  - @memberjunction/templates-base-types@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [a9792ef]
- Updated dependencies [1670552]
- Updated dependencies [602d647]
- Updated dependencies [64cfd03]
- Updated dependencies [4d21f51]
- Updated dependencies [e6e8007]
- Updated dependencies [fa8f4e4]
- Updated dependencies [22fe5de]
- Updated dependencies [ab2d896]
- Updated dependencies [1e799b1]
- Updated dependencies [735d927]
- Updated dependencies [931edf2]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [1056b62]
- Updated dependencies [e75317f]
- Updated dependencies [44f9588]
- Updated dependencies [6365e92]
- Updated dependencies [fd477ef]
- Updated dependencies [93c5def]
- Updated dependencies [cefd3c7]
- Updated dependencies [7a6fce5]
- Updated dependencies [7416ce8]
- Updated dependencies [66f3be5]
- Updated dependencies [19cfc3a]
- Updated dependencies [9289779]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [bdedecb]
- Updated dependencies [f1a0831]
- Updated dependencies [3c97651]
- Updated dependencies [a8a7f80]
- Updated dependencies [a6f9b2d]
- Updated dependencies [786c6fe]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [e2c3f43]
- Updated dependencies [ae3ac16]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [65c2745]
- Updated dependencies [4c12d95]
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/ng-ui-components@6.3.0-edge.7
  - @memberjunction/communication-types@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/ng-shared-generic@6.3.0-edge.7
  - @memberjunction/ng-base-types@6.3.0-edge.7
  - @memberjunction/ng-container-directives@6.3.0-edge.7
  - @memberjunction/entity-communications-base@6.3.0-edge.7
  - @memberjunction/entity-communications-client@6.3.0-edge.7
  - @memberjunction/templates-base-types@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [9455f9c]
- Updated dependencies [8ba47da]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [4763f00]
- Updated dependencies [f0507b7]
- Updated dependencies [303c70b]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [bcdf4ca]
- Updated dependencies [efc5416]
- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [77c7987]
- Updated dependencies [83a7e6a]
- Updated dependencies [0c72686]
- Updated dependencies [5305047]
- Updated dependencies [daf4f82]
- Updated dependencies [1d34911]
- Updated dependencies [b1f263f]
  - @memberjunction/core@6.3.0-edge.6
  - @memberjunction/core-entities@6.3.0-edge.6
  - @memberjunction/communication-types@6.3.0-edge.6
  - @memberjunction/ng-ui-components@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/ng-base-types@6.3.0-edge.6
  - @memberjunction/ng-container-directives@6.3.0-edge.6
  - @memberjunction/ng-shared-generic@6.3.0-edge.6
  - @memberjunction/entity-communications-base@6.3.0-edge.6
  - @memberjunction/entity-communications-client@6.3.0-edge.6
  - @memberjunction/templates-base-types@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- Updated dependencies [d1ee189]
- Updated dependencies [0d6674c]
- Updated dependencies [cdbe74b]
- Updated dependencies [eab6c5c]
- Updated dependencies [7bb2acf]
- Updated dependencies [c3d8b49]
- Updated dependencies [8d98e72]
- Updated dependencies [583550d]
- Updated dependencies [8bd7a1d]
- Updated dependencies [0dff249]
- Updated dependencies [1084584]
- Updated dependencies [8032d59]
- Updated dependencies [26f4e93]
- Updated dependencies [b2d3c8e]
- Updated dependencies [f1a1e37]
- Updated dependencies [a49cb28]
- Updated dependencies [57852d7]
- Updated dependencies [1ec9030]
- Updated dependencies [ff4f26e]
- Updated dependencies [30e7f45]
- Updated dependencies [c61bb75]
- Updated dependencies [7ef1ce4]
- Updated dependencies [f683a69]
- Updated dependencies [e8ca954]
- Updated dependencies [e566359]
- Updated dependencies [f06203a]
- Updated dependencies [d445f8c]
- Updated dependencies [7ba0ca6]
- Updated dependencies [c72a3e3]
- Updated dependencies [8ac2001]
- Updated dependencies [3d22d7c]
- Updated dependencies [5623123]
- Updated dependencies [ed2e38b]
- Updated dependencies [529da2b]
- Updated dependencies [57852d7]
- Updated dependencies [20fe755]
- Updated dependencies [57852d7]
- Updated dependencies [8894a30]
  - @memberjunction/core@6.3.0-edge.5
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/communication-types@6.3.0-edge.5
  - @memberjunction/core-entities@6.3.0-edge.5
  - @memberjunction/entity-communications-base@6.3.0-edge.5
  - @memberjunction/ng-ui-components@6.3.0-edge.5
  - @memberjunction/ng-base-types@6.3.0-edge.5
  - @memberjunction/ng-container-directives@6.3.0-edge.5
  - @memberjunction/ng-shared-generic@6.3.0-edge.5
  - @memberjunction/entity-communications-client@6.3.0-edge.5
  - @memberjunction/templates-base-types@6.3.0-edge.5

## 6.3.0-edge.4

### Patch Changes

- Updated dependencies [7df23fc]
- Updated dependencies [5ef6e11]
- Updated dependencies [7bbef32]
- Updated dependencies [5a7e203]
- Updated dependencies [b1d94ee]
- Updated dependencies [2206a9d]
- Updated dependencies [e0a9b18]
- Updated dependencies [89d161b]
- Updated dependencies [63a0a01]
- Updated dependencies [44c3aa4]
- Updated dependencies [2ae81c7]
- Updated dependencies [d9e5bb0]
- Updated dependencies [432accc]
- Updated dependencies [029bb81]
- Updated dependencies [8600c9c]
- Updated dependencies [24fdcd5]
- Updated dependencies [1b0908b]
- Updated dependencies [0d74614]
- Updated dependencies [27ecc39]
- Updated dependencies [e75d0be]
- Updated dependencies [825c48c]
- Updated dependencies [9ccfb50]
- Updated dependencies [f7bacaf]
- Updated dependencies [9c7c6f9]
- Updated dependencies [8d49a6c]
- Updated dependencies [8953400]
- Updated dependencies [879b310]
- Updated dependencies [05b3c73]
- Updated dependencies [23f0b1d]
- Updated dependencies [dbba158]
- Updated dependencies [8092e61]
- Updated dependencies [67d5c39]
- Updated dependencies [6e30e7a]
- Updated dependencies [2226ab6]
- Updated dependencies [eb9ec88]
- Updated dependencies [480934f]
- Updated dependencies [c42ab64]
- Updated dependencies [1cab9bb]
- Updated dependencies [145b3d3]
- Updated dependencies [5dbb9bf]
- Updated dependencies [d0fb2e8]
- Updated dependencies [e384333]
- Updated dependencies [b122654]
- Updated dependencies [d764d60]
- Updated dependencies [5553c61]
- Updated dependencies [87241a9]
- Updated dependencies [6c35549]
- Updated dependencies [b770f6c]
- Updated dependencies [7394157]
- Updated dependencies [8a333a1]
- Updated dependencies [6f3880c]
- Updated dependencies [01848f5]
- Updated dependencies [41f9a49]
- Updated dependencies [1aa7a89]
- Updated dependencies [31b3b9c]
- Updated dependencies [2e2c80e]
- Updated dependencies [14efaa9]
- Updated dependencies [a6ae336]
- Updated dependencies [8c7acb8]
- Updated dependencies [de0e568]
- Updated dependencies [f0e2e42]
- Updated dependencies [312ea76]
- Updated dependencies [1b9337e]
- Updated dependencies [f208eb1]
- Updated dependencies [311bca9]
- Updated dependencies [8e8b713]
- Updated dependencies [8b89d4c]
- Updated dependencies [35a7a9b]
- Updated dependencies [cb62cb6]
- Updated dependencies [68b4778]
- Updated dependencies [f0cea80]
- Updated dependencies [8755efd]
- Updated dependencies [b063e05]
- Updated dependencies [10e23d3]
- Updated dependencies [e7dcc1d]
- Updated dependencies [611f4a4]
- Updated dependencies [8d1a878]
- Updated dependencies [9745fa2]
- Updated dependencies [25291eb]
- Updated dependencies [8713092]
- Updated dependencies [272c84c]
- Updated dependencies [29f39b5]
- Updated dependencies [569a39a]
- Updated dependencies [eed908a]
- Updated dependencies [4ba07bc]
- Updated dependencies [7f8082b]
- Updated dependencies [286b142]
- Updated dependencies [35eb436]
- Updated dependencies [aec9c43]
- Updated dependencies [0cea10e]
- Updated dependencies [d2c20d6]
- Updated dependencies [33cdef4]
- Updated dependencies [f58e880]
- Updated dependencies [87c7784]
- Updated dependencies [7ae044e]
- Updated dependencies [b9cb4a1]
- Updated dependencies [b3f7d63]
- Updated dependencies [f4d0a03]
- Updated dependencies [bf49056]
- Updated dependencies [3ffb4e4]
- Updated dependencies [93c92f6]
- Updated dependencies [4abeff5]
  - @memberjunction/core@6.3.0-edge.4
  - @memberjunction/core-entities@6.3.0-edge.4
  - @memberjunction/communication-types@6.3.0-edge.4
  - @memberjunction/ng-ui-components@6.3.0-edge.4
  - @memberjunction/ng-shared-generic@6.3.0-edge.4
  - @memberjunction/ng-base-types@6.3.0-edge.4
  - @memberjunction/ng-container-directives@6.3.0-edge.4
  - @memberjunction/entity-communications-base@6.3.0-edge.4
  - @memberjunction/entity-communications-client@6.3.0-edge.4
  - @memberjunction/templates-base-types@6.3.0-edge.4
  - @memberjunction/global@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- Updated dependencies [574531f]
- Updated dependencies [a7b17a7]
- Updated dependencies [00cb061]
- Updated dependencies [1be3deb]
- Updated dependencies [f1c190c]
- Updated dependencies [bed80a1]
- Updated dependencies [e7a45da]
- Updated dependencies [0dafd1c]
- Updated dependencies [3a1d657]
- Updated dependencies [3d45d8d]
- Updated dependencies [c1bcf3e]
- Updated dependencies [27fb947]
- Updated dependencies [082de8a]
- Updated dependencies [c0a0ef2]
- Updated dependencies [ee1eeae]
- Updated dependencies [313d7a2]
- Updated dependencies [8b16556]
- Updated dependencies [0c36252]
- Updated dependencies [290aa17]
- Updated dependencies [a944b44]
- Updated dependencies [77de7d0]
- Updated dependencies [be86b49]
- Updated dependencies [f386d68]
- Updated dependencies [b628e28]
- Updated dependencies [44fb6a6]
- Updated dependencies [71817de]
- Updated dependencies [497b754]
- Updated dependencies [619fbbd]
- Updated dependencies [09041a8]
  - @memberjunction/core-entities@6.3.0-edge.3
  - @memberjunction/core@6.3.0-edge.3
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/ng-base-types@6.3.0-edge.3
  - @memberjunction/ng-shared-generic@6.3.0-edge.3
  - @memberjunction/communication-types@6.3.0-edge.3
  - @memberjunction/entity-communications-base@6.3.0-edge.3
  - @memberjunction/entity-communications-client@6.3.0-edge.3
  - @memberjunction/templates-base-types@6.3.0-edge.3
  - @memberjunction/ng-container-directives@6.3.0-edge.3
  - @memberjunction/ng-ui-components@6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- Updated dependencies [4d51997]
- Updated dependencies [c6b3913]
- Updated dependencies [f41ea95]
- Updated dependencies [0360f3f]
- Updated dependencies [3c70bf7]
- Updated dependencies [2f41586]
- Updated dependencies [03e803d]
- Updated dependencies [30460b0]
- Updated dependencies [4fe5106]
- Updated dependencies [cd98580]
- Updated dependencies [916fe91]
- Updated dependencies [d7a630c]
- Updated dependencies [d7a630c]
- Updated dependencies [3c2a521]
- Updated dependencies [dfc0449]
- Updated dependencies [2122c07]
- Updated dependencies [0711e70]
- Updated dependencies [90174df]
- Updated dependencies [29f6a8b]
- Updated dependencies [c799eea]
- Updated dependencies [a1ed57b]
- Updated dependencies [4feb8ad]
- Updated dependencies [d7a630c]
- Updated dependencies [59afb5f]
- Updated dependencies [9499d4b]
- Updated dependencies [d635ec5]
- Updated dependencies [6e740d7]
- Updated dependencies [5f514f2]
- Updated dependencies [3d5adab]
- Updated dependencies [9471265]
- Updated dependencies [d529e66]
- Updated dependencies [942e220]
- Updated dependencies [62f6560]
- Updated dependencies [346795c]
- Updated dependencies [6d26f4f]
- Updated dependencies [a5dbc84]
- Updated dependencies [c63e493]
- Updated dependencies [96bf010]
- Updated dependencies [b7ee801]
- Updated dependencies [193d979]
- Updated dependencies [49a5866]
- Updated dependencies [66258b1]
- Updated dependencies [375f9f1]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
  - @memberjunction/core-entities@6.3.0-edge.2
  - @memberjunction/core@6.3.0-edge.2
  - @memberjunction/communication-types@6.3.0-edge.2
  - @memberjunction/entity-communications-base@6.3.0-edge.2
  - @memberjunction/global@6.3.0-edge.2
  - @memberjunction/ng-ui-components@6.3.0-edge.2
  - @memberjunction/ng-shared-generic@6.3.0-edge.2
  - @memberjunction/ng-base-types@6.3.0-edge.2
  - @memberjunction/entity-communications-client@6.3.0-edge.2
  - @memberjunction/templates-base-types@6.3.0-edge.2
  - @memberjunction/ng-container-directives@6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- Updated dependencies [13a71da]
- Updated dependencies [d4350c0]
- Updated dependencies [2f64a46]
- Updated dependencies [e5a392f]
- Updated dependencies [5c0fba9]
- Updated dependencies [2d938cf]
- Updated dependencies [2006748]
- Updated dependencies [7a3333e]
- Updated dependencies [0f4d357]
- Updated dependencies [1351528]
- Updated dependencies [3abebb3]
- Updated dependencies [4ba5642]
- Updated dependencies [44b885a]
- Updated dependencies [e768fd4]
- Updated dependencies [e912249]
- Updated dependencies [acd082e]
- Updated dependencies [e73f729]
- Updated dependencies [7b84db6]
- Updated dependencies [8c2b0d0]
- Updated dependencies [c5a5197]
- Updated dependencies [8c2b0d0]
- Updated dependencies [0fdcb51]
- Updated dependencies [880a114]
- Updated dependencies [fa811cc]
- Updated dependencies [bc39181]
- Updated dependencies [09cdf29]
- Updated dependencies [1f24d8a]
- Updated dependencies [c51c6f3]
- Updated dependencies [35bffba]
- Updated dependencies [86326f2]
- Updated dependencies [a9e640a]
- Updated dependencies [46173bd]
- Updated dependencies [4262206]
- Updated dependencies [f53f828]
- Updated dependencies [2b4969f]
- Updated dependencies [dc30912]
- Updated dependencies [d1bf1c9]
- Updated dependencies [0af123e]
- Updated dependencies [cdcbfd1]
- Updated dependencies [05100bd]
- Updated dependencies [fff3a52]
- Updated dependencies [f5ccd44]
- Updated dependencies [38ca94f]
- Updated dependencies [6ea73e6]
- Updated dependencies [7ad8b8a]
- Updated dependencies [1197598]
- Updated dependencies [44f7869]
- Updated dependencies [ce32cbf]
- Updated dependencies [64cc6f4]
- Updated dependencies [7747b73]
- Updated dependencies [3e9d745]
- Updated dependencies [687393c]
  - @memberjunction/communication-types@6.3.0-edge.1
  - @memberjunction/core@6.3.0-edge.1
  - @memberjunction/core-entities@6.3.0-edge.1
  - @memberjunction/global@6.3.0-edge.1
  - @memberjunction/ng-shared-generic@6.3.0-edge.1
  - @memberjunction/entity-communications-base@6.3.0-edge.1
  - @memberjunction/entity-communications-client@6.3.0-edge.1
  - @memberjunction/ng-base-types@6.3.0-edge.1
  - @memberjunction/ng-container-directives@6.3.0-edge.1
  - @memberjunction/templates-base-types@6.3.0-edge.1
  - @memberjunction/ng-ui-components@6.3.0-edge.1

## 6.3.0-edge.0

### Patch Changes

- 4884a47: Finish the Kendo removal: no Kendo references remain in shipped code, templates, package metadata, or live docs. One stylesheet is deliberately left alone: `explorer-app/src/lib/styles/_common.scss` keeps 12 dead `.k-*` rules because it also defines the legacy `.mj-btn` block, which `check:ui-buttons` grades the moment the file is touched; that block's removal is a separate migration.

  Kendo was already gone from the dependency graph — zero `@progress/kendo*` entries in any `package.json`, zero TypeScript imports. What was left was residue, and some of it was not inert:

  **Dead code and styles removed**
  - 82 `.k-*` CSS rules across 21 files. Nothing has defined those classes since the removal, so every one of them was a no-op.
  - `li.k-drawer-item.k-level-0` was still being queried in `MJExplorerAppComponent` and `InitializationService` to auto-select the first nav item when landing on `/`. The Kendo Drawer is long gone, so `querySelector` returned null and the branch did nothing — removing it is a runtime no-op. **If landing on `/` should select the first nav item, that behaviour needs reimplementing against the current shell nav; it has been silently absent since the removal.**
  - `dialog.service.ts.bak` (dead backup importing `@progress/kendo-angular-dialog`) deleted.
  - `kendo-ui-license.txt` dropped from `DistributionAssembler`'s Angular ignore list, and its now-meaningless assertion retargeted in the test.

  **Broken templates fixed** — three components still applied Kendo utility classes that no longer resolve:
  - `add-item.component` — `k-actions k-actions-end` was supplying the footer's flex row, so `.customBtn button { flex: 1 }` had no flex container. `.popup-actions` now provides it.
  - `delete-item.component` — `k-m-7.5 k-text-center` were Kendo spacing/alignment utilities (30px margin, centered) whose theme CSS left with the removal, so the confirmation copy had been rendering unstyled. Replaced with a real `.confirm-message` class.
  - `add-item` and `ng-data-context-dialog` each carried a `<div class="k-overlay">` backdrop. `mj-window` deliberately has no backdrop, so these are now unstyled empty divs — **deleted, which means both dialogs currently render with no backdrop.** Restoring one is a UX call, not a cleanup.

  **Filter payload is MJ's own type**
  `FilterOperator` / `FilterLogic` / `FilterDescriptor` / `CompositeFilterDescriptor` and their guards were already defined in `@memberjunction/core` (`generic/filters/filter.types.ts`) — `ng-filter-builder` carried a byte-equivalent duplicate set and re-exported it. The duplicate is gone; the builder and `ng-entity-viewer` import the shapes from core, and the builder exports only its own UI types.

  **API surface change (`@memberjunction/ng-filter-builder`)**: `FilterOperator`, `FilterLogic`, `FilterDescriptor`, `CompositeFilterDescriptor`, `IsCompositeFilter` and `IsSimpleFilter` are no longer re-exported. Import them from `@memberjunction/core` instead. This aligns with the repo's no-cross-package-re-exports rule.

  **Docs and comments** — 33 package READMEs listed `@progress/kendo-angular-*` packages as live dependencies (they aren't) and drew Kendo components in their mermaid diagrams; `packages/Angular/CLAUDE.md`, four guides, and ~55 source comments referenced Kendo as though it were still present. All rewritten to describe what the code actually uses.

  Historical records are deliberately untouched: `plans/`, CHANGELOGs, and dated retrospectives (`FINAL_REPORT.md`, `PIXEL_PERFECT_COMPLETE.md`, `USER_MENU_PROPOSAL.md`, timeline `PRD.md` version history) still mention Kendo, because they are records of when it was there.

- Updated dependencies [62eca59]
- Updated dependencies [4d2c52d]
- Updated dependencies [7ed32af]
- Updated dependencies [567d7b9]
- Updated dependencies [c07f654]
- Updated dependencies [9ec4dce]
- Updated dependencies [0d484c2]
- Updated dependencies [03bb8b6]
- Updated dependencies [a01e840]
- Updated dependencies [6555a44]
- Updated dependencies [0ebebfe]
- Updated dependencies [1b282a0]
- Updated dependencies [9eb002d]
- Updated dependencies [1dd1af1]
- Updated dependencies [87ac205]
- Updated dependencies [18bb8fa]
- Updated dependencies [6049806]
- Updated dependencies [63636e0]
- Updated dependencies [abb285b]
- Updated dependencies [4884a47]
- Updated dependencies [5c3d369]
- Updated dependencies [b2789ee]
- Updated dependencies [31cc053]
- Updated dependencies [2641e47]
- Updated dependencies [b332459]
- Updated dependencies [100b9c2]
- Updated dependencies [6bd8271]
- Updated dependencies [6fd9fb7]
- Updated dependencies [70b5e38]
- Updated dependencies [28cec7d]
- Updated dependencies [b68d388]
- Updated dependencies [5c4fa7c]
- Updated dependencies [8c3c8a4]
- Updated dependencies [fbbc06a]
- Updated dependencies [7ace3ee]
- Updated dependencies [2b349b9]
- Updated dependencies [d87bb40]
- Updated dependencies [c889b72]
  - @memberjunction/core@6.3.0-edge.0
  - @memberjunction/core-entities@6.3.0-edge.0
  - @memberjunction/global@6.3.0-edge.0
  - @memberjunction/ng-ui-components@6.3.0-edge.0
  - @memberjunction/ng-container-directives@6.3.0-edge.0
  - @memberjunction/ng-base-types@6.3.0-edge.0
  - @memberjunction/ng-shared-generic@6.3.0-edge.0
  - @memberjunction/communication-types@6.3.0-edge.0
  - @memberjunction/entity-communications-base@6.3.0-edge.0
  - @memberjunction/entity-communications-client@6.3.0-edge.0
  - @memberjunction/templates-base-types@6.3.0-edge.0

## 6.2.0

### Patch Changes

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

- Updated dependencies [0d81c53]
- Updated dependencies [1419ba7]
- Updated dependencies [a709bb6]
- Updated dependencies [39b35f1]
- Updated dependencies [e97d95c]
- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [a50948e]
- Updated dependencies [2552b1e]
- Updated dependencies [25bb295]
- Updated dependencies [432cb73]
- Updated dependencies [3080e83]
- Updated dependencies [4c6a28b]
- Updated dependencies [c93c0f8]
- Updated dependencies [6c36fb6]
- Updated dependencies [0eeb89d]
- Updated dependencies [ecf36eb]
- Updated dependencies [cc36de5]
- Updated dependencies [9cb815b]
- Updated dependencies [709de1a]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [1d6e3e8]
- Updated dependencies [d2db108]
- Updated dependencies [dfe40a4]
- Updated dependencies [d43d86e]
- Updated dependencies [b5955fb]
- Updated dependencies [d538c14]
- Updated dependencies [a3539d2]
- Updated dependencies [db39145]
- Updated dependencies [41274aa]
- Updated dependencies [f7a43b2]
- Updated dependencies [0581392]
- Updated dependencies [91cba84]
- Updated dependencies [b14c72f]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [c671f85]
- Updated dependencies [49f26d9]
- Updated dependencies [5e4205c]
- Updated dependencies [7be1684]
- Updated dependencies [21f9e15]
- Updated dependencies [1090caa]
- Updated dependencies [c8c48e1]
- Updated dependencies [f2248d5]
- Updated dependencies [81aea34]
- Updated dependencies [7384dd6]
- Updated dependencies [6849b00]
- Updated dependencies [67f6c85]
- Updated dependencies [ac9b00b]
- Updated dependencies [eb3a8d3]
- Updated dependencies [5465489]
- Updated dependencies [3bace5a]
- Updated dependencies [88e6902]
- Updated dependencies [83486cf]
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [f4cd5fb]
- Updated dependencies [e1fd4c1]
- Updated dependencies [4248fb3]
- Updated dependencies [e1dd673]
- Updated dependencies [d29b5c2]
- Updated dependencies [59e32e0]
- Updated dependencies [8b62f8c]
- Updated dependencies [d122a41]
- Updated dependencies [490cd8d]
- Updated dependencies [0a7c255]
- Updated dependencies [0adaf76]
- Updated dependencies [0ff7523]
- Updated dependencies [d86bcbc]
- Updated dependencies [307da67]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [5f0baf7]
- Updated dependencies [f65fec7]
- Updated dependencies [ef43cf3]
- Updated dependencies [6e6e3f1]
- Updated dependencies [9b5b489]
- Updated dependencies [cb205de]
- Updated dependencies [b44c7cf]
- Updated dependencies [0c634ba]
- Updated dependencies [a6f8c1c]
- Updated dependencies [56d7614]
- Updated dependencies [223669e]
- Updated dependencies [683f652]
- Updated dependencies [914e6ff]
- Updated dependencies [a8be410]
- Updated dependencies [7316ac3]
- Updated dependencies [2274f42]
- Updated dependencies [9ce7cf4]
- Updated dependencies [0fb3649]
- Updated dependencies [131f3c4]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [705ab4e]
- Updated dependencies [a7da50b]
- Updated dependencies [0f04590]
- Updated dependencies [5fed75a]
- Updated dependencies [4c0eaec]
- Updated dependencies [e225ece]
- Updated dependencies [1cb1d52]
- Updated dependencies [f26084f]
- Updated dependencies [db39145]
- Updated dependencies [f48dffc]
- Updated dependencies [41c2c08]
- Updated dependencies [630bb88]
- Updated dependencies [e69634e]
- Updated dependencies [6779eed]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [29b6ec3]
- Updated dependencies [44faf83]
- Updated dependencies [17cc774]
- Updated dependencies [dae1d31]
- Updated dependencies [bfd67c6]
- Updated dependencies [80905a1]
- Updated dependencies [4c97994]
- Updated dependencies [397ae9a]
- Updated dependencies [08b3d7b]
- Updated dependencies [7e72c86]
- Updated dependencies [a17a228]
- Updated dependencies [6b08ebf]
- Updated dependencies [5fed75a]
- Updated dependencies [ee1f0d9]
- Updated dependencies [ce758af]
- Updated dependencies [89a5b59]
- Updated dependencies [1ea4085]
- Updated dependencies [aee2d53]
- Updated dependencies [5e1e343]
- Updated dependencies [8420f36]
- Updated dependencies [4ef13d6]
- Updated dependencies [25f7b82]
- Updated dependencies [8b90b41]
- Updated dependencies [104125c]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [db4e210]
- Updated dependencies [d296edd]
- Updated dependencies [66fd011]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [509d2aa]
- Updated dependencies [68f5c01]
- Updated dependencies [196160a]
- Updated dependencies [5513c2a]
- Updated dependencies [90829e3]
- Updated dependencies [5986939]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [8c120db]
- Updated dependencies [9a2d7cc]
- Updated dependencies [3ab85f9]
- Updated dependencies [aac148b]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [36a3f9e]
- Updated dependencies [539dfe3]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [920bef8]
- Updated dependencies [60bd774]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [ac18db8]
- Updated dependencies [35da130]
- Updated dependencies [5b41d48]
- Updated dependencies [4b9542c]
- Updated dependencies [28c92e0]
- Updated dependencies [5f707d1]
- Updated dependencies [369e229]
- Updated dependencies [ba00ac7]
- Updated dependencies [8a5d2c0]
- Updated dependencies [d13cf6b]
- Updated dependencies [aca4317]
- Updated dependencies [d52f9ba]
- Updated dependencies [ec97ad4]
- Updated dependencies [0e5a4cd]
- Updated dependencies [291485d]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [718b01c]
- Updated dependencies [e7b2ebc]
- Updated dependencies [e0cf9ed]
- Updated dependencies [da449bb]
- Updated dependencies [57fea6a]
- Updated dependencies [374b1a4]
- Updated dependencies [2c590b0]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
- Updated dependencies [2854a2e]
- Updated dependencies [b0b2cc9]
- Updated dependencies [dc38250]
- Updated dependencies [49e0bd8]
  - @memberjunction/core-entities@6.2.0
  - @memberjunction/global@6.2.0
  - @memberjunction/core@6.2.0
  - @memberjunction/ng-shared-generic@6.2.0
  - @memberjunction/communication-types@6.2.0
  - @memberjunction/ng-ui-components@6.2.0
  - @memberjunction/templates-base-types@6.2.0
  - @memberjunction/entity-communications-base@6.2.0
  - @memberjunction/ng-container-directives@6.2.0
  - @memberjunction/ng-base-types@6.2.0
  - @memberjunction/entity-communications-client@6.2.0

## 6.2.0-edge.8

### Patch Changes

- Updated dependencies [6c36fb6]
- Updated dependencies [9cb815b]
- Updated dependencies [d2db108]
- Updated dependencies [c671f85]
- Updated dependencies [6849b00]
- Updated dependencies [59e32e0]
- Updated dependencies [5f0baf7]
- Updated dependencies [a6f8c1c]
- Updated dependencies [56d7614]
- Updated dependencies [9ce7cf4]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [e69634e]
- Updated dependencies [539dfe3]
- Updated dependencies [ac18db8]
  - @memberjunction/core@6.2.0-edge.8
  - @memberjunction/core-entities@6.2.0-edge.8
  - @memberjunction/global@6.2.0-edge.8
  - @memberjunction/ng-base-types@6.2.0-edge.8
  - @memberjunction/ng-container-directives@6.2.0-edge.8
  - @memberjunction/ng-shared-generic@6.2.0-edge.8
  - @memberjunction/communication-types@6.2.0-edge.8
  - @memberjunction/entity-communications-base@6.2.0-edge.8
  - @memberjunction/entity-communications-client@6.2.0-edge.8
  - @memberjunction/templates-base-types@6.2.0-edge.8
  - @memberjunction/ng-ui-components@6.2.0-edge.8

## 6.2.0-edge.7

### Patch Changes

- Updated dependencies [1419ba7]
- Updated dependencies [c93c0f8]
- Updated dependencies [ecf36eb]
- Updated dependencies [91cba84]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [c8c48e1]
- Updated dependencies [3bace5a]
- Updated dependencies [f4cd5fb]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [f65fec7]
- Updated dependencies [0fb3649]
- Updated dependencies [4c0eaec]
- Updated dependencies [6779eed]
- Updated dependencies [397ae9a]
- Updated dependencies [89a5b59]
- Updated dependencies [4ef13d6]
- Updated dependencies [8b90b41]
- Updated dependencies [509d2aa]
- Updated dependencies [9a2d7cc]
- Updated dependencies [36a3f9e]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [aca4317]
- Updated dependencies [da449bb]
- Updated dependencies [b0b2cc9]
  - @memberjunction/global@6.2.0-edge.7
  - @memberjunction/core-entities@6.2.0-edge.7
  - @memberjunction/core@6.2.0-edge.7
  - @memberjunction/templates-base-types@6.2.0-edge.7
  - @memberjunction/ng-shared-generic@6.2.0-edge.7
  - @memberjunction/ng-base-types@6.2.0-edge.7
  - @memberjunction/ng-container-directives@6.2.0-edge.7
  - @memberjunction/communication-types@6.2.0-edge.7
  - @memberjunction/entity-communications-base@6.2.0-edge.7
  - @memberjunction/entity-communications-client@6.2.0-edge.7
  - @memberjunction/ng-ui-components@6.2.0-edge.7

## 6.2.0-edge.6

### Patch Changes

- Updated dependencies [4c6a28b]
- Updated dependencies [cc36de5]
- Updated dependencies [709de1a]
- Updated dependencies [d43d86e]
- Updated dependencies [b5955fb]
- Updated dependencies [d538c14]
- Updated dependencies [f7a43b2]
- Updated dependencies [0581392]
- Updated dependencies [1090caa]
- Updated dependencies [f2248d5]
- Updated dependencies [0ff7523]
- Updated dependencies [cb205de]
- Updated dependencies [914e6ff]
- Updated dependencies [f26084f]
- Updated dependencies [dae1d31]
- Updated dependencies [4c97994]
- Updated dependencies [db4e210]
- Updated dependencies [d296edd]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [68f5c01]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [5b41d48]
- Updated dependencies [291485d]
- Updated dependencies [718b01c]
- Updated dependencies [374b1a4]
  - @memberjunction/core-entities@6.2.0-edge.6
  - @memberjunction/core@6.2.0-edge.6
  - @memberjunction/global@6.2.0-edge.6
  - @memberjunction/ng-shared-generic@6.2.0-edge.6
  - @memberjunction/communication-types@6.2.0-edge.6
  - @memberjunction/ng-ui-components@6.2.0-edge.6
  - @memberjunction/entity-communications-base@6.2.0-edge.6
  - @memberjunction/templates-base-types@6.2.0-edge.6
  - @memberjunction/ng-base-types@6.2.0-edge.6
  - @memberjunction/entity-communications-client@6.2.0-edge.6
  - @memberjunction/ng-container-directives@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- Updated dependencies [0d81c53]
- Updated dependencies [39b35f1]
- Updated dependencies [3080e83]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [db39145]
- Updated dependencies [b14c72f]
- Updated dependencies [5e4205c]
- Updated dependencies [81aea34]
- Updated dependencies [ac9b00b]
- Updated dependencies [5465489]
- Updated dependencies [83486cf]
- Updated dependencies [d29b5c2]
- Updated dependencies [8b62f8c]
- Updated dependencies [0c634ba]
- Updated dependencies [223669e]
- Updated dependencies [2274f42]
- Updated dependencies [5fed75a]
- Updated dependencies [1cb1d52]
- Updated dependencies [db39145]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [7e72c86]
- Updated dependencies [5fed75a]
- Updated dependencies [ce758af]
- Updated dependencies [8420f36]
- Updated dependencies [8c120db]
- Updated dependencies [3ab85f9]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [5f707d1]
- Updated dependencies [dc38250]
  - @memberjunction/core-entities@6.2.0-edge.5
  - @memberjunction/core@6.2.0-edge.5
  - @memberjunction/communication-types@6.2.0-edge.5
  - @memberjunction/global@6.2.0-edge.5
  - @memberjunction/ng-shared-generic@6.2.0-edge.5
  - @memberjunction/ng-ui-components@6.2.0-edge.5
  - @memberjunction/templates-base-types@6.2.0-edge.5
  - @memberjunction/ng-base-types@6.2.0-edge.5
  - @memberjunction/entity-communications-base@6.2.0-edge.5
  - @memberjunction/entity-communications-client@6.2.0-edge.5
  - @memberjunction/ng-container-directives@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- Updated dependencies [a709bb6]
- Updated dependencies [432cb73]
- Updated dependencies [1d6e3e8]
- Updated dependencies [49f26d9]
- Updated dependencies [7384dd6]
- Updated dependencies [88e6902]
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [490cd8d]
- Updated dependencies [0a7c255]
- Updated dependencies [d86bcbc]
- Updated dependencies [7316ac3]
- Updated dependencies [08b3d7b]
- Updated dependencies [1ea4085]
- Updated dependencies [aee2d53]
- Updated dependencies [5e1e343]
- Updated dependencies [25f7b82]
- Updated dependencies [90829e3]
- Updated dependencies [aac148b]
- Updated dependencies [d52f9ba]
- Updated dependencies [0e5a4cd]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [e7b2ebc]
- Updated dependencies [e0cf9ed]
- Updated dependencies [57fea6a]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
  - @memberjunction/core-entities@6.2.0-edge.4
  - @memberjunction/core@6.2.0-edge.4
  - @memberjunction/ng-shared-generic@6.2.0-edge.4
  - @memberjunction/ng-ui-components@6.2.0-edge.4
  - @memberjunction/templates-base-types@6.2.0-edge.4
  - @memberjunction/global@6.2.0-edge.4
  - @memberjunction/ng-base-types@6.2.0-edge.4
  - @memberjunction/communication-types@6.2.0-edge.4
  - @memberjunction/entity-communications-base@6.2.0-edge.4
  - @memberjunction/entity-communications-client@6.2.0-edge.4
  - @memberjunction/ng-container-directives@6.2.0-edge.4

## 6.2.0-edge.3

### Patch Changes

- Updated dependencies [25bb295]
- Updated dependencies [dfe40a4]
- Updated dependencies [131f3c4]
- Updated dependencies [0f04590]
- Updated dependencies [41c2c08]
- Updated dependencies [29b6ec3]
- Updated dependencies [66fd011]
- Updated dependencies [196160a]
- Updated dependencies [60bd774]
- Updated dependencies [35da130]
- Updated dependencies [28c92e0]
- Updated dependencies [ec97ad4]
- Updated dependencies [49e0bd8]
  - @memberjunction/core-entities@6.2.0-edge.3
  - @memberjunction/global@6.2.0-edge.3
  - @memberjunction/core@6.2.0-edge.3
  - @memberjunction/ng-ui-components@6.2.0-edge.3
  - @memberjunction/ng-base-types@6.2.0-edge.3
  - @memberjunction/ng-shared-generic@6.2.0-edge.3
  - @memberjunction/communication-types@6.2.0-edge.3
  - @memberjunction/entity-communications-base@6.2.0-edge.3
  - @memberjunction/entity-communications-client@6.2.0-edge.3
  - @memberjunction/templates-base-types@6.2.0-edge.3
  - @memberjunction/ng-container-directives@6.2.0-edge.3

## 6.2.0-edge.2

### Patch Changes

- Updated dependencies [e97d95c]
- Updated dependencies [2552b1e]
- Updated dependencies [21f9e15]
- Updated dependencies [4248fb3]
- Updated dependencies [0adaf76]
- Updated dependencies [ef43cf3]
- Updated dependencies [b44c7cf]
- Updated dependencies [705ab4e]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [5986939]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [369e229]
- Updated dependencies [d13cf6b]
- Updated dependencies [2854a2e]
  - @memberjunction/core@6.2.0-edge.2
  - @memberjunction/core-entities@6.2.0-edge.2
  - @memberjunction/global@6.2.0-edge.2
  - @memberjunction/ng-ui-components@6.2.0-edge.2
  - @memberjunction/ng-base-types@6.2.0-edge.2
  - @memberjunction/ng-container-directives@6.2.0-edge.2
  - @memberjunction/ng-shared-generic@6.2.0-edge.2
  - @memberjunction/communication-types@6.2.0-edge.2
  - @memberjunction/entity-communications-base@6.2.0-edge.2
  - @memberjunction/entity-communications-client@6.2.0-edge.2
  - @memberjunction/templates-base-types@6.2.0-edge.2

## 6.2.0-edge.1

### Patch Changes

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

- Updated dependencies [a50948e]
- Updated dependencies [0eeb89d]
- Updated dependencies [a3539d2]
- Updated dependencies [41274aa]
- Updated dependencies [67f6c85]
- Updated dependencies [eb3a8d3]
- Updated dependencies [e1dd673]
- Updated dependencies [307da67]
- Updated dependencies [a7da50b]
- Updated dependencies [17cc774]
- Updated dependencies [80905a1]
- Updated dependencies [6b08ebf]
- Updated dependencies [920bef8]
  - @memberjunction/core-entities@6.2.0-edge.1
  - @memberjunction/core@6.2.0-edge.1
  - @memberjunction/communication-types@6.2.0-edge.1
  - @memberjunction/global@6.2.0-edge.1
  - @memberjunction/ng-container-directives@6.2.0-edge.1
  - @memberjunction/ng-shared-generic@6.2.0-edge.1
  - @memberjunction/ng-ui-components@6.2.0-edge.1
  - @memberjunction/ng-base-types@6.2.0-edge.1
  - @memberjunction/entity-communications-base@6.2.0-edge.1
  - @memberjunction/entity-communications-client@6.2.0-edge.1
  - @memberjunction/templates-base-types@6.2.0-edge.1

## 6.2.0-edge.0

### Patch Changes

- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [7be1684]
- Updated dependencies [e1fd4c1]
- Updated dependencies [d122a41]
- Updated dependencies [6e6e3f1]
- Updated dependencies [9b5b489]
- Updated dependencies [683f652]
- Updated dependencies [a8be410]
- Updated dependencies [e225ece]
- Updated dependencies [f48dffc]
- Updated dependencies [630bb88]
- Updated dependencies [44faf83]
- Updated dependencies [bfd67c6]
- Updated dependencies [a17a228]
- Updated dependencies [ee1f0d9]
- Updated dependencies [104125c]
- Updated dependencies [5513c2a]
- Updated dependencies [8a5d2c0]
- Updated dependencies [2c590b0]
  - @memberjunction/core-entities@6.2.0-edge.0
  - @memberjunction/core@6.2.0-edge.0
  - @memberjunction/ng-shared-generic@6.2.0-edge.0
  - @memberjunction/ng-base-types@6.2.0-edge.0
  - @memberjunction/communication-types@6.2.0-edge.0
  - @memberjunction/entity-communications-base@6.2.0-edge.0
  - @memberjunction/entity-communications-client@6.2.0-edge.0
  - @memberjunction/templates-base-types@6.2.0-edge.0
  - @memberjunction/ng-container-directives@6.2.0-edge.0
  - @memberjunction/ng-ui-components@6.2.0-edge.0
  - @memberjunction/global@6.2.0-edge.0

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

- 394d276: Declare @angular/\* peer dependencies as ranges (^21.1.3) instead of exact pins across all Angular library packages. Peer declarations are compatibility claims, not install instructions: the exact pins falsely claimed incompatibility with every other Angular 21.x build, produced 502 peer-resolution errors under strict pnpm workspaces, and structurally blocked Angular security patches behind a full republish. Installed versions remain pinned by consuming apps and the era platform manifest; dependencies/devDependencies keep their exact pins.
- Updated dependencies [4273317]
- Updated dependencies [394d276]
- Updated dependencies [834f8d7]
- Updated dependencies [a987913]
- Updated dependencies [e533ce5]
- Updated dependencies [b1b24d7]
- Updated dependencies [2c826f7]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [b915983]
- Updated dependencies [b895f92]
- Updated dependencies [b7819d2]
- Updated dependencies [394d276]
- Updated dependencies [c42c0e8]
- Updated dependencies [4586215]
- Updated dependencies [197fdf8]
- Updated dependencies [b8c2e33]
- Updated dependencies [d38845a]
- Updated dependencies [67e4c9e]
- Updated dependencies [1a2ce13]
- Updated dependencies [4c1de04]
- Updated dependencies [0d3094c]
- Updated dependencies [255d506]
- Updated dependencies [0ec1980]
- Updated dependencies [1940a4d]
- Updated dependencies [07cb22e]
- Updated dependencies [1d2ffd4]
- Updated dependencies [c09c818]
- Updated dependencies [711c208]
- Updated dependencies [e2ad3c0]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [2412415]
- Updated dependencies [06ccfb2]
- Updated dependencies [9699d0e]
- Updated dependencies [394d276]
- Updated dependencies [43f9133]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [2cc08e1]
- Updated dependencies [a5f92d2]
- Updated dependencies [2d14c62]
- Updated dependencies [394d276]
- Updated dependencies [c996a56]
- Updated dependencies [de6eb14]
- Updated dependencies [38d4482]
- Updated dependencies [052b4c7]
- Updated dependencies [8ec1515]
- Updated dependencies [9a905e8]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [c996a56]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [8d880cc]
- Updated dependencies [1fa6f6b]
- Updated dependencies [cefc302]
- Updated dependencies [841e6ea]
- Updated dependencies [394d276]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [080f4cd]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [d66a26a]
- Updated dependencies [c643ba3]
- Updated dependencies [e9e9873]
- Updated dependencies [1d88e00]
- Updated dependencies [647bd71]
- Updated dependencies [8288711]
- Updated dependencies [be0bdb2]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [d26e202]
- Updated dependencies [48ff99f]
- Updated dependencies [076fa5d]
- Updated dependencies [9f73528]
- Updated dependencies [68b9cf0]
- Updated dependencies [27e4d09]
- Updated dependencies [d90a3ea]
- Updated dependencies [23c2521]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [8ad04e8]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [98841bb]
- Updated dependencies [53c341c]
- Updated dependencies [394d276]
- Updated dependencies [b46330e]
- Updated dependencies [fccd0b2]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [0db4f4f]
- Updated dependencies [53d256f]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [cf2484c]
- Updated dependencies [7f3c60c]
- Updated dependencies [97aefcc]
- Updated dependencies [0967ba7]
- Updated dependencies [f5ec13b]
- Updated dependencies [de343b5]
- Updated dependencies [5fc861f]
- Updated dependencies [1748491]
- Updated dependencies [4cdfdcf]
- Updated dependencies [7fefca2]
- Updated dependencies [a1a8989]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [905820a]
- Updated dependencies [394d276]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [d078c54]
- Updated dependencies [7fcdc2d]
- Updated dependencies [15319b4]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
- Updated dependencies [ca4feb4]
- Updated dependencies [1c0d586]
  - @memberjunction/ng-shared-generic@6.1.0
  - @memberjunction/ng-ui-components@6.1.0
  - @memberjunction/global@6.1.0
  - @memberjunction/core@6.1.0
  - @memberjunction/core-entities@6.1.0
  - @memberjunction/ng-base-types@6.1.0
  - @memberjunction/ng-container-directives@6.1.0
  - @memberjunction/communication-types@6.1.0
  - @memberjunction/entity-communications-base@6.1.0
  - @memberjunction/entity-communications-client@6.1.0
  - @memberjunction/templates-base-types@6.1.0

## 6.1.0-edge.7

### Patch Changes

- Updated dependencies [a987913]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [c996a56]
- Updated dependencies [c996a56]
- Updated dependencies [076fa5d]
- Updated dependencies [cf2484c]
- Updated dependencies [97aefcc]
- Updated dependencies [4cdfdcf]
- Updated dependencies [7fcdc2d]
  - @memberjunction/core-entities@6.1.0-edge.7
  - @memberjunction/core@6.1.0-edge.7
  - @memberjunction/ng-ui-components@6.1.0-edge.7
  - @memberjunction/global@6.1.0-edge.7
  - @memberjunction/ng-base-types@6.1.0-edge.7
  - @memberjunction/ng-shared-generic@6.1.0-edge.7
  - @memberjunction/communication-types@6.1.0-edge.7
  - @memberjunction/entity-communications-base@6.1.0-edge.7
  - @memberjunction/entity-communications-client@6.1.0-edge.7
  - @memberjunction/templates-base-types@6.1.0-edge.7
  - @memberjunction/ng-container-directives@6.1.0-edge.7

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

- Updated dependencies [2c826f7]
- Updated dependencies [b915983]
- Updated dependencies [b7819d2]
- Updated dependencies [197fdf8]
- Updated dependencies [b8c2e33]
- Updated dependencies [d38845a]
- Updated dependencies [67e4c9e]
- Updated dependencies [4c1de04]
- Updated dependencies [0d3094c]
- Updated dependencies [0ec1980]
- Updated dependencies [43f9133]
- Updated dependencies [2cc08e1]
- Updated dependencies [2d14c62]
- Updated dependencies [38d4482]
- Updated dependencies [8d880cc]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [e9e9873]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [9f73528]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [98841bb]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [7f3c60c]
- Updated dependencies [1748491]
- Updated dependencies [7fefca2]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
  - @memberjunction/core-entities@6.1.0-edge.6
  - @memberjunction/ng-base-types@6.1.0-edge.6
  - @memberjunction/ng-container-directives@6.1.0-edge.6
  - @memberjunction/ng-shared-generic@6.1.0-edge.6
  - @memberjunction/ng-ui-components@6.1.0-edge.6
  - @memberjunction/core@6.1.0-edge.6
  - @memberjunction/global@6.1.0-edge.6
  - @memberjunction/communication-types@6.1.0-edge.6
  - @memberjunction/entity-communications-base@6.1.0-edge.6
  - @memberjunction/entity-communications-client@6.1.0-edge.6
  - @memberjunction/templates-base-types@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- Updated dependencies [4273317]
- Updated dependencies [b1b24d7]
- Updated dependencies [c42c0e8]
- Updated dependencies [1a2ce13]
- Updated dependencies [1940a4d]
- Updated dependencies [1d2ffd4]
- Updated dependencies [c09c818]
- Updated dependencies [d66a26a]
- Updated dependencies [23c2521]
- Updated dependencies [5fc861f]
- Updated dependencies [905820a]
  - @memberjunction/ng-shared-generic@6.1.0-edge.5
  - @memberjunction/core-entities@6.1.0-edge.5
  - @memberjunction/core@6.1.0-edge.5
  - @memberjunction/global@6.1.0-edge.5
  - @memberjunction/ng-ui-components@6.1.0-edge.5
  - @memberjunction/ng-base-types@6.1.0-edge.5
  - @memberjunction/communication-types@6.1.0-edge.5
  - @memberjunction/entity-communications-base@6.1.0-edge.5
  - @memberjunction/entity-communications-client@6.1.0-edge.5
  - @memberjunction/templates-base-types@6.1.0-edge.5
  - @memberjunction/ng-container-directives@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- Updated dependencies [e533ce5]
- Updated dependencies [4586215]
- Updated dependencies [e2ad3c0]
- Updated dependencies [a5f92d2]
- Updated dependencies [de6eb14]
- Updated dependencies [1fa6f6b]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [647bd71]
- Updated dependencies [d90a3ea]
- Updated dependencies [8ad04e8]
- Updated dependencies [53c341c]
- Updated dependencies [0db4f4f]
- Updated dependencies [a1a8989]
- Updated dependencies [d078c54]
  - @memberjunction/core-entities@6.1.0-edge.4
  - @memberjunction/global@6.1.0-edge.4
  - @memberjunction/core@6.1.0-edge.4
  - @memberjunction/ng-base-types@6.1.0-edge.4
  - @memberjunction/ng-shared-generic@6.1.0-edge.4
  - @memberjunction/communication-types@6.1.0-edge.4
  - @memberjunction/entity-communications-base@6.1.0-edge.4
  - @memberjunction/entity-communications-client@6.1.0-edge.4
  - @memberjunction/templates-base-types@6.1.0-edge.4
  - @memberjunction/ng-container-directives@6.1.0-edge.4
  - @memberjunction/ng-ui-components@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- Updated dependencies [834f8d7]
- Updated dependencies [07cb22e]
- Updated dependencies [711c208]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [06ccfb2]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [8ec1515]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [cefc302]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [c643ba3]
- Updated dependencies [be0bdb2]
- Updated dependencies [68b9cf0]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [b46330e]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [53d256f]
- Updated dependencies [f5ec13b]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
  - @memberjunction/global@6.1.0-edge.3
  - @memberjunction/core@6.1.0-edge.3
  - @memberjunction/core-entities@6.1.0-edge.3
  - @memberjunction/ng-base-types@6.1.0-edge.3
  - @memberjunction/ng-ui-components@6.1.0-edge.3
  - @memberjunction/ng-container-directives@6.1.0-edge.3
  - @memberjunction/ng-shared-generic@6.1.0-edge.3
  - @memberjunction/communication-types@6.1.0-edge.3
  - @memberjunction/entity-communications-base@6.1.0-edge.3
  - @memberjunction/entity-communications-client@6.1.0-edge.3
  - @memberjunction/templates-base-types@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- Updated dependencies [255d506]
- Updated dependencies [080f4cd]
- Updated dependencies [8288711]
- Updated dependencies [48ff99f]
- Updated dependencies [fccd0b2]
- Updated dependencies [0967ba7]
- Updated dependencies [de343b5]
- Updated dependencies [15319b4]
- Updated dependencies [ca4feb4]
- Updated dependencies [1c0d586]
  - @memberjunction/core-entities@6.1.0-edge.2
  - @memberjunction/global@6.1.0-edge.2
  - @memberjunction/core@6.1.0-edge.2
  - @memberjunction/ng-base-types@6.1.0-edge.2
  - @memberjunction/ng-shared-generic@6.1.0-edge.2
  - @memberjunction/communication-types@6.1.0-edge.2
  - @memberjunction/entity-communications-base@6.1.0-edge.2
  - @memberjunction/entity-communications-client@6.1.0-edge.2
  - @memberjunction/templates-base-types@6.1.0-edge.2
  - @memberjunction/ng-container-directives@6.1.0-edge.2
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
- Updated dependencies [394d276]
- Updated dependencies [394d276]
  - @memberjunction/ng-ui-components@6.1.0-edge.1
  - @memberjunction/core@6.1.0-edge.1
  - @memberjunction/core-entities@6.1.0-edge.1
  - @memberjunction/ng-base-types@6.1.0-edge.1
  - @memberjunction/ng-container-directives@6.1.0-edge.1
  - @memberjunction/ng-shared-generic@6.1.0-edge.1
  - @memberjunction/communication-types@6.1.0-edge.1
  - @memberjunction/entity-communications-base@6.1.0-edge.1
  - @memberjunction/entity-communications-client@6.1.0-edge.1
  - @memberjunction/templates-base-types@6.1.0-edge.1
  - @memberjunction/global@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- Updated dependencies [b895f92]
- Updated dependencies [2412415]
- Updated dependencies [9699d0e]
- Updated dependencies [052b4c7]
- Updated dependencies [9a905e8]
- Updated dependencies [841e6ea]
- Updated dependencies [1d88e00]
- Updated dependencies [d26e202]
- Updated dependencies [27e4d09]
  - @memberjunction/ng-ui-components@6.1.0-edge.0
  - @memberjunction/core-entities@6.1.0-edge.0
  - @memberjunction/core@6.1.0-edge.0
  - @memberjunction/ng-base-types@6.1.0-edge.0
  - @memberjunction/ng-shared-generic@6.1.0-edge.0
  - @memberjunction/communication-types@6.1.0-edge.0
  - @memberjunction/entity-communications-base@6.1.0-edge.0
  - @memberjunction/entity-communications-client@6.1.0-edge.0
  - @memberjunction/templates-base-types@6.1.0-edge.0
  - @memberjunction/ng-container-directives@6.1.0-edge.0
  - @memberjunction/global@6.1.0-edge.0

## 6.0.0

### Patch Changes

- Updated dependencies [a2670a9]
  - @memberjunction/core@6.0.0
  - @memberjunction/ng-shared@6.0.0
  - @memberjunction/ng-container-directives@6.0.0
  - @memberjunction/ng-shared-generic@6.0.0
  - @memberjunction/communication-types@6.0.0
  - @memberjunction/entity-communications-base@6.0.0
  - @memberjunction/entity-communications-client@6.0.0
  - @memberjunction/core-entities@6.0.0
  - @memberjunction/templates-base-types@6.0.0
  - @memberjunction/ng-ui-components@6.0.0
  - @memberjunction/global@6.0.0

## 5.51.0

### Patch Changes

- Updated dependencies [a8fc549]
  - @memberjunction/core@5.51.0
  - @memberjunction/ng-shared@5.51.0
  - @memberjunction/ng-container-directives@5.51.0
  - @memberjunction/ng-shared-generic@5.51.0
  - @memberjunction/communication-types@5.51.0
  - @memberjunction/entity-communications-base@5.51.0
  - @memberjunction/entity-communications-client@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/templates-base-types@5.51.0
  - @memberjunction/ng-ui-components@5.51.0
  - @memberjunction/global@5.51.0

## 5.50.0

### Patch Changes

- Updated dependencies [938ae80]
- Updated dependencies [623dfc5]
- Updated dependencies [8ce3356]
- Updated dependencies [12691e3]
- Updated dependencies [1afdc40]
- Updated dependencies [ce6374c]
- Updated dependencies [86832fa]
- Updated dependencies [deb02b4]
- Updated dependencies [764d6f6]
- Updated dependencies [0ba33b3]
- Updated dependencies [03fc891]
- Updated dependencies [dd04a24]
  - @memberjunction/core-entities@5.50.0
  - @memberjunction/core@5.50.0
  - @memberjunction/communication-types@5.50.0
  - @memberjunction/ng-shared@5.50.0
  - @memberjunction/ng-shared-generic@5.50.0
  - @memberjunction/entity-communications-base@5.50.0
  - @memberjunction/entity-communications-client@5.50.0
  - @memberjunction/templates-base-types@5.50.0
  - @memberjunction/ng-container-directives@5.50.0
  - @memberjunction/ng-ui-components@5.50.0
  - @memberjunction/global@5.50.0

## 5.49.0

### Patch Changes

- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [88d707b]
- Updated dependencies [505c8b5]
- Updated dependencies [1a15bd2]
- Updated dependencies [85575cf]
- Updated dependencies [9c07270]
- Updated dependencies [e945700]
- Updated dependencies [1475e6c]
- Updated dependencies [6d0ec83]
- Updated dependencies [70c658c]
  - @memberjunction/core@5.49.0
  - @memberjunction/core-entities@5.49.0
  - @memberjunction/global@5.49.0
  - @memberjunction/communication-types@5.49.0
  - @memberjunction/ng-shared-generic@5.49.0
  - @memberjunction/ng-ui-components@5.49.0
  - @memberjunction/ng-shared@5.49.0
  - @memberjunction/ng-container-directives@5.49.0
  - @memberjunction/entity-communications-base@5.49.0
  - @memberjunction/entity-communications-client@5.49.0
  - @memberjunction/templates-base-types@5.49.0

## 5.48.0

### Patch Changes

- Updated dependencies [09e1b4b]
- Updated dependencies [f613d0d]
- Updated dependencies [d1e1a15]
  - @memberjunction/core@5.48.0
  - @memberjunction/ng-shared@5.48.0
  - @memberjunction/core-entities@5.48.0
  - @memberjunction/ng-container-directives@5.48.0
  - @memberjunction/ng-shared-generic@5.48.0
  - @memberjunction/communication-types@5.48.0
  - @memberjunction/entity-communications-base@5.48.0
  - @memberjunction/entity-communications-client@5.48.0
  - @memberjunction/templates-base-types@5.48.0
  - @memberjunction/ng-ui-components@5.48.0
  - @memberjunction/global@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [b216f2b]
  - @memberjunction/core@5.47.0
  - @memberjunction/ng-shared@5.47.0
  - @memberjunction/ng-container-directives@5.47.0
  - @memberjunction/ng-shared-generic@5.47.0
  - @memberjunction/communication-types@5.47.0
  - @memberjunction/entity-communications-base@5.47.0
  - @memberjunction/entity-communications-client@5.47.0
  - @memberjunction/core-entities@5.47.0
  - @memberjunction/templates-base-types@5.47.0
  - @memberjunction/ng-ui-components@5.47.0
  - @memberjunction/global@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
- Updated dependencies [33741fc]
- Updated dependencies [ef3e802]
  - @memberjunction/core@5.46.0
  - @memberjunction/core-entities@5.46.0
  - @memberjunction/ng-shared@5.46.0
  - @memberjunction/ng-container-directives@5.46.0
  - @memberjunction/ng-shared-generic@5.46.0
  - @memberjunction/communication-types@5.46.0
  - @memberjunction/entity-communications-base@5.46.0
  - @memberjunction/entity-communications-client@5.46.0
  - @memberjunction/templates-base-types@5.46.0
  - @memberjunction/ng-ui-components@5.46.0
  - @memberjunction/global@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/ng-shared@5.45.1
- @memberjunction/entity-communications-client@5.45.1
- @memberjunction/ng-container-directives@5.45.1
- @memberjunction/ng-shared-generic@5.45.1
- @memberjunction/ng-ui-components@5.45.1
- @memberjunction/communication-types@5.45.1
- @memberjunction/entity-communications-base@5.45.1
- @memberjunction/core@5.45.1
- @memberjunction/core-entities@5.45.1
- @memberjunction/global@5.45.1
- @memberjunction/templates-base-types@5.45.1

## 5.45.0

### Patch Changes

- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [13716e4]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [fbee64c]
- Updated dependencies [b2927f1]
- Updated dependencies [6125dcd]
- Updated dependencies [c1f2d3d]
- Updated dependencies [0b1e009]
  - @memberjunction/core@5.45.0
  - @memberjunction/ng-ui-components@5.45.0
  - @memberjunction/core-entities@5.45.0
  - @memberjunction/global@5.45.0
  - @memberjunction/ng-shared@5.45.0
  - @memberjunction/ng-container-directives@5.45.0
  - @memberjunction/ng-shared-generic@5.45.0
  - @memberjunction/communication-types@5.45.0
  - @memberjunction/entity-communications-base@5.45.0
  - @memberjunction/entity-communications-client@5.45.0
  - @memberjunction/templates-base-types@5.45.0

## 5.44.0

### Patch Changes

- Updated dependencies [3633fbb]
- Updated dependencies [1367fbb]
- Updated dependencies [5396d90]
- Updated dependencies [f8be8a0]
- Updated dependencies [7279819]
- Updated dependencies [d44e430]
- Updated dependencies [6f74b17]
- Updated dependencies [1e5e449]
- Updated dependencies [be5ab50]
- Updated dependencies [45df197]
- Updated dependencies [aa9102d]
- Updated dependencies [2f926df]
- Updated dependencies [0476455]
- Updated dependencies [863a10d]
- Updated dependencies [2f9b863]
  - @memberjunction/core-entities@5.44.0
  - @memberjunction/core@5.44.0
  - @memberjunction/global@5.44.0
  - @memberjunction/ng-ui-components@5.44.0
  - @memberjunction/ng-shared@5.44.0
  - @memberjunction/entity-communications-client@5.44.0
  - @memberjunction/ng-shared-generic@5.44.0
  - @memberjunction/communication-types@5.44.0
  - @memberjunction/entity-communications-base@5.44.0
  - @memberjunction/templates-base-types@5.44.0
  - @memberjunction/ng-container-directives@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [40eb4e0]
- Updated dependencies [9f6aa87]
- Updated dependencies [9200b13]
- Updated dependencies [ad8d8f1]
- Updated dependencies [a4cdfb0]
- Updated dependencies [54183aa]
  - @memberjunction/core@5.43.0
  - @memberjunction/global@5.43.0
  - @memberjunction/core-entities@5.43.0
  - @memberjunction/ng-ui-components@5.43.0
  - @memberjunction/ng-shared@5.43.0
  - @memberjunction/ng-container-directives@5.43.0
  - @memberjunction/ng-shared-generic@5.43.0
  - @memberjunction/communication-types@5.43.0
  - @memberjunction/entity-communications-base@5.43.0
  - @memberjunction/entity-communications-client@5.43.0
  - @memberjunction/templates-base-types@5.43.0

## 5.42.0

### Patch Changes

- 6d970cd: Runtime SQL dialect correctness on PostgreSQL:
  - **scheduling-engine**: PostgreSQL-correct heartbeat lease extension — affected-rowcount handling +
    mixed-case column quoting in `spExtendScheduledJobLease`, with a PG-only migration. _(migration → minor)_
  - **postgresql-dataprovider** + call-sites (archiving-engine, core-entities, ng-dashboards,
    ng-entity-communications): translate T-SQL date functions (`GETDATE()`, `DATEADD`, etc.) in
    runtime SQL clauses to PostgreSQL equivalents. _(code → patch)_

- Updated dependencies [313c1c5]
- Updated dependencies [9b9b484]
- Updated dependencies [37c73f6]
- Updated dependencies [2f225e4]
- Updated dependencies [6d970cd]
- Updated dependencies [0fa3cbc]
- Updated dependencies [da5a3dd]
  - @memberjunction/ng-ui-components@5.42.0
  - @memberjunction/core@5.42.0
  - @memberjunction/communication-types@5.42.0
  - @memberjunction/core-entities@5.42.0
  - @memberjunction/global@5.42.0
  - @memberjunction/ng-shared@5.42.0
  - @memberjunction/ng-container-directives@5.42.0
  - @memberjunction/ng-shared-generic@5.42.0
  - @memberjunction/entity-communications-base@5.42.0
  - @memberjunction/entity-communications-client@5.42.0
  - @memberjunction/templates-base-types@5.42.0

## 5.41.0

### Patch Changes

- Updated dependencies [8fd6f59]
- Updated dependencies [2e48d1a]
- Updated dependencies [cd6c5f0]
- Updated dependencies [8c8b658]
- Updated dependencies [659ee5b]
- Updated dependencies [cc604aa]
- Updated dependencies [15b743b]
- Updated dependencies [a5f5472]
- Updated dependencies [ddaa30e]
  - @memberjunction/core@5.41.0
  - @memberjunction/core-entities@5.41.0
  - @memberjunction/ng-shared@5.41.0
  - @memberjunction/ng-container-directives@5.41.0
  - @memberjunction/ng-shared-generic@5.41.0
  - @memberjunction/communication-types@5.41.0
  - @memberjunction/entity-communications-base@5.41.0
  - @memberjunction/entity-communications-client@5.41.0
  - @memberjunction/templates-base-types@5.41.0
  - @memberjunction/ng-ui-components@5.41.0
  - @memberjunction/global@5.41.0

## 5.40.2

### Patch Changes

- @memberjunction/ng-shared@5.40.2
- @memberjunction/ng-container-directives@5.40.2
- @memberjunction/ng-shared-generic@5.40.2
- @memberjunction/ng-ui-components@5.40.2
- @memberjunction/communication-types@5.40.2
- @memberjunction/entity-communications-base@5.40.2
- @memberjunction/entity-communications-client@5.40.2
- @memberjunction/core@5.40.2
- @memberjunction/core-entities@5.40.2
- @memberjunction/global@5.40.2
- @memberjunction/templates-base-types@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/ng-shared@5.40.1
  - @memberjunction/ng-container-directives@5.40.1
  - @memberjunction/ng-shared-generic@5.40.1
  - @memberjunction/communication-types@5.40.1
  - @memberjunction/entity-communications-base@5.40.1
  - @memberjunction/entity-communications-client@5.40.1
  - @memberjunction/core-entities@5.40.1
  - @memberjunction/templates-base-types@5.40.1
  - @memberjunction/ng-ui-components@5.40.1
  - @memberjunction/global@5.40.1

## 5.40.0

### Patch Changes

- Updated dependencies [804f9f6]
- Updated dependencies [73bb233]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
  - @memberjunction/core@5.40.0
  - @memberjunction/core-entities@5.40.0
  - @memberjunction/ng-shared@5.40.0
  - @memberjunction/ng-container-directives@5.40.0
  - @memberjunction/ng-shared-generic@5.40.0
  - @memberjunction/communication-types@5.40.0
  - @memberjunction/entity-communications-base@5.40.0
  - @memberjunction/entity-communications-client@5.40.0
  - @memberjunction/templates-base-types@5.40.0
  - @memberjunction/ng-ui-components@5.40.0
  - @memberjunction/global@5.40.0

## 5.39.0

### Patch Changes

- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [bd95e83]
- Updated dependencies [3c53858]
- Updated dependencies [4bc6fb4]
- Updated dependencies [3b29882]
- Updated dependencies [db4addf]
- Updated dependencies [0f9acba]
- Updated dependencies [ae74fd5]
- Updated dependencies [1b0f355]
- Updated dependencies [9bc2916]
- Updated dependencies [34fe6d1]
- Updated dependencies [a101a34]
  - @memberjunction/core@5.39.0
  - @memberjunction/ng-ui-components@5.39.0
  - @memberjunction/ng-shared-generic@5.39.0
  - @memberjunction/core-entities@5.39.0
  - @memberjunction/global@5.39.0
  - @memberjunction/ng-shared@5.39.0
  - @memberjunction/ng-container-directives@5.39.0
  - @memberjunction/communication-types@5.39.0
  - @memberjunction/entity-communications-base@5.39.0
  - @memberjunction/entity-communications-client@5.39.0
  - @memberjunction/templates-base-types@5.39.0

## 5.38.0

### Patch Changes

- Updated dependencies [4ee0b06]
- Updated dependencies [30f598d]
- Updated dependencies [748b2e7]
- Updated dependencies [ce7d2f5]
- Updated dependencies [6a571d3]
- Updated dependencies [275afda]
- Updated dependencies [6a3ac36]
- Updated dependencies [c0b40c0]
- Updated dependencies [d5a51b3]
- Updated dependencies [60947be]
- Updated dependencies [3d739a3]
- Updated dependencies [ebb0e3d]
  - @memberjunction/core@5.38.0
  - @memberjunction/core-entities@5.38.0
  - @memberjunction/global@5.38.0
  - @memberjunction/ng-shared@5.38.0
  - @memberjunction/ng-container-directives@5.38.0
  - @memberjunction/ng-shared-generic@5.38.0
  - @memberjunction/communication-types@5.38.0
  - @memberjunction/entity-communications-base@5.38.0
  - @memberjunction/entity-communications-client@5.38.0
  - @memberjunction/templates-base-types@5.38.0
  - @memberjunction/ng-ui-components@5.38.0

## 5.37.0

### Patch Changes

- Updated dependencies [4f15f31]
  - @memberjunction/core@5.37.0
  - @memberjunction/core-entities@5.37.0
  - @memberjunction/ng-shared@5.37.0
  - @memberjunction/entity-communications-client@5.37.0
  - @memberjunction/ng-container-directives@5.37.0
  - @memberjunction/ng-shared-generic@5.37.0
  - @memberjunction/communication-types@5.37.0
  - @memberjunction/entity-communications-base@5.37.0
  - @memberjunction/templates-base-types@5.37.0
  - @memberjunction/ng-ui-components@5.37.0
  - @memberjunction/global@5.37.0

## 5.36.0

### Patch Changes

- Updated dependencies [1c0fce9]
- Updated dependencies [91036ee]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/ng-ui-components@5.36.0
  - @memberjunction/core-entities@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/ng-shared@5.36.0
  - @memberjunction/entity-communications-client@5.36.0
  - @memberjunction/ng-shared-generic@5.36.0
  - @memberjunction/communication-types@5.36.0
  - @memberjunction/entity-communications-base@5.36.0
  - @memberjunction/templates-base-types@5.36.0
  - @memberjunction/ng-container-directives@5.36.0
  - @memberjunction/global@5.36.0

## 5.35.0

### Patch Changes

- Updated dependencies [6fa8e13]
- Updated dependencies [ee380f7]
- Updated dependencies [31f2a7f]
- Updated dependencies [c1f1cad]
- Updated dependencies [32c4a02]
- Updated dependencies [9580189]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
- Updated dependencies [383784c]
- Updated dependencies [ac4b9a5]
  - @memberjunction/core@5.35.0
  - @memberjunction/ng-ui-components@5.35.0
  - @memberjunction/core-entities@5.35.0
  - @memberjunction/ng-shared@5.35.0
  - @memberjunction/global@5.35.0
  - @memberjunction/ng-container-directives@5.35.0
  - @memberjunction/ng-shared-generic@5.35.0
  - @memberjunction/communication-types@5.35.0
  - @memberjunction/entity-communications-base@5.35.0
  - @memberjunction/entity-communications-client@5.35.0
  - @memberjunction/templates-base-types@5.35.0

## 5.34.1

### Patch Changes

- Updated dependencies [3a35358]
  - @memberjunction/core@5.34.1
  - @memberjunction/ng-shared@5.34.1
  - @memberjunction/ng-container-directives@5.34.1
  - @memberjunction/ng-shared-generic@5.34.1
  - @memberjunction/communication-types@5.34.1
  - @memberjunction/entity-communications-base@5.34.1
  - @memberjunction/entity-communications-client@5.34.1
  - @memberjunction/core-entities@5.34.1
  - @memberjunction/templates-base-types@5.34.1
  - @memberjunction/ng-ui-components@5.34.1
  - @memberjunction/global@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [0caffca]
- Updated dependencies [cfffb6d]
- Updated dependencies [e999e0d]
- Updated dependencies [389d356]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [72cb92e]
  - @memberjunction/ng-shared@5.34.0
  - @memberjunction/ng-container-directives@5.34.0
  - @memberjunction/ng-shared-generic@5.34.0
  - @memberjunction/ng-ui-components@5.34.0
  - @memberjunction/communication-types@5.34.0
  - @memberjunction/entity-communications-base@5.34.0
  - @memberjunction/entity-communications-client@5.34.0
  - @memberjunction/templates-base-types@5.34.0
  - @memberjunction/core@5.34.0
  - @memberjunction/core-entities@5.34.0
  - @memberjunction/global@5.34.0

## 5.33.0

### Patch Changes

- Updated dependencies [95eb27e]
- Updated dependencies [74b0be0]
- Updated dependencies [5cc5326]
- Updated dependencies [7e4957d]
  - @memberjunction/core@5.33.0
  - @memberjunction/global@5.33.0
  - @memberjunction/ng-shared@5.33.0
  - @memberjunction/entity-communications-client@5.33.0
  - @memberjunction/ng-container-directives@5.33.0
  - @memberjunction/ng-shared-generic@5.33.0
  - @memberjunction/communication-types@5.33.0
  - @memberjunction/entity-communications-base@5.33.0
  - @memberjunction/core-entities@5.33.0
  - @memberjunction/templates-base-types@5.33.0
  - @memberjunction/ng-ui-components@5.33.0

## 5.32.0

### Patch Changes

- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
  - @memberjunction/core@5.32.0
  - @memberjunction/ng-shared@5.32.0
  - @memberjunction/ng-container-directives@5.32.0
  - @memberjunction/ng-shared-generic@5.32.0
  - @memberjunction/communication-types@5.32.0
  - @memberjunction/entity-communications-base@5.32.0
  - @memberjunction/entity-communications-client@5.32.0
  - @memberjunction/core-entities@5.32.0
  - @memberjunction/templates-base-types@5.32.0
  - @memberjunction/ng-ui-components@5.32.0
  - @memberjunction/global@5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- Updated dependencies [fc8b9b8]
- Updated dependencies [cde4d2c]
- Updated dependencies [7ed7a4b]
- Updated dependencies [60e7541]
- Updated dependencies [18be074]
- Updated dependencies [17b8087]
- Updated dependencies [6779c1e]
- Updated dependencies [de34786]
- Updated dependencies [5db36d9]
- Updated dependencies [0e3365f]
  - @memberjunction/core-entities@5.31.0
  - @memberjunction/ng-shared@5.31.0
  - @memberjunction/ng-container-directives@5.31.0
  - @memberjunction/ng-shared-generic@5.31.0
  - @memberjunction/ng-ui-components@5.31.0
  - @memberjunction/communication-types@5.31.0
  - @memberjunction/entity-communications-base@5.31.0
  - @memberjunction/entity-communications-client@5.31.0
  - @memberjunction/core@5.31.0
  - @memberjunction/global@5.31.0
  - @memberjunction/templates-base-types@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ng-shared@5.30.1
- @memberjunction/ng-container-directives@5.30.1
- @memberjunction/ng-shared-generic@5.30.1
- @memberjunction/ng-ui-components@5.30.1
- @memberjunction/communication-types@5.30.1
- @memberjunction/entity-communications-base@5.30.1
- @memberjunction/entity-communications-client@5.30.1
- @memberjunction/core@5.30.1
- @memberjunction/core-entities@5.30.1
- @memberjunction/global@5.30.1
- @memberjunction/templates-base-types@5.30.1

## 5.30.0

### Patch Changes

- Updated dependencies [c2c5892]
- Updated dependencies [68bf87f]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
  - @memberjunction/core-entities@5.30.0
  - @memberjunction/core@5.30.0
  - @memberjunction/ng-shared@5.30.0
  - @memberjunction/ng-shared-generic@5.30.0
  - @memberjunction/communication-types@5.30.0
  - @memberjunction/entity-communications-base@5.30.0
  - @memberjunction/entity-communications-client@5.30.0
  - @memberjunction/templates-base-types@5.30.0
  - @memberjunction/ng-container-directives@5.30.0
  - @memberjunction/ng-ui-components@5.30.0
  - @memberjunction/global@5.30.0

## 5.29.0

### Patch Changes

- Updated dependencies [e02e24e]
- Updated dependencies [7006276]
  - @memberjunction/core@5.29.0
  - @memberjunction/core-entities@5.29.0
  - @memberjunction/ng-shared@5.29.0
  - @memberjunction/ng-container-directives@5.29.0
  - @memberjunction/ng-shared-generic@5.29.0
  - @memberjunction/communication-types@5.29.0
  - @memberjunction/entity-communications-base@5.29.0
  - @memberjunction/entity-communications-client@5.29.0
  - @memberjunction/templates-base-types@5.29.0
  - @memberjunction/ng-ui-components@5.29.0
  - @memberjunction/global@5.29.0

## 5.28.0

### Patch Changes

- Updated dependencies [2542615]
- Updated dependencies [115e4da]
  - @memberjunction/ng-shared@5.28.0
  - @memberjunction/core@5.28.0
  - @memberjunction/core-entities@5.28.0
  - @memberjunction/ng-container-directives@5.28.0
  - @memberjunction/ng-shared-generic@5.28.0
  - @memberjunction/communication-types@5.28.0
  - @memberjunction/entity-communications-base@5.28.0
  - @memberjunction/entity-communications-client@5.28.0
  - @memberjunction/templates-base-types@5.28.0
  - @memberjunction/ng-ui-components@5.28.0
  - @memberjunction/global@5.28.0

## 5.27.1

### Patch Changes

- Updated dependencies [d18aa6c]
  - @memberjunction/global@5.27.1
  - @memberjunction/ng-shared@5.27.1
  - @memberjunction/ng-container-directives@5.27.1
  - @memberjunction/ng-shared-generic@5.27.1
  - @memberjunction/communication-types@5.27.1
  - @memberjunction/entity-communications-base@5.27.1
  - @memberjunction/entity-communications-client@5.27.1
  - @memberjunction/core@5.27.1
  - @memberjunction/core-entities@5.27.1
  - @memberjunction/templates-base-types@5.27.1
  - @memberjunction/ng-ui-components@5.27.1

## 5.27.0

### Patch Changes

- @memberjunction/ng-shared@5.27.0
- @memberjunction/ng-container-directives@5.27.0
- @memberjunction/ng-shared-generic@5.27.0
- @memberjunction/ng-ui-components@5.27.0
- @memberjunction/communication-types@5.27.0
- @memberjunction/entity-communications-base@5.27.0
- @memberjunction/entity-communications-client@5.27.0
- @memberjunction/core@5.27.0
- @memberjunction/core-entities@5.27.0
- @memberjunction/global@5.27.0
- @memberjunction/templates-base-types@5.27.0

## 5.26.0

### Patch Changes

- Updated dependencies [55de456]
- Updated dependencies [a1002f4]
  - @memberjunction/core-entities@5.26.0
  - @memberjunction/ng-shared-generic@5.26.0
  - @memberjunction/ng-ui-components@5.26.0
  - @memberjunction/core@5.26.0
  - @memberjunction/ng-shared@5.26.0
  - @memberjunction/communication-types@5.26.0
  - @memberjunction/entity-communications-base@5.26.0
  - @memberjunction/entity-communications-client@5.26.0
  - @memberjunction/templates-base-types@5.26.0
  - @memberjunction/ng-container-directives@5.26.0
  - @memberjunction/global@5.26.0

## 5.25.0

### Patch Changes

- Updated dependencies [fc8cd52]
- Updated dependencies [d6370e8]
- Updated dependencies [7ddf732]
- Updated dependencies [cbcf477]
  - @memberjunction/core@5.25.0
  - @memberjunction/core-entities@5.25.0
  - @memberjunction/ng-shared@5.25.0
  - @memberjunction/ng-container-directives@5.25.0
  - @memberjunction/ng-shared-generic@5.25.0
  - @memberjunction/communication-types@5.25.0
  - @memberjunction/entity-communications-base@5.25.0
  - @memberjunction/entity-communications-client@5.25.0
  - @memberjunction/templates-base-types@5.25.0
  - @memberjunction/ng-ui-components@5.25.0
  - @memberjunction/global@5.25.0

## 5.24.0

### Patch Changes

- Updated dependencies [c318a0c]
- Updated dependencies [1912726]
  - @memberjunction/core@5.24.0
  - @memberjunction/core-entities@5.24.0
  - @memberjunction/ng-shared@5.24.0
  - @memberjunction/entity-communications-client@5.24.0
  - @memberjunction/ng-container-directives@5.24.0
  - @memberjunction/ng-shared-generic@5.24.0
  - @memberjunction/communication-types@5.24.0
  - @memberjunction/entity-communications-base@5.24.0
  - @memberjunction/templates-base-types@5.24.0
  - @memberjunction/ng-ui-components@5.24.0
  - @memberjunction/global@5.24.0

## 5.23.0

### Patch Changes

- Updated dependencies [247df16]
- Updated dependencies [9250070]
- Updated dependencies [513b20c]
- Updated dependencies [44bc22b]
- Updated dependencies [58af481]
- Updated dependencies [fb0c69f]
  - @memberjunction/core@5.23.0
  - @memberjunction/global@5.23.0
  - @memberjunction/core-entities@5.23.0
  - @memberjunction/ng-ui-components@5.23.0
  - @memberjunction/ng-shared@5.23.0
  - @memberjunction/ng-container-directives@5.23.0
  - @memberjunction/ng-shared-generic@5.23.0
  - @memberjunction/communication-types@5.23.0
  - @memberjunction/entity-communications-base@5.23.0
  - @memberjunction/entity-communications-client@5.23.0
  - @memberjunction/templates-base-types@5.23.0

## 5.22.0

### Patch Changes

- Updated dependencies [6a5093b]
- Updated dependencies [e123e4b]
- Updated dependencies [f2a6bec]
  - @memberjunction/core@5.22.0
  - @memberjunction/global@5.22.0
  - @memberjunction/ng-shared@5.22.0
  - @memberjunction/ng-container-directives@5.22.0
  - @memberjunction/ng-shared-generic@5.22.0
  - @memberjunction/communication-types@5.22.0
  - @memberjunction/entity-communications-base@5.22.0
  - @memberjunction/entity-communications-client@5.22.0
  - @memberjunction/core-entities@5.22.0
  - @memberjunction/templates-base-types@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
  - @memberjunction/core@5.21.0
  - @memberjunction/ng-shared@5.21.0
  - @memberjunction/ng-container-directives@5.21.0
  - @memberjunction/ng-shared-generic@5.21.0
  - @memberjunction/communication-types@5.21.0
  - @memberjunction/entity-communications-base@5.21.0
  - @memberjunction/entity-communications-client@5.21.0
  - @memberjunction/core-entities@5.21.0
  - @memberjunction/templates-base-types@5.21.0
  - @memberjunction/global@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [2298f8a]
  - @memberjunction/core@5.20.0
  - @memberjunction/ng-shared@5.20.0
  - @memberjunction/ng-container-directives@5.20.0
  - @memberjunction/ng-shared-generic@5.20.0
  - @memberjunction/communication-types@5.20.0
  - @memberjunction/entity-communications-base@5.20.0
  - @memberjunction/entity-communications-client@5.20.0
  - @memberjunction/core-entities@5.20.0
  - @memberjunction/templates-base-types@5.20.0
  - @memberjunction/global@5.20.0

## 5.19.0

### Patch Changes

- @memberjunction/ng-shared@5.19.0
- @memberjunction/ng-container-directives@5.19.0
- @memberjunction/ng-shared-generic@5.19.0
- @memberjunction/communication-types@5.19.0
- @memberjunction/entity-communications-base@5.19.0
- @memberjunction/entity-communications-client@5.19.0
- @memberjunction/core@5.19.0
- @memberjunction/core-entities@5.19.0
- @memberjunction/global@5.19.0
- @memberjunction/templates-base-types@5.19.0

## 5.18.0

### Patch Changes

- @memberjunction/ng-shared@5.18.0
- @memberjunction/entity-communications-client@5.18.0
- @memberjunction/ng-container-directives@5.18.0
- @memberjunction/ng-shared-generic@5.18.0
- @memberjunction/communication-types@5.18.0
- @memberjunction/entity-communications-base@5.18.0
- @memberjunction/core@5.18.0
- @memberjunction/core-entities@5.18.0
- @memberjunction/global@5.18.0
- @memberjunction/templates-base-types@5.18.0

## 5.17.0

### Patch Changes

- Updated dependencies [9881045]
  - @memberjunction/core@5.17.0
  - @memberjunction/ng-shared@5.17.0
  - @memberjunction/entity-communications-client@5.17.0
  - @memberjunction/ng-container-directives@5.17.0
  - @memberjunction/ng-shared-generic@5.17.0
  - @memberjunction/communication-types@5.17.0
  - @memberjunction/entity-communications-base@5.17.0
  - @memberjunction/core-entities@5.17.0
  - @memberjunction/templates-base-types@5.17.0
  - @memberjunction/global@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [2387400]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/ng-shared@5.16.0
  - @memberjunction/ng-container-directives@5.16.0
  - @memberjunction/ng-shared-generic@5.16.0
  - @memberjunction/communication-types@5.16.0
  - @memberjunction/entity-communications-base@5.16.0
  - @memberjunction/entity-communications-client@5.16.0
  - @memberjunction/core-entities@5.16.0
  - @memberjunction/templates-base-types@5.16.0
  - @memberjunction/global@5.16.0

## 5.15.0

### Patch Changes

- Updated dependencies [662d56b]
- Updated dependencies [d01f697]
  - @memberjunction/core@5.15.0
  - @memberjunction/ng-shared@5.15.0
  - @memberjunction/ng-container-directives@5.15.0
  - @memberjunction/ng-shared-generic@5.15.0
  - @memberjunction/communication-types@5.15.0
  - @memberjunction/entity-communications-base@5.15.0
  - @memberjunction/entity-communications-client@5.15.0
  - @memberjunction/core-entities@5.15.0
  - @memberjunction/templates-base-types@5.15.0
  - @memberjunction/global@5.15.0

## 5.14.0

### Patch Changes

- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
  - @memberjunction/core@5.14.0
  - @memberjunction/ng-shared@5.14.0
  - @memberjunction/ng-container-directives@5.14.0
  - @memberjunction/ng-shared-generic@5.14.0
  - @memberjunction/communication-types@5.14.0
  - @memberjunction/entity-communications-base@5.14.0
  - @memberjunction/entity-communications-client@5.14.0
  - @memberjunction/core-entities@5.14.0
  - @memberjunction/templates-base-types@5.14.0
  - @memberjunction/global@5.14.0

## 5.13.0

### Patch Changes

- Updated dependencies [f72b538]
- Updated dependencies [d0d9eba]
  - @memberjunction/core@5.13.0
  - @memberjunction/global@5.13.0
  - @memberjunction/ng-shared@5.13.0
  - @memberjunction/ng-container-directives@5.13.0
  - @memberjunction/ng-shared-generic@5.13.0
  - @memberjunction/communication-types@5.13.0
  - @memberjunction/entity-communications-base@5.13.0
  - @memberjunction/entity-communications-client@5.13.0
  - @memberjunction/core-entities@5.13.0
  - @memberjunction/templates-base-types@5.13.0

## 5.12.0

### Patch Changes

- a57b8d5: Migrate all hardcoded CSS colors to design tokens for dark mode and white-label support. Introduces `--mj-*` semantic CSS custom properties in `_tokens.scss` with full `[data-theme="dark"]` overrides. Migrates 1,544 of 1,659 hardcoded hex values (93%) across 72+ CSS files to semantic tokens. Adds logo token system (`--mj-logo-mark`, `--mj-logo-color`) for themeable branding. Fixes dark mode theming for CodeMirror, AG Grid v35, and Kendo popups. No API or behavioral changes — CSS only.
- e87d153: design tokens phase 1
- Updated dependencies [05f19ff]
- Updated dependencies [a57b8d5]
- Updated dependencies [e87d153]
- Updated dependencies [d92502e]
- Updated dependencies [1567293]
- Updated dependencies [1e5d181]
  - @memberjunction/core@5.12.0
  - @memberjunction/ng-shared-generic@5.12.0
  - @memberjunction/core-entities@5.12.0
  - @memberjunction/ng-shared@5.12.0
  - @memberjunction/ng-container-directives@5.12.0
  - @memberjunction/communication-types@5.12.0
  - @memberjunction/entity-communications-base@5.12.0
  - @memberjunction/entity-communications-client@5.12.0
  - @memberjunction/templates-base-types@5.12.0
  - @memberjunction/global@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [a4c3c81]
  - @memberjunction/core@5.11.0
  - @memberjunction/ng-shared@5.11.0
  - @memberjunction/entity-communications-client@5.11.0
  - @memberjunction/ng-container-directives@5.11.0
  - @memberjunction/ng-shared-generic@5.11.0
  - @memberjunction/communication-types@5.11.0
  - @memberjunction/entity-communications-base@5.11.0
  - @memberjunction/core-entities@5.11.0
  - @memberjunction/templates-base-types@5.11.0
  - @memberjunction/global@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/ng-shared@5.10.1
- @memberjunction/ng-container-directives@5.10.1
- @memberjunction/ng-shared-generic@5.10.1
- @memberjunction/communication-types@5.10.1
- @memberjunction/entity-communications-base@5.10.1
- @memberjunction/entity-communications-client@5.10.1
- @memberjunction/core@5.10.1
- @memberjunction/core-entities@5.10.1
- @memberjunction/global@5.10.1
- @memberjunction/templates-base-types@5.10.1

## 5.10.0

### Patch Changes

- Updated dependencies [f2df653]
- Updated dependencies [98e9f15]
- Updated dependencies [5ce18ff]
- Updated dependencies [75dd36b]
  - @memberjunction/core@5.10.0
  - @memberjunction/core-entities@5.10.0
  - @memberjunction/ng-shared@5.10.0
  - @memberjunction/ng-container-directives@5.10.0
  - @memberjunction/ng-shared-generic@5.10.0
  - @memberjunction/communication-types@5.10.0
  - @memberjunction/entity-communications-base@5.10.0
  - @memberjunction/entity-communications-client@5.10.0
  - @memberjunction/templates-base-types@5.10.0
  - @memberjunction/global@5.10.0

## 5.9.0

### Patch Changes

- Updated dependencies [c6a0df2]
- Updated dependencies [194ddf2]
  - @memberjunction/core-entities@5.9.0
  - @memberjunction/global@5.9.0
  - @memberjunction/core@5.9.0
  - @memberjunction/ng-shared@5.9.0
  - @memberjunction/ng-shared-generic@5.9.0
  - @memberjunction/communication-types@5.9.0
  - @memberjunction/entity-communications-base@5.9.0
  - @memberjunction/entity-communications-client@5.9.0
  - @memberjunction/templates-base-types@5.9.0
  - @memberjunction/ng-container-directives@5.9.0

## 5.8.0

### Patch Changes

- Updated dependencies [0753249]
  - @memberjunction/core@5.8.0
  - @memberjunction/ng-shared@5.8.0
  - @memberjunction/entity-communications-client@5.8.0
  - @memberjunction/ng-container-directives@5.8.0
  - @memberjunction/ng-shared-generic@5.8.0
  - @memberjunction/communication-types@5.8.0
  - @memberjunction/entity-communications-base@5.8.0
  - @memberjunction/core-entities@5.8.0
  - @memberjunction/templates-base-types@5.8.0
  - @memberjunction/global@5.8.0

## 5.7.0

### Patch Changes

- Updated dependencies [642c4df]
  - @memberjunction/core@5.7.0
  - @memberjunction/core-entities@5.7.0
  - @memberjunction/ng-shared@5.7.0
  - @memberjunction/ng-container-directives@5.7.0
  - @memberjunction/ng-shared-generic@5.7.0
  - @memberjunction/communication-types@5.7.0
  - @memberjunction/entity-communications-base@5.7.0
  - @memberjunction/entity-communications-client@5.7.0
  - @memberjunction/templates-base-types@5.7.0
  - @memberjunction/global@5.7.0

## 5.6.0

### Patch Changes

- Updated dependencies [4547d05]
- Updated dependencies [76eaabc]
  - @memberjunction/core@5.6.0
  - @memberjunction/ng-shared@5.6.0
  - @memberjunction/ng-container-directives@5.6.0
  - @memberjunction/ng-shared-generic@5.6.0
  - @memberjunction/communication-types@5.6.0
  - @memberjunction/entity-communications-base@5.6.0
  - @memberjunction/entity-communications-client@5.6.0
  - @memberjunction/core-entities@5.6.0
  - @memberjunction/templates-base-types@5.6.0
  - @memberjunction/global@5.6.0

## 5.5.0

### Patch Changes

- df2457c: no migration, just small code changes
- Updated dependencies [2b1d842]
- Updated dependencies [a1648c5]
- Updated dependencies [ee9f788]
- Updated dependencies [df2457c]
  - @memberjunction/core@5.5.0
  - @memberjunction/core-entities@5.5.0
  - @memberjunction/global@5.5.0
  - @memberjunction/ng-shared@5.5.0
  - @memberjunction/ng-container-directives@5.5.0
  - @memberjunction/ng-shared-generic@5.5.0
  - @memberjunction/communication-types@5.5.0
  - @memberjunction/entity-communications-base@5.5.0
  - @memberjunction/entity-communications-client@5.5.0
  - @memberjunction/templates-base-types@5.5.0

## 5.4.1

### Patch Changes

- Updated dependencies [8789e86]
  - @memberjunction/ng-shared@5.4.1
  - @memberjunction/ng-container-directives@5.4.1
  - @memberjunction/ng-shared-generic@5.4.1
  - @memberjunction/communication-types@5.4.1
  - @memberjunction/entity-communications-base@5.4.1
  - @memberjunction/entity-communications-client@5.4.1
  - @memberjunction/core@5.4.1
  - @memberjunction/core-entities@5.4.1
  - @memberjunction/global@5.4.1
  - @memberjunction/templates-base-types@5.4.1

## 5.4.0

### Patch Changes

- Updated dependencies [c9a760c]
- Updated dependencies [6bcfa1c]
  - @memberjunction/core-entities@5.4.0
  - @memberjunction/ng-shared@5.4.0
  - @memberjunction/entity-communications-client@5.4.0
  - @memberjunction/ng-shared-generic@5.4.0
  - @memberjunction/communication-types@5.4.0
  - @memberjunction/entity-communications-base@5.4.0
  - @memberjunction/templates-base-types@5.4.0
  - @memberjunction/ng-container-directives@5.4.0
  - @memberjunction/core@5.4.0
  - @memberjunction/global@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/ng-shared@5.3.1
- @memberjunction/ng-container-directives@5.3.1
- @memberjunction/ng-shared-generic@5.3.1
- @memberjunction/communication-types@5.3.1
- @memberjunction/entity-communications-base@5.3.1
- @memberjunction/entity-communications-client@5.3.1
- @memberjunction/core@5.3.1
- @memberjunction/core-entities@5.3.1
- @memberjunction/global@5.3.1
- @memberjunction/templates-base-types@5.3.1

## 5.3.0

### Patch Changes

- Updated dependencies [1692c53]
  - @memberjunction/core-entities@5.3.0
  - @memberjunction/ng-shared@5.3.0
  - @memberjunction/entity-communications-client@5.3.0
  - @memberjunction/ng-shared-generic@5.3.0
  - @memberjunction/communication-types@5.3.0
  - @memberjunction/entity-communications-base@5.3.0
  - @memberjunction/templates-base-types@5.3.0
  - @memberjunction/ng-container-directives@5.3.0
  - @memberjunction/core@5.3.0
  - @memberjunction/global@5.3.0

## 5.2.0

### Patch Changes

- 5e5fab6: Standardize entity subclass naming with MJ-prefix rename map in CodeGen, update cross-package references to use new names, add share/edit/delete UI triggers to collections dashboard, add dbEncrypt CLI config, and fix stale entity name references in migration JSON config columns
- Updated dependencies [5e5fab6]
- Updated dependencies [06d889c]
- Updated dependencies [3542cb6]
  - @memberjunction/core-entities@5.2.0
  - @memberjunction/core@5.2.0
  - @memberjunction/ng-shared@5.2.0
  - @memberjunction/communication-types@5.2.0
  - @memberjunction/entity-communications-base@5.2.0
  - @memberjunction/entity-communications-client@5.2.0
  - @memberjunction/templates-base-types@5.2.0
  - @memberjunction/ng-shared-generic@5.2.0
  - @memberjunction/ng-container-directives@5.2.0
  - @memberjunction/global@5.2.0

## 5.1.0

### Patch Changes

- Updated dependencies [61079e9]
  - @memberjunction/global@5.1.0
  - @memberjunction/ng-shared@5.1.0
  - @memberjunction/ng-container-directives@5.1.0
  - @memberjunction/communication-types@5.1.0
  - @memberjunction/entity-communications-base@5.1.0
  - @memberjunction/entity-communications-client@5.1.0
  - @memberjunction/core@5.1.0
  - @memberjunction/core-entities@5.1.0
  - @memberjunction/templates-base-types@5.1.0
  - @memberjunction/ng-shared-generic@5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

### Patch Changes

- Updated dependencies [786a390]
- Updated dependencies [a3e7cb6]
- Updated dependencies [4aa1b54]
  - @memberjunction/communication-types@5.0.0
  - @memberjunction/core@5.0.0
  - @memberjunction/core-entities@5.0.0
  - @memberjunction/ng-shared@5.0.0
  - @memberjunction/ng-container-directives@5.0.0
  - @memberjunction/ng-shared-generic@5.0.0
  - @memberjunction/entity-communications-base@5.0.0
  - @memberjunction/entity-communications-client@5.0.0
  - @memberjunction/global@5.0.0
  - @memberjunction/templates-base-types@5.0.0

## 4.4.0

### Patch Changes

- Updated dependencies [61079e9]
- Updated dependencies [bef7f69]
  - @memberjunction/core@4.4.0
  - @memberjunction/ng-shared@4.4.0
  - @memberjunction/ng-container-directives@4.4.0
  - @memberjunction/ng-shared-generic@4.4.0
  - @memberjunction/communication-types@4.4.0
  - @memberjunction/entity-communications-base@4.4.0
  - @memberjunction/entity-communications-client@4.4.0
  - @memberjunction/core-entities@4.4.0
  - @memberjunction/templates-base-types@4.4.0
  - @memberjunction/global@4.4.0

## 4.3.1

### Patch Changes

- @memberjunction/ng-shared@4.3.1
- @memberjunction/ng-container-directives@4.3.1
- @memberjunction/ng-shared-generic@4.3.1
- @memberjunction/communication-types@4.3.1
- @memberjunction/entity-communications-base@4.3.1
- @memberjunction/entity-communications-client@4.3.1
- @memberjunction/core@4.3.1
- @memberjunction/core-entities@4.3.1
- @memberjunction/global@4.3.1
- @memberjunction/templates-base-types@4.3.1

## 4.3.0

### Patch Changes

- Updated dependencies [564e1af]
  - @memberjunction/core@4.3.0
  - @memberjunction/core-entities@4.3.0
  - @memberjunction/ng-shared@4.3.0
  - @memberjunction/entity-communications-client@4.3.0
  - @memberjunction/ng-container-directives@4.3.0
  - @memberjunction/ng-shared-generic@4.3.0
  - @memberjunction/communication-types@4.3.0
  - @memberjunction/entity-communications-base@4.3.0
  - @memberjunction/templates-base-types@4.3.0
  - @memberjunction/global@4.3.0

## 4.2.0

### Patch Changes

- @memberjunction/ng-shared@4.2.0
- @memberjunction/ng-container-directives@4.2.0
- @memberjunction/ng-shared-generic@4.2.0
- @memberjunction/communication-types@4.2.0
- @memberjunction/entity-communications-base@4.2.0
- @memberjunction/entity-communications-client@4.2.0
- @memberjunction/core@4.2.0
- @memberjunction/core-entities@4.2.0
- @memberjunction/global@4.2.0
- @memberjunction/templates-base-types@4.2.0

## 4.1.0

### Patch Changes

- Updated dependencies [77839a9]
- Updated dependencies [2ea241f]
- Updated dependencies [5af036f]
  - @memberjunction/core@4.1.0
  - @memberjunction/core-entities@4.1.0
  - @memberjunction/ng-shared@4.1.0
  - @memberjunction/ng-container-directives@4.1.0
  - @memberjunction/ng-shared-generic@4.1.0
  - @memberjunction/communication-types@4.1.0
  - @memberjunction/entity-communications-base@4.1.0
  - @memberjunction/entity-communications-client@4.1.0
  - @memberjunction/templates-base-types@4.1.0
  - @memberjunction/global@4.1.0

## 4.0.0

### Major Changes

- 8366d44: we goin' to 4.0!
- fe73344: Angular 21/Node 24/ESM everywhere, and more
- 5f6306c: 4.0

### Minor Changes

- e06f81c: changed SO much!

### Patch Changes

- Updated dependencies [8366d44]
- Updated dependencies [f159146]
- Updated dependencies [718b0ee]
- Updated dependencies [5c7f6ab]
- Updated dependencies [fe73344]
- Updated dependencies [5f6306c]
- Updated dependencies [e06f81c]
  - @memberjunction/ng-shared@4.0.0
  - @memberjunction/ng-container-directives@4.0.0
  - @memberjunction/ng-shared-generic@4.0.0
  - @memberjunction/communication-types@4.0.0
  - @memberjunction/entity-communications-base@4.0.0
  - @memberjunction/entity-communications-client@4.0.0
  - @memberjunction/core@4.0.0
  - @memberjunction/core-entities@4.0.0
  - @memberjunction/global@4.0.0
  - @memberjunction/templates-base-types@4.0.0

## 3.4.0

### Patch Changes

- Updated dependencies [18b4e65]
- Updated dependencies [a3961d5]
  - @memberjunction/core-entities@3.4.0
  - @memberjunction/core@3.4.0
  - @memberjunction/ng-shared@3.4.0
  - @memberjunction/ng-shared-generic@3.4.0
  - @memberjunction/communication-types@3.4.0
  - @memberjunction/entity-communications-base@3.4.0
  - @memberjunction/entity-communications-client@3.4.0
  - @memberjunction/templates-base-types@3.4.0
  - @memberjunction/ng-container-directives@3.4.0
  - @memberjunction/global@3.4.0

## 3.3.0

### Patch Changes

- Updated dependencies [ca551dd]
  - @memberjunction/core-entities@3.3.0
  - @memberjunction/ng-shared@3.3.0
  - @memberjunction/ng-shared-generic@3.3.0
  - @memberjunction/communication-types@3.3.0
  - @memberjunction/entity-communications-base@3.3.0
  - @memberjunction/entity-communications-client@3.3.0
  - @memberjunction/templates-base-types@3.3.0
  - @memberjunction/ng-container-directives@3.3.0
  - @memberjunction/core@3.3.0
  - @memberjunction/global@3.3.0

## 3.2.0

### Patch Changes

- Updated dependencies [039983c]
- Updated dependencies [6806a6c]
- Updated dependencies [582ca0c]
  - @memberjunction/core-entities@3.2.0
  - @memberjunction/ng-shared@3.2.0
  - @memberjunction/ng-shared-generic@3.2.0
  - @memberjunction/communication-types@3.2.0
  - @memberjunction/entity-communications-base@3.2.0
  - @memberjunction/entity-communications-client@3.2.0
  - @memberjunction/templates-base-types@3.2.0
  - @memberjunction/ng-container-directives@3.2.0
  - @memberjunction/core@3.2.0
  - @memberjunction/global@3.2.0

## 3.1.1

### Patch Changes

- @memberjunction/ng-shared@3.1.1
- @memberjunction/entity-communications-client@3.1.1
- @memberjunction/ng-container-directives@3.1.1
- @memberjunction/ng-shared-generic@3.1.1
- @memberjunction/communication-types@3.1.1
- @memberjunction/entity-communications-base@3.1.1
- @memberjunction/core@3.1.1
- @memberjunction/core-entities@3.1.1
- @memberjunction/global@3.1.1
- @memberjunction/templates-base-types@3.1.1

## 3.0.0

### Patch Changes

- @memberjunction/ng-shared@3.0.0
- @memberjunction/ng-container-directives@3.0.0
- @memberjunction/ng-shared-generic@3.0.0
- @memberjunction/communication-types@3.0.0
- @memberjunction/entity-communications-base@3.0.0
- @memberjunction/entity-communications-client@3.0.0
- @memberjunction/core@3.0.0
- @memberjunction/core-entities@3.0.0
- @memberjunction/global@3.0.0
- @memberjunction/templates-base-types@3.0.0

## 2.133.0

### Patch Changes

- Updated dependencies [c00bd13]
  - @memberjunction/core@2.133.0
  - @memberjunction/ng-shared@2.133.0
  - @memberjunction/ng-container-directives@2.133.0
  - @memberjunction/ng-shared-generic@2.133.0
  - @memberjunction/communication-types@2.133.0
  - @memberjunction/entity-communications-base@2.133.0
  - @memberjunction/entity-communications-client@2.133.0
  - @memberjunction/core-entities@2.133.0
  - @memberjunction/templates-base-types@2.133.0
  - @memberjunction/global@2.133.0

## 2.132.0

### Patch Changes

- Updated dependencies [55a2b08]
  - @memberjunction/core@2.132.0
  - @memberjunction/ng-shared@2.132.0
  - @memberjunction/ng-container-directives@2.132.0
  - @memberjunction/ng-shared-generic@2.132.0
  - @memberjunction/communication-types@2.132.0
  - @memberjunction/entity-communications-base@2.132.0
  - @memberjunction/entity-communications-client@2.132.0
  - @memberjunction/core-entities@2.132.0
  - @memberjunction/templates-base-types@2.132.0
  - @memberjunction/global@2.132.0

## 2.131.0

### Patch Changes

- Updated dependencies [280a4c7]
- Updated dependencies [81598e3]
  - @memberjunction/core@2.131.0
  - @memberjunction/ng-shared@2.131.0
  - @memberjunction/ng-container-directives@2.131.0
  - @memberjunction/ng-shared-generic@2.131.0
  - @memberjunction/communication-types@2.131.0
  - @memberjunction/entity-communications-base@2.131.0
  - @memberjunction/entity-communications-client@2.131.0
  - @memberjunction/core-entities@2.131.0
  - @memberjunction/templates-base-types@2.131.0
  - @memberjunction/global@2.131.0

## 2.130.1

### Patch Changes

- @memberjunction/ng-shared@2.130.1
- @memberjunction/ng-container-directives@2.130.1
- @memberjunction/ng-shared-generic@2.130.1
- @memberjunction/communication-types@2.130.1
- @memberjunction/entity-communications-base@2.130.1
- @memberjunction/entity-communications-client@2.130.1
- @memberjunction/core@2.130.1
- @memberjunction/core-entities@2.130.1
- @memberjunction/global@2.130.1
- @memberjunction/templates-base-types@2.130.1

## 2.130.0

### Patch Changes

- Updated dependencies [9f2ece4]
- Updated dependencies [02e84a2]
  - @memberjunction/core@2.130.0
  - @memberjunction/ng-shared@2.130.0
  - @memberjunction/core-entities@2.130.0
  - @memberjunction/entity-communications-client@2.130.0
  - @memberjunction/ng-container-directives@2.130.0
  - @memberjunction/ng-shared-generic@2.130.0
  - @memberjunction/communication-types@2.130.0
  - @memberjunction/entity-communications-base@2.130.0
  - @memberjunction/templates-base-types@2.130.0
  - @memberjunction/global@2.130.0

## 2.129.0

### Minor Changes

- c7e38aa: migration

### Patch Changes

- Updated dependencies [c391d7d]
- Updated dependencies [8c412cf]
- Updated dependencies [fbae243]
- Updated dependencies [0fb62af]
- Updated dependencies [7d42aa5]
- Updated dependencies [c7e38aa]
- Updated dependencies [7a39231]
  - @memberjunction/core@2.129.0
  - @memberjunction/global@2.129.0
  - @memberjunction/entity-communications-base@2.129.0
  - @memberjunction/entity-communications-client@2.129.0
  - @memberjunction/core-entities@2.129.0
  - @memberjunction/ng-shared@2.129.0
  - @memberjunction/ng-container-directives@2.129.0
  - @memberjunction/ng-shared-generic@2.129.0
  - @memberjunction/communication-types@2.129.0
  - @memberjunction/templates-base-types@2.129.0

## 2.128.0

### Patch Changes

- Updated dependencies [f407abe]
  - @memberjunction/core@2.128.0
  - @memberjunction/core-entities@2.128.0
  - @memberjunction/ng-shared@2.128.0
  - @memberjunction/ng-container-directives@2.128.0
  - @memberjunction/ng-shared-generic@2.128.0
  - @memberjunction/communication-types@2.128.0
  - @memberjunction/entity-communications-base@2.128.0
  - @memberjunction/entity-communications-client@2.128.0
  - @memberjunction/templates-base-types@2.128.0
  - @memberjunction/global@2.128.0

## 2.127.0

### Patch Changes

- Updated dependencies [c7c3378]
- Updated dependencies [b748848]
  - @memberjunction/core@2.127.0
  - @memberjunction/global@2.127.0
  - @memberjunction/core-entities@2.127.0
  - @memberjunction/ng-shared@2.127.0
  - @memberjunction/ng-container-directives@2.127.0
  - @memberjunction/ng-shared-generic@2.127.0
  - @memberjunction/communication-types@2.127.0
  - @memberjunction/entity-communications-base@2.127.0
  - @memberjunction/entity-communications-client@2.127.0
  - @memberjunction/templates-base-types@2.127.0

## 2.126.1

### Patch Changes

- @memberjunction/ng-shared@2.126.1
- @memberjunction/entity-communications-client@2.126.1
- @memberjunction/ng-container-directives@2.126.1
- @memberjunction/ng-shared-generic@2.126.1
- @memberjunction/communication-types@2.126.1
- @memberjunction/entity-communications-base@2.126.1
- @memberjunction/core@2.126.1
- @memberjunction/core-entities@2.126.1
- @memberjunction/global@2.126.1
- @memberjunction/templates-base-types@2.126.1

## 2.126.0

### Patch Changes

- Updated dependencies [4d1d468]
- Updated dependencies [703221e]
  - @memberjunction/communication-types@2.126.0
  - @memberjunction/core@2.126.0
  - @memberjunction/entity-communications-base@2.126.0
  - @memberjunction/entity-communications-client@2.126.0
  - @memberjunction/ng-shared@2.126.0
  - @memberjunction/ng-container-directives@2.126.0
  - @memberjunction/ng-shared-generic@2.126.0
  - @memberjunction/core-entities@2.126.0
  - @memberjunction/templates-base-types@2.126.0
  - @memberjunction/global@2.126.0

## 2.125.0

### Patch Changes

- Updated dependencies [e1569fc]
- Updated dependencies [bd4aa3d]
- Updated dependencies [a692034]
  - @memberjunction/communication-types@2.125.0
  - @memberjunction/entity-communications-base@2.125.0
  - @memberjunction/core@2.125.0
  - @memberjunction/core-entities@2.125.0
  - @memberjunction/entity-communications-client@2.125.0
  - @memberjunction/ng-shared@2.125.0
  - @memberjunction/ng-container-directives@2.125.0
  - @memberjunction/ng-shared-generic@2.125.0
  - @memberjunction/templates-base-types@2.125.0
  - @memberjunction/global@2.125.0

## 2.124.0

### Patch Changes

- Updated dependencies [75058a9]
  - @memberjunction/core@2.124.0
  - @memberjunction/core-entities@2.124.0
  - @memberjunction/ng-shared@2.124.0
  - @memberjunction/ng-container-directives@2.124.0
  - @memberjunction/ng-shared-generic@2.124.0
  - @memberjunction/communication-types@2.124.0
  - @memberjunction/entity-communications-base@2.124.0
  - @memberjunction/entity-communications-client@2.124.0
  - @memberjunction/templates-base-types@2.124.0
  - @memberjunction/global@2.124.0

## 2.123.1

### Patch Changes

- @memberjunction/ng-shared@2.123.1
- @memberjunction/ng-container-directives@2.123.1
- @memberjunction/ng-shared-generic@2.123.1
- @memberjunction/communication-types@2.123.1
- @memberjunction/entity-communications-base@2.123.1
- @memberjunction/entity-communications-client@2.123.1
- @memberjunction/core@2.123.1
- @memberjunction/core-entities@2.123.1
- @memberjunction/global@2.123.1
- @memberjunction/templates-base-types@2.123.1

## 2.123.0

### Patch Changes

- @memberjunction/ng-shared@2.123.0
- @memberjunction/entity-communications-client@2.123.0
- @memberjunction/ng-shared-generic@2.123.0
- @memberjunction/ng-container-directives@2.123.0
- @memberjunction/communication-types@2.123.0
- @memberjunction/entity-communications-base@2.123.0
- @memberjunction/core@2.123.0
- @memberjunction/core-entities@2.123.0
- @memberjunction/global@2.123.0
- @memberjunction/templates-base-types@2.123.0

## 2.122.2

### Patch Changes

- Updated dependencies [81f0c44]
  - @memberjunction/core-entities@2.122.2
  - @memberjunction/entity-communications-client@2.122.2
  - @memberjunction/ng-container-directives@2.122.2
  - @memberjunction/ng-shared@2.122.2
  - @memberjunction/ng-shared-generic@2.122.2
  - @memberjunction/communication-types@2.122.2
  - @memberjunction/entity-communications-base@2.122.2
  - @memberjunction/templates-base-types@2.122.2
  - @memberjunction/core@2.122.2
  - @memberjunction/global@2.122.2

## 2.122.1

### Patch Changes

- 699a480: Fix missing @memberjunction dependencies in 24 Angular packages
- Updated dependencies [699a480]
  - @memberjunction/ng-shared@2.122.1
  - @memberjunction/ng-container-directives@2.122.1
  - @memberjunction/ng-shared-generic@2.122.1
  - @memberjunction/communication-types@2.122.1
  - @memberjunction/entity-communications-base@2.122.1
  - @memberjunction/entity-communications-client@2.122.1
  - @memberjunction/core@2.122.1
  - @memberjunction/core-entities@2.122.1
  - @memberjunction/global@2.122.1
  - @memberjunction/templates-base-types@2.122.1

## 2.122.0

### Patch Changes

- Updated dependencies [6de83ec]
- Updated dependencies [c989c45]
  - @memberjunction/core@2.122.0
  - @memberjunction/core-entities@2.122.0
  - @memberjunction/ng-shared@2.122.0
  - @memberjunction/ng-container-directives@2.122.0
  - @memberjunction/communication-types@2.122.0
  - @memberjunction/entity-communications-base@2.122.0
  - @memberjunction/entity-communications-client@2.122.0
  - @memberjunction/global@2.122.0

## 2.121.0

### Patch Changes

- Updated dependencies [a2bef0a]
- Updated dependencies [7d5a046]
  - @memberjunction/core@2.121.0
  - @memberjunction/ng-shared@2.121.0
  - @memberjunction/ng-container-directives@2.121.0
  - @memberjunction/communication-types@2.121.0
  - @memberjunction/entity-communications-base@2.121.0
  - @memberjunction/entity-communications-client@2.121.0
  - @memberjunction/core-entities@2.121.0
  - @memberjunction/global@2.121.0

## 2.120.0

### Patch Changes

- Updated dependencies [3074b66]
- Updated dependencies [60a1831]
- Updated dependencies [5dc805c]
  - @memberjunction/core@2.120.0
  - @memberjunction/ng-shared@2.120.0
  - @memberjunction/ng-container-directives@2.120.0
  - @memberjunction/communication-types@2.120.0
  - @memberjunction/entity-communications-base@2.120.0
  - @memberjunction/entity-communications-client@2.120.0
  - @memberjunction/core-entities@2.120.0
  - @memberjunction/global@2.120.0

## 2.119.0

### Patch Changes

- Updated dependencies [7dd7cca]
  - @memberjunction/core@2.119.0
  - @memberjunction/ng-shared@2.119.0
  - @memberjunction/ng-container-directives@2.119.0
  - @memberjunction/communication-types@2.119.0
  - @memberjunction/entity-communications-base@2.119.0
  - @memberjunction/entity-communications-client@2.119.0
  - @memberjunction/core-entities@2.119.0
  - @memberjunction/global@2.119.0

## 2.118.0

### Patch Changes

- Updated dependencies [264c57a]
- Updated dependencies [096ece6]
- Updated dependencies [78721d8]
  - @memberjunction/core-entities@2.118.0
  - @memberjunction/core@2.118.0
  - @memberjunction/ng-shared@2.118.0
  - @memberjunction/communication-types@2.118.0
  - @memberjunction/entity-communications-base@2.118.0
  - @memberjunction/entity-communications-client@2.118.0
  - @memberjunction/ng-container-directives@2.118.0
  - @memberjunction/global@2.118.0

## 2.117.0

### Patch Changes

- Updated dependencies [8c092ec]
  - @memberjunction/core@2.117.0
  - @memberjunction/ng-shared@2.117.0
  - @memberjunction/ng-container-directives@2.117.0
  - @memberjunction/communication-types@2.117.0
  - @memberjunction/entity-communications-base@2.117.0
  - @memberjunction/entity-communications-client@2.117.0
  - @memberjunction/core-entities@2.117.0
  - @memberjunction/global@2.117.0

## 2.116.0

### Patch Changes

- Updated dependencies [81bb7a4]
- Updated dependencies [a8d5592]
- Updated dependencies [f294854]
  - @memberjunction/core@2.116.0
  - @memberjunction/global@2.116.0
  - @memberjunction/communication-types@2.116.0
  - @memberjunction/ng-shared@2.116.0
  - @memberjunction/ng-container-directives@2.116.0
  - @memberjunction/entity-communications-base@2.116.0
  - @memberjunction/entity-communications-client@2.116.0
  - @memberjunction/core-entities@2.116.0

## 2.115.0

### Patch Changes

- @memberjunction/ng-shared@2.115.0
- @memberjunction/ng-container-directives@2.115.0
- @memberjunction/communication-types@2.115.0
- @memberjunction/entity-communications-base@2.115.0
- @memberjunction/entity-communications-client@2.115.0
- @memberjunction/core@2.115.0
- @memberjunction/core-entities@2.115.0
- @memberjunction/global@2.115.0

## 2.114.0

### Patch Changes

- @memberjunction/ng-shared@2.114.0
- @memberjunction/ng-container-directives@2.114.0
- @memberjunction/communication-types@2.114.0
- @memberjunction/entity-communications-base@2.114.0
- @memberjunction/entity-communications-client@2.114.0
- @memberjunction/core@2.114.0
- @memberjunction/core-entities@2.114.0
- @memberjunction/global@2.114.0

## 2.113.2

### Patch Changes

- Updated dependencies [61d1df4]
  - @memberjunction/core@2.113.2
  - @memberjunction/ng-shared@2.113.2
  - @memberjunction/ng-container-directives@2.113.2
  - @memberjunction/communication-types@2.113.2
  - @memberjunction/entity-communications-base@2.113.2
  - @memberjunction/entity-communications-client@2.113.2
  - @memberjunction/core-entities@2.113.2
  - @memberjunction/global@2.113.2

## 2.112.0

### Patch Changes

- Updated dependencies [c126b59]
  - @memberjunction/global@2.112.0
  - @memberjunction/ng-container-directives@2.112.0
  - @memberjunction/communication-types@2.112.0
  - @memberjunction/entity-communications-base@2.112.0
  - @memberjunction/entity-communications-client@2.112.0
  - @memberjunction/core@2.112.0
  - @memberjunction/core-entities@2.112.0
  - @memberjunction/ng-shared@2.112.0

## 2.110.1

### Patch Changes

- @memberjunction/ng-shared@2.110.1
- @memberjunction/ng-container-directives@2.110.1
- @memberjunction/communication-types@2.110.1
- @memberjunction/entity-communications-base@2.110.1
- @memberjunction/entity-communications-client@2.110.1
- @memberjunction/core@2.110.1
- @memberjunction/core-entities@2.110.1
- @memberjunction/global@2.110.1

## 2.110.0

### Patch Changes

- Updated dependencies [02d72ff]
- Updated dependencies [d2d7ab9]
- Updated dependencies [c8b9aca]
- Updated dependencies [93c00ac]
  - @memberjunction/core-entities@2.110.0
  - @memberjunction/ng-shared@2.110.0
  - @memberjunction/communication-types@2.110.0
  - @memberjunction/entity-communications-base@2.110.0
  - @memberjunction/entity-communications-client@2.110.0
  - @memberjunction/ng-container-directives@2.110.0
  - @memberjunction/core@2.110.0
  - @memberjunction/global@2.110.0

## 2.109.0

### Patch Changes

- Updated dependencies [6e45c17]
  - @memberjunction/core-entities@2.109.0
  - @memberjunction/ng-shared@2.109.0
  - @memberjunction/communication-types@2.109.0
  - @memberjunction/entity-communications-base@2.109.0
  - @memberjunction/entity-communications-client@2.109.0
  - @memberjunction/ng-container-directives@2.109.0
  - @memberjunction/core@2.109.0
  - @memberjunction/global@2.109.0

## 2.108.0

### Patch Changes

- Updated dependencies [656d86c]
  - @memberjunction/core-entities@2.108.0
  - @memberjunction/ng-shared@2.108.0
  - @memberjunction/communication-types@2.108.0
  - @memberjunction/entity-communications-base@2.108.0
  - @memberjunction/entity-communications-client@2.108.0
  - @memberjunction/ng-container-directives@2.108.0
  - @memberjunction/core@2.108.0
  - @memberjunction/global@2.108.0

## 2.107.0

### Patch Changes

- @memberjunction/ng-shared@2.107.0
- @memberjunction/ng-container-directives@2.107.0
- @memberjunction/communication-types@2.107.0
- @memberjunction/entity-communications-base@2.107.0
- @memberjunction/entity-communications-client@2.107.0
- @memberjunction/core@2.107.0
- @memberjunction/core-entities@2.107.0
- @memberjunction/global@2.107.0

## 2.106.0

### Patch Changes

- Updated dependencies [6f2cd0c]
  - @memberjunction/communication-types@2.106.0
  - @memberjunction/entity-communications-base@2.106.0
  - @memberjunction/entity-communications-client@2.106.0
  - @memberjunction/ng-shared@2.106.0
  - @memberjunction/ng-container-directives@2.106.0
  - @memberjunction/core@2.106.0
  - @memberjunction/core-entities@2.106.0
  - @memberjunction/global@2.106.0

## 2.105.0

### Patch Changes

- 9b67e0c: This release addresses critical stability issues across build processes, runtime execution, and AI model management in the MemberJunction platform. The changes focus on three main areas: production build reliability, database migration consistency, and intelligent AI error handling.

  Resolved critical issues where Angular production builds with optimization enabled would remove essential classes through aggressive tree-shaking. Moved `TemplateEntityExtended` to `@memberjunction/core-entities` and created new `@memberjunction/ai-provider-bundle` package to centralize AI provider loading while maintaining clean separation between core infrastructure and provider implementations. Added `LoadEntityCommunicationsEngineClient()` calls to prevent removal of inherited singleton methods. These changes prevent runtime errors in production deployments where previously registered classes would become inaccessible, while improving architectural separation of concerns.

  Enhanced CodeGen SQL generation to use `IF OBJECT_ID()` patterns instead of `DROP ... IF EXISTS` syntax, fixing silent failures with Flyway placeholder substitution. Improved validator generation to properly handle nullable fields and correctly set `result.Success` status. Centralized GraphQL type name generation using schema-aware naming (`{schema}_{basetable}_`) to eliminate type collisions between entities with identical base table names across different schemas. These changes ensure reliable database migrations and prevent recurring cascade delete regressions.

  Implemented sophisticated error classification with new `NoCredit` error type for billing failures, message-first error detection, and permissive failover for 403 errors. Added hierarchical configuration-aware failover that respects configuration boundaries (Production vs Development models) while maintaining candidate list caching for performance. Enhanced error analysis to properly classify credit/quota issues and enable appropriate failover behavior.

  Improved model selection caching by checking all candidates for valid API keys instead of stopping at first match, ensuring retry logic has access to complete list of viable model/vendor combinations. Added `extractValidCandidates()` method to `AIModelSelectionInfo` class and `buildCandidatesFromSelectionInfo()` helper to properly reconstruct candidate lists from selection metadata during hierarchical template execution.

  Enhanced error-based retry and failover with intelligent handling for authentication and rate limit errors. Authentication errors now trigger vendor-level filtering (excluding all models from vendors with invalid API keys) and immediate failover to different vendors. Rate limit errors now retry the same model/vendor using configurable `MaxRetries` (default: 3) with backoff delay based on `RetryStrategy` (Fixed/Linear/Exponential) before failing over. Improved log messages with human-readable formatting showing model/vendor names, time in seconds, and clear status indicators. Fixed MJCLI sync commands to properly propagate exit codes for CI/CD integration.

- Updated dependencies [4807f35]
- Updated dependencies [9b67e0c]
  - @memberjunction/core-entities@2.105.0
  - @memberjunction/communication-types@2.105.0
  - @memberjunction/entity-communications-client@2.105.0
  - @memberjunction/ng-shared@2.105.0
  - @memberjunction/entity-communications-base@2.105.0
  - @memberjunction/ng-container-directives@2.105.0
  - @memberjunction/core@2.105.0
  - @memberjunction/global@2.105.0

## 2.104.0

### Patch Changes

- Updated dependencies [2ff5428]
- Updated dependencies [9ad6353]
  - @memberjunction/global@2.104.0
  - @memberjunction/core-entities@2.104.0
  - @memberjunction/ng-container-directives@2.104.0
  - @memberjunction/communication-types@2.104.0
  - @memberjunction/entity-communications-base@2.104.0
  - @memberjunction/entity-communications-client@2.104.0
  - @memberjunction/core@2.104.0
  - @memberjunction/ng-shared@2.104.0

## 2.103.0

### Patch Changes

- addf572: Bump all packages to 2.101.0
- Updated dependencies [bd75336]
- Updated dependencies [addf572]
- Updated dependencies [3ba01de]
- Updated dependencies [a38eec3]
  - @memberjunction/core@2.103.0
  - @memberjunction/ng-container-directives@2.103.0
  - @memberjunction/entity-communications-client@2.103.0
  - @memberjunction/entity-communications-base@2.103.0
  - @memberjunction/communication-types@2.103.0
  - @memberjunction/ng-shared@2.103.0
  - @memberjunction/core-entities@2.103.0
  - @memberjunction/global@2.103.0

## 2.100.3

### Patch Changes

- @memberjunction/core-entities@2.100.3
- @memberjunction/ng-shared@2.100.3
- @memberjunction/communication-types@2.100.3
- @memberjunction/entity-communications-base@2.100.3
- @memberjunction/entity-communications-client@2.100.3
- @memberjunction/ng-container-directives@2.100.3
- @memberjunction/core@2.100.3
- @memberjunction/global@2.100.3

## 2.100.2

### Patch Changes

- @memberjunction/ng-shared@2.100.2
- @memberjunction/ng-container-directives@2.100.2
- @memberjunction/communication-types@2.100.2
- @memberjunction/entity-communications-base@2.100.2
- @memberjunction/entity-communications-client@2.100.2
- @memberjunction/core@2.100.2
- @memberjunction/core-entities@2.100.2
- @memberjunction/global@2.100.2

## 2.100.1

### Patch Changes

- @memberjunction/ng-shared@2.100.1
- @memberjunction/ng-container-directives@2.100.1
- @memberjunction/communication-types@2.100.1
- @memberjunction/entity-communications-base@2.100.1
- @memberjunction/entity-communications-client@2.100.1
- @memberjunction/core@2.100.1
- @memberjunction/core-entities@2.100.1
- @memberjunction/global@2.100.1

## 2.100.0

### Patch Changes

- Updated dependencies [5f76e3a]
- Updated dependencies [ffc2c1a]
  - @memberjunction/core@2.100.0
  - @memberjunction/core-entities@2.100.0
  - @memberjunction/ng-shared@2.100.0
  - @memberjunction/ng-container-directives@2.100.0
  - @memberjunction/communication-types@2.100.0
  - @memberjunction/entity-communications-base@2.100.0
  - @memberjunction/entity-communications-client@2.100.0
  - @memberjunction/global@2.100.0

## 2.99.0

### Patch Changes

- Updated dependencies [eb7677d]
- Updated dependencies [8bbb0a9]
  - @memberjunction/core-entities@2.99.0
  - @memberjunction/core@2.99.0
  - @memberjunction/ng-shared@2.99.0
  - @memberjunction/communication-types@2.99.0
  - @memberjunction/entity-communications-base@2.99.0
  - @memberjunction/entity-communications-client@2.99.0
  - @memberjunction/ng-container-directives@2.99.0
  - @memberjunction/global@2.99.0

## 2.98.0

### Patch Changes

- @memberjunction/ng-shared@2.98.0
- @memberjunction/ng-container-directives@2.98.0
- @memberjunction/communication-types@2.98.0
- @memberjunction/entity-communications-base@2.98.0
- @memberjunction/entity-communications-client@2.98.0
- @memberjunction/core@2.98.0
- @memberjunction/core-entities@2.98.0
- @memberjunction/global@2.98.0

## 2.97.0

### Patch Changes

- Updated dependencies [93ac030]
  - @memberjunction/communication-types@2.97.0
  - @memberjunction/core-entities@2.97.0
  - @memberjunction/entity-communications-base@2.97.0
  - @memberjunction/ng-shared@2.97.0
  - @memberjunction/entity-communications-client@2.97.0
  - @memberjunction/ng-container-directives@2.97.0
  - @memberjunction/core@2.97.0
  - @memberjunction/global@2.97.0

## 2.96.0

### Patch Changes

- Updated dependencies [01dcfde]
  - @memberjunction/core@2.96.0
  - @memberjunction/ng-shared@2.96.0
  - @memberjunction/ng-container-directives@2.96.0
  - @memberjunction/communication-types@2.96.0
  - @memberjunction/entity-communications-base@2.96.0
  - @memberjunction/entity-communications-client@2.96.0
  - @memberjunction/core-entities@2.96.0
  - @memberjunction/global@2.96.0

## 2.95.0

### Patch Changes

- Updated dependencies [a54c014]
  - @memberjunction/core@2.95.0
  - @memberjunction/ng-shared@2.95.0
  - @memberjunction/ng-container-directives@2.95.0
  - @memberjunction/communication-types@2.95.0
  - @memberjunction/entity-communications-base@2.95.0
  - @memberjunction/entity-communications-client@2.95.0
  - @memberjunction/core-entities@2.95.0
  - @memberjunction/global@2.95.0

## 2.94.0

### Patch Changes

- @memberjunction/core-entities@2.94.0
- @memberjunction/ng-shared@2.94.0
- @memberjunction/communication-types@2.94.0
- @memberjunction/entity-communications-base@2.94.0
- @memberjunction/entity-communications-client@2.94.0
- @memberjunction/ng-container-directives@2.94.0
- @memberjunction/core@2.94.0
- @memberjunction/global@2.94.0

## 2.93.0

### Patch Changes

- Updated dependencies [f8757aa]
- Updated dependencies [103e4a9]
- Updated dependencies [7f465b5]
  - @memberjunction/core@2.93.0
  - @memberjunction/core-entities@2.93.0
  - @memberjunction/ng-shared@2.93.0
  - @memberjunction/ng-container-directives@2.93.0
  - @memberjunction/communication-types@2.93.0
  - @memberjunction/entity-communications-base@2.93.0
  - @memberjunction/entity-communications-client@2.93.0
  - @memberjunction/global@2.93.0

## 2.92.0

### Patch Changes

- Updated dependencies [8fb03df]
- Updated dependencies [5817bac]
  - @memberjunction/core@2.92.0
  - @memberjunction/core-entities@2.92.0
  - @memberjunction/ng-shared@2.92.0
  - @memberjunction/ng-container-directives@2.92.0
  - @memberjunction/communication-types@2.92.0
  - @memberjunction/entity-communications-base@2.92.0
  - @memberjunction/entity-communications-client@2.92.0
  - @memberjunction/global@2.92.0

## 2.91.0

### Patch Changes

- Updated dependencies [f703033]
- Updated dependencies [6476d74]
  - @memberjunction/core@2.91.0
  - @memberjunction/core-entities@2.91.0
  - @memberjunction/ng-shared@2.91.0
  - @memberjunction/ng-container-directives@2.91.0
  - @memberjunction/communication-types@2.91.0
  - @memberjunction/entity-communications-base@2.91.0
  - @memberjunction/entity-communications-client@2.91.0
  - @memberjunction/global@2.91.0

## 2.90.0

### Patch Changes

- Updated dependencies [146ebcc]
- Updated dependencies [d5d26d7]
- Updated dependencies [1e7eb76]
  - @memberjunction/core@2.90.0
  - @memberjunction/core-entities@2.90.0
  - @memberjunction/ng-shared@2.90.0
  - @memberjunction/ng-container-directives@2.90.0
  - @memberjunction/communication-types@2.90.0
  - @memberjunction/entity-communications-base@2.90.0
  - @memberjunction/entity-communications-client@2.90.0
  - @memberjunction/global@2.90.0

## 2.89.0

### Patch Changes

- Updated dependencies [d1911ed]
  - @memberjunction/core-entities@2.89.0
  - @memberjunction/ng-shared@2.89.0
  - @memberjunction/communication-types@2.89.0
  - @memberjunction/entity-communications-base@2.89.0
  - @memberjunction/entity-communications-client@2.89.0
  - @memberjunction/ng-container-directives@2.89.0
  - @memberjunction/core@2.89.0
  - @memberjunction/global@2.89.0

## 2.88.0

### Patch Changes

- Updated dependencies [df4031f]
  - @memberjunction/core-entities@2.88.0
  - @memberjunction/ng-shared@2.88.0
  - @memberjunction/entity-communications-client@2.88.0
  - @memberjunction/communication-types@2.88.0
  - @memberjunction/entity-communications-base@2.88.0
  - @memberjunction/ng-container-directives@2.88.0
  - @memberjunction/core@2.88.0
  - @memberjunction/global@2.88.0

## 2.87.0

### Patch Changes

- Updated dependencies [58a00df]
  - @memberjunction/core@2.87.0
  - @memberjunction/ng-shared@2.87.0
  - @memberjunction/ng-container-directives@2.87.0
  - @memberjunction/communication-types@2.87.0
  - @memberjunction/entity-communications-base@2.87.0
  - @memberjunction/entity-communications-client@2.87.0
  - @memberjunction/core-entities@2.87.0
  - @memberjunction/global@2.87.0

## 2.86.0

### Patch Changes

- Updated dependencies [7dd2409]
  - @memberjunction/core-entities@2.86.0
  - @memberjunction/ng-shared@2.86.0
  - @memberjunction/communication-types@2.86.0
  - @memberjunction/entity-communications-base@2.86.0
  - @memberjunction/entity-communications-client@2.86.0
  - @memberjunction/ng-container-directives@2.86.0
  - @memberjunction/core@2.86.0
  - @memberjunction/global@2.86.0

## 2.85.0

### Patch Changes

- Updated dependencies [747455a]
  - @memberjunction/core-entities@2.85.0
  - @memberjunction/ng-shared@2.85.0
  - @memberjunction/communication-types@2.85.0
  - @memberjunction/entity-communications-base@2.85.0
  - @memberjunction/entity-communications-client@2.85.0
  - @memberjunction/ng-container-directives@2.85.0
  - @memberjunction/core@2.85.0
  - @memberjunction/global@2.85.0

## 2.84.0

### Patch Changes

- Updated dependencies [0b9d691]
  - @memberjunction/core@2.84.0
  - @memberjunction/ng-shared@2.84.0
  - @memberjunction/entity-communications-client@2.84.0
  - @memberjunction/ng-container-directives@2.84.0
  - @memberjunction/communication-types@2.84.0
  - @memberjunction/entity-communications-base@2.84.0
  - @memberjunction/core-entities@2.84.0
  - @memberjunction/global@2.84.0

## 2.83.0

### Patch Changes

- Updated dependencies [e2e0415]
  - @memberjunction/core@2.83.0
  - @memberjunction/ng-shared@2.83.0
  - @memberjunction/ng-container-directives@2.83.0
  - @memberjunction/communication-types@2.83.0
  - @memberjunction/entity-communications-base@2.83.0
  - @memberjunction/entity-communications-client@2.83.0
  - @memberjunction/core-entities@2.83.0
  - @memberjunction/global@2.83.0

## 2.82.0

### Patch Changes

- Updated dependencies [2186d7b]
- Updated dependencies [975e8d1]
  - @memberjunction/core-entities@2.82.0
  - @memberjunction/ng-shared@2.82.0
  - @memberjunction/entity-communications-client@2.82.0
  - @memberjunction/communication-types@2.82.0
  - @memberjunction/entity-communications-base@2.82.0
  - @memberjunction/ng-container-directives@2.82.0
  - @memberjunction/core@2.82.0
  - @memberjunction/global@2.82.0

## 2.81.0

### Patch Changes

- Updated dependencies [6d2d478]
- Updated dependencies [e623f99]
- Updated dependencies [971c5d4]
  - @memberjunction/core@2.81.0
  - @memberjunction/core-entities@2.81.0
  - @memberjunction/ng-shared@2.81.0
  - @memberjunction/ng-container-directives@2.81.0
  - @memberjunction/communication-types@2.81.0
  - @memberjunction/entity-communications-base@2.81.0
  - @memberjunction/entity-communications-client@2.81.0
  - @memberjunction/global@2.81.0

## 2.80.1

### Patch Changes

- @memberjunction/ng-shared@2.80.1
- @memberjunction/ng-container-directives@2.80.1
- @memberjunction/communication-types@2.80.1
- @memberjunction/entity-communications-base@2.80.1
- @memberjunction/entity-communications-client@2.80.1
- @memberjunction/core@2.80.1
- @memberjunction/core-entities@2.80.1
- @memberjunction/global@2.80.1

## 2.80.0

### Patch Changes

- Updated dependencies [7c5f844]
- Updated dependencies [d03dfae]
  - @memberjunction/core@2.80.0
  - @memberjunction/core-entities@2.80.0
  - @memberjunction/ng-shared@2.80.0
  - @memberjunction/entity-communications-client@2.80.0
  - @memberjunction/ng-container-directives@2.80.0
  - @memberjunction/communication-types@2.80.0
  - @memberjunction/entity-communications-base@2.80.0
  - @memberjunction/global@2.80.0

## 2.79.0

### Patch Changes

- Updated dependencies [4bf2634]
- Updated dependencies [907e73f]
  - @memberjunction/core-entities@2.79.0
  - @memberjunction/global@2.79.0
  - @memberjunction/ng-shared@2.79.0
  - @memberjunction/communication-types@2.79.0
  - @memberjunction/entity-communications-base@2.79.0
  - @memberjunction/entity-communications-client@2.79.0
  - @memberjunction/ng-container-directives@2.79.0
  - @memberjunction/core@2.79.0

## 2.78.0

### Patch Changes

- Updated dependencies [06088e5]
  - @memberjunction/core-entities@2.78.0
  - @memberjunction/ng-shared@2.78.0
  - @memberjunction/communication-types@2.78.0
  - @memberjunction/entity-communications-base@2.78.0
  - @memberjunction/entity-communications-client@2.78.0
  - @memberjunction/ng-container-directives@2.78.0
  - @memberjunction/core@2.78.0
  - @memberjunction/global@2.78.0

## 2.77.0

### Patch Changes

- Updated dependencies [d8f14a2]
- Updated dependencies [8ee0d86]
- Updated dependencies [c91269e]
  - @memberjunction/core@2.77.0
  - @memberjunction/core-entities@2.77.0
  - @memberjunction/ng-shared@2.77.0
  - @memberjunction/ng-container-directives@2.77.0
  - @memberjunction/communication-types@2.77.0
  - @memberjunction/entity-communications-base@2.77.0
  - @memberjunction/entity-communications-client@2.77.0
  - @memberjunction/global@2.77.0

## 2.76.0

### Patch Changes

- Updated dependencies [4b27b3c]
- Updated dependencies [7dabb22]
- Updated dependencies [ffda243]
  - @memberjunction/core-entities@2.76.0
  - @memberjunction/core@2.76.0
  - @memberjunction/ng-shared@2.76.0
  - @memberjunction/entity-communications-client@2.76.0
  - @memberjunction/communication-types@2.76.0
  - @memberjunction/entity-communications-base@2.76.0
  - @memberjunction/ng-container-directives@2.76.0
  - @memberjunction/global@2.76.0

## 2.75.0

### Patch Changes

- Updated dependencies [b403003]
  - @memberjunction/ng-container-directives@2.75.0
  - @memberjunction/ng-shared@2.75.0
  - @memberjunction/entity-communications-client@2.75.0
  - @memberjunction/communication-types@2.75.0
  - @memberjunction/entity-communications-base@2.75.0
  - @memberjunction/core@2.75.0
  - @memberjunction/core-entities@2.75.0
  - @memberjunction/global@2.75.0

## 2.74.0

### Patch Changes

- Updated dependencies [b70301e]
- Updated dependencies [d316670]
  - @memberjunction/core-entities@2.74.0
  - @memberjunction/core@2.74.0
  - @memberjunction/ng-shared@2.74.0
  - @memberjunction/communication-types@2.74.0
  - @memberjunction/entity-communications-base@2.74.0
  - @memberjunction/entity-communications-client@2.74.0
  - @memberjunction/ng-container-directives@2.74.0
  - @memberjunction/global@2.74.0

## 2.73.0

### Patch Changes

- Updated dependencies [e99336f]
  - @memberjunction/core-entities@2.73.0
  - @memberjunction/ng-shared@2.73.0
  - @memberjunction/communication-types@2.73.0
  - @memberjunction/entity-communications-base@2.73.0
  - @memberjunction/entity-communications-client@2.73.0
  - @memberjunction/ng-container-directives@2.73.0
  - @memberjunction/core@2.73.0
  - @memberjunction/global@2.73.0

## 2.72.0

### Patch Changes

- Updated dependencies [636b6ee]
  - @memberjunction/core-entities@2.72.0
  - @memberjunction/ng-shared@2.72.0
  - @memberjunction/communication-types@2.72.0
  - @memberjunction/entity-communications-base@2.72.0
  - @memberjunction/entity-communications-client@2.72.0
  - @memberjunction/ng-container-directives@2.72.0
  - @memberjunction/core@2.72.0
  - @memberjunction/global@2.72.0

## 2.71.0

### Patch Changes

- 5a127bb: Remove status badge dots
- Updated dependencies [c5a409c]
- Updated dependencies [5a127bb]
  - @memberjunction/global@2.71.0
  - @memberjunction/ng-shared@2.71.0
  - @memberjunction/ng-container-directives@2.71.0
  - @memberjunction/communication-types@2.71.0
  - @memberjunction/entity-communications-base@2.71.0
  - @memberjunction/entity-communications-client@2.71.0
  - @memberjunction/core@2.71.0
  - @memberjunction/core-entities@2.71.0

## 2.70.0

### Patch Changes

- Updated dependencies [6f74409]
- Updated dependencies [c9d86cd]
  - @memberjunction/global@2.70.0
  - @memberjunction/ng-container-directives@2.70.0
  - @memberjunction/communication-types@2.70.0
  - @memberjunction/entity-communications-base@2.70.0
  - @memberjunction/entity-communications-client@2.70.0
  - @memberjunction/core@2.70.0
  - @memberjunction/core-entities@2.70.0
  - @memberjunction/ng-shared@2.70.0

## 2.69.1

### Patch Changes

- Updated dependencies [2aebdf5]
  - @memberjunction/core@2.69.1
  - @memberjunction/ng-shared@2.69.1
  - @memberjunction/ng-container-directives@2.69.1
  - @memberjunction/communication-types@2.69.1
  - @memberjunction/entity-communications-base@2.69.1
  - @memberjunction/entity-communications-client@2.69.1
  - @memberjunction/core-entities@2.69.1
  - @memberjunction/global@2.69.1

## 2.69.0

### Patch Changes

- Updated dependencies [79e8509]
  - @memberjunction/core@2.69.0
  - @memberjunction/global@2.69.0
  - @memberjunction/ng-shared@2.69.0
  - @memberjunction/ng-container-directives@2.69.0
  - @memberjunction/communication-types@2.69.0
  - @memberjunction/entity-communications-base@2.69.0
  - @memberjunction/entity-communications-client@2.69.0
  - @memberjunction/core-entities@2.69.0

## 2.68.0

### Patch Changes

- Updated dependencies [b10b7e6]
  - @memberjunction/core@2.68.0
  - @memberjunction/ng-shared@2.68.0
  - @memberjunction/ng-container-directives@2.68.0
  - @memberjunction/communication-types@2.68.0
  - @memberjunction/entity-communications-base@2.68.0
  - @memberjunction/entity-communications-client@2.68.0
  - @memberjunction/core-entities@2.68.0
  - @memberjunction/global@2.68.0

## 2.67.0

### Patch Changes

- @memberjunction/ng-shared@2.67.0
- @memberjunction/ng-container-directives@2.67.0
- @memberjunction/communication-types@2.67.0
- @memberjunction/entity-communications-base@2.67.0
- @memberjunction/entity-communications-client@2.67.0
- @memberjunction/core@2.67.0
- @memberjunction/core-entities@2.67.0
- @memberjunction/global@2.67.0

## 2.66.0

### Patch Changes

- @memberjunction/ng-shared@2.66.0
- @memberjunction/entity-communications-client@2.66.0
- @memberjunction/ng-container-directives@2.66.0
- @memberjunction/communication-types@2.66.0
- @memberjunction/entity-communications-base@2.66.0
- @memberjunction/core@2.66.0
- @memberjunction/core-entities@2.66.0
- @memberjunction/global@2.66.0

## 2.65.0

### Patch Changes

- Updated dependencies [619488f]
- Updated dependencies [b029c5d]
  - @memberjunction/global@2.65.0
  - @memberjunction/core-entities@2.65.0
  - @memberjunction/ng-container-directives@2.65.0
  - @memberjunction/communication-types@2.65.0
  - @memberjunction/entity-communications-base@2.65.0
  - @memberjunction/entity-communications-client@2.65.0
  - @memberjunction/core@2.65.0
  - @memberjunction/ng-shared@2.65.0

## 2.64.0

### Patch Changes

- Updated dependencies [e775f2b]
  - @memberjunction/core-entities@2.64.0
  - @memberjunction/ng-shared@2.64.0
  - @memberjunction/communication-types@2.64.0
  - @memberjunction/entity-communications-base@2.64.0
  - @memberjunction/entity-communications-client@2.64.0
  - @memberjunction/ng-container-directives@2.64.0
  - @memberjunction/core@2.64.0
  - @memberjunction/global@2.64.0

## 2.63.1

### Patch Changes

- Updated dependencies [59e2c4b]
  - @memberjunction/global@2.63.1
  - @memberjunction/ng-container-directives@2.63.1
  - @memberjunction/communication-types@2.63.1
  - @memberjunction/entity-communications-base@2.63.1
  - @memberjunction/entity-communications-client@2.63.1
  - @memberjunction/core@2.63.1
  - @memberjunction/core-entities@2.63.1
  - @memberjunction/ng-shared@2.63.1

## 2.63.0

### Patch Changes

- Updated dependencies [28e8a85]
  - @memberjunction/core-entities@2.63.0
  - @memberjunction/ng-shared@2.63.0
  - @memberjunction/communication-types@2.63.0
  - @memberjunction/entity-communications-base@2.63.0
  - @memberjunction/entity-communications-client@2.63.0
  - @memberjunction/ng-container-directives@2.63.0
  - @memberjunction/core@2.63.0
  - @memberjunction/global@2.63.0

## 2.62.0

### Patch Changes

- Updated dependencies [c995603]
  - @memberjunction/core-entities@2.62.0
  - @memberjunction/ng-shared@2.62.0
  - @memberjunction/communication-types@2.62.0
  - @memberjunction/entity-communications-base@2.62.0
  - @memberjunction/entity-communications-client@2.62.0
  - @memberjunction/ng-container-directives@2.62.0
  - @memberjunction/core@2.62.0
  - @memberjunction/global@2.62.0

## 2.61.0

### Patch Changes

- @memberjunction/ng-shared@2.61.0
- @memberjunction/ng-container-directives@2.61.0
- @memberjunction/communication-types@2.61.0
- @memberjunction/entity-communications-base@2.61.0
- @memberjunction/entity-communications-client@2.61.0
- @memberjunction/core@2.61.0
- @memberjunction/core-entities@2.61.0
- @memberjunction/global@2.61.0

## 2.60.0

### Patch Changes

- Updated dependencies [b5fa80a]
- Updated dependencies [e30ee12]
- Updated dependencies [e512e4e]
  - @memberjunction/core@2.60.0
  - @memberjunction/core-entities@2.60.0
  - @memberjunction/ng-shared@2.60.0
  - @memberjunction/ng-container-directives@2.60.0
  - @memberjunction/communication-types@2.60.0
  - @memberjunction/entity-communications-base@2.60.0
  - @memberjunction/entity-communications-client@2.60.0
  - @memberjunction/global@2.60.0

## 2.59.0

### Patch Changes

- @memberjunction/ng-shared@2.59.0
- @memberjunction/ng-container-directives@2.59.0
- @memberjunction/communication-types@2.59.0
- @memberjunction/entity-communications-base@2.59.0
- @memberjunction/entity-communications-client@2.59.0
- @memberjunction/core@2.59.0
- @memberjunction/core-entities@2.59.0
- @memberjunction/global@2.59.0

## 2.58.0

### Patch Changes

- Updated dependencies [def26fe]
  - @memberjunction/core@2.58.0
  - @memberjunction/ng-shared@2.58.0
  - @memberjunction/ng-container-directives@2.58.0
  - @memberjunction/communication-types@2.58.0
  - @memberjunction/entity-communications-base@2.58.0
  - @memberjunction/entity-communications-client@2.58.0
  - @memberjunction/core-entities@2.58.0
  - @memberjunction/global@2.58.0

## 2.57.0

### Patch Changes

- Updated dependencies [0ba485f]
  - @memberjunction/core@2.57.0
  - @memberjunction/core-entities@2.57.0
  - @memberjunction/global@2.57.0
  - @memberjunction/ng-shared@2.57.0
  - @memberjunction/ng-container-directives@2.57.0
  - @memberjunction/communication-types@2.57.0
  - @memberjunction/entity-communications-base@2.57.0
  - @memberjunction/entity-communications-client@2.57.0

## 2.56.0

### Patch Changes

- Updated dependencies [bf24cae]
  - @memberjunction/core-entities@2.56.0
  - @memberjunction/ng-shared@2.56.0
  - @memberjunction/communication-types@2.56.0
  - @memberjunction/entity-communications-base@2.56.0
  - @memberjunction/entity-communications-client@2.56.0
  - @memberjunction/ng-container-directives@2.56.0
  - @memberjunction/core@2.56.0
  - @memberjunction/global@2.56.0

## 2.55.0

### Patch Changes

- Updated dependencies [659f892]
  - @memberjunction/core-entities@2.55.0
  - @memberjunction/ng-shared@2.55.0
  - @memberjunction/communication-types@2.55.0
  - @memberjunction/entity-communications-base@2.55.0
  - @memberjunction/entity-communications-client@2.55.0
  - @memberjunction/ng-container-directives@2.55.0
  - @memberjunction/core@2.55.0
  - @memberjunction/global@2.55.0

## 2.54.0

### Patch Changes

- Updated dependencies [20f424d]
  - @memberjunction/core@2.54.0
  - @memberjunction/ng-shared@2.54.0
  - @memberjunction/ng-container-directives@2.54.0
  - @memberjunction/communication-types@2.54.0
  - @memberjunction/entity-communications-base@2.54.0
  - @memberjunction/entity-communications-client@2.54.0
  - @memberjunction/core-entities@2.54.0
  - @memberjunction/global@2.54.0

## 2.53.0

### Patch Changes

- Updated dependencies [bddc4ea]
- Updated dependencies [51fe03b]
  - @memberjunction/core@2.53.0
  - @memberjunction/core-entities@2.53.0
  - @memberjunction/ng-container-directives@2.53.0
  - @memberjunction/ng-shared@2.53.0
  - @memberjunction/communication-types@2.53.0
  - @memberjunction/entity-communications-base@2.53.0
  - @memberjunction/entity-communications-client@2.53.0
  - @memberjunction/global@2.53.0

## 2.52.0

### Patch Changes

- Updated dependencies [e926106]
  - @memberjunction/core@2.52.0
  - @memberjunction/core-entities@2.52.0
  - @memberjunction/ng-shared@2.52.0
  - @memberjunction/ng-container-directives@2.52.0
  - @memberjunction/communication-types@2.52.0
  - @memberjunction/entity-communications-base@2.52.0
  - @memberjunction/entity-communications-client@2.52.0
  - @memberjunction/global@2.52.0

## 2.51.0

### Patch Changes

- Updated dependencies [7a9b88e]
- Updated dependencies [53f8167]
  - @memberjunction/core@2.51.0
  - @memberjunction/core-entities@2.51.0
  - @memberjunction/ng-shared@2.51.0
  - @memberjunction/ng-container-directives@2.51.0
  - @memberjunction/communication-types@2.51.0
  - @memberjunction/entity-communications-base@2.51.0
  - @memberjunction/entity-communications-client@2.51.0
  - @memberjunction/global@2.51.0

## 2.50.0

### Patch Changes

- @memberjunction/ng-shared@2.50.0
- @memberjunction/ng-container-directives@2.50.0
- @memberjunction/communication-types@2.50.0
- @memberjunction/entity-communications-base@2.50.0
- @memberjunction/entity-communications-client@2.50.0
- @memberjunction/core@2.50.0
- @memberjunction/core-entities@2.50.0
- @memberjunction/global@2.50.0

## 2.49.0

### Minor Changes

- 62cf1b6: Removed TypeORM which resulted in changes to nearly every package

### Patch Changes

- Updated dependencies [2f974e2]
- Updated dependencies [cc52ced]
- Updated dependencies [ca3365f]
- Updated dependencies [db17ed7]
- Updated dependencies [62cf1b6]
  - @memberjunction/core-entities@2.49.0
  - @memberjunction/core@2.49.0
  - @memberjunction/global@2.49.0
  - @memberjunction/ng-shared@2.49.0
  - @memberjunction/ng-container-directives@2.49.0
  - @memberjunction/communication-types@2.49.0
  - @memberjunction/entity-communications-base@2.49.0
  - @memberjunction/entity-communications-client@2.49.0

## 2.48.0

### Patch Changes

- Updated dependencies [bb01fcf]
- Updated dependencies [031e724]
  - @memberjunction/core@2.48.0
  - @memberjunction/core-entities@2.48.0
  - @memberjunction/ng-shared@2.48.0
  - @memberjunction/ng-container-directives@2.48.0
  - @memberjunction/communication-types@2.48.0
  - @memberjunction/entity-communications-base@2.48.0
  - @memberjunction/entity-communications-client@2.48.0
  - @memberjunction/global@2.48.0

## 2.47.0

### Patch Changes

- @memberjunction/ng-shared@2.47.0
- @memberjunction/ng-container-directives@2.47.0
- @memberjunction/communication-types@2.47.0
- @memberjunction/entity-communications-base@2.47.0
- @memberjunction/entity-communications-client@2.47.0
- @memberjunction/core@2.47.0
- @memberjunction/core-entities@2.47.0
- @memberjunction/global@2.47.0

## 2.46.0

### Patch Changes

- @memberjunction/ng-shared@2.46.0
- @memberjunction/ng-container-directives@2.46.0
- @memberjunction/communication-types@2.46.0
- @memberjunction/entity-communications-base@2.46.0
- @memberjunction/entity-communications-client@2.46.0
- @memberjunction/core@2.46.0
- @memberjunction/core-entities@2.46.0
- @memberjunction/global@2.46.0

## 2.45.0

### Patch Changes

- Updated dependencies [556ee8d]
  - @memberjunction/core-entities@2.45.0
  - @memberjunction/ng-shared@2.45.0
  - @memberjunction/communication-types@2.45.0
  - @memberjunction/entity-communications-base@2.45.0
  - @memberjunction/entity-communications-client@2.45.0
  - @memberjunction/ng-container-directives@2.45.0
  - @memberjunction/core@2.45.0
  - @memberjunction/global@2.45.0

## 2.44.0

### Patch Changes

- Updated dependencies [fbc30dc]
- Updated dependencies [99b27c5]
- Updated dependencies [091c5f6]
  - @memberjunction/core@2.44.0
  - @memberjunction/core-entities@2.44.0
  - @memberjunction/ng-shared@2.44.0
  - @memberjunction/ng-container-directives@2.44.0
  - @memberjunction/communication-types@2.44.0
  - @memberjunction/entity-communications-base@2.44.0
  - @memberjunction/entity-communications-client@2.44.0
  - @memberjunction/global@2.44.0

## 2.43.0

### Patch Changes

- Updated dependencies [1629c04]
  - @memberjunction/core@2.43.0
  - @memberjunction/ng-shared@2.43.0
  - @memberjunction/ng-container-directives@2.43.0
  - @memberjunction/communication-types@2.43.0
  - @memberjunction/entity-communications-base@2.43.0
  - @memberjunction/entity-communications-client@2.43.0
  - @memberjunction/core-entities@2.43.0
  - @memberjunction/global@2.43.0

## 2.42.1

### Patch Changes

- @memberjunction/ng-shared@2.42.1
- @memberjunction/ng-container-directives@2.42.1
- @memberjunction/communication-types@2.42.1
- @memberjunction/entity-communications-base@2.42.1
- @memberjunction/entity-communications-client@2.42.1
- @memberjunction/core@2.42.1
- @memberjunction/core-entities@2.42.1
- @memberjunction/global@2.42.1

## 2.42.0

### Patch Changes

- @memberjunction/ng-shared@2.42.0
- @memberjunction/ng-container-directives@2.42.0
- @memberjunction/communication-types@2.42.0
- @memberjunction/entity-communications-base@2.42.0
- @memberjunction/entity-communications-client@2.42.0
- @memberjunction/core@2.42.0
- @memberjunction/core-entities@2.42.0
- @memberjunction/global@2.42.0

## 2.41.0

### Patch Changes

- Updated dependencies [3be3f71]
- Updated dependencies [7e0523d]
  - @memberjunction/core@2.41.0
  - @memberjunction/core-entities@2.41.0
  - @memberjunction/ng-shared@2.41.0
  - @memberjunction/ng-container-directives@2.41.0
  - @memberjunction/communication-types@2.41.0
  - @memberjunction/entity-communications-base@2.41.0
  - @memberjunction/entity-communications-client@2.41.0
  - @memberjunction/global@2.41.0

## 2.40.0

### Patch Changes

- @memberjunction/ng-shared@2.40.0
- @memberjunction/ng-container-directives@2.40.0
- @memberjunction/communication-types@2.40.0
- @memberjunction/entity-communications-base@2.40.0
- @memberjunction/entity-communications-client@2.40.0
- @memberjunction/core@2.40.0
- @memberjunction/core-entities@2.40.0
- @memberjunction/global@2.40.0

## 2.39.0

### Patch Changes

- Updated dependencies [c9ccc36]
  - @memberjunction/core-entities@2.39.0
  - @memberjunction/ng-shared@2.39.0
  - @memberjunction/communication-types@2.39.0
  - @memberjunction/entity-communications-base@2.39.0
  - @memberjunction/entity-communications-client@2.39.0
  - @memberjunction/ng-container-directives@2.39.0
  - @memberjunction/core@2.39.0
  - @memberjunction/global@2.39.0

## 2.38.0

### Patch Changes

- Updated dependencies [c835ded]
  - @memberjunction/core-entities@2.38.0
  - @memberjunction/ng-shared@2.38.0
  - @memberjunction/communication-types@2.38.0
  - @memberjunction/entity-communications-base@2.38.0
  - @memberjunction/entity-communications-client@2.38.0
  - @memberjunction/ng-container-directives@2.38.0
  - @memberjunction/core@2.38.0
  - @memberjunction/global@2.38.0

## 2.37.1

### Patch Changes

- @memberjunction/ng-shared@2.37.1
- @memberjunction/ng-container-directives@2.37.1
- @memberjunction/communication-types@2.37.1
- @memberjunction/entity-communications-base@2.37.1
- @memberjunction/entity-communications-client@2.37.1
- @memberjunction/core@2.37.1
- @memberjunction/core-entities@2.37.1
- @memberjunction/global@2.37.1

## 2.37.0

### Patch Changes

- Updated dependencies [1418b71]
- Updated dependencies [6a75f8d]
  - @memberjunction/core-entities@2.37.0
  - @memberjunction/ng-container-directives@2.37.0
  - @memberjunction/ng-shared@2.37.0
  - @memberjunction/communication-types@2.37.0
  - @memberjunction/entity-communications-base@2.37.0
  - @memberjunction/entity-communications-client@2.37.0
  - @memberjunction/core@2.37.0
  - @memberjunction/global@2.37.0

## 2.36.1

### Patch Changes

- Updated dependencies [9d709e2]
  - @memberjunction/core@2.36.1
  - @memberjunction/ng-shared@2.36.1
  - @memberjunction/ng-container-directives@2.36.1
  - @memberjunction/communication-types@2.36.1
  - @memberjunction/entity-communications-base@2.36.1
  - @memberjunction/entity-communications-client@2.36.1
  - @memberjunction/core-entities@2.36.1
  - @memberjunction/global@2.36.1

## 2.36.0

### Minor Changes

- 920867c: This PR mainly introduces the components to wire up the new Skip Learning Cycle. It also includes the addition of several reasoning models. Changes include:Additions to the AskSkipResolver.ts file: Includes methods to build the necessary entities for a call to the learning cycle API, the actual call to the API, and post-processing of resulting note changes.Addition of a LearningCycleScheduler: This class handles the asynchronous calls to the learning cycle API on an interval that defaults to 60 minutes.Reasoning models from OpenAI and Gemini added to AI Models tableNew field "SupportsEffortLevel" added to AI Models table
- 2e6fd3c: This PR mainly introduces the components to wire up the new Skip Learning Cycle. It also includes the addition of several reasoning models. Changes include:Additions to the AskSkipResolver.ts file: Includes methods to build the necessary entities for a call to the learning cycle API, the actual call to the API, and post-processing of resulting note changes.Addition of a LearningCycleScheduler: This class handles the asynchronous calls to the learning cycle API on an interval that defaults to 60 minutes.Reasoning models from OpenAI and Gemini added to AI Models tableNew field "SupportsEffortLevel" added to AI Models table

### Patch Changes

- Updated dependencies [920867c]
- Updated dependencies [2e6fd3c]
- Updated dependencies [160f24f]
  - @memberjunction/ng-container-directives@2.36.0
  - @memberjunction/entity-communications-client@2.36.0
  - @memberjunction/entity-communications-base@2.36.0
  - @memberjunction/communication-types@2.36.0
  - @memberjunction/ng-shared@2.36.0
  - @memberjunction/core-entities@2.36.0
  - @memberjunction/global@2.36.0
  - @memberjunction/core@2.36.0

## 2.35.1

### Patch Changes

- Updated dependencies [3e7ec64]
  - @memberjunction/core@2.35.1
  - @memberjunction/ng-shared@2.35.1
  - @memberjunction/ng-container-directives@2.35.1
  - @memberjunction/communication-types@2.35.1
  - @memberjunction/entity-communications-base@2.35.1
  - @memberjunction/entity-communications-client@2.35.1
  - @memberjunction/core-entities@2.35.1
  - @memberjunction/global@2.35.1

## 2.35.0

### Patch Changes

- @memberjunction/ng-shared@2.35.0
- @memberjunction/ng-container-directives@2.35.0
- @memberjunction/communication-types@2.35.0
- @memberjunction/entity-communications-base@2.35.0
- @memberjunction/entity-communications-client@2.35.0
- @memberjunction/core@2.35.0
- @memberjunction/core-entities@2.35.0
- @memberjunction/global@2.35.0

## 2.34.2

### Patch Changes

- @memberjunction/ng-shared@2.34.2
- @memberjunction/ng-container-directives@2.34.2
- @memberjunction/communication-types@2.34.2
- @memberjunction/entity-communications-base@2.34.2
- @memberjunction/entity-communications-client@2.34.2
- @memberjunction/core@2.34.2
- @memberjunction/core-entities@2.34.2
- @memberjunction/global@2.34.2

## 2.34.1

### Patch Changes

- @memberjunction/ng-shared@2.34.1
- @memberjunction/ng-container-directives@2.34.1
- @memberjunction/communication-types@2.34.1
- @memberjunction/entity-communications-base@2.34.1
- @memberjunction/entity-communications-client@2.34.1
- @memberjunction/core@2.34.1
- @memberjunction/core-entities@2.34.1
- @memberjunction/global@2.34.1

## 2.34.0

### Patch Changes

- Updated dependencies [e60f326]
- Updated dependencies [785f06a]
  - @memberjunction/core-entities@2.34.0
  - @memberjunction/core@2.34.0
  - @memberjunction/ng-shared@2.34.0
  - @memberjunction/communication-types@2.34.0
  - @memberjunction/entity-communications-base@2.34.0
  - @memberjunction/entity-communications-client@2.34.0
  - @memberjunction/ng-container-directives@2.34.0
  - @memberjunction/global@2.34.0

## 2.33.0

### Patch Changes

- Updated dependencies [42b7deb]
- Updated dependencies [aab9935]
  - @memberjunction/ng-shared@2.33.0
  - @memberjunction/communication-types@2.33.0
  - @memberjunction/entity-communications-base@2.33.0
  - @memberjunction/entity-communications-client@2.33.0
  - @memberjunction/ng-container-directives@2.33.0
  - @memberjunction/core@2.33.0
  - @memberjunction/core-entities@2.33.0
  - @memberjunction/global@2.33.0

## 2.32.2

### Patch Changes

- @memberjunction/ng-shared@2.32.2
- @memberjunction/ng-container-directives@2.32.2
- @memberjunction/communication-types@2.32.2
- @memberjunction/entity-communications-base@2.32.2
- @memberjunction/entity-communications-client@2.32.2
- @memberjunction/core@2.32.2
- @memberjunction/core-entities@2.32.2
- @memberjunction/global@2.32.2

## 2.32.1

### Patch Changes

- @memberjunction/ng-shared@2.32.1
- @memberjunction/ng-container-directives@2.32.1
- @memberjunction/communication-types@2.32.1
- @memberjunction/entity-communications-base@2.32.1
- @memberjunction/entity-communications-client@2.32.1
- @memberjunction/core@2.32.1
- @memberjunction/core-entities@2.32.1
- @memberjunction/global@2.32.1

## 2.32.0

### Patch Changes

- @memberjunction/ng-shared@2.32.0
- @memberjunction/ng-container-directives@2.32.0
- @memberjunction/communication-types@2.32.0
- @memberjunction/entity-communications-base@2.32.0
- @memberjunction/entity-communications-client@2.32.0
- @memberjunction/core@2.32.0
- @memberjunction/core-entities@2.32.0
- @memberjunction/global@2.32.0

## 2.31.0

### Patch Changes

- Updated dependencies [0899b8b]
  - @memberjunction/communication-types@2.31.0
  - @memberjunction/entity-communications-base@2.31.0
  - @memberjunction/ng-shared@2.31.0
  - @memberjunction/entity-communications-client@2.31.0
  - @memberjunction/ng-container-directives@2.31.0
  - @memberjunction/core@2.31.0
  - @memberjunction/core-entities@2.31.0
  - @memberjunction/global@2.31.0

## 2.30.0

### Patch Changes

- Updated dependencies [a3ab749]
- Updated dependencies [6b5278a]
  - @memberjunction/core-entities@2.30.0
  - @memberjunction/global@2.30.0
  - @memberjunction/communication-types@2.30.0
  - @memberjunction/ng-shared@2.30.0
  - @memberjunction/entity-communications-base@2.30.0
  - @memberjunction/entity-communications-client@2.30.0
  - @memberjunction/ng-container-directives@2.30.0
  - @memberjunction/core@2.30.0

## 2.29.2

### Patch Changes

- Updated dependencies [07bde92]
- Updated dependencies [64aa7f0]
- Updated dependencies [69c3505]
  - @memberjunction/core@2.29.2
  - @memberjunction/core-entities@2.29.2
  - @memberjunction/ng-shared@2.29.2
  - @memberjunction/ng-container-directives@2.29.2
  - @memberjunction/communication-types@2.29.2
  - @memberjunction/entity-communications-base@2.29.2
  - @memberjunction/entity-communications-client@2.29.2
  - @memberjunction/global@2.29.2

## 2.28.0

### Patch Changes

- Updated dependencies [8259093]
- Updated dependencies [ffb98bf]
  - @memberjunction/core@2.28.0
  - @memberjunction/communication-types@2.28.0
  - @memberjunction/ng-shared@2.28.0
  - @memberjunction/ng-container-directives@2.28.0
  - @memberjunction/entity-communications-base@2.28.0
  - @memberjunction/entity-communications-client@2.28.0
  - @memberjunction/core-entities@2.28.0
  - @memberjunction/global@2.28.0

## 2.27.1

### Patch Changes

- @memberjunction/ng-shared@2.27.1
- @memberjunction/ng-container-directives@2.27.1
- @memberjunction/communication-types@2.27.1
- @memberjunction/entity-communications-base@2.27.1
- @memberjunction/entity-communications-client@2.27.1
- @memberjunction/core@2.27.1
- @memberjunction/core-entities@2.27.1
- @memberjunction/global@2.27.1

## 2.27.0

### Patch Changes

- Updated dependencies [54ab868]
- Updated dependencies [5a81451]
  - @memberjunction/core@2.27.0
  - @memberjunction/core-entities@2.27.0
  - @memberjunction/ng-shared@2.27.0
  - @memberjunction/ng-container-directives@2.27.0
  - @memberjunction/communication-types@2.27.0
  - @memberjunction/entity-communications-base@2.27.0
  - @memberjunction/entity-communications-client@2.27.0
  - @memberjunction/global@2.27.0

## 2.26.1

### Patch Changes

- @memberjunction/ng-shared@2.26.1
- @memberjunction/ng-container-directives@2.26.1
- @memberjunction/communication-types@2.26.1
- @memberjunction/entity-communications-base@2.26.1
- @memberjunction/entity-communications-client@2.26.1
- @memberjunction/core@2.26.1
- @memberjunction/core-entities@2.26.1
- @memberjunction/global@2.26.1

## 2.26.0

### Patch Changes

- Updated dependencies [23801c5]
  - @memberjunction/core@2.26.0
  - @memberjunction/ng-shared@2.26.0
  - @memberjunction/ng-container-directives@2.26.0
  - @memberjunction/communication-types@2.26.0
  - @memberjunction/entity-communications-base@2.26.0
  - @memberjunction/entity-communications-client@2.26.0
  - @memberjunction/core-entities@2.26.0
  - @memberjunction/global@2.26.0

## 2.25.0

### Patch Changes

- Updated dependencies [fd07dcd]
- Updated dependencies [26c990d]
- Updated dependencies [86e6d3b]
  - @memberjunction/core@2.25.0
  - @memberjunction/ng-shared@2.25.0
  - @memberjunction/ng-container-directives@2.25.0
  - @memberjunction/communication-types@2.25.0
  - @memberjunction/entity-communications-base@2.25.0
  - @memberjunction/entity-communications-client@2.25.0
  - @memberjunction/core-entities@2.25.0
  - @memberjunction/global@2.25.0

## 2.24.1

### Patch Changes

- @memberjunction/ng-shared@2.24.1
- @memberjunction/ng-container-directives@2.24.1
- @memberjunction/communication-types@2.24.1
- @memberjunction/entity-communications-base@2.24.1
- @memberjunction/entity-communications-client@2.24.1
- @memberjunction/core@2.24.1
- @memberjunction/core-entities@2.24.1
- @memberjunction/global@2.24.1

## 2.24.0

### Patch Changes

- Updated dependencies [9cb85cc]
- Updated dependencies [7c6ff41]
  - @memberjunction/global@2.24.0
  - @memberjunction/core-entities@2.24.0
  - @memberjunction/ng-container-directives@2.24.0
  - @memberjunction/communication-types@2.24.0
  - @memberjunction/entity-communications-base@2.24.0
  - @memberjunction/entity-communications-client@2.24.0
  - @memberjunction/core@2.24.0
  - @memberjunction/ng-shared@2.24.0

## 2.23.2

### Patch Changes

- @memberjunction/ng-shared@2.23.2
- @memberjunction/ng-container-directives@2.23.2
- @memberjunction/communication-types@2.23.2
- @memberjunction/entity-communications-base@2.23.2
- @memberjunction/entity-communications-client@2.23.2
- @memberjunction/core@2.23.2
- @memberjunction/core-entities@2.23.2
- @memberjunction/global@2.23.2

## 2.23.1

### Patch Changes

- @memberjunction/ng-shared@2.23.1
- @memberjunction/ng-container-directives@2.23.1
- @memberjunction/communication-types@2.23.1
- @memberjunction/entity-communications-base@2.23.1
- @memberjunction/entity-communications-client@2.23.1
- @memberjunction/core@2.23.1
- @memberjunction/core-entities@2.23.1
- @memberjunction/global@2.23.1

## 2.23.0

### Patch Changes

- Updated dependencies [38b7507]
  - @memberjunction/global@2.23.0
  - @memberjunction/ng-container-directives@2.23.0
  - @memberjunction/communication-types@2.23.0
  - @memberjunction/entity-communications-base@2.23.0
  - @memberjunction/entity-communications-client@2.23.0
  - @memberjunction/core@2.23.0
  - @memberjunction/core-entities@2.23.0
  - @memberjunction/ng-shared@2.23.0

## 2.22.2

### Patch Changes

- Updated dependencies [94ebf81]
  - @memberjunction/core@2.22.2
  - @memberjunction/ng-shared@2.22.2
  - @memberjunction/ng-container-directives@2.22.2
  - @memberjunction/communication-types@2.22.2
  - @memberjunction/entity-communications-base@2.22.2
  - @memberjunction/entity-communications-client@2.22.2
  - @memberjunction/core-entities@2.22.2
  - @memberjunction/global@2.22.2

## 2.22.1

### Patch Changes

- @memberjunction/ng-shared@2.22.1
- @memberjunction/ng-container-directives@2.22.1
- @memberjunction/communication-types@2.22.1
- @memberjunction/entity-communications-base@2.22.1
- @memberjunction/entity-communications-client@2.22.1
- @memberjunction/core@2.22.1
- @memberjunction/core-entities@2.22.1
- @memberjunction/global@2.22.1

## 2.22.0

### Patch Changes

- Updated dependencies [a598f1a]
- Updated dependencies [9660275]
  - @memberjunction/core@2.22.0
  - @memberjunction/global@2.22.0
  - @memberjunction/ng-shared@2.22.0
  - @memberjunction/entity-communications-client@2.22.0
  - @memberjunction/ng-container-directives@2.22.0
  - @memberjunction/communication-types@2.22.0
  - @memberjunction/entity-communications-base@2.22.0
  - @memberjunction/core-entities@2.22.0

This log was last generated on Thu, 06 Feb 2025 05:11:44 GMT and should not be manually modified.

<!-- Start content -->

## 2.21.0

Thu, 06 Feb 2025 05:11:44 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/core-entities to v2.21.0
- Bump @memberjunction/global to v2.21.0
- Bump @memberjunction/core to v2.21.0
- Bump @memberjunction/communication-types to v2.21.0
- Bump @memberjunction/entity-communications-base to v2.21.0
- Bump @memberjunction/entity-communications-client to v2.21.0
- Bump @memberjunction/ng-container-directives to v2.21.0
- Bump @memberjunction/ng-shared to v2.21.0

## 2.20.3

Thu, 06 Feb 2025 04:34:26 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)

### Patches

- Bump @memberjunction/core-entities to v2.20.3
- Bump @memberjunction/global to v2.20.3
- Bump @memberjunction/core to v2.20.3
- Bump @memberjunction/communication-types to v2.20.3
- Bump @memberjunction/entity-communications-base to v2.20.3
- Bump @memberjunction/entity-communications-client to v2.20.3
- Bump @memberjunction/ng-container-directives to v2.20.3
- Bump @memberjunction/ng-shared to v2.20.3

## 2.20.2

Mon, 03 Feb 2025 01:16:07 GMT

### Patches

- Bump @memberjunction/core-entities to v2.20.2
- Bump @memberjunction/global to v2.20.2
- Bump @memberjunction/core to v2.20.2
- Bump @memberjunction/communication-types to v2.20.2
- Bump @memberjunction/entity-communications-base to v2.20.2
- Bump @memberjunction/entity-communications-client to v2.20.2
- Bump @memberjunction/ng-container-directives to v2.20.2
- Bump @memberjunction/ng-shared to v2.20.2

## 2.20.1

Mon, 27 Jan 2025 02:32:09 GMT

### Patches

- Bump @memberjunction/core-entities to v2.20.1
- Bump @memberjunction/global to v2.20.1
- Bump @memberjunction/core to v2.20.1
- Bump @memberjunction/communication-types to v2.20.1
- Bump @memberjunction/entity-communications-base to v2.20.1
- Bump @memberjunction/entity-communications-client to v2.20.1
- Bump @memberjunction/ng-container-directives to v2.20.1
- Bump @memberjunction/ng-shared to v2.20.1

## 2.20.0

Sun, 26 Jan 2025 20:07:04 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/core-entities to v2.20.0
- Bump @memberjunction/global to v2.20.0
- Bump @memberjunction/core to v2.20.0
- Bump @memberjunction/communication-types to v2.20.0
- Bump @memberjunction/entity-communications-base to v2.20.0
- Bump @memberjunction/entity-communications-client to v2.20.0
- Bump @memberjunction/ng-container-directives to v2.20.0
- Bump @memberjunction/ng-shared to v2.20.0

## 2.19.5

Thu, 23 Jan 2025 21:51:08 GMT

### Patches

- Bump @memberjunction/core-entities to v2.19.5
- Bump @memberjunction/global to v2.19.5
- Bump @memberjunction/core to v2.19.5
- Bump @memberjunction/communication-types to v2.19.5
- Bump @memberjunction/entity-communications-base to v2.19.5
- Bump @memberjunction/entity-communications-client to v2.19.5
- Bump @memberjunction/ng-container-directives to v2.19.5
- Bump @memberjunction/ng-shared to v2.19.5

## 2.19.4

Thu, 23 Jan 2025 17:28:51 GMT

### Patches

- Bump @memberjunction/core-entities to v2.19.4
- Bump @memberjunction/global to v2.19.4
- Bump @memberjunction/core to v2.19.4
- Bump @memberjunction/communication-types to v2.19.4
- Bump @memberjunction/entity-communications-base to v2.19.4
- Bump @memberjunction/entity-communications-client to v2.19.4
- Bump @memberjunction/ng-container-directives to v2.19.4
- Bump @memberjunction/ng-shared to v2.19.4

## 2.19.3

Wed, 22 Jan 2025 21:05:42 GMT

### Patches

- Bump @memberjunction/core-entities to v2.19.3
- Bump @memberjunction/global to v2.19.3
- Bump @memberjunction/core to v2.19.3
- Bump @memberjunction/communication-types to v2.19.3
- Bump @memberjunction/entity-communications-base to v2.19.3
- Bump @memberjunction/entity-communications-client to v2.19.3
- Bump @memberjunction/ng-container-directives to v2.19.3
- Bump @memberjunction/ng-shared to v2.19.3

## 2.19.2

Wed, 22 Jan 2025 16:39:41 GMT

### Patches

- Bump @memberjunction/core-entities to v2.19.2
- Bump @memberjunction/global to v2.19.2
- Bump @memberjunction/core to v2.19.2
- Bump @memberjunction/communication-types to v2.19.2
- Bump @memberjunction/entity-communications-base to v2.19.2
- Bump @memberjunction/entity-communications-client to v2.19.2
- Bump @memberjunction/ng-container-directives to v2.19.2
- Bump @memberjunction/ng-shared to v2.19.2

## 2.19.1

Tue, 21 Jan 2025 14:07:27 GMT

### Patches

- Bump @memberjunction/core-entities to v2.19.1
- Bump @memberjunction/global to v2.19.1
- Bump @memberjunction/core to v2.19.1
- Bump @memberjunction/communication-types to v2.19.1
- Bump @memberjunction/entity-communications-base to v2.19.1
- Bump @memberjunction/entity-communications-client to v2.19.1
- Bump @memberjunction/ng-container-directives to v2.19.1
- Bump @memberjunction/ng-shared to v2.19.1

## 2.19.0

Tue, 21 Jan 2025 00:15:48 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/core-entities to v2.19.0
- Bump @memberjunction/global to v2.19.0
- Bump @memberjunction/core to v2.19.0
- Bump @memberjunction/communication-types to v2.19.0
- Bump @memberjunction/entity-communications-base to v2.19.0
- Bump @memberjunction/entity-communications-client to v2.19.0
- Bump @memberjunction/ng-container-directives to v2.19.0
- Bump @memberjunction/ng-shared to v2.19.0

## 2.18.3

Fri, 17 Jan 2025 01:58:34 GMT

### Patches

- Bump @memberjunction/core-entities to v2.18.3
- Bump @memberjunction/global to v2.18.3
- Bump @memberjunction/core to v2.18.3
- Bump @memberjunction/communication-types to v2.18.3
- Bump @memberjunction/entity-communications-base to v2.18.3
- Bump @memberjunction/entity-communications-client to v2.18.3
- Bump @memberjunction/ng-container-directives to v2.18.3
- Bump @memberjunction/ng-shared to v2.18.3

## 2.18.2

Thu, 16 Jan 2025 22:06:37 GMT

### Patches

- Bump @memberjunction/core-entities to v2.18.2
- Bump @memberjunction/global to v2.18.2
- Bump @memberjunction/core to v2.18.2
- Bump @memberjunction/communication-types to v2.18.2
- Bump @memberjunction/entity-communications-base to v2.18.2
- Bump @memberjunction/entity-communications-client to v2.18.2
- Bump @memberjunction/ng-container-directives to v2.18.2
- Bump @memberjunction/ng-shared to v2.18.2

## 2.18.1

Thu, 16 Jan 2025 16:25:06 GMT

### Patches

- Bump @memberjunction/core-entities to v2.18.1
- Bump @memberjunction/global to v2.18.1
- Bump @memberjunction/core to v2.18.1
- Bump @memberjunction/communication-types to v2.18.1
- Bump @memberjunction/entity-communications-base to v2.18.1
- Bump @memberjunction/entity-communications-client to v2.18.1
- Bump @memberjunction/ng-container-directives to v2.18.1
- Bump @memberjunction/ng-shared to v2.18.1

## 2.18.0

Thu, 16 Jan 2025 06:06:20 GMT

### Minor changes

- Bump @memberjunction/core-entities to v2.18.0
- Bump @memberjunction/global to v2.18.0
- Bump @memberjunction/core to v2.18.0
- Bump @memberjunction/communication-types to v2.18.0
- Bump @memberjunction/entity-communications-base to v2.18.0
- Bump @memberjunction/entity-communications-client to v2.18.0
- Bump @memberjunction/ng-container-directives to v2.18.0
- Bump @memberjunction/ng-shared to v2.18.0

## 2.17.0

Wed, 15 Jan 2025 03:17:08 GMT

### Minor changes

- Bump @memberjunction/core-entities to v2.17.0
- Bump @memberjunction/global to v2.17.0
- Bump @memberjunction/core to v2.17.0
- Bump @memberjunction/communication-types to v2.17.0
- Bump @memberjunction/entity-communications-base to v2.17.0
- Bump @memberjunction/entity-communications-client to v2.17.0
- Bump @memberjunction/ng-container-directives to v2.17.0
- Bump @memberjunction/ng-shared to v2.17.0

## 2.16.1

Tue, 14 Jan 2025 14:12:27 GMT

### Patches

- Fix for SQL scripts (craig@memberjunction.com)
- Bump @memberjunction/core-entities to v2.16.1
- Bump @memberjunction/global to v2.16.1
- Bump @memberjunction/core to v2.16.1
- Bump @memberjunction/communication-types to v2.16.1
- Bump @memberjunction/entity-communications-base to v2.16.1
- Bump @memberjunction/entity-communications-client to v2.16.1
- Bump @memberjunction/ng-container-directives to v2.16.1
- Bump @memberjunction/ng-shared to v2.16.1

## 2.16.0

Tue, 14 Jan 2025 03:59:31 GMT

### Minor changes

- Bump @memberjunction/core-entities to v2.16.0
- Bump @memberjunction/global to v2.16.0
- Bump @memberjunction/core to v2.16.0
- Bump @memberjunction/communication-types to v2.16.0
- Bump @memberjunction/entity-communications-base to v2.16.0
- Bump @memberjunction/entity-communications-client to v2.16.0
- Bump @memberjunction/ng-container-directives to v2.16.0
- Bump @memberjunction/ng-shared to v2.16.0

## 2.15.2

Mon, 13 Jan 2025 18:14:28 GMT

### Patches

- Bump patch version (craig@memberjunction.com)
- Bump patch version (craig@memberjunction.com)
- Bump @memberjunction/core-entities to v2.15.2
- Bump @memberjunction/global to v2.15.2
- Bump @memberjunction/core to v2.15.2
- Bump @memberjunction/communication-types to v2.15.2
- Bump @memberjunction/entity-communications-base to v2.15.2
- Bump @memberjunction/entity-communications-client to v2.15.2
- Bump @memberjunction/ng-container-directives to v2.15.2
- Bump @memberjunction/ng-shared to v2.15.2

## 2.14.0

Wed, 08 Jan 2025 04:33:32 GMT

### Minor changes

- Bump @memberjunction/core-entities to v2.14.0
- Bump @memberjunction/global to v2.14.0
- Bump @memberjunction/core to v2.14.0
- Bump @memberjunction/communication-types to v2.14.0
- Bump @memberjunction/entity-communications-base to v2.14.0
- Bump @memberjunction/entity-communications-client to v2.14.0
- Bump @memberjunction/ng-container-directives to v2.14.0
- Bump @memberjunction/ng-shared to v2.14.0

## 2.13.4

Sun, 22 Dec 2024 04:19:34 GMT

### Patches

- Bump @memberjunction/core-entities to v2.13.4
- Bump @memberjunction/global to v2.13.4
- Bump @memberjunction/core to v2.13.4
- Bump @memberjunction/communication-types to v2.13.4
- Bump @memberjunction/entity-communications-base to v2.13.4
- Bump @memberjunction/entity-communications-client to v2.13.4
- Bump @memberjunction/ng-container-directives to v2.13.4
- Bump @memberjunction/ng-shared to v2.13.4

## 2.13.3

Sat, 21 Dec 2024 21:46:45 GMT

### Patches

- Bump @memberjunction/core-entities to v2.13.3
- Bump @memberjunction/global to v2.13.3
- Bump @memberjunction/core to v2.13.3
- Bump @memberjunction/communication-types to v2.13.3
- Bump @memberjunction/entity-communications-base to v2.13.3
- Bump @memberjunction/entity-communications-client to v2.13.3
- Bump @memberjunction/ng-container-directives to v2.13.3
- Bump @memberjunction/ng-shared to v2.13.3

## 2.13.2

Tue, 03 Dec 2024 23:30:43 GMT

### Patches

- Bump @memberjunction/core-entities to v2.13.2
- Bump @memberjunction/global to v2.13.2
- Bump @memberjunction/core to v2.13.2
- Bump @memberjunction/communication-types to v2.13.2
- Bump @memberjunction/entity-communications-base to v2.13.2
- Bump @memberjunction/entity-communications-client to v2.13.2
- Bump @memberjunction/ng-container-directives to v2.13.2
- Bump @memberjunction/ng-shared to v2.13.2

## 2.13.1

Wed, 27 Nov 2024 20:42:53 GMT

### Patches

- Bump @memberjunction/core-entities to v2.13.1
- Bump @memberjunction/global to v2.13.1
- Bump @memberjunction/core to v2.13.1
- Bump @memberjunction/communication-types to v2.13.1
- Bump @memberjunction/entity-communications-base to v2.13.1
- Bump @memberjunction/entity-communications-client to v2.13.1
- Bump @memberjunction/ng-container-directives to v2.13.1
- Bump @memberjunction/ng-shared to v2.13.1

## 2.13.0

Wed, 20 Nov 2024 19:21:35 GMT

### Minor changes

- Bump @memberjunction/core-entities to v2.13.0
- Bump @memberjunction/global to v2.13.0
- Bump @memberjunction/core to v2.13.0
- Bump @memberjunction/communication-types to v2.13.0
- Bump @memberjunction/entity-communications-base to v2.13.0
- Bump @memberjunction/entity-communications-client to v2.13.0
- Bump @memberjunction/ng-container-directives to v2.13.0
- Bump @memberjunction/ng-shared to v2.13.0

## 2.12.0

Mon, 04 Nov 2024 23:07:22 GMT

### Minor changes

- Bump @memberjunction/core-entities to v2.12.0
- Bump @memberjunction/global to v2.12.0
- Bump @memberjunction/core to v2.12.0
- Bump @memberjunction/communication-types to v2.12.0
- Bump @memberjunction/entity-communications-base to v2.12.0
- Bump @memberjunction/entity-communications-client to v2.12.0
- Bump @memberjunction/ng-container-directives to v2.12.0
- Bump @memberjunction/ng-shared to v2.12.0

## 2.11.0

Thu, 24 Oct 2024 15:33:07 GMT

### Minor changes

- Bump @memberjunction/core-entities to v2.11.0
- Bump @memberjunction/global to v2.11.0
- Bump @memberjunction/core to v2.11.0
- Bump @memberjunction/communication-types to v2.11.0
- Bump @memberjunction/entity-communications-base to v2.11.0
- Bump @memberjunction/entity-communications-client to v2.11.0
- Bump @memberjunction/ng-container-directives to v2.11.0
- Bump @memberjunction/ng-shared to v2.11.0

## 2.10.0

Wed, 23 Oct 2024 22:49:59 GMT

### Minor changes

- Bump @memberjunction/core-entities to v2.10.0
- Bump @memberjunction/global to v2.10.0
- Bump @memberjunction/core to v2.10.0
- Bump @memberjunction/communication-types to v2.10.0
- Bump @memberjunction/entity-communications-base to v2.10.0
- Bump @memberjunction/entity-communications-client to v2.10.0
- Bump @memberjunction/ng-container-directives to v2.10.0
- Bump @memberjunction/ng-shared to v2.10.0

## 2.9.0

Tue, 22 Oct 2024 14:57:08 GMT

### Minor changes

- Bump @memberjunction/core-entities to v2.9.0
- Bump @memberjunction/global to v2.9.0
- Bump @memberjunction/core to v2.9.0
- Bump @memberjunction/communication-types to v2.9.0
- Bump @memberjunction/entity-communications-base to v2.9.0
- Bump @memberjunction/entity-communications-client to v2.9.0
- Bump @memberjunction/ng-container-directives to v2.9.0
- Bump @memberjunction/ng-shared to v2.9.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.8.0

Tue, 15 Oct 2024 17:01:03 GMT

### Minor changes

- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump @memberjunction/core-entities to v2.8.0
- Bump @memberjunction/global to v2.8.0
- Bump @memberjunction/core to v2.8.0
- Bump @memberjunction/communication-types to v2.8.0
- Bump @memberjunction/entity-communications-base to v2.8.0
- Bump @memberjunction/entity-communications-client to v2.8.0
- Bump @memberjunction/ng-container-directives to v2.8.0
- Bump @memberjunction/ng-shared to v2.8.0

## 2.7.1

Tue, 08 Oct 2024 22:16:58 GMT

### Patches

- Bump @memberjunction/core-entities to v2.7.1
- Bump @memberjunction/global to v2.7.1
- Bump @memberjunction/core to v2.7.1
- Bump @memberjunction/communication-types to v2.7.1
- Bump @memberjunction/entity-communications-base to v2.7.1
- Bump @memberjunction/entity-communications-client to v2.7.1
- Bump @memberjunction/ng-container-directives to v2.7.1
- Bump @memberjunction/ng-shared to v2.7.1

## 2.7.0

Thu, 03 Oct 2024 23:03:31 GMT

### Minor changes

- Bump minor version (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/core-entities to v2.7.0
- Bump @memberjunction/global to v2.7.0
- Bump @memberjunction/core to v2.7.0
- Bump @memberjunction/communication-types to v2.7.0
- Bump @memberjunction/entity-communications-base to v2.7.0
- Bump @memberjunction/entity-communications-client to v2.7.0
- Bump @memberjunction/ng-container-directives to v2.7.0
- Bump @memberjunction/ng-shared to v2.7.0

## 2.6.1

Mon, 30 Sep 2024 15:55:48 GMT

### Patches

- Bump @memberjunction/core-entities to v2.6.1
- Bump @memberjunction/global to v2.6.1
- Bump @memberjunction/core to v2.6.1
- Bump @memberjunction/communication-types to v2.6.1
- Bump @memberjunction/entity-communications-base to v2.6.1
- Bump @memberjunction/entity-communications-client to v2.6.1
- Bump @memberjunction/ng-container-directives to v2.6.1
- Bump @memberjunction/ng-shared to v2.6.1

## 2.6.0

Sat, 28 Sep 2024 00:19:39 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/core-entities to v2.6.0
- Bump @memberjunction/global to v2.6.0
- Bump @memberjunction/core to v2.6.0
- Bump @memberjunction/communication-types to v2.6.0
- Bump @memberjunction/entity-communications-base to v2.6.0
- Bump @memberjunction/entity-communications-client to v2.6.0
- Bump @memberjunction/ng-container-directives to v2.6.0
- Bump @memberjunction/ng-shared to v2.6.0

## 2.5.2

Sat, 28 Sep 2024 00:06:02 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)

### Patches

- Bump @memberjunction/core-entities to v2.5.2
- Bump @memberjunction/global to v2.5.2
- Bump @memberjunction/core to v2.5.2
- Bump @memberjunction/communication-types to v2.5.2
- Bump @memberjunction/entity-communications-base to v2.5.2
- Bump @memberjunction/entity-communications-client to v2.5.2
- Bump @memberjunction/ng-container-directives to v2.5.2
- Bump @memberjunction/ng-shared to v2.5.2

## 2.5.1

Fri, 20 Sep 2024 17:51:58 GMT

### Patches

- Bump @memberjunction/core-entities to v2.5.1
- Bump @memberjunction/global to v2.5.1
- Bump @memberjunction/core to v2.5.1
- Bump @memberjunction/communication-types to v2.5.1
- Bump @memberjunction/entity-communications-base to v2.5.1
- Bump @memberjunction/entity-communications-client to v2.5.1
- Bump @memberjunction/ng-container-directives to v2.5.1
- Bump @memberjunction/ng-shared to v2.5.1

## 2.5.0

Fri, 20 Sep 2024 16:17:06 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/core-entities to v2.5.0
- Bump @memberjunction/global to v2.5.0
- Bump @memberjunction/core to v2.5.0
- Bump @memberjunction/communication-types to v2.5.0
- Bump @memberjunction/entity-communications-base to v2.5.0
- Bump @memberjunction/entity-communications-client to v2.5.0
- Bump @memberjunction/ng-container-directives to v2.5.0
- Bump @memberjunction/ng-shared to v2.5.0

## 2.4.1

Sun, 08 Sep 2024 19:33:23 GMT

### Patches

- Bump @memberjunction/core-entities to v2.4.1
- Bump @memberjunction/global to v2.4.1
- Bump @memberjunction/core to v2.4.1
- Bump @memberjunction/communication-types to v2.4.1
- Bump @memberjunction/entity-communications-base to v2.4.1
- Bump @memberjunction/entity-communications-client to v2.4.1
- Bump @memberjunction/ng-container-directives to v2.4.1
- Bump @memberjunction/ng-shared to v2.4.1

## 2.4.0

Sat, 07 Sep 2024 18:07:40 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/core-entities to v2.4.0
- Bump @memberjunction/global to v2.4.0
- Bump @memberjunction/core to v2.4.0
- Bump @memberjunction/communication-types to v2.4.0
- Bump @memberjunction/entity-communications-base to v2.4.0
- Bump @memberjunction/entity-communications-client to v2.4.0
- Bump @memberjunction/ng-container-directives to v2.4.0
- Bump @memberjunction/ng-shared to v2.4.0

## 2.3.3

Sat, 07 Sep 2024 17:28:16 GMT

### Patches

- Bump @memberjunction/core-entities to v2.3.3
- Bump @memberjunction/global to v2.3.3
- Bump @memberjunction/core to v2.3.3
- Bump @memberjunction/communication-types to v2.3.3
- Bump @memberjunction/entity-communications-base to v2.3.3
- Bump @memberjunction/entity-communications-client to v2.3.3
- Bump @memberjunction/ng-container-directives to v2.3.3
- Bump @memberjunction/ng-shared to v2.3.3

## 2.3.2

Fri, 30 Aug 2024 18:25:54 GMT

### Patches

- Bump @memberjunction/core-entities to v2.3.2
- Bump @memberjunction/global to v2.3.2
- Bump @memberjunction/core to v2.3.2
- Bump @memberjunction/communication-types to v2.3.2
- Bump @memberjunction/entity-communications-base to v2.3.2
- Bump @memberjunction/entity-communications-client to v2.3.2
- Bump @memberjunction/ng-container-directives to v2.3.2
- Bump @memberjunction/ng-shared to v2.3.2

## 2.3.1

Fri, 16 Aug 2024 03:57:15 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Bump @memberjunction/core-entities to v2.3.1
- Bump @memberjunction/global to v2.3.1
- Bump @memberjunction/core to v2.3.1
- Bump @memberjunction/communication-types to v2.3.1
- Bump @memberjunction/entity-communications-base to v2.3.1
- Bump @memberjunction/entity-communications-client to v2.3.1
- Bump @memberjunction/ng-container-directives to v2.3.1
- Bump @memberjunction/ng-shared to v2.3.1

## 2.3.0

Fri, 16 Aug 2024 03:10:41 GMT

### Minor changes

- Bump @memberjunction/core-entities to v2.3.0
- Bump @memberjunction/global to v2.3.0
- Bump @memberjunction/core to v2.2.2
- Bump @memberjunction/communication-types to v2.3.0
- Bump @memberjunction/entity-communications-base to v2.3.0
- Bump @memberjunction/entity-communications-client to v2.3.0
- Bump @memberjunction/ng-container-directives to v2.3.0
- Bump @memberjunction/ng-shared to v2.3.0

## 2.2.1

Fri, 09 Aug 2024 01:29:44 GMT

### Patches

- Bump @memberjunction/core-entities to v2.2.1
- Bump @memberjunction/global to v2.2.1
- Bump @memberjunction/core to v2.2.1
- Bump @memberjunction/communication-types to v2.2.1
- Bump @memberjunction/entity-communications-base to v2.2.1
- Bump @memberjunction/entity-communications-client to v2.2.1
- Bump @memberjunction/ng-container-directives to v2.2.1
- Bump @memberjunction/ng-shared to v2.2.1

## 2.2.0

Thu, 08 Aug 2024 02:53:16 GMT

### Minor changes

- Bump @memberjunction/core-entities to v2.1.6
- Bump @memberjunction/global to v2.2.0
- Bump @memberjunction/core to v2.2.0
- Bump @memberjunction/communication-types to v2.2.0
- Bump @memberjunction/entity-communications-base to v2.2.0
- Bump @memberjunction/entity-communications-client to v2.2.0
- Bump @memberjunction/ng-container-directives to v2.2.0
- Bump @memberjunction/ng-shared to v2.2.0

## 2.1.5

Thu, 01 Aug 2024 17:23:11 GMT

### Patches

- Bump @memberjunction/core-entities to v2.1.5
- Bump @memberjunction/global to v2.1.5
- Bump @memberjunction/core to v2.1.5
- Bump @memberjunction/communication-types to v2.1.5
- Bump @memberjunction/entity-communications-base to v2.1.5
- Bump @memberjunction/entity-communications-client to v2.1.5
- Bump @memberjunction/ng-container-directives to v2.1.5
- Bump @memberjunction/ng-shared to v2.1.5

## 2.1.4

Thu, 01 Aug 2024 14:43:41 GMT

### Patches

- Bump @memberjunction/core-entities to v2.1.4
- Bump @memberjunction/global to v2.1.4
- Bump @memberjunction/core to v2.1.4
- Bump @memberjunction/communication-types to v2.1.4
- Bump @memberjunction/entity-communications-base to v2.1.4
- Bump @memberjunction/entity-communications-client to v2.1.4
- Bump @memberjunction/ng-container-directives to v2.1.4
- Bump @memberjunction/ng-shared to v2.1.4

## 2.1.3

Wed, 31 Jul 2024 19:36:47 GMT

### Patches

- Bump @memberjunction/core-entities to v2.1.3
- Bump @memberjunction/global to v2.1.3
- Bump @memberjunction/core to v2.1.3
- Bump @memberjunction/communication-types to v2.1.3
- Bump @memberjunction/entity-communications-base to v2.1.3
- Bump @memberjunction/entity-communications-client to v2.1.3
- Bump @memberjunction/ng-container-directives to v2.1.3
- Bump @memberjunction/ng-shared to v2.1.3

## 2.1.2

Mon, 29 Jul 2024 22:52:11 GMT

### Patches

- Bump @memberjunction/core-entities to v2.1.2
- Bump @memberjunction/global to v2.1.2
- Bump @memberjunction/core to v2.1.2
- Bump @memberjunction/communication-types to v2.1.2
- Bump @memberjunction/entity-communications-base to v2.1.2
- Bump @memberjunction/entity-communications-client to v2.1.2
- Bump @memberjunction/ng-container-directives to v2.1.2
- Bump @memberjunction/ng-shared to v2.1.2

## 2.1.1

Fri, 26 Jul 2024 17:54:29 GMT

### Patches

- Bump @memberjunction/core-entities to v2.1.1
- Bump @memberjunction/global to v2.1.1
- Bump @memberjunction/core to v2.1.1
- Bump @memberjunction/communication-types to v2.1.1
- Bump @memberjunction/entity-communications-base to v2.1.1
- Bump @memberjunction/entity-communications-client to v2.1.1
- Bump @memberjunction/ng-container-directives to v2.1.1
- Bump @memberjunction/ng-shared to v2.1.1
