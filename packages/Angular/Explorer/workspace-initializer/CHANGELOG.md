# @memberjunction/ng-workspace-initializer

## 6.3.0-edge.9

### Patch Changes

- Updated dependencies [de4e013]
- Updated dependencies [7b03e2c]
- Updated dependencies [91c8f10]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [d131c0f]
- Updated dependencies [45830d2]
- Updated dependencies [2f3929d]
- Updated dependencies [9479376]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [ca5e5af]
- Updated dependencies [e4faf5f]
- Updated dependencies [5db905b]
- Updated dependencies [7966021]
- Updated dependencies [68dde59]
- Updated dependencies [49c0e2c]
- Updated dependencies [4213d60]
- Updated dependencies [79e78ad]
- Updated dependencies [bb702c3]
- Updated dependencies [5c4b582]
- Updated dependencies [f60591d]
- Updated dependencies [e2e3f20]
- Updated dependencies [0fc1764]
- Updated dependencies [489bca4]
- Updated dependencies [89077b6]
- Updated dependencies [d2c28ec]
- Updated dependencies [6d352bd]
- Updated dependencies [08f9c75]
- Updated dependencies [b70c735]
- Updated dependencies [8cb6ecf]
- Updated dependencies [d9f9681]
- Updated dependencies [024dae9]
- Updated dependencies [ff750f8]
- Updated dependencies [b1ad22f]
- Updated dependencies [fdd066b]
- Updated dependencies [bf182b1]
- Updated dependencies [14c53f6]
- Updated dependencies [c9e096d]
  - @memberjunction/core-entities@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/ng-explorer-core@6.3.0-edge.9
  - @memberjunction/graphql-dataprovider@6.3.0-edge.9
  - @memberjunction/ng-shared@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/ng-auth-services@6.3.0-edge.9
  - @memberjunction/ng-shared-generic@6.3.0-edge.9
  - @memberjunction/theme-engine@6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- 326b44a: Holistic security, formatting, lift-and-shift parity, and L0–L5 layering hardening across display, viewing, forms, entity/query viewers, and standards checks.
  - Removed unused pre-release `DrilldownTabsPaneComponent` (`@memberjunction/ng-entity-viewer`) and `LegacyViewRendererBridge` (`@memberjunction/ng-data-viewer`).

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
- Updated dependencies [49c01cc]
- Updated dependencies [799945f]
- Updated dependencies [37c534b]
- Updated dependencies [7ac5bb1]
- Updated dependencies [2ede1b6]
- Updated dependencies
- Updated dependencies [40bc8ae]
- Updated dependencies [2d639a2]
- Updated dependencies [0eed551]
- Updated dependencies [71c6988]
- Updated dependencies [66dc9a0]
- Updated dependencies [7b4afd3]
- Updated dependencies [f32b2cd]
- Updated dependencies [fa1e499]
- Updated dependencies [a62e908]
- Updated dependencies [e1a822c]
- Updated dependencies [f32ebe9]
- Updated dependencies [f185101]
- Updated dependencies [c80bb55]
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
- Updated dependencies [563ea6b]
- Updated dependencies [302ac42]
- Updated dependencies [45b5871]
- Updated dependencies [7f52fcb]
- Updated dependencies [09aa2ec]
- Updated dependencies [75fc4f7]
- Updated dependencies [07f701b]
- Updated dependencies [ce90e62]
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [4a01865]
- Updated dependencies [27113b0]
- Updated dependencies [c693312]
- Updated dependencies [8d4c404]
- Updated dependencies [326b44a]
- Updated dependencies [cd5a96a]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [fd45e9d]
- Updated dependencies [e0e6006]
- Updated dependencies [5460078]
- Updated dependencies [5695bf3]
- Updated dependencies [0f43caf]
- Updated dependencies [b801051]
- Updated dependencies [9400d64]
- Updated dependencies [c0e888f]
- Updated dependencies [8e603d2]
- Updated dependencies [9b5b044]
- Updated dependencies [05c4a9f]
- Updated dependencies [a9aeb09]
- Updated dependencies [e0b6b7c]
- Updated dependencies [926bf36]
- Updated dependencies [86708c2]
- Updated dependencies [7d98275]
- Updated dependencies [e041051]
- Updated dependencies [311ef47]
- Updated dependencies [22a2db3]
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/core-entities@6.3.0-edge.8
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/ng-auth-services@6.3.0-edge.8
  - @memberjunction/ng-explorer-core@6.3.0-edge.8
  - @memberjunction/ng-shared@6.3.0-edge.8
  - @memberjunction/graphql-dataprovider@6.3.0-edge.8
  - @memberjunction/ng-shared-generic@6.3.0-edge.8
  - @memberjunction/theme-engine@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- 4c12d95: Wire `ThemeEngine.ResolveThemeWithBrandKit()` into `ThemeService` (`RegisterBrandThemeWithBrandKit`) and `WorkspaceInitializerService` so themes linked via `MJ: Themes.BrandKitID` apply deterministic Brand Kit palette, typography, shape, density, and logo overrides while preserving light/dark mode contrast and pure-seed fallback when no Brand Kit is set. Extend `LoginScreenEngine` and `GET /auth/login-screen` with strictly validated `?appSlug=` and `Host`/`X-Forwarded-Host` scoping against configured `MJ: Brands`, `MJ: Applications`, and `MJ: Page Domains`, returning sanitized public pre-auth branding (`ThemeName`, `DisplayName`, `Design`, `Seeds`, `Logos`, `AuthProviders`) with safe fallback to the system default login screen.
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
- Updated dependencies [80eec02]
- Updated dependencies [735d927]
- Updated dependencies [931edf2]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [fcf5588]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [38d7d9e]
- Updated dependencies [68bdbe5]
- Updated dependencies [1056b62]
- Updated dependencies [e75317f]
- Updated dependencies [44f9588]
- Updated dependencies [6365e92]
- Updated dependencies [2512dbb]
- Updated dependencies [fd477ef]
- Updated dependencies [93c5def]
- Updated dependencies [cefd3c7]
- Updated dependencies [7a6fce5]
- Updated dependencies [7416ce8]
- Updated dependencies [66f3be5]
- Updated dependencies [19cfc3a]
- Updated dependencies [add8582]
- Updated dependencies [c022714]
- Updated dependencies [9289779]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [6483f0b]
- Updated dependencies [bdedecb]
- Updated dependencies [0d93e87]
- Updated dependencies [f1a0831]
- Updated dependencies [e87e567]
- Updated dependencies
- Updated dependencies [8b60706]
- Updated dependencies [3c97651]
- Updated dependencies [a8a7f80]
- Updated dependencies [a6f9b2d]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [f64e92d]
- Updated dependencies [e2c3f43]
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
  - @memberjunction/ng-explorer-core@6.3.0-edge.7
  - @memberjunction/ng-shared@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/ng-auth-services@6.3.0-edge.7
  - @memberjunction/graphql-dataprovider@6.3.0-edge.7
  - @memberjunction/ng-shared-generic@6.3.0-edge.7
  - @memberjunction/theme-engine@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [9bbe710]
- Updated dependencies [9455f9c]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [57a3e8c]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [4763f00]
- Updated dependencies [59fd3ff]
- Updated dependencies [f0507b7]
- Updated dependencies [e3eb91a]
- Updated dependencies [303c70b]
- Updated dependencies [a049ffd]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [eaa1a53]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [bcdf4ca]
- Updated dependencies [77e695f]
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
  - @memberjunction/graphql-dataprovider@6.3.0-edge.6
  - @memberjunction/theme-engine@6.3.0-edge.6
  - @memberjunction/ng-explorer-core@6.3.0-edge.6
  - @memberjunction/ng-shared@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/ng-auth-services@6.3.0-edge.6
  - @memberjunction/ng-shared-generic@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- Updated dependencies [d1ee189]
- Updated dependencies [0d6674c]
- Updated dependencies [cdbe74b]
- Updated dependencies [7bb2acf]
- Updated dependencies [c3d8b49]
- Updated dependencies [8d98e72]
- Updated dependencies [a5ca48e]
- Updated dependencies [583550d]
- Updated dependencies [8bd7a1d]
- Updated dependencies [0dff249]
- Updated dependencies [1084584]
- Updated dependencies [ae85973]
- Updated dependencies [4138979]
- Updated dependencies [8032d59]
- Updated dependencies [dfbd950]
- Updated dependencies [c6adc78]
- Updated dependencies [26f4e93]
- Updated dependencies [b2d3c8e]
- Updated dependencies [f1a1e37]
- Updated dependencies [a49cb28]
- Updated dependencies [57852d7]
- Updated dependencies [deac234]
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
- Updated dependencies [706e28f]
- Updated dependencies [ed2e38b]
- Updated dependencies [0d6674c]
- Updated dependencies [529da2b]
- Updated dependencies [57852d7]
- Updated dependencies [20fe755]
- Updated dependencies [57852d7]
- Updated dependencies [8894a30]
  - @memberjunction/core@6.3.0-edge.5
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/core-entities@6.3.0-edge.5
  - @memberjunction/ng-explorer-core@6.3.0-edge.5
  - @memberjunction/graphql-dataprovider@6.3.0-edge.5
  - @memberjunction/ng-shared@6.3.0-edge.5
  - @memberjunction/ng-auth-services@6.3.0-edge.5
  - @memberjunction/ng-shared-generic@6.3.0-edge.5
  - @memberjunction/theme-engine@6.3.0-edge.5

## 6.3.0-edge.4

### Patch Changes

- Updated dependencies [ec563e0]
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
- Updated dependencies [a49ca77]
- Updated dependencies [de214d8]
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
- Updated dependencies [f1087c9]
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
- Updated dependencies [b770f6c]
- Updated dependencies [7394157]
- Updated dependencies [8a333a1]
- Updated dependencies [6f3880c]
- Updated dependencies [01848f5]
- Updated dependencies [aeef8d7]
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
- Updated dependencies [0107be8]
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
- Updated dependencies [4c95973]
- Updated dependencies [29f39b5]
- Updated dependencies [569a39a]
- Updated dependencies [eed908a]
- Updated dependencies [4ba07bc]
- Updated dependencies [7f8082b]
- Updated dependencies [286b142]
- Updated dependencies [35eb436]
- Updated dependencies [aec9c43]
- Updated dependencies [0cea10e]
- Updated dependencies [36cec8a]
- Updated dependencies [7bb3e24]
- Updated dependencies [d2c20d6]
- Updated dependencies [33cdef4]
- Updated dependencies [f58e880]
- Updated dependencies [87c7784]
- Updated dependencies [7ae044e]
- Updated dependencies [b9cb4a1]
- Updated dependencies [b3f7d63]
- Updated dependencies [f4d0a03]
- Updated dependencies [5e825ad]
- Updated dependencies [bf49056]
- Updated dependencies [3ffb4e4]
- Updated dependencies [93c92f6]
- Updated dependencies [4abeff5]
  - @memberjunction/ng-explorer-core@6.3.0-edge.4
  - @memberjunction/core@6.3.0-edge.4
  - @memberjunction/core-entities@6.3.0-edge.4
  - @memberjunction/graphql-dataprovider@6.3.0-edge.4
  - @memberjunction/ng-shared-generic@6.3.0-edge.4
  - @memberjunction/theme-engine@6.3.0-edge.4
  - @memberjunction/ng-shared@6.3.0-edge.4
  - @memberjunction/ng-auth-services@6.3.0-edge.4
  - @memberjunction/global@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- Updated dependencies [574531f]
- Updated dependencies [a7b17a7]
- Updated dependencies [acb958e]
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
- Updated dependencies [ca9418e]
- Updated dependencies [0c36252]
- Updated dependencies [290aa17]
- Updated dependencies [a944b44]
- Updated dependencies [bd20bab]
- Updated dependencies [bd20bab]
- Updated dependencies [77de7d0]
- Updated dependencies [be86b49]
- Updated dependencies [5e2a660]
- Updated dependencies [f386d68]
- Updated dependencies [5f12dcd]
- Updated dependencies [b628e28]
- Updated dependencies [44fb6a6]
- Updated dependencies [71817de]
- Updated dependencies [497b754]
- Updated dependencies [619fbbd]
- Updated dependencies [09041a8]
  - @memberjunction/core-entities@6.3.0-edge.3
  - @memberjunction/core@6.3.0-edge.3
  - @memberjunction/ng-shared@6.3.0-edge.3
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/ng-explorer-core@6.3.0-edge.3
  - @memberjunction/graphql-dataprovider@6.3.0-edge.3
  - @memberjunction/ng-shared-generic@6.3.0-edge.3
  - @memberjunction/ng-auth-services@6.3.0-edge.3
  - @memberjunction/theme-engine@6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- 798fe51: Relocate `@memberjunction/ng-auth-services` from `packages/Angular/Explorer/auth-services` to `packages/Angular/Generic/auth-services` and set `mjUILayer` to `widgets` so non-Explorer Angular applications can reuse authentication services and login UI without Explorer coupling.
- Updated dependencies [4d51997]
- Updated dependencies [c6b3913]
- Updated dependencies [f41ea95]
- Updated dependencies [0360f3f]
- Updated dependencies [a87fe90]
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
- Updated dependencies [7690d8d]
- Updated dependencies [9499d4b]
- Updated dependencies [d635ec5]
- Updated dependencies [5f514f2]
- Updated dependencies [798fe51]
- Updated dependencies [3d5adab]
- Updated dependencies [9471265]
- Updated dependencies [d529e66]
- Updated dependencies [942e220]
- Updated dependencies [62f6560]
- Updated dependencies [ba46ec9]
- Updated dependencies [346795c]
- Updated dependencies [6d26f4f]
- Updated dependencies [a5dbc84]
- Updated dependencies [c63e493]
- Updated dependencies [96bf010]
- Updated dependencies [b7ee801]
- Updated dependencies [193d979]
- Updated dependencies [ef8c489]
- Updated dependencies [49a5866]
- Updated dependencies [66258b1]
- Updated dependencies [375f9f1]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
- Updated dependencies [ab9f8e8]
  - @memberjunction/core-entities@6.3.0-edge.2
  - @memberjunction/ng-explorer-core@6.3.0-edge.2
  - @memberjunction/core@6.3.0-edge.2
  - @memberjunction/graphql-dataprovider@6.3.0-edge.2
  - @memberjunction/global@6.3.0-edge.2
  - @memberjunction/ng-shared@6.3.0-edge.2
  - @memberjunction/ng-auth-services@6.3.0-edge.2
  - @memberjunction/theme-engine@6.3.0-edge.2
  - @memberjunction/ng-shared-generic@6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- 44f7869: Wave 4.2a Angular idle CPU, FK record-name microtask coalescing, `AngularGraphQLDataProvider` background transport hook, and O(1) streaming markdown:
  - `@memberjunction/graphql-dataprovider`: coalesce concurrent `GetEntityRecordName` cache misses within a microtask tick into a single batched `GetEntityRecordNames` query, add framework-neutral `ExecuteInBackgroundScope` hook on `GraphQLDataProvider` around WebSocket setup/watchdogs/subscriptions/timers, and support pre-constructed or `ClassFactory`-registered provider subclasses in `SetupGraphQLClient` and `ConnectGraphQLClient`.
  - `@memberjunction/ng-shared-generic`, `@memberjunction/ng-bootstrap`, `@memberjunction/ng-workspace-initializer`, `@memberjunction/ng-realtime-widget`: add `@RegisterClass(GraphQLDataProvider)` `AngularGraphQLDataProvider` + `SetupAngularGraphQLClient` / `ConnectAngularGraphQLClient` delegating `ExecuteInBackgroundScope` to `NgZone.runOutsideAngular` so WebSocket traffic never triggers spurious Angular change-detection ticks while keeping `@memberjunction/graphql-dataprovider` 100% framework-agnostic.
  - `@memberjunction/ng-markdown`: memoize `Marked` configuration in `MarkdownService` and incrementally render only the uncommitted tail block in `MarkdownComponent` during streaming (`O(1)` per chunk instead of `O(N^2)` full-document re-parse and `innerHTML` replacement).
  - `@memberjunction/ng-base-forms`: replace unconditional 200ms `NgZone` dirty-state `setInterval` polling in `MjRecordFormContainerComponent` with event-driven `FormFieldEditCoordinator` + `BaseEntity` listeners and an edit-mode-only `runOutsideAngular` fallback; normalize UUID case comparison and sequence-guard async FK name lookups in `MjFormFieldComponent`.
  - `@memberjunction/ng-entity-viewer`: defer `RecycleBinChipComponent` deleted-record count queries via `IntersectionObserver` until the chip enters the viewport and project only `Fields: ['RecordID']` with `SkipTotalRowCount: true`.
  - `@memberjunction/ng-explorer-core`: detach `ChangeDetectorRef` for hidden/stacked tabs, off-DOM cached components, and inactive dual-region layouts while keeping active and visible side-by-side Golden Layout split-pane tabs live.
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
- Updated dependencies [eaba2bc]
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
- Updated dependencies [dfa6a4a]
- Updated dependencies [1f24d8a]
- Updated dependencies [c51c6f3]
- Updated dependencies [35bffba]
- Updated dependencies [86326f2]
- Updated dependencies [a9e640a]
- Updated dependencies [46173bd]
- Updated dependencies [27184ba]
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
- Updated dependencies [4f15ace]
- Updated dependencies [7ad8b8a]
- Updated dependencies [7231715]
- Updated dependencies [e781aec]
- Updated dependencies [1197598]
- Updated dependencies [44f7869]
- Updated dependencies [ce32cbf]
- Updated dependencies [64cc6f4]
- Updated dependencies [7747b73]
- Updated dependencies [3e9d745]
- Updated dependencies [687393c]
  - @memberjunction/core@6.3.0-edge.1
  - @memberjunction/core-entities@6.3.0-edge.1
  - @memberjunction/global@6.3.0-edge.1
  - @memberjunction/ng-auth-services@6.3.0-edge.1
  - @memberjunction/ng-explorer-core@6.3.0-edge.1
  - @memberjunction/ng-shared@6.3.0-edge.1
  - @memberjunction/graphql-dataprovider@6.3.0-edge.1
  - @memberjunction/ng-shared-generic@6.3.0-edge.1
  - @memberjunction/theme-engine@6.3.0-edge.1

## 6.3.0-edge.0

### Patch Changes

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
- Updated dependencies [eb5905c]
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
  - @memberjunction/ng-explorer-core@6.3.0-edge.0
  - @memberjunction/global@6.3.0-edge.0
  - @memberjunction/graphql-dataprovider@6.3.0-edge.0
  - @memberjunction/ng-shared@6.3.0-edge.0
  - @memberjunction/ng-auth-services@6.3.0-edge.0
  - @memberjunction/ng-shared-generic@6.3.0-edge.0
  - @memberjunction/theme-engine@6.3.0-edge.0

## 6.2.0

### Patch Changes

- c159e2f: MJAPI can now live under a path prefix without per-route CDN patches (#5674). A new setting, `MJAPI_BASE_PATH` (default `/`), is the prefix MJAPI mounts every route under. `GRAPHQL_ROOT_PATH` stays only where Apollo listens, and `MJAPI_PUBLIC_URL` stays where the world reaches MJAPI.
  - **`ApiRoute(subpath, { absolute? })`** (new, `@memberjunction/server`): the mount path under `MJAPI_BASE_PATH`, or with `absolute` the public URL (`MJAPI_PUBLIC_URL` + subpath). Also exports `ApiRootPath()`, `ConfiguredPublicUrl()`, `JoinApiRoute()` and `NormalizeApiRootPath()`.
  - **Core mounts** (`/healthcheck`, `/oauth`, `/esignature`, `/media`, `/realtime/sdp-exchange`, `/magic-link`, `/widget`, `/realtime/verify`, `/health/extensions`, `/auth`) are composed under the base path, as are the magic-link and realtime-verify form actions, `CreateMediaAccessToken`'s URL and `CreateUploadStageToken`'s `Url`.
  - **Server extensions:** every `RootPath` is relative to the base path. `PrepareServerExtensionConfigs({ apiRootPath })` composes the mount path (new `ComposeServerExtensionMountPath`), and `ServerExtensionInitContext.apiRootPath` carries it. `graphqlRootPath` is no longer a reserved root, and `CoreReservedServerExtensionRoots()` no longer takes it.
  - **Explorer is told where MJAPI is.** New optional `MJAPI_URI` environment value (`MJEnvironmentConfig`, `WorkspaceEnvironment`, `GraphQLProviderConfigData.MJAPIURL`) and `ResolveMJAPIURL(mjapiUrl)` in `@memberjunction/core`. When set, the auth-provider catalog, the Login Studio sign-in page, the healthcheck poll, the OAuth code exchange and the upload-stage POST use it as given. When unset, each keeps exactly its previous behaviour.
  - Default config changes nothing: with `MJAPI_BASE_PATH` and `MJAPI_URI` unset, every mount path, emitted URL and Explorer request is unchanged, whatever `GRAPHQL_ROOT_PATH` is. REST stays at the origin-absolute `/api/v1`.

  **Opting in (`MJAPI_BASE_PATH=/api`, e.g. behind MJ Central's CloudFront, which forwards `/api/*` unstripped).** Every route moves under the prefix, and nothing on the MJ side reports a caller still using the old address. In the same change:
  - Set `MJAPI_PUBLIC_URL` to the prefixed address (`https://host/api`) so links MJAPI hands out carry it, and set Explorer's `MJAPI_URI` to the same. Server and Explorer switch together: either one alone leaves the login-provider catalog and the healthcheck pointing at the wrong place.
  - Re-register every URL an outside party holds, or keep a temporary edge redirect from the old path: provider webhooks (Open App extensions such as Orders' `/webhooks/payments` and `/webhooks/billcom`, telephony `/telephony/*` and `/meetings/teams`, Slack/Teams messaging, core `/esignature/webhook/:driverKey`), OAuth redirect URIs (`/oauth/callback`), and links already emailed (magic-link invites, realtime-verify links). Carrier URLs MJ registers itself (`BuildCallbackUrl`) follow automatically.
  - Remove CDN behaviors added per route for the old root paths once nothing calls them.
  - **Update your own MJExplorer app.** `packages/MJExplorer` is a starter template, not a published package, so this release does not change your copy. Its `src/main.ts` preloads the sign-in data before Angular starts and must pass `MJAPI_URI` through itself. Add `MJAPI_URI` to your `environment.ts` files, then change the two preload calls:

    ```ts
    AuthProviderCatalog.Preload(environment.GRAPHQL_URI, undefined, environment.MJAPI_URI),
    LoginScreenLoader.Load(environment.GRAPHQL_URI, undefined, environment.MJAPI_URI),
    ```

    If your `environment.ts` is a plain object literal without `MJAPI_URI`, type it as `MJEnvironmentConfig` from `@memberjunction/ng-bootstrap` so the property exists. Everything after bootstrap (healthcheck, OAuth exchange, uploads, the login screen) reads `MJAPI_URI` from the environment you already pass to `MJExplorerAppModule.forRoot()`; no other change is needed. Skipping this step does not break sign-in. The provider list and the Login Studio design just fall back to the compiled defaults.

  Telephony media WebSocket URLs (`/telephony/*/media`) and `/realtime-proxy` do not move.

- b5955fb: The org brand overlay now survives a cold load. `ApplyBrandOverlay()` persisted only the overlay id, and the overlay stylesheet is a session Blob, so after a reload the pre-paint script restored the `data-theme-overlay` attribute with no CSS behind it: the shell's loading screen and the sign-in page rendered MJ's default tokens until workspace bootstrap re-emitted the overlay at the end of its metadata refresh.
  - `ApplyBrandOverlay()` persists the emitted overlay CSS beside the id (`mj-theme-overlay-css`, JSON `{ id, css }`). A session-only overlay (`persist: false`, the Theme Studio preview) persists neither.
  - New `ThemeService.RestorePersistedBrandOverlay()` re-injects that CSS as a `<style>` and sets the attribute from localStorage alone, and records the overlay id so `Initialize()` keeps the attribute until bootstrap registers the brand. Bootstrap's real `<link>` replaces the preloaded `<style>`; a CSS entry whose id no longer matches the persisted overlay is dropped as stale; `ClearBrandOverlay()` removes both. localStorage failures are swallowed as before.
  - `MJExplorerAppComponent` calls the restore in its constructor, before the sign-in page or the shell's loading screen renders.
  - `ng-workspace-initializer`: when bootstrap's brand query succeeds and finds no active brand, it calls `ClearBrandOverlay()`, so a brand restored from localStorage cannot outlive its retirement; a failed query leaves the cached brand alone. The service tracks a restored overlay as pending until bootstrap confirms or clears it (not inferred from the preload `<style>`'s presence), the preload lookup is an attribute walk so an id with selector metacharacters cannot throw from the constructor, and a re-apply of the same brand skips the CSS write.
  - `ng-auth-services`: the logout cache clearing now preserves `mj-theme-overlay-css` alongside `mj-theme` and `mj-theme-overlay`, so a sign-out followed by a sign-in still has the CSS to restore. Without it the sign-in cold load had the attribute and no stylesheet behind it.

  Verified live: on a cold reload the loading screen is branded at the first instant it exists (~400 ms, before any real stylesheet link), and the real overlay link takes over once bootstrap completes.

- 21f9e15: Add `ConnectGraphQLClient` for embeds that need an authenticated client without the full metadata boot (#4887). `SetupGraphQLClient` now rejects when no metadata loaded, carrying the metadata download's failure as the cause (a user with no roles still gets the no-roles screen in Explorer and Bootstrap apps); the metadata refresh-check throttle is armed only by a successful check, and a failed metadata download no longer locks out an immediate retry; a cold boot no longer re-fetches the current user. Switching credentials on the provider (for example an anonymous connection upgraded to a login) rebuilds its GraphQL client so requests carry the new identity.
- 42df19d: Explorer surfaces stop reporting state the server never sent:
  - A client holding a metadata snapshot keeps serving it when the metadata status check cannot reach the server (connection refused, DNS failure, offline, or a gateway/timeout status), instead of failing with "System Error". Only a transport failure degrades this way (`IsTransportError` in `@memberjunction/core`; `SafeGraphQLError.IsTransportFailure` carries the verdict past the GraphQL error sanitizer); a server that answered — an access denial, a validation rejection — propagates as before.
  - A run the server force-failed no longer keeps spinning, and an agent run that ended by asking the user a question (AwaitingFeedback) or is parked on a workflow (Paused) is no longer painted as a failure.
  - A dashboard no longer reports 0% for a run of successes, and global search reports incomplete results through `EntitySearchProvider.OnIncompleteResults` and the log instead of dropping them silently (no UI shows the report yet).
  - An app with more than 1000 entities shows all of them, and an unwarmed template cache no longer crashes the form that fixes it.
  - Opening a record works on entities whose primary key is not called `ID`.
  - List membership filters run on PostgreSQL for uuid and integer keys (`ListMembershipFilter` in `@memberjunction/core`).
  - List sources resolve every match as the acting user, not the entity's UserViewMaxRows page.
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

- 9a2d7cc: RunView's `TotalRowCount` contract is now explicit: a number is always a real total, and `undefined` means the caller passed `SkipTotalRowCount: true`.

  **Contract change.** `RunViewResult.TotalRowCount` is now optional (`TotalRowCount?: number`). With `SkipTotalRowCount: true` it is always `undefined`, including on a page that was not full, where it used to be the number of rows returned. A caller that needs a total must not pass the flag. Strict TypeScript consumers that read the field will see a compile error; a call without the flag always gets a number, so `?? 0` is safe there. `ResultType: 'count_only'` ignores the flag and always counts.

  `MaxRows: 1` is no longer special-cased: a full page of one row now runs the same count as any other full page and reports the real total. Callers that only read `Results` should pass `SkipTotalRowCount: true` to avoid that second query; about 270 such reads in this repo now do. `SkipTotalRowCount` is now sent over GraphQL, so browser callers can use it too.

- 718b01c: - Suppress auto-appended related entity sections on custom-layout forms (`MJAIAgentFormComponentExtended`, `MJAIAgentSessionFormComponentExtended`, `MJAIPromptFormComponentExtended`, `MJAIPromptRunFormComponentExtended`, `MJActionFormComponentExtended`, `MJEntityActionFormComponentExtended`, `MJQueryFormComponentExtended`, and `MJTemplateFormComponentExtended`) by overriding `OwnsEntireFormBody` to return `true`.
  - Fix `NG0100: ExpressionChangedAfterItHasBeenCheckedError` on `MJAIAgentRunFormComponentExtended` (`OnPush`) by marking the view for check when `loadRunTree`, `loadAgent`, and `loadCostMetrics` mutate bound component state.
  - Exclude untouched non-Active (`Deprecated`/`Disabled`) fields from `GraphQLDataProvider.Save()` on `Create` so `entity.Get` is not called on untouched deprecated fields (such as `ArtifactID`, `ArtifactVersionID`, and `SuggestedResponses` on `MJ: Conversation Details`).
  - Move diagnostic browser console logs across metadata cache pre-validation, dataset status coalescing, fire-and-forget mutations, workspace bootstrap, agent client sessions, conversation agent routing, conversation streaming, and message input into `LogStatusEx({ ..., verboseOnly: true })`, while keeping the startup GraphQL setup summary log always visible.
  - Add polymorphic foreign key (`EntityField.EntityIDFieldName`) smart link rendering across `<mj-form-field>` (read-mode clickable entity icon + resolved record name + raw ID badge, edit-mode FK autocomplete picker scoped to the sibling `EntityID` field's target entity, and automatic coercion of generated `Type="textarea"` polymorphic `RecordID` fields to `'textbox'`) and `<mj-entity-data-grid>`, `<mj-entity-cards>`, and `<mj-entity-record-detail-panel>` (batch-resolved target record names via `GetEntityRecordNames` and clickable record navigation links, strictly gated on `EntityField.EntityIDFieldName` metadata with no heuristic fallback).
  - Populate `EntityField.EntityIDFieldName` metadata across 45 polymorphic FK fields on 41 core entities (`metadata/entities/.polymorphic-fk-entity-fields.json`).
  - Add cross-tab and cross-session live form auto-refresh in `MjRecordFormContainerComponent` & `GraphQLDataProvider`: generate a unique per-tab runtime `sessionId` so multi-tab edits broadcast across tabs, automatically reload open read-mode forms when a record is saved remotely, pulse-highlight changed `<mj-form-field>` elements for 2.5s, and display a non-intrusive slide-in update pill (with a manual "Reload" action if the user is actively editing).
- Updated dependencies [0d81c53]
- Updated dependencies [f555162]
- Updated dependencies [1419ba7]
- Updated dependencies [a709bb6]
- Updated dependencies [39b35f1]
- Updated dependencies [d17de94]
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
- Updated dependencies [5114c10]
- Updated dependencies [1d6e3e8]
- Updated dependencies [d2db108]
- Updated dependencies [dfe40a4]
- Updated dependencies [d43d86e]
- Updated dependencies [b5955fb]
- Updated dependencies [d538c14]
- Updated dependencies [a3539d2]
- Updated dependencies [dde482c]
- Updated dependencies [db39145]
- Updated dependencies [41274aa]
- Updated dependencies [91cba84]
- Updated dependencies [95c7682]
- Updated dependencies [b14c72f]
- Updated dependencies [281724a]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [c671f85]
- Updated dependencies [49f26d9]
- Updated dependencies [660ef45]
- Updated dependencies [5e4205c]
- Updated dependencies [0cc6b08]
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
- Updated dependencies [953086f]
- Updated dependencies [83486cf]
- Updated dependencies [bb3028a]
- Updated dependencies [6dc3aa9]
- Updated dependencies [24fce37]
- Updated dependencies [c87f87a]
- Updated dependencies [f4cd5fb]
- Updated dependencies [e1fd4c1]
- Updated dependencies [a3d6182]
- Updated dependencies [4248fb3]
- Updated dependencies [e1dd673]
- Updated dependencies [f3c6161]
- Updated dependencies [c6b4b85]
- Updated dependencies [d29b5c2]
- Updated dependencies [59e32e0]
- Updated dependencies [8b62f8c]
- Updated dependencies [d122a41]
- Updated dependencies [0a7c255]
- Updated dependencies [0adaf76]
- Updated dependencies [5ee02db]
- Updated dependencies [0ff7523]
- Updated dependencies [d86bcbc]
- Updated dependencies [555a3f3]
- Updated dependencies [307da67]
- Updated dependencies [c7418dc]
- Updated dependencies [5d83ba4]
- Updated dependencies [42df19d]
- Updated dependencies [cc0814d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [5f0baf7]
- Updated dependencies [f65fec7]
- Updated dependencies [ef43cf3]
- Updated dependencies [6e6e3f1]
- Updated dependencies [ea4080e]
- Updated dependencies [9b5b489]
- Updated dependencies [cb205de]
- Updated dependencies [b44c7cf]
- Updated dependencies [0c634ba]
- Updated dependencies [a6f8c1c]
- Updated dependencies [f78fd63]
- Updated dependencies [08f8966]
- Updated dependencies [48c9cd2]
- Updated dependencies [56d7614]
- Updated dependencies [223669e]
- Updated dependencies [1ce4217]
- Updated dependencies [6aa41c7]
- Updated dependencies [683f652]
- Updated dependencies [914e6ff]
- Updated dependencies [a8be410]
- Updated dependencies [7316ac3]
- Updated dependencies [2274f42]
- Updated dependencies [7e57b48]
- Updated dependencies [35ed364]
- Updated dependencies [9ce7cf4]
- Updated dependencies [0fb3649]
- Updated dependencies [131f3c4]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [705ab4e]
- Updated dependencies [5df9486]
- Updated dependencies [a7da50b]
- Updated dependencies [0f04590]
- Updated dependencies [dd34a5c]
- Updated dependencies [90eea38]
- Updated dependencies [5fed75a]
- Updated dependencies [4c0eaec]
- Updated dependencies [e225ece]
- Updated dependencies [3b7c949]
- Updated dependencies [1cb1d52]
- Updated dependencies [f26084f]
- Updated dependencies [45ba6be]
- Updated dependencies [db39145]
- Updated dependencies [f48dffc]
- Updated dependencies [41c2c08]
- Updated dependencies [630bb88]
- Updated dependencies [e69634e]
- Updated dependencies [eedb293]
- Updated dependencies [6779eed]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [1214eca]
- Updated dependencies [29b6ec3]
- Updated dependencies [44faf83]
- Updated dependencies [17cc774]
- Updated dependencies [dae1d31]
- Updated dependencies [bfd67c6]
- Updated dependencies [80905a1]
- Updated dependencies [4c97994]
- Updated dependencies [397ae9a]
- Updated dependencies [08b3d7b]
- Updated dependencies [20650af]
- Updated dependencies [7e72c86]
- Updated dependencies [dbc3462]
- Updated dependencies [130cc7e]
- Updated dependencies [a17a228]
- Updated dependencies [8a26af6]
- Updated dependencies [6b08ebf]
- Updated dependencies [5fed75a]
- Updated dependencies [ee1f0d9]
- Updated dependencies [ce758af]
- Updated dependencies [89a5b59]
- Updated dependencies [1ea4085]
- Updated dependencies [aee2d53]
- Updated dependencies [279b93e]
- Updated dependencies [8420f36]
- Updated dependencies [f0c78c3]
- Updated dependencies [4ef13d6]
- Updated dependencies [6a19f78]
- Updated dependencies [25f7b82]
- Updated dependencies [8b90b41]
- Updated dependencies [104125c]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [7d9b179]
- Updated dependencies [db4e210]
- Updated dependencies [d296edd]
- Updated dependencies [66fd011]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [509d2aa]
- Updated dependencies [68f5c01]
- Updated dependencies [093e0dd]
- Updated dependencies [f41442f]
- Updated dependencies [196160a]
- Updated dependencies [5513c2a]
- Updated dependencies [90829e3]
- Updated dependencies [36cdad5]
- Updated dependencies [5986939]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [8c120db]
- Updated dependencies [9a2d7cc]
- Updated dependencies [3ab85f9]
- Updated dependencies [aac148b]
- Updated dependencies [0cc6b08]
- Updated dependencies [f2f6f4b]
- Updated dependencies [8d1a373]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [36a3f9e]
- Updated dependencies [382b9aa]
- Updated dependencies [539dfe3]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [bfa2621]
- Updated dependencies [d046715]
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
- Updated dependencies [d0a8dbf]
- Updated dependencies [fbad999]
- Updated dependencies [ec97ad4]
- Updated dependencies [b1b6d3d]
- Updated dependencies [0e5a4cd]
- Updated dependencies [291485d]
- Updated dependencies [b968642]
- Updated dependencies [af57e8d]
- Updated dependencies [68a7e3b]
- Updated dependencies [718b01c]
- Updated dependencies [da449bb]
- Updated dependencies [19119a8]
- Updated dependencies [57fea6a]
- Updated dependencies [374b1a4]
- Updated dependencies [2c590b0]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
- Updated dependencies [2854a2e]
- Updated dependencies [b0b2cc9]
- Updated dependencies [8766e99]
- Updated dependencies [dc38250]
- Updated dependencies [49e0bd8]
  - @memberjunction/core-entities@6.2.0
  - @memberjunction/ng-explorer-core@6.2.0
  - @memberjunction/global@6.2.0
  - @memberjunction/core@6.2.0
  - @memberjunction/graphql-dataprovider@6.2.0
  - @memberjunction/ng-shared@6.2.0
  - @memberjunction/ng-auth-services@6.2.0
  - @memberjunction/ng-shared-generic@6.2.0
  - @memberjunction/theme-engine@6.2.0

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
- Updated dependencies [dd34a5c]
- Updated dependencies [e69634e]
- Updated dependencies [539dfe3]
- Updated dependencies [ac18db8]
  - @memberjunction/core@6.2.0-edge.8
  - @memberjunction/core-entities@6.2.0-edge.8
  - @memberjunction/ng-auth-services@6.2.0-edge.8
  - @memberjunction/global@6.2.0-edge.8
  - @memberjunction/graphql-dataprovider@6.2.0-edge.8
  - @memberjunction/ng-explorer-core@6.2.0-edge.8
  - @memberjunction/ng-shared@6.2.0-edge.8
  - @memberjunction/ng-shared-generic@6.2.0-edge.8
  - @memberjunction/theme-engine@6.2.0-edge.8

## 6.2.0-edge.7

### Patch Changes

- 42df19d: Explorer surfaces stop reporting state the server never sent:
  - A client holding a metadata snapshot keeps serving it when the metadata status check cannot reach the server (connection refused, DNS failure, offline, or a gateway/timeout status), instead of failing with "System Error". Only a transport failure degrades this way (`IsTransportError` in `@memberjunction/core`; `SafeGraphQLError.IsTransportFailure` carries the verdict past the GraphQL error sanitizer); a server that answered — an access denial, a validation rejection — propagates as before.
  - A run the server force-failed no longer keeps spinning, and an agent run that ended by asking the user a question (AwaitingFeedback) or is parked on a workflow (Paused) is no longer painted as a failure.
  - A dashboard no longer reports 0% for a run of successes, and global search reports incomplete results through `EntitySearchProvider.OnIncompleteResults` and the log instead of dropping them silently (no UI shows the report yet).
  - An app with more than 1000 entities shows all of them, and an unwarmed template cache no longer crashes the form that fixes it.
  - Opening a record works on entities whose primary key is not called `ID`.
  - List membership filters run on PostgreSQL for uuid and integer keys (`ListMembershipFilter` in `@memberjunction/core`).
  - List sources resolve every match as the acting user, not the entity's UserViewMaxRows page.
- 9a2d7cc: RunView's `TotalRowCount` contract is now explicit: a number is always a real total, and `undefined` means the caller passed `SkipTotalRowCount: true`.

  **Contract change.** `RunViewResult.TotalRowCount` is now optional (`TotalRowCount?: number`). With `SkipTotalRowCount: true` it is always `undefined`, including on a page that was not full, where it used to be the number of rows returned. A caller that needs a total must not pass the flag. Strict TypeScript consumers that read the field will see a compile error; a call without the flag always gets a number, so `?? 0` is safe there. `ResultType: 'count_only'` ignores the flag and always counts.

  `MaxRows: 1` is no longer special-cased: a full page of one row now runs the same count as any other full page and reports the real total. Callers that only read `Results` should pass `SkipTotalRowCount: true` to avoid that second query; about 270 such reads in this repo now do. `SkipTotalRowCount` is now sent over GraphQL, so browser callers can use it too.

- Updated dependencies [1419ba7]
- Updated dependencies [c93c0f8]
- Updated dependencies [ecf36eb]
- Updated dependencies [91cba84]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [c8c48e1]
- Updated dependencies [3bace5a]
- Updated dependencies [953086f]
- Updated dependencies [f4cd5fb]
- Updated dependencies [555a3f3]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [f65fec7]
- Updated dependencies [08f8966]
- Updated dependencies [48c9cd2]
- Updated dependencies [0fb3649]
- Updated dependencies [4c0eaec]
- Updated dependencies [eedb293]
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
- Updated dependencies [19119a8]
- Updated dependencies [b0b2cc9]
  - @memberjunction/global@6.2.0-edge.7
  - @memberjunction/core-entities@6.2.0-edge.7
  - @memberjunction/core@6.2.0-edge.7
  - @memberjunction/graphql-dataprovider@6.2.0-edge.7
  - @memberjunction/ng-explorer-core@6.2.0-edge.7
  - @memberjunction/ng-auth-services@6.2.0-edge.7
  - @memberjunction/ng-shared-generic@6.2.0-edge.7
  - @memberjunction/ng-shared@6.2.0-edge.7
  - @memberjunction/theme-engine@6.2.0-edge.7

## 6.2.0-edge.6

### Patch Changes

- b5955fb: The org brand overlay now survives a cold load. `ApplyBrandOverlay()` persisted only the overlay id, and the overlay stylesheet is a session Blob, so after a reload the pre-paint script restored the `data-theme-overlay` attribute with no CSS behind it: the shell's loading screen and the sign-in page rendered MJ's default tokens until workspace bootstrap re-emitted the overlay at the end of its metadata refresh.
  - `ApplyBrandOverlay()` persists the emitted overlay CSS beside the id (`mj-theme-overlay-css`, JSON `{ id, css }`). A session-only overlay (`persist: false`, the Theme Studio preview) persists neither.
  - New `ThemeService.RestorePersistedBrandOverlay()` re-injects that CSS as a `<style>` and sets the attribute from localStorage alone, and records the overlay id so `Initialize()` keeps the attribute until bootstrap registers the brand. Bootstrap's real `<link>` replaces the preloaded `<style>`; a CSS entry whose id no longer matches the persisted overlay is dropped as stale; `ClearBrandOverlay()` removes both. localStorage failures are swallowed as before.
  - `MJExplorerAppComponent` calls the restore in its constructor, before the sign-in page or the shell's loading screen renders.
  - `ng-workspace-initializer`: when bootstrap's brand query succeeds and finds no active brand, it calls `ClearBrandOverlay()`, so a brand restored from localStorage cannot outlive its retirement; a failed query leaves the cached brand alone. The service tracks a restored overlay as pending until bootstrap confirms or clears it (not inferred from the preload `<style>`'s presence), the preload lookup is an attribute walk so an id with selector metacharacters cannot throw from the constructor, and a re-apply of the same brand skips the CSS write.
  - `ng-auth-services`: the logout cache clearing now preserves `mj-theme-overlay-css` alongside `mj-theme` and `mj-theme-overlay`, so a sign-out followed by a sign-in still has the CSS to restore. Without it the sign-in cold load had the attribute and no stylesheet behind it.

  Verified live: on a cold reload the loading screen is branded at the first instant it exists (~400 ms, before any real stylesheet link), and the real overlay link takes over once bootstrap completes.

- 718b01c: - Suppress auto-appended related entity sections on custom-layout forms (`MJAIAgentFormComponentExtended`, `MJAIAgentSessionFormComponentExtended`, `MJAIPromptFormComponentExtended`, `MJAIPromptRunFormComponentExtended`, `MJActionFormComponentExtended`, `MJEntityActionFormComponentExtended`, `MJQueryFormComponentExtended`, and `MJTemplateFormComponentExtended`) by overriding `OwnsEntireFormBody` to return `true`.
  - Fix `NG0100: ExpressionChangedAfterItHasBeenCheckedError` on `MJAIAgentRunFormComponentExtended` (`OnPush`) by marking the view for check when `loadRunTree`, `loadAgent`, and `loadCostMetrics` mutate bound component state.
  - Exclude untouched non-Active (`Deprecated`/`Disabled`) fields from `GraphQLDataProvider.Save()` on `Create` so `entity.Get` is not called on untouched deprecated fields (such as `ArtifactID`, `ArtifactVersionID`, and `SuggestedResponses` on `MJ: Conversation Details`).
  - Move diagnostic browser console logs across metadata cache pre-validation, dataset status coalescing, fire-and-forget mutations, workspace bootstrap, agent client sessions, conversation agent routing, conversation streaming, and message input into `LogStatusEx({ ..., verboseOnly: true })`, while keeping the startup GraphQL setup summary log always visible.
  - Add polymorphic foreign key (`EntityField.EntityIDFieldName`) smart link rendering across `<mj-form-field>` (read-mode clickable entity icon + resolved record name + raw ID badge, edit-mode FK autocomplete picker scoped to the sibling `EntityID` field's target entity, and automatic coercion of generated `Type="textarea"` polymorphic `RecordID` fields to `'textbox'`) and `<mj-entity-data-grid>`, `<mj-entity-cards>`, and `<mj-entity-record-detail-panel>` (batch-resolved target record names via `GetEntityRecordNames` and clickable record navigation links, strictly gated on `EntityField.EntityIDFieldName` metadata with no heuristic fallback).
  - Populate `EntityField.EntityIDFieldName` metadata across 45 polymorphic FK fields on 41 core entities (`metadata/entities/.polymorphic-fk-entity-fields.json`).
  - Add cross-tab and cross-session live form auto-refresh in `MjRecordFormContainerComponent` & `GraphQLDataProvider`: generate a unique per-tab runtime `sessionId` so multi-tab edits broadcast across tabs, automatically reload open read-mode forms when a record is saved remotely, pulse-highlight changed `<mj-form-field>` elements for 2.5s, and display a non-intrusive slide-in update pill (with a manual "Reload" action if the user is actively editing).
- Updated dependencies [4c6a28b]
- Updated dependencies [cc36de5]
- Updated dependencies [709de1a]
- Updated dependencies [d43d86e]
- Updated dependencies [b5955fb]
- Updated dependencies [d538c14]
- Updated dependencies [281724a]
- Updated dependencies [1090caa]
- Updated dependencies [f2248d5]
- Updated dependencies [0ff7523]
- Updated dependencies [5d83ba4]
- Updated dependencies [cb205de]
- Updated dependencies [914e6ff]
- Updated dependencies [3b7c949]
- Updated dependencies [f26084f]
- Updated dependencies [dae1d31]
- Updated dependencies [4c97994]
- Updated dependencies [7d9b179]
- Updated dependencies [db4e210]
- Updated dependencies [d296edd]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [68f5c01]
- Updated dependencies [36cdad5]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [bfa2621]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [5b41d48]
- Updated dependencies [291485d]
- Updated dependencies [718b01c]
- Updated dependencies [374b1a4]
  - @memberjunction/core-entities@6.2.0-edge.6
  - @memberjunction/core@6.2.0-edge.6
  - @memberjunction/graphql-dataprovider@6.2.0-edge.6
  - @memberjunction/ng-shared@6.2.0-edge.6
  - @memberjunction/ng-explorer-core@6.2.0-edge.6
  - @memberjunction/global@6.2.0-edge.6
  - @memberjunction/ng-shared-generic@6.2.0-edge.6
  - @memberjunction/ng-auth-services@6.2.0-edge.6
  - @memberjunction/theme-engine@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- c159e2f: MJAPI can now live under a path prefix without per-route CDN patches (#5674). A new setting, `MJAPI_BASE_PATH` (default `/`), is the prefix MJAPI mounts every route under. `GRAPHQL_ROOT_PATH` stays only where Apollo listens, and `MJAPI_PUBLIC_URL` stays where the world reaches MJAPI.
  - **`ApiRoute(subpath, { absolute? })`** (new, `@memberjunction/server`): the mount path under `MJAPI_BASE_PATH`, or with `absolute` the public URL (`MJAPI_PUBLIC_URL` + subpath). Also exports `ApiRootPath()`, `ConfiguredPublicUrl()`, `JoinApiRoute()` and `NormalizeApiRootPath()`.
  - **Core mounts** (`/healthcheck`, `/oauth`, `/esignature`, `/media`, `/realtime/sdp-exchange`, `/magic-link`, `/widget`, `/realtime/verify`, `/health/extensions`, `/auth`) are composed under the base path, as are the magic-link and realtime-verify form actions, `CreateMediaAccessToken`'s URL and `CreateUploadStageToken`'s `Url`.
  - **Server extensions:** every `RootPath` is relative to the base path. `PrepareServerExtensionConfigs({ apiRootPath })` composes the mount path (new `ComposeServerExtensionMountPath`), and `ServerExtensionInitContext.apiRootPath` carries it. `graphqlRootPath` is no longer a reserved root, and `CoreReservedServerExtensionRoots()` no longer takes it.
  - **Explorer is told where MJAPI is.** New optional `MJAPI_URI` environment value (`MJEnvironmentConfig`, `WorkspaceEnvironment`, `GraphQLProviderConfigData.MJAPIURL`) and `ResolveMJAPIURL(mjapiUrl)` in `@memberjunction/core`. When set, the auth-provider catalog, the Login Studio sign-in page, the healthcheck poll, the OAuth code exchange and the upload-stage POST use it as given. When unset, each keeps exactly its previous behaviour.
  - Default config changes nothing: with `MJAPI_BASE_PATH` and `MJAPI_URI` unset, every mount path, emitted URL and Explorer request is unchanged, whatever `GRAPHQL_ROOT_PATH` is. REST stays at the origin-absolute `/api/v1`.

  **Opting in (`MJAPI_BASE_PATH=/api`, e.g. behind MJ Central's CloudFront, which forwards `/api/*` unstripped).** Every route moves under the prefix, and nothing on the MJ side reports a caller still using the old address. In the same change:
  - Set `MJAPI_PUBLIC_URL` to the prefixed address (`https://host/api`) so links MJAPI hands out carry it, and set Explorer's `MJAPI_URI` to the same. Server and Explorer switch together: either one alone leaves the login-provider catalog and the healthcheck pointing at the wrong place.
  - Re-register every URL an outside party holds, or keep a temporary edge redirect from the old path: provider webhooks (Open App extensions such as Orders' `/webhooks/payments` and `/webhooks/billcom`, telephony `/telephony/*` and `/meetings/teams`, Slack/Teams messaging, core `/esignature/webhook/:driverKey`), OAuth redirect URIs (`/oauth/callback`), and links already emailed (magic-link invites, realtime-verify links). Carrier URLs MJ registers itself (`BuildCallbackUrl`) follow automatically.
  - Remove CDN behaviors added per route for the old root paths once nothing calls them.
  - **Update your own MJExplorer app.** `packages/MJExplorer` is a starter template, not a published package, so this release does not change your copy. Its `src/main.ts` preloads the sign-in data before Angular starts and must pass `MJAPI_URI` through itself. Add `MJAPI_URI` to your `environment.ts` files, then change the two preload calls:

    ```ts
    AuthProviderCatalog.Preload(environment.GRAPHQL_URI, undefined, environment.MJAPI_URI),
    LoginScreenLoader.Load(environment.GRAPHQL_URI, undefined, environment.MJAPI_URI),
    ```

    If your `environment.ts` is a plain object literal without `MJAPI_URI`, type it as `MJEnvironmentConfig` from `@memberjunction/ng-bootstrap` so the property exists. Everything after bootstrap (healthcheck, OAuth exchange, uploads, the login screen) reads `MJAPI_URI` from the environment you already pass to `MJExplorerAppModule.forRoot()`; no other change is needed. Skipping this step does not break sign-in. The provider list and the Login Studio design just fall back to the compiled defaults.

  Telephony media WebSocket URLs (`/telephony/*/media`) and `/realtime-proxy` do not move.

- Updated dependencies [0d81c53]
- Updated dependencies [39b35f1]
- Updated dependencies [3080e83]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [db39145]
- Updated dependencies [95c7682]
- Updated dependencies [b14c72f]
- Updated dependencies [5e4205c]
- Updated dependencies [0cc6b08]
- Updated dependencies [81aea34]
- Updated dependencies [ac9b00b]
- Updated dependencies [5465489]
- Updated dependencies [83486cf]
- Updated dependencies [c6b4b85]
- Updated dependencies [d29b5c2]
- Updated dependencies [8b62f8c]
- Updated dependencies [c7418dc]
- Updated dependencies [0c634ba]
- Updated dependencies [223669e]
- Updated dependencies [2274f42]
- Updated dependencies [35ed364]
- Updated dependencies [5fed75a]
- Updated dependencies [1cb1d52]
- Updated dependencies [db39145]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [1214eca]
- Updated dependencies [7e72c86]
- Updated dependencies [130cc7e]
- Updated dependencies [5fed75a]
- Updated dependencies [ce758af]
- Updated dependencies [8420f36]
- Updated dependencies [8c120db]
- Updated dependencies [3ab85f9]
- Updated dependencies [0cc6b08]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [5f707d1]
- Updated dependencies [dc38250]
  - @memberjunction/core-entities@6.2.0-edge.5
  - @memberjunction/ng-explorer-core@6.2.0-edge.5
  - @memberjunction/core@6.2.0-edge.5
  - @memberjunction/graphql-dataprovider@6.2.0-edge.5
  - @memberjunction/ng-auth-services@6.2.0-edge.5
  - @memberjunction/global@6.2.0-edge.5
  - @memberjunction/ng-shared-generic@6.2.0-edge.5
  - @memberjunction/theme-engine@6.2.0-edge.5
  - @memberjunction/ng-shared@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- Updated dependencies [a709bb6]
- Updated dependencies [d17de94]
- Updated dependencies [432cb73]
- Updated dependencies [1d6e3e8]
- Updated dependencies [dde482c]
- Updated dependencies [49f26d9]
- Updated dependencies [7384dd6]
- Updated dependencies [88e6902]
- Updated dependencies [bb3028a]
- Updated dependencies [6dc3aa9]
- Updated dependencies [24fce37]
- Updated dependencies [c87f87a]
- Updated dependencies [0a7c255]
- Updated dependencies [d86bcbc]
- Updated dependencies [cc0814d]
- Updated dependencies [1ce4217]
- Updated dependencies [7316ac3]
- Updated dependencies [45ba6be]
- Updated dependencies [08b3d7b]
- Updated dependencies [20650af]
- Updated dependencies [dbc3462]
- Updated dependencies [1ea4085]
- Updated dependencies [aee2d53]
- Updated dependencies [f0c78c3]
- Updated dependencies [6a19f78]
- Updated dependencies [25f7b82]
- Updated dependencies [90829e3]
- Updated dependencies [aac148b]
- Updated dependencies [f2f6f4b]
- Updated dependencies [382b9aa]
- Updated dependencies [d52f9ba]
- Updated dependencies [0e5a4cd]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [57fea6a]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
  - @memberjunction/core-entities@6.2.0-edge.4
  - @memberjunction/graphql-dataprovider@6.2.0-edge.4
  - @memberjunction/core@6.2.0-edge.4
  - @memberjunction/ng-explorer-core@6.2.0-edge.4
  - @memberjunction/ng-shared@6.2.0-edge.4
  - @memberjunction/ng-shared-generic@6.2.0-edge.4
  - @memberjunction/global@6.2.0-edge.4
  - @memberjunction/ng-auth-services@6.2.0-edge.4
  - @memberjunction/theme-engine@6.2.0-edge.4

## 6.2.0-edge.3

### Patch Changes

- Updated dependencies [25bb295]
- Updated dependencies [dfe40a4]
- Updated dependencies [131f3c4]
- Updated dependencies [0f04590]
- Updated dependencies [41c2c08]
- Updated dependencies [29b6ec3]
- Updated dependencies [279b93e]
- Updated dependencies [66fd011]
- Updated dependencies [093e0dd]
- Updated dependencies [f41442f]
- Updated dependencies [196160a]
- Updated dependencies [d046715]
- Updated dependencies [60bd774]
- Updated dependencies [35da130]
- Updated dependencies [28c92e0]
- Updated dependencies [d0a8dbf]
- Updated dependencies [fbad999]
- Updated dependencies [ec97ad4]
- Updated dependencies [b1b6d3d]
- Updated dependencies [49e0bd8]
  - @memberjunction/core-entities@6.2.0-edge.3
  - @memberjunction/global@6.2.0-edge.3
  - @memberjunction/core@6.2.0-edge.3
  - @memberjunction/graphql-dataprovider@6.2.0-edge.3
  - @memberjunction/ng-explorer-core@6.2.0-edge.3
  - @memberjunction/ng-shared@6.2.0-edge.3
  - @memberjunction/ng-shared-generic@6.2.0-edge.3
  - @memberjunction/ng-auth-services@6.2.0-edge.3
  - @memberjunction/theme-engine@6.2.0-edge.3

## 6.2.0-edge.2

### Patch Changes

- 21f9e15: Add `ConnectGraphQLClient` for embeds that need an authenticated client without the full metadata boot (#4887). `SetupGraphQLClient` now rejects when no metadata loaded, carrying the metadata download's failure as the cause (a user with no roles still gets the no-roles screen in Explorer and Bootstrap apps); the metadata refresh-check throttle is armed only by a successful check, and a failed metadata download no longer locks out an immediate retry; a cold boot no longer re-fetches the current user. Switching credentials on the provider (for example an anonymous connection upgraded to a login) rebuilds its GraphQL client so requests carry the new identity.
- Updated dependencies [f555162]
- Updated dependencies [e97d95c]
- Updated dependencies [2552b1e]
- Updated dependencies [5114c10]
- Updated dependencies [660ef45]
- Updated dependencies [21f9e15]
- Updated dependencies [a3d6182]
- Updated dependencies [4248fb3]
- Updated dependencies [f3c6161]
- Updated dependencies [0adaf76]
- Updated dependencies [5ee02db]
- Updated dependencies [ef43cf3]
- Updated dependencies [ea4080e]
- Updated dependencies [b44c7cf]
- Updated dependencies [7e57b48]
- Updated dependencies [705ab4e]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [5986939]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [369e229]
- Updated dependencies [d13cf6b]
- Updated dependencies [2854a2e]
- Updated dependencies [8766e99]
  - @memberjunction/ng-explorer-core@6.2.0-edge.2
  - @memberjunction/core@6.2.0-edge.2
  - @memberjunction/core-entities@6.2.0-edge.2
  - @memberjunction/graphql-dataprovider@6.2.0-edge.2
  - @memberjunction/global@6.2.0-edge.2
  - @memberjunction/ng-shared@6.2.0-edge.2
  - @memberjunction/ng-auth-services@6.2.0-edge.2
  - @memberjunction/ng-shared-generic@6.2.0-edge.2
  - @memberjunction/theme-engine@6.2.0-edge.2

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
- Updated dependencies [f78fd63]
- Updated dependencies [6aa41c7]
- Updated dependencies [a7da50b]
- Updated dependencies [17cc774]
- Updated dependencies [80905a1]
- Updated dependencies [8a26af6]
- Updated dependencies [6b08ebf]
  - @memberjunction/core-entities@6.2.0-edge.1
  - @memberjunction/core@6.2.0-edge.1
  - @memberjunction/graphql-dataprovider@6.2.0-edge.1
  - @memberjunction/ng-explorer-core@6.2.0-edge.1
  - @memberjunction/global@6.2.0-edge.1
  - @memberjunction/ng-auth-services@6.2.0-edge.1
  - @memberjunction/ng-shared@6.2.0-edge.1
  - @memberjunction/ng-shared-generic@6.2.0-edge.1
  - @memberjunction/theme-engine@6.2.0-edge.1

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
- Updated dependencies [5df9486]
- Updated dependencies [90eea38]
- Updated dependencies [e225ece]
- Updated dependencies [f48dffc]
- Updated dependencies [630bb88]
- Updated dependencies [44faf83]
- Updated dependencies [bfd67c6]
- Updated dependencies [a17a228]
- Updated dependencies [ee1f0d9]
- Updated dependencies [104125c]
- Updated dependencies [5513c2a]
- Updated dependencies [8d1a373]
- Updated dependencies [8a5d2c0]
- Updated dependencies [af57e8d]
- Updated dependencies [2c590b0]
  - @memberjunction/core-entities@6.2.0-edge.0
  - @memberjunction/core@6.2.0-edge.0
  - @memberjunction/ng-explorer-core@6.2.0-edge.0
  - @memberjunction/graphql-dataprovider@6.2.0-edge.0
  - @memberjunction/ng-shared-generic@6.2.0-edge.0
  - @memberjunction/ng-auth-services@6.2.0-edge.0
  - @memberjunction/ng-shared@6.2.0-edge.0
  - @memberjunction/global@6.2.0-edge.0
  - @memberjunction/theme-engine@6.2.0-edge.0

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
- Updated dependencies [22ec804]
- Updated dependencies [197fdf8]
- Updated dependencies [67e4c9e]
- Updated dependencies [3fa1fb8]
- Updated dependencies [1a2ce13]
- Updated dependencies [0d3094c]
- Updated dependencies [255d506]
- Updated dependencies [0ec1980]
- Updated dependencies [199eb2b]
- Updated dependencies [1940a4d]
- Updated dependencies [07cb22e]
- Updated dependencies [1d2ffd4]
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
- Updated dependencies [ea003fc]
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
- Updated dependencies [34d9501]
- Updated dependencies [8288711]
- Updated dependencies [be0bdb2]
- Updated dependencies [5f33ca8]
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
- Updated dependencies [8d0d45a]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [8ad04e8]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [98841bb]
- Updated dependencies [53c341c]
- Updated dependencies [2e2879e]
- Updated dependencies [394d276]
- Updated dependencies [ceb8e46]
- Updated dependencies [b46330e]
- Updated dependencies [fccd0b2]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [0db4f4f]
- Updated dependencies [53d256f]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [9a29da4]
- Updated dependencies [cf2484c]
- Updated dependencies [7f3c60c]
- Updated dependencies [97aefcc]
- Updated dependencies [0967ba7]
- Updated dependencies [f5ec13b]
- Updated dependencies [de343b5]
- Updated dependencies [5fc861f]
- Updated dependencies [1748491]
- Updated dependencies [ea2d1da]
- Updated dependencies [4cdfdcf]
- Updated dependencies [d7feeae]
- Updated dependencies [7fefca2]
- Updated dependencies [a1a8989]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [905820a]
- Updated dependencies [34d19a9]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [ac96bb6]
- Updated dependencies [d078c54]
- Updated dependencies [7fcdc2d]
- Updated dependencies [15319b4]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
- Updated dependencies [ca4feb4]
- Updated dependencies [6cd337d]
- Updated dependencies [394d276]
- Updated dependencies [768980d]
- Updated dependencies [1c0d586]
  - @memberjunction/ng-explorer-core@6.1.0
  - @memberjunction/ng-shared-generic@6.1.0
  - @memberjunction/global@6.1.0
  - @memberjunction/core@6.1.0
  - @memberjunction/core-entities@6.1.0
  - @memberjunction/ng-auth-services@6.1.0
  - @memberjunction/ng-shared@6.1.0
  - @memberjunction/graphql-dataprovider@6.1.0
  - @memberjunction/theme-engine@6.1.0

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
  - @memberjunction/graphql-dataprovider@6.1.0-edge.7
  - @memberjunction/global@6.1.0-edge.7
  - @memberjunction/ng-explorer-core@6.1.0-edge.7
  - @memberjunction/ng-shared@6.1.0-edge.7
  - @memberjunction/ng-shared-generic@6.1.0-edge.7
  - @memberjunction/ng-auth-services@6.1.0-edge.7
  - @memberjunction/theme-engine@6.1.0-edge.7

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
- Updated dependencies [67e4c9e]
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
- Updated dependencies [ceb8e46]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [7f3c60c]
- Updated dependencies [1748491]
- Updated dependencies [ea2d1da]
- Updated dependencies [7fefca2]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [ac96bb6]
  - @memberjunction/core-entities@6.1.0-edge.6
  - @memberjunction/ng-auth-services@6.1.0-edge.6
  - @memberjunction/ng-explorer-core@6.1.0-edge.6
  - @memberjunction/ng-shared@6.1.0-edge.6
  - @memberjunction/ng-shared-generic@6.1.0-edge.6
  - @memberjunction/core@6.1.0-edge.6
  - @memberjunction/global@6.1.0-edge.6
  - @memberjunction/graphql-dataprovider@6.1.0-edge.6
  - @memberjunction/theme-engine@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- Updated dependencies [4273317]
- Updated dependencies [b1b24d7]
- Updated dependencies [c42c0e8]
- Updated dependencies [22ec804]
- Updated dependencies [3fa1fb8]
- Updated dependencies [1a2ce13]
- Updated dependencies [1940a4d]
- Updated dependencies [1d2ffd4]
- Updated dependencies [d66a26a]
- Updated dependencies [34d9501]
- Updated dependencies [5f33ca8]
- Updated dependencies [23c2521]
- Updated dependencies [5fc861f]
- Updated dependencies [d7feeae]
- Updated dependencies [905820a]
- Updated dependencies [34d19a9]
  - @memberjunction/ng-explorer-core@6.1.0-edge.5
  - @memberjunction/ng-shared-generic@6.1.0-edge.5
  - @memberjunction/core-entities@6.1.0-edge.5
  - @memberjunction/core@6.1.0-edge.5
  - @memberjunction/global@6.1.0-edge.5
  - @memberjunction/graphql-dataprovider@6.1.0-edge.5
  - @memberjunction/ng-shared@6.1.0-edge.5
  - @memberjunction/ng-auth-services@6.1.0-edge.5
  - @memberjunction/theme-engine@6.1.0-edge.5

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
  - @memberjunction/ng-explorer-core@6.1.0-edge.4
  - @memberjunction/ng-shared@6.1.0-edge.4
  - @memberjunction/ng-shared-generic@6.1.0-edge.4
  - @memberjunction/graphql-dataprovider@6.1.0-edge.4
  - @memberjunction/ng-auth-services@6.1.0-edge.4
  - @memberjunction/theme-engine@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- Updated dependencies [834f8d7]
- Updated dependencies [199eb2b]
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
- Updated dependencies [2e2879e]
- Updated dependencies [b46330e]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [53d256f]
- Updated dependencies [f5ec13b]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
- Updated dependencies [6cd337d]
  - @memberjunction/global@6.1.0-edge.3
  - @memberjunction/core@6.1.0-edge.3
  - @memberjunction/core-entities@6.1.0-edge.3
  - @memberjunction/graphql-dataprovider@6.1.0-edge.3
  - @memberjunction/ng-shared@6.1.0-edge.3
  - @memberjunction/ng-explorer-core@6.1.0-edge.3
  - @memberjunction/ng-auth-services@6.1.0-edge.3
  - @memberjunction/ng-shared-generic@6.1.0-edge.3
  - @memberjunction/theme-engine@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- Updated dependencies [255d506]
- Updated dependencies [080f4cd]
- Updated dependencies [8288711]
- Updated dependencies [48ff99f]
- Updated dependencies [fccd0b2]
- Updated dependencies [9a29da4]
- Updated dependencies [0967ba7]
- Updated dependencies [de343b5]
- Updated dependencies [15319b4]
- Updated dependencies [ca4feb4]
- Updated dependencies [768980d]
- Updated dependencies [1c0d586]
  - @memberjunction/core-entities@6.1.0-edge.2
  - @memberjunction/global@6.1.0-edge.2
  - @memberjunction/core@6.1.0-edge.2
  - @memberjunction/graphql-dataprovider@6.1.0-edge.2
  - @memberjunction/ng-explorer-core@6.1.0-edge.2
  - @memberjunction/ng-shared@6.1.0-edge.2
  - @memberjunction/ng-shared-generic@6.1.0-edge.2
  - @memberjunction/ng-auth-services@6.1.0-edge.2
  - @memberjunction/theme-engine@6.1.0-edge.2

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
  - @memberjunction/core@6.1.0-edge.1
  - @memberjunction/core-entities@6.1.0-edge.1
  - @memberjunction/ng-auth-services@6.1.0-edge.1
  - @memberjunction/ng-explorer-core@6.1.0-edge.1
  - @memberjunction/ng-shared@6.1.0-edge.1
  - @memberjunction/ng-shared-generic@6.1.0-edge.1
  - @memberjunction/graphql-dataprovider@6.1.0-edge.1
  - @memberjunction/global@6.1.0-edge.1
  - @memberjunction/theme-engine@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- Updated dependencies [b895f92]
- Updated dependencies [2412415]
- Updated dependencies [9699d0e]
- Updated dependencies [ea003fc]
- Updated dependencies [052b4c7]
- Updated dependencies [9a905e8]
- Updated dependencies [841e6ea]
- Updated dependencies [1d88e00]
- Updated dependencies [d26e202]
- Updated dependencies [27e4d09]
- Updated dependencies [8d0d45a]
  - @memberjunction/ng-explorer-core@6.1.0-edge.0
  - @memberjunction/core-entities@6.1.0-edge.0
  - @memberjunction/core@6.1.0-edge.0
  - @memberjunction/ng-shared@6.1.0-edge.0
  - @memberjunction/ng-auth-services@6.1.0-edge.0
  - @memberjunction/ng-shared-generic@6.1.0-edge.0
  - @memberjunction/graphql-dataprovider@6.1.0-edge.0
  - @memberjunction/global@6.1.0-edge.0
  - @memberjunction/theme-engine@6.1.0-edge.0

## 6.0.0

### Patch Changes

- Updated dependencies [a2670a9]
  - @memberjunction/core@6.0.0
  - @memberjunction/ng-auth-services@6.0.0
  - @memberjunction/ng-explorer-core@6.0.0
  - @memberjunction/ng-shared@6.0.0
  - @memberjunction/ng-shared-generic@6.0.0
  - @memberjunction/graphql-dataprovider@6.0.0
  - @memberjunction/core-entities@6.0.0
  - @memberjunction/global@6.0.0
  - @memberjunction/theme-engine@6.0.0

## 5.51.0

### Patch Changes

- Updated dependencies [1e048ef]
- Updated dependencies [a8fc549]
  - @memberjunction/ng-explorer-core@5.51.0
  - @memberjunction/core@5.51.0
  - @memberjunction/ng-shared@5.51.0
  - @memberjunction/ng-auth-services@5.51.0
  - @memberjunction/ng-shared-generic@5.51.0
  - @memberjunction/graphql-dataprovider@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/global@5.51.0
  - @memberjunction/theme-engine@5.51.0

## 5.50.0

### Patch Changes

- Updated dependencies [1c991f7]
- Updated dependencies [938ae80]
- Updated dependencies [623dfc5]
- Updated dependencies [8ce3356]
- Updated dependencies [12691e3]
- Updated dependencies [1afdc40]
- Updated dependencies [ce6374c]
- Updated dependencies [deb02b4]
- Updated dependencies [764d6f6]
- Updated dependencies [0ba33b3]
- Updated dependencies [dd04a24]
  - @memberjunction/ng-explorer-core@5.50.0
  - @memberjunction/core-entities@5.50.0
  - @memberjunction/core@5.50.0
  - @memberjunction/ng-shared@5.50.0
  - @memberjunction/ng-shared-generic@5.50.0
  - @memberjunction/graphql-dataprovider@5.50.0
  - @memberjunction/ng-auth-services@5.50.0
  - @memberjunction/global@5.50.0
  - @memberjunction/theme-engine@5.50.0

## 5.49.0

### Patch Changes

- Updated dependencies [d3f9d77]
- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [505c8b5]
- Updated dependencies [88d707b]
- Updated dependencies [1a15bd2]
- Updated dependencies [85575cf]
- Updated dependencies [14e2117]
- Updated dependencies [9c07270]
- Updated dependencies [e945700]
- Updated dependencies [1475e6c]
- Updated dependencies [6d0ec83]
- Updated dependencies [c220620]
- Updated dependencies [70c658c]
  - @memberjunction/ng-explorer-core@5.49.0
  - @memberjunction/core@5.49.0
  - @memberjunction/core-entities@5.49.0
  - @memberjunction/graphql-dataprovider@5.49.0
  - @memberjunction/global@5.49.0
  - @memberjunction/ng-shared-generic@5.49.0
  - @memberjunction/ng-auth-services@5.49.0
  - @memberjunction/ng-shared@5.49.0
  - @memberjunction/theme-engine@5.49.0

## 5.48.0

### Patch Changes

- Updated dependencies [09e1b4b]
- Updated dependencies [bda123a]
- Updated dependencies [f613d0d]
- Updated dependencies [d1e1a15]
  - @memberjunction/ng-explorer-core@5.48.0
  - @memberjunction/core@5.48.0
  - @memberjunction/ng-shared@5.48.0
  - @memberjunction/ng-auth-services@5.48.0
  - @memberjunction/ng-shared-generic@5.48.0
  - @memberjunction/graphql-dataprovider@5.48.0
  - @memberjunction/global@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [b216f2b]
  - @memberjunction/core@5.47.0
  - @memberjunction/ng-auth-services@5.47.0
  - @memberjunction/ng-explorer-core@5.47.0
  - @memberjunction/ng-shared@5.47.0
  - @memberjunction/ng-shared-generic@5.47.0
  - @memberjunction/graphql-dataprovider@5.47.0
  - @memberjunction/global@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
  - @memberjunction/core@5.46.0
  - @memberjunction/ng-auth-services@5.46.0
  - @memberjunction/ng-explorer-core@5.46.0
  - @memberjunction/ng-shared@5.46.0
  - @memberjunction/ng-shared-generic@5.46.0
  - @memberjunction/graphql-dataprovider@5.46.0
  - @memberjunction/global@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/ng-explorer-core@5.45.1
- @memberjunction/ng-shared@5.45.1
- @memberjunction/graphql-dataprovider@5.45.1
- @memberjunction/ng-auth-services@5.45.1
- @memberjunction/ng-shared-generic@5.45.1
- @memberjunction/core@5.45.1
- @memberjunction/global@5.45.1

## 5.45.0

### Patch Changes

- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [fbee64c]
- Updated dependencies [b2927f1]
- Updated dependencies [c1f2d3d]
- Updated dependencies [0b1e009]
  - @memberjunction/core@5.45.0
  - @memberjunction/graphql-dataprovider@5.45.0
  - @memberjunction/ng-explorer-core@5.45.0
  - @memberjunction/global@5.45.0
  - @memberjunction/ng-auth-services@5.45.0
  - @memberjunction/ng-shared@5.45.0
  - @memberjunction/ng-shared-generic@5.45.0

## 5.44.0

### Patch Changes

- Updated dependencies [3633fbb]
- Updated dependencies [1367fbb]
- Updated dependencies [5396d90]
- Updated dependencies [f8be8a0]
- Updated dependencies [7279819]
- Updated dependencies [d44e430]
- Updated dependencies [6f74b17]
- Updated dependencies [914acd4]
- Updated dependencies [45df197]
- Updated dependencies [aa9102d]
- Updated dependencies [0476455]
- Updated dependencies [2f9b863]
  - @memberjunction/graphql-dataprovider@5.44.0
  - @memberjunction/core@5.44.0
  - @memberjunction/global@5.44.0
  - @memberjunction/ng-explorer-core@5.44.0
  - @memberjunction/ng-shared@5.44.0
  - @memberjunction/ng-auth-services@5.44.0
  - @memberjunction/ng-shared-generic@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [40eb4e0]
- Updated dependencies [9f6aa87]
- Updated dependencies [ad8d8f1]
- Updated dependencies [a4cdfb0]
  - @memberjunction/core@5.43.0
  - @memberjunction/global@5.43.0
  - @memberjunction/ng-auth-services@5.43.0
  - @memberjunction/ng-explorer-core@5.43.0
  - @memberjunction/ng-shared@5.43.0
  - @memberjunction/ng-shared-generic@5.43.0
  - @memberjunction/graphql-dataprovider@5.43.0

## 5.42.0

### Patch Changes

- Updated dependencies [313c1c5]
- Updated dependencies [9b9b484]
- Updated dependencies [5fde509]
- Updated dependencies [4ec1732]
- Updated dependencies [2f225e4]
- Updated dependencies [0fa3cbc]
- Updated dependencies [da5a3dd]
  - @memberjunction/ng-explorer-core@5.42.0
  - @memberjunction/core@5.42.0
  - @memberjunction/graphql-dataprovider@5.42.0
  - @memberjunction/global@5.42.0
  - @memberjunction/ng-shared@5.42.0
  - @memberjunction/ng-auth-services@5.42.0
  - @memberjunction/ng-shared-generic@5.42.0

## 5.41.0

### Patch Changes

- Updated dependencies [8fd6f59]
- Updated dependencies [34d17e2]
- Updated dependencies [cd6c5f0]
- Updated dependencies [8c8b658]
- Updated dependencies [659ee5b]
- Updated dependencies [cc604aa]
- Updated dependencies [15b743b]
- Updated dependencies [a5f5472]
- Updated dependencies [ddaa30e]
  - @memberjunction/core@5.41.0
  - @memberjunction/graphql-dataprovider@5.41.0
  - @memberjunction/ng-auth-services@5.41.0
  - @memberjunction/ng-explorer-core@5.41.0
  - @memberjunction/ng-shared@5.41.0
  - @memberjunction/ng-shared-generic@5.41.0
  - @memberjunction/global@5.41.0

## 5.40.2

### Patch Changes

- @memberjunction/ng-explorer-core@5.40.2
- @memberjunction/ng-auth-services@5.40.2
- @memberjunction/ng-shared@5.40.2
- @memberjunction/ng-shared-generic@5.40.2
- @memberjunction/graphql-dataprovider@5.40.2
- @memberjunction/core@5.40.2
- @memberjunction/global@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/ng-auth-services@5.40.1
  - @memberjunction/ng-explorer-core@5.40.1
  - @memberjunction/ng-shared@5.40.1
  - @memberjunction/ng-shared-generic@5.40.1
  - @memberjunction/graphql-dataprovider@5.40.1
  - @memberjunction/global@5.40.1

## 5.40.0

### Patch Changes

- Updated dependencies [804f9f6]
- Updated dependencies [73bb233]
- Updated dependencies [7bbfd62]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
- Updated dependencies [6957711]
  - @memberjunction/core@5.40.0
  - @memberjunction/graphql-dataprovider@5.40.0
  - @memberjunction/ng-auth-services@5.40.0
  - @memberjunction/ng-explorer-core@5.40.0
  - @memberjunction/ng-shared@5.40.0
  - @memberjunction/ng-shared-generic@5.40.0
  - @memberjunction/global@5.40.0

## 5.39.0

### Patch Changes

- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [f60e340]
- Updated dependencies [bd95e83]
- Updated dependencies [3c53858]
- Updated dependencies [4bc6fb4]
- Updated dependencies [3b29882]
- Updated dependencies [ae74fd5]
- Updated dependencies [9bc2916]
- Updated dependencies [a101a34]
  - @memberjunction/core@5.39.0
  - @memberjunction/graphql-dataprovider@5.39.0
  - @memberjunction/ng-explorer-core@5.39.0
  - @memberjunction/ng-shared-generic@5.39.0
  - @memberjunction/global@5.39.0
  - @memberjunction/ng-auth-services@5.39.0
  - @memberjunction/ng-shared@5.39.0

## 5.38.0

### Patch Changes

- 6a3ac36: Fix AllowUpdateAPI clearing when EntityField transitions to virtual, use subqueries for organic key INSERTs for portable SQL, prevent permanent engine failure when MJAPI is temporarily unavailable, and centralize RLS exemption check in GetUserRowLevelSecurityWhereClause
- Updated dependencies [4ee0b06]
- Updated dependencies [30f598d]
- Updated dependencies [748b2e7]
- Updated dependencies [ce7d2f5]
- Updated dependencies [6a571d3]
- Updated dependencies [275afda]
- Updated dependencies [d285996]
- Updated dependencies [6a3ac36]
- Updated dependencies [918d663]
- Updated dependencies [c0b40c0]
- Updated dependencies [d5a51b3]
- Updated dependencies [b26d0ee]
- Updated dependencies [60947be]
- Updated dependencies [3d739a3]
- Updated dependencies [ebb0e3d]
  - @memberjunction/core@5.38.0
  - @memberjunction/global@5.38.0
  - @memberjunction/ng-shared@5.38.0
  - @memberjunction/ng-explorer-core@5.38.0
  - @memberjunction/graphql-dataprovider@5.38.0
  - @memberjunction/ng-auth-services@5.38.0
  - @memberjunction/ng-shared-generic@5.38.0

## 5.37.0

### Patch Changes

- Updated dependencies [dadbde9]
- Updated dependencies [4f15f31]
  - @memberjunction/graphql-dataprovider@5.37.0
  - @memberjunction/core@5.37.0
  - @memberjunction/ng-explorer-core@5.37.0
  - @memberjunction/ng-shared@5.37.0
  - @memberjunction/ng-auth-services@5.37.0
  - @memberjunction/ng-shared-generic@5.37.0
  - @memberjunction/global@5.37.0

## 5.36.0

### Patch Changes

- Updated dependencies [f29b7c0]
- Updated dependencies [91036ee]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/graphql-dataprovider@5.36.0
  - @memberjunction/ng-explorer-core@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/ng-shared@5.36.0
  - @memberjunction/ng-shared-generic@5.36.0
  - @memberjunction/ng-auth-services@5.36.0
  - @memberjunction/global@5.36.0

## 5.35.0

### Patch Changes

- Updated dependencies [6fa8e13]
- Updated dependencies [c1f1cad]
- Updated dependencies [77e4782]
- Updated dependencies [9580189]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
- Updated dependencies [383784c]
- Updated dependencies [ac4b9a5]
  - @memberjunction/core@5.35.0
  - @memberjunction/graphql-dataprovider@5.35.0
  - @memberjunction/ng-shared@5.35.0
  - @memberjunction/ng-explorer-core@5.35.0
  - @memberjunction/global@5.35.0
  - @memberjunction/ng-auth-services@5.35.0
  - @memberjunction/ng-shared-generic@5.35.0

## 5.34.1

### Patch Changes

- Updated dependencies [3a35358]
- Updated dependencies [8695f65]
  - @memberjunction/core@5.34.1
  - @memberjunction/graphql-dataprovider@5.34.1
  - @memberjunction/ng-auth-services@5.34.1
  - @memberjunction/ng-explorer-core@5.34.1
  - @memberjunction/ng-shared@5.34.1
  - @memberjunction/ng-shared-generic@5.34.1
  - @memberjunction/global@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [b03bfb4]
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [cfffb6d]
- Updated dependencies [e999e0d]
- Updated dependencies [389d356]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [72cb92e]
  - @memberjunction/ng-explorer-core@5.34.0
  - @memberjunction/ng-auth-services@5.34.0
  - @memberjunction/ng-shared@5.34.0
  - @memberjunction/ng-shared-generic@5.34.0
  - @memberjunction/core@5.34.0
  - @memberjunction/graphql-dataprovider@5.34.0
  - @memberjunction/global@5.34.0

## 5.33.0

### Patch Changes

- Updated dependencies [97ed790]
- Updated dependencies [95eb27e]
- Updated dependencies [74b0be0]
- Updated dependencies [5cc5326]
- Updated dependencies [7e4957d]
  - @memberjunction/ng-explorer-core@5.33.0
  - @memberjunction/graphql-dataprovider@5.33.0
  - @memberjunction/core@5.33.0
  - @memberjunction/global@5.33.0
  - @memberjunction/ng-shared@5.33.0
  - @memberjunction/ng-auth-services@5.33.0
  - @memberjunction/ng-shared-generic@5.33.0

## 5.32.0

### Patch Changes

- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
  - @memberjunction/core@5.32.0
  - @memberjunction/ng-auth-services@5.32.0
  - @memberjunction/ng-explorer-core@5.32.0
  - @memberjunction/ng-shared@5.32.0
  - @memberjunction/ng-shared-generic@5.32.0
  - @memberjunction/graphql-dataprovider@5.32.0
  - @memberjunction/global@5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- Updated dependencies [fc8b9b8]
- Updated dependencies [7ed7a4b]
- Updated dependencies [60e7541]
- Updated dependencies [18be074]
- Updated dependencies [17b8087]
- Updated dependencies [6779c1e]
- Updated dependencies [de34786]
- Updated dependencies [5db36d9]
- Updated dependencies [0e3365f]
  - @memberjunction/graphql-dataprovider@5.31.0
  - @memberjunction/ng-auth-services@5.31.0
  - @memberjunction/ng-explorer-core@5.31.0
  - @memberjunction/ng-shared@5.31.0
  - @memberjunction/ng-shared-generic@5.31.0
  - @memberjunction/core@5.31.0
  - @memberjunction/global@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ng-auth-services@5.30.1
- @memberjunction/ng-explorer-core@5.30.1
- @memberjunction/ng-shared@5.30.1
- @memberjunction/ng-shared-generic@5.30.1
- @memberjunction/graphql-dataprovider@5.30.1
- @memberjunction/core@5.30.1
- @memberjunction/global@5.30.1

## 5.30.0

### Patch Changes

- Updated dependencies [68bf87f]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [9154ac7]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
  - @memberjunction/core@5.30.0
  - @memberjunction/graphql-dataprovider@5.30.0
  - @memberjunction/ng-explorer-core@5.30.0
  - @memberjunction/ng-shared@5.30.0
  - @memberjunction/ng-shared-generic@5.30.0
  - @memberjunction/ng-auth-services@5.30.0
  - @memberjunction/global@5.30.0

## 5.29.0

### Patch Changes

- Updated dependencies [5c7a57f]
- Updated dependencies [e02e24e]
  - @memberjunction/ng-explorer-core@5.29.0
  - @memberjunction/core@5.29.0
  - @memberjunction/ng-auth-services@5.29.0
  - @memberjunction/ng-shared@5.29.0
  - @memberjunction/ng-shared-generic@5.29.0
  - @memberjunction/graphql-dataprovider@5.29.0
  - @memberjunction/global@5.29.0

## 5.28.0

### Patch Changes

- Updated dependencies [2542615]
- Updated dependencies [115e4da]
  - @memberjunction/ng-shared@5.28.0
  - @memberjunction/core@5.28.0
  - @memberjunction/ng-explorer-core@5.28.0
  - @memberjunction/ng-auth-services@5.28.0
  - @memberjunction/ng-shared-generic@5.28.0
  - @memberjunction/graphql-dataprovider@5.28.0
  - @memberjunction/global@5.28.0

## 5.27.1

### Patch Changes

- Updated dependencies [d18aa6c]
- Updated dependencies [6c39ff0]
  - @memberjunction/global@5.27.1
  - @memberjunction/graphql-dataprovider@5.27.1
  - @memberjunction/ng-explorer-core@5.27.1
  - @memberjunction/ng-auth-services@5.27.1
  - @memberjunction/ng-shared@5.27.1
  - @memberjunction/ng-shared-generic@5.27.1
  - @memberjunction/core@5.27.1

## 5.27.0

### Patch Changes

- Updated dependencies [6fd2886]
  - @memberjunction/ng-explorer-core@5.27.0
  - @memberjunction/ng-auth-services@5.27.0
  - @memberjunction/ng-shared@5.27.0
  - @memberjunction/ng-shared-generic@5.27.0
  - @memberjunction/graphql-dataprovider@5.27.0
  - @memberjunction/core@5.27.0
  - @memberjunction/global@5.27.0

## 5.26.0

### Patch Changes

- Updated dependencies [55de456]
- Updated dependencies [a1002f4]
  - @memberjunction/ng-shared-generic@5.26.0
  - @memberjunction/core@5.26.0
  - @memberjunction/ng-explorer-core@5.26.0
  - @memberjunction/ng-shared@5.26.0
  - @memberjunction/graphql-dataprovider@5.26.0
  - @memberjunction/ng-auth-services@5.26.0
  - @memberjunction/global@5.26.0

## 5.25.0

### Patch Changes

- Updated dependencies [fc8cd52]
- Updated dependencies [a24ff53]
- Updated dependencies [5e2a64f]
- Updated dependencies [1eb9f6e]
  - @memberjunction/core@5.25.0
  - @memberjunction/graphql-dataprovider@5.25.0
  - @memberjunction/ng-explorer-core@5.25.0
  - @memberjunction/ng-auth-services@5.25.0
  - @memberjunction/ng-shared@5.25.0
  - @memberjunction/ng-shared-generic@5.25.0
  - @memberjunction/global@5.25.0

## 5.24.0

### Patch Changes

- Updated dependencies [c318a0c]
- Updated dependencies [3a35955]
- Updated dependencies [1912726]
  - @memberjunction/ng-explorer-core@5.24.0
  - @memberjunction/graphql-dataprovider@5.24.0
  - @memberjunction/core@5.24.0
  - @memberjunction/ng-auth-services@5.24.0
  - @memberjunction/ng-shared@5.24.0
  - @memberjunction/ng-shared-generic@5.24.0
  - @memberjunction/global@5.24.0

## 5.23.0

### Patch Changes

- Updated dependencies [247df16]
- Updated dependencies [9250070]
- Updated dependencies [513b20c]
- Updated dependencies [44bc22b]
- Updated dependencies [1d1e02e]
  - @memberjunction/core@5.23.0
  - @memberjunction/global@5.23.0
  - @memberjunction/ng-explorer-core@5.23.0
  - @memberjunction/graphql-dataprovider@5.23.0
  - @memberjunction/ng-auth-services@5.23.0
  - @memberjunction/ng-shared@5.23.0
  - @memberjunction/ng-shared-generic@5.23.0

## 5.22.0

### Patch Changes

- Updated dependencies [6a5093b]
- Updated dependencies [e123e4b]
- Updated dependencies [e5993ff]
- Updated dependencies [f2a6bec]
  - @memberjunction/core@5.22.0
  - @memberjunction/ng-explorer-core@5.22.0
  - @memberjunction/global@5.22.0
  - @memberjunction/graphql-dataprovider@5.22.0
  - @memberjunction/ng-auth-services@5.22.0
  - @memberjunction/ng-shared@5.22.0
  - @memberjunction/ng-shared-generic@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
  - @memberjunction/core@5.21.0
  - @memberjunction/ng-auth-services@5.21.0
  - @memberjunction/ng-explorer-core@5.21.0
  - @memberjunction/ng-shared@5.21.0
  - @memberjunction/ng-shared-generic@5.21.0
  - @memberjunction/graphql-dataprovider@5.21.0
  - @memberjunction/global@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [2298f8a]
  - @memberjunction/core@5.20.0
  - @memberjunction/ng-auth-services@5.20.0
  - @memberjunction/ng-explorer-core@5.20.0
  - @memberjunction/ng-shared@5.20.0
  - @memberjunction/ng-shared-generic@5.20.0
  - @memberjunction/graphql-dataprovider@5.20.0
  - @memberjunction/global@5.20.0

## 5.19.0

### Patch Changes

- @memberjunction/ng-auth-services@5.19.0
- @memberjunction/ng-explorer-core@5.19.0
- @memberjunction/ng-shared@5.19.0
- @memberjunction/ng-shared-generic@5.19.0
- @memberjunction/graphql-dataprovider@5.19.0
- @memberjunction/core@5.19.0
- @memberjunction/global@5.19.0

## 5.18.0

### Patch Changes

- @memberjunction/ng-explorer-core@5.18.0
- @memberjunction/graphql-dataprovider@5.18.0
- @memberjunction/ng-shared@5.18.0
- @memberjunction/ng-auth-services@5.18.0
- @memberjunction/ng-shared-generic@5.18.0
- @memberjunction/core@5.18.0
- @memberjunction/global@5.18.0

## 5.17.0

### Patch Changes

- Updated dependencies [bbfbf5e]
- Updated dependencies [9881045]
  - @memberjunction/graphql-dataprovider@5.17.0
  - @memberjunction/core@5.17.0
  - @memberjunction/ng-explorer-core@5.17.0
  - @memberjunction/ng-shared@5.17.0
  - @memberjunction/ng-auth-services@5.17.0
  - @memberjunction/ng-shared-generic@5.17.0
  - @memberjunction/global@5.17.0

## 5.16.0

### Patch Changes

- 179a4ce: Force re-authentication on irrecoverable JWT expiry mid-session with session-expired overlay UI and automatic logout
- Updated dependencies [2387400]
- Updated dependencies [179a4ce]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/graphql-dataprovider@5.16.0
  - @memberjunction/ng-auth-services@5.16.0
  - @memberjunction/ng-explorer-core@5.16.0
  - @memberjunction/ng-shared@5.16.0
  - @memberjunction/ng-shared-generic@5.16.0
  - @memberjunction/global@5.16.0

## 5.15.0

### Patch Changes

- Updated dependencies [662d56b]
- Updated dependencies [d01f697]
  - @memberjunction/core@5.15.0
  - @memberjunction/ng-auth-services@5.15.0
  - @memberjunction/ng-explorer-core@5.15.0
  - @memberjunction/ng-shared@5.15.0
  - @memberjunction/ng-shared-generic@5.15.0
  - @memberjunction/graphql-dataprovider@5.15.0
  - @memberjunction/global@5.15.0

## 5.14.0

### Patch Changes

- Updated dependencies [8fe1124]
- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
  - @memberjunction/ng-auth-services@5.14.0
  - @memberjunction/core@5.14.0
  - @memberjunction/graphql-dataprovider@5.14.0
  - @memberjunction/ng-explorer-core@5.14.0
  - @memberjunction/ng-shared@5.14.0
  - @memberjunction/ng-shared-generic@5.14.0
  - @memberjunction/global@5.14.0

## 5.13.0

### Patch Changes

- Updated dependencies [f72b538]
- Updated dependencies [1bb9b86]
- Updated dependencies [d0d9eba]
  - @memberjunction/core@5.13.0
  - @memberjunction/global@5.13.0
  - @memberjunction/ng-explorer-core@5.13.0
  - @memberjunction/ng-auth-services@5.13.0
  - @memberjunction/ng-shared@5.13.0
  - @memberjunction/ng-shared-generic@5.13.0
  - @memberjunction/graphql-dataprovider@5.13.0

## 5.12.0

### Patch Changes

- Updated dependencies [05f19ff]
- Updated dependencies [a57b8d5]
- Updated dependencies [e87d153]
- Updated dependencies [7def002]
- Updated dependencies [d92502e]
  - @memberjunction/core@5.12.0
  - @memberjunction/ng-shared-generic@5.12.0
  - @memberjunction/ng-explorer-core@5.12.0
  - @memberjunction/graphql-dataprovider@5.12.0
  - @memberjunction/ng-auth-services@5.12.0
  - @memberjunction/ng-shared@5.12.0
  - @memberjunction/global@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [a4c3c81]
- Updated dependencies [fc2bd47]
  - @memberjunction/graphql-dataprovider@5.11.0
  - @memberjunction/core@5.11.0
  - @memberjunction/ng-explorer-core@5.11.0
  - @memberjunction/ng-shared@5.11.0
  - @memberjunction/ng-auth-services@5.11.0
  - @memberjunction/ng-shared-generic@5.11.0
  - @memberjunction/global@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/ng-auth-services@5.10.1
- @memberjunction/ng-explorer-core@5.10.1
- @memberjunction/ng-shared@5.10.1
- @memberjunction/ng-shared-generic@5.10.1
- @memberjunction/graphql-dataprovider@5.10.1
- @memberjunction/core@5.10.1
- @memberjunction/global@5.10.1

## 5.10.0

### Patch Changes

- Updated dependencies [f2df653]
- Updated dependencies [4e298b7]
- Updated dependencies [5ce18ff]
- Updated dependencies [75dd36b]
  - @memberjunction/core@5.10.0
  - @memberjunction/graphql-dataprovider@5.10.0
  - @memberjunction/ng-auth-services@5.10.0
  - @memberjunction/ng-explorer-core@5.10.0
  - @memberjunction/ng-shared@5.10.0
  - @memberjunction/ng-shared-generic@5.10.0
  - @memberjunction/global@5.10.0

## 5.9.0

### Patch Changes

- Updated dependencies [194ddf2]
  - @memberjunction/global@5.9.0
  - @memberjunction/core@5.9.0
  - @memberjunction/ng-explorer-core@5.9.0
  - @memberjunction/ng-shared@5.9.0
  - @memberjunction/ng-shared-generic@5.9.0
  - @memberjunction/graphql-dataprovider@5.9.0
  - @memberjunction/ng-auth-services@5.9.0

## 5.8.0

### Patch Changes

- Updated dependencies [de9f2c0]
- Updated dependencies [0753249]
  - @memberjunction/graphql-dataprovider@5.8.0
  - @memberjunction/core@5.8.0
  - @memberjunction/ng-explorer-core@5.8.0
  - @memberjunction/ng-shared@5.8.0
  - @memberjunction/ng-auth-services@5.8.0
  - @memberjunction/ng-shared-generic@5.8.0
  - @memberjunction/global@5.8.0

## 5.7.0

### Patch Changes

- Updated dependencies [642c4df]
  - @memberjunction/core@5.7.0
  - @memberjunction/ng-explorer-core@5.7.0
  - @memberjunction/ng-auth-services@5.7.0
  - @memberjunction/ng-shared@5.7.0
  - @memberjunction/ng-shared-generic@5.7.0
  - @memberjunction/graphql-dataprovider@5.7.0
  - @memberjunction/global@5.7.0

## 5.6.0

### Patch Changes

- Updated dependencies [4547d05]
- Updated dependencies [d24a7ff]
- Updated dependencies [76eaabc]
  - @memberjunction/core@5.6.0
  - @memberjunction/ng-explorer-core@5.6.0
  - @memberjunction/graphql-dataprovider@5.6.0
  - @memberjunction/ng-auth-services@5.6.0
  - @memberjunction/ng-shared@5.6.0
  - @memberjunction/ng-shared-generic@5.6.0
  - @memberjunction/global@5.6.0

## 5.5.0

### Patch Changes

- df2457c: no migration, just small code changes
- Updated dependencies [2b1d842]
- Updated dependencies [a1648c5]
- Updated dependencies [7ca2459]
- Updated dependencies [ee9f788]
- Updated dependencies [df2457c]
  - @memberjunction/core@5.5.0
  - @memberjunction/graphql-dataprovider@5.5.0
  - @memberjunction/ng-explorer-core@5.5.0
  - @memberjunction/global@5.5.0
  - @memberjunction/ng-auth-services@5.5.0
  - @memberjunction/ng-shared@5.5.0
  - @memberjunction/ng-shared-generic@5.5.0

## 5.4.1

### Patch Changes

- Updated dependencies [8789e86]
  - @memberjunction/ng-shared@5.4.1
  - @memberjunction/ng-explorer-core@5.4.1
  - @memberjunction/ng-auth-services@5.4.1
  - @memberjunction/ng-shared-generic@5.4.1
  - @memberjunction/graphql-dataprovider@5.4.1
  - @memberjunction/core@5.4.1
  - @memberjunction/global@5.4.1

## 5.4.0

### Patch Changes

- 6bcfa1c: unified design tokens
- Updated dependencies [8a11457]
- Updated dependencies [6bcfa1c]
  - @memberjunction/graphql-dataprovider@5.4.0
  - @memberjunction/ng-explorer-core@5.4.0
  - @memberjunction/ng-shared@5.4.0
  - @memberjunction/ng-shared-generic@5.4.0
  - @memberjunction/ng-auth-services@5.4.0
  - @memberjunction/core@5.4.0
  - @memberjunction/global@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/ng-auth-services@5.3.1
- @memberjunction/ng-explorer-core@5.3.1
- @memberjunction/ng-shared@5.3.1
- @memberjunction/ng-shared-generic@5.3.1
- @memberjunction/graphql-dataprovider@5.3.1
- @memberjunction/core@5.3.1
- @memberjunction/global@5.3.1

## 5.3.0

### Patch Changes

- Updated dependencies [a6aea29]
  - @memberjunction/graphql-dataprovider@5.3.0
  - @memberjunction/ng-explorer-core@5.3.0
  - @memberjunction/ng-shared@5.3.0
  - @memberjunction/ng-shared-generic@5.3.0
  - @memberjunction/ng-auth-services@5.3.0
  - @memberjunction/core@5.3.0
  - @memberjunction/global@5.3.0

## 5.2.0

### Patch Changes

- Updated dependencies [5e5fab6]
- Updated dependencies [06d889c]
- Updated dependencies [3542cb6]
- Updated dependencies [4618227]
  - @memberjunction/core@5.2.0
  - @memberjunction/graphql-dataprovider@5.2.0
  - @memberjunction/ng-explorer-core@5.2.0
  - @memberjunction/ng-shared@5.2.0
  - @memberjunction/ng-shared-generic@5.2.0
  - @memberjunction/ng-auth-services@5.2.0
  - @memberjunction/global@5.2.0

## 5.1.0

### Patch Changes

- Updated dependencies [61079e9]
  - @memberjunction/global@5.1.0
  - @memberjunction/ng-auth-services@5.1.0
  - @memberjunction/ng-explorer-core@5.1.0
  - @memberjunction/ng-shared@5.1.0
  - @memberjunction/graphql-dataprovider@5.1.0
  - @memberjunction/core@5.1.0
  - @memberjunction/ng-shared-generic@5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

### Patch Changes

- Updated dependencies [737b56b]
- Updated dependencies [a3e7cb6]
- Updated dependencies [4aa1b54]
  - @memberjunction/graphql-dataprovider@5.0.0
  - @memberjunction/core@5.0.0
  - @memberjunction/ng-auth-services@5.0.0
  - @memberjunction/ng-explorer-core@5.0.0
  - @memberjunction/ng-shared@5.0.0
  - @memberjunction/ng-shared-generic@5.0.0
  - @memberjunction/global@5.0.0

## 4.4.0

### Patch Changes

- Updated dependencies [61079e9]
- Updated dependencies [bef7f69]
  - @memberjunction/core@4.4.0
  - @memberjunction/ng-auth-services@4.4.0
  - @memberjunction/ng-explorer-core@4.4.0
  - @memberjunction/ng-shared@4.4.0
  - @memberjunction/ng-shared-generic@4.4.0
  - @memberjunction/graphql-dataprovider@4.4.0
  - @memberjunction/global@4.4.0

## 4.3.1

### Patch Changes

- f1b4a98: Restore singleton packages as regular dependencies in Angular Bootstrap and Explorer packages, and fix false positive error detection in CLI migrate command.
- Updated dependencies [f1b4a98]
  - @memberjunction/ng-auth-services@4.3.1
  - @memberjunction/ng-explorer-core@4.3.1
  - @memberjunction/ng-shared@4.3.1
  - @memberjunction/ng-shared-generic@4.3.1
  - @memberjunction/graphql-dataprovider@4.3.1
  - @memberjunction/core@4.3.1
  - @memberjunction/global@4.3.1

## 4.3.0

### Patch Changes

- Updated dependencies [564e1af]
  - @memberjunction/graphql-dataprovider@4.3.0
  - @memberjunction/ng-explorer-core@4.3.0
  - @memberjunction/ng-shared@4.3.0
  - @memberjunction/ng-shared-generic@4.3.0

## 4.2.0

### Patch Changes

- Updated dependencies [d2938db]
  - @memberjunction/ng-auth-services@4.2.0
  - @memberjunction/ng-explorer-core@4.2.0
  - @memberjunction/ng-shared@4.2.0
  - @memberjunction/ng-shared-generic@4.2.0
  - @memberjunction/graphql-dataprovider@4.2.0
  - @memberjunction/core@4.2.0
  - @memberjunction/global@4.2.0

## 4.1.0

### Patch Changes

- Updated dependencies [77839a9]
- Updated dependencies [2ea241f]
- Updated dependencies [5af036f]
  - @memberjunction/core@4.1.0
  - @memberjunction/ng-explorer-core@4.1.0
  - @memberjunction/ng-auth-services@4.1.0
  - @memberjunction/ng-shared@4.1.0
  - @memberjunction/ng-shared-generic@4.1.0
  - @memberjunction/graphql-dataprovider@4.1.0
  - @memberjunction/global@4.1.0

## 4.0.0

### Major Changes

- 8366d44: we goin' to 4.0!
- fe73344: Angular 21/Node 24/ESM everywhere, and more
- 5f6306c: 4.0

### Minor Changes

- e06f81c: changed SO much!

### Patch Changes

- Updated dependencies [65b4274]
- Updated dependencies [8366d44]
- Updated dependencies [f159146]
- Updated dependencies [718b0ee]
- Updated dependencies [5c7f6ab]
- Updated dependencies [fe73344]
- Updated dependencies [5f6306c]
- Updated dependencies [e06f81c]
  - @memberjunction/graphql-dataprovider@4.0.0
  - @memberjunction/ng-auth-services@4.0.0
  - @memberjunction/ng-explorer-core@4.0.0
  - @memberjunction/ng-shared@4.0.0
  - @memberjunction/ng-shared-generic@4.0.0
  - @memberjunction/core@4.0.0
  - @memberjunction/global@4.0.0

## 3.4.0

### Patch Changes

- Updated dependencies [a7db1cc]
- Updated dependencies [a3961d5]
  - @memberjunction/ng-explorer-core@3.4.0
  - @memberjunction/core@3.4.0
  - @memberjunction/ng-shared@3.4.0
  - @memberjunction/ng-shared-generic@3.4.0
  - @memberjunction/graphql-dataprovider@3.4.0
  - @memberjunction/ng-auth-services@3.4.0
  - @memberjunction/global@3.4.0

## 3.3.0

### Patch Changes

- @memberjunction/ng-explorer-core@3.3.0
- @memberjunction/ng-shared@3.3.0
- @memberjunction/ng-shared-generic@3.3.0
- @memberjunction/graphql-dataprovider@3.3.0
- @memberjunction/ng-auth-services@3.3.0
- @memberjunction/core@3.3.0
- @memberjunction/global@3.3.0

## 3.2.0

### Patch Changes

- Updated dependencies [293d656]
- Updated dependencies [6806a6c]
- Updated dependencies [582ca0c]
  - @memberjunction/ng-explorer-core@3.2.0
  - @memberjunction/graphql-dataprovider@3.2.0
  - @memberjunction/ng-shared@3.2.0
  - @memberjunction/ng-shared-generic@3.2.0
  - @memberjunction/ng-auth-services@3.2.0
  - @memberjunction/core@3.2.0
  - @memberjunction/global@3.2.0

## 3.1.1

### Patch Changes

- Updated dependencies [8c0b624]
  - @memberjunction/graphql-dataprovider@3.1.1
  - @memberjunction/ng-shared@3.1.1
  - @memberjunction/ng-explorer-core@3.1.1
  - @memberjunction/ng-auth-services@3.1.1
  - @memberjunction/ng-shared-generic@3.1.1
  - @memberjunction/core@3.1.1
  - @memberjunction/global@3.1.1

## 3.0.0

### Major Changes

- f25f757: The foundation for MemberJunction v3.0's improved architecture, making it easier for developers to adopt and customize MJ for their needs.

### Patch Changes

- Updated dependencies [906a21b]
- Updated dependencies [f25f757]
  - @memberjunction/ng-explorer-core@3.0.0
  - @memberjunction/ng-auth-services@3.0.0
  - @memberjunction/ng-shared@3.0.0
  - @memberjunction/ng-shared-generic@3.0.0
  - @memberjunction/graphql-dataprovider@3.0.0
  - @memberjunction/core@3.0.0
  - @memberjunction/global@3.0.0
