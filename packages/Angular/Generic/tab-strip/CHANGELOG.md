# Change Log - @memberjunction/ng-tabstrip

## 6.3.0-edge.9

### Patch Changes

- Updated dependencies [ff885d9]
  - @memberjunction/ng-ui-components@6.3.0-edge.9
  - @memberjunction/ng-container-directives@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- 7d98275: Migrate all 102 legacy `mjUILayer` declarations (`runtime`, `widgets`, `surface`, `shell`) to the canonical `L0`–`L5` framework-suffix taxonomy (`L0`, `L1`, `L1A`, `L1R`, `L1RN`, `L2`, `L2A`, `L3`, `L3A`, `L4A`, `L5A`, `L5R`) based on an explicit dependency and source-import audit (`scripts/audit-ui-layers.mjs` + `plans/archive/UI_LAYER_MIGRATION_TABLE.md`). Adds per-subpath `mjUILayerExports` to `@memberjunction/ui-primitives-core` and updates `UI_LAYERING_GUIDE.md`, `CLAUDE.md`, `AGENTS.md`, and Angular nested guides.
- Updated dependencies [e7e0848]
- Updated dependencies [ab6c3ca]
- Updated dependencies [9be51bb]
- Updated dependencies [788fd55]
- Updated dependencies [cc3d62a]
- Updated dependencies [a0a744f]
- Updated dependencies [a7c4ce5]
- Updated dependencies [02ec209]
- Updated dependencies [7d98275]
  - @memberjunction/ng-ui-components@6.3.0-edge.8
  - @memberjunction/ng-container-directives@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- 40fd7bd: Ensure `MJTabBodyComponent` drives its own change detection when `TabVisible` updates so `mj-tab-strip` no longer triggers Angular `NG0100` on `[hidden]` in dev mode.
- Updated dependencies [a9792ef]
- Updated dependencies [735d927]
  - @memberjunction/ng-ui-components@6.3.0-edge.7
  - @memberjunction/ng-container-directives@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- Updated dependencies [4763f00]
- Updated dependencies [77c7987]
  - @memberjunction/ng-ui-components@6.3.0-edge.6
  - @memberjunction/ng-container-directives@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- Updated dependencies [583550d]
- Updated dependencies [8bd7a1d]
- Updated dependencies [e566359]
- Updated dependencies [f06203a]
- Updated dependencies [3d22d7c]
  - @memberjunction/ng-ui-components@6.3.0-edge.5
  - @memberjunction/ng-container-directives@6.3.0-edge.5

## 6.3.0-edge.4

### Patch Changes

- Updated dependencies [480934f]
- Updated dependencies [d0fb2e8]
- Updated dependencies [6c35549]
  - @memberjunction/ng-ui-components@6.3.0-edge.4
  - @memberjunction/ng-container-directives@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- @memberjunction/ng-container-directives@6.3.0-edge.3
- @memberjunction/ng-ui-components@6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- Updated dependencies [6e740d7]
- Updated dependencies [66258b1]
  - @memberjunction/ng-ui-components@6.3.0-edge.2
  - @memberjunction/ng-container-directives@6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- @memberjunction/ng-container-directives@6.3.0-edge.1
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

- Updated dependencies [1b282a0]
- Updated dependencies [4884a47]
- Updated dependencies [6fd9fb7]
  - @memberjunction/ng-ui-components@6.3.0-edge.0
  - @memberjunction/ng-container-directives@6.3.0-edge.0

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

- Updated dependencies [0581392]
- Updated dependencies [6dc3aa9]
- Updated dependencies [8b62f8c]
- Updated dependencies [490cd8d]
- Updated dependencies [80905a1]
- Updated dependencies [5e1e343]
- Updated dependencies [db4e210]
- Updated dependencies [920bef8]
- Updated dependencies [60bd774]
- Updated dependencies [369e229]
- Updated dependencies [e7b2ebc]
- Updated dependencies [e0cf9ed]
  - @memberjunction/ng-ui-components@6.2.0
  - @memberjunction/ng-container-directives@6.2.0

## 6.2.0-edge.8

### Patch Changes

- @memberjunction/ng-container-directives@6.2.0-edge.8
- @memberjunction/ng-ui-components@6.2.0-edge.8

## 6.2.0-edge.7

### Patch Changes

- @memberjunction/ng-container-directives@6.2.0-edge.7
- @memberjunction/ng-ui-components@6.2.0-edge.7

## 6.2.0-edge.6

### Patch Changes

- Updated dependencies [0581392]
- Updated dependencies [db4e210]
  - @memberjunction/ng-ui-components@6.2.0-edge.6
  - @memberjunction/ng-container-directives@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- Updated dependencies [8b62f8c]
  - @memberjunction/ng-ui-components@6.2.0-edge.5
  - @memberjunction/ng-container-directives@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- Updated dependencies [6dc3aa9]
- Updated dependencies [490cd8d]
- Updated dependencies [5e1e343]
- Updated dependencies [e7b2ebc]
- Updated dependencies [e0cf9ed]
  - @memberjunction/ng-ui-components@6.2.0-edge.4
  - @memberjunction/ng-container-directives@6.2.0-edge.4

## 6.2.0-edge.3

### Patch Changes

- Updated dependencies [60bd774]
  - @memberjunction/ng-ui-components@6.2.0-edge.3
  - @memberjunction/ng-container-directives@6.2.0-edge.3

## 6.2.0-edge.2

### Patch Changes

- Updated dependencies [369e229]
  - @memberjunction/ng-ui-components@6.2.0-edge.2
  - @memberjunction/ng-container-directives@6.2.0-edge.2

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

- Updated dependencies [80905a1]
- Updated dependencies [920bef8]
  - @memberjunction/ng-container-directives@6.2.0-edge.1
  - @memberjunction/ng-ui-components@6.2.0-edge.1

## 6.2.0-edge.0

### Patch Changes

- @memberjunction/ng-container-directives@6.2.0-edge.0
- @memberjunction/ng-ui-components@6.2.0-edge.0

## 6.1.0

### Minor Changes

- 394d276: One look and one keyboard contract for MJ's tab strips.
  - **`ng-ui-components`** ships the shared `.mj-tabs*` tab chrome as a global stylesheet (`dist/lib/tabs/tabs.scss`) and `mjTabList`, the ARIA tabs keyboard directive: roving tabindex (one Tab stop per strip), Arrow/Home/End navigation with focus-follows-selection, Enter/Space activation, Delete/Backspace close, hidden-tab skipping, and editable-content passthrough. `mj-workspace-tab-strip` now renders the shared chrome, puts `role="tab"` on the focusable element, and folds unsaved/rejected state into each tab's accessible name. An active tab's border and top accent line follow its STATUS color (brand primary for an ordinary tab, warning when rejected, success when complete) via the `--mj-tab-accent` custom property, overridable per host. Touch devices get hold-to-drag reordering (400ms, the platform idiom) so a horizontal swipe scrolls an overflowing tab list instead of grabbing a tab; a new `AllowReorder` input (strip + card) disables reordering entirely for hosts where every touch gesture should scroll. **Standalone hosts (anything not running inside MJ Explorer's `explorer-app` shell — e.g. the BizApps apps) must add `@import '@memberjunction/ng-ui-components/dist/lib/tabs/tabs';` to their global stylesheet or tab strips render unstyled.**
  - **`ng-tabstrip`** adopts the same chrome and directive (new dependency on `ng-ui-components`): tokens replace the legacy `--gray-*` styling that never adapted to dark mode, tabs gain full keyboard support plus `aria-controls`/`tabpanel` linkage, and the close button is Font Awesome. **Behavioral change:** the strip and its tab bodies now size to content instead of hardcoding viewport height (`calc(100vh - …)`) — hosts that relied on the old fixed-height, internally-scrolling body should set a height on their own container. Overflow scrolling is native (`scrollLeft`) rather than the old offset animation. `FillWidth`/`FillHeight` inputs are deprecated no-ops. The package's stale "DEPRECATED — use Kendo" notice is gone.
  - **`ng-core-entity-forms`**: the Entity Actions form's Filters grid gets an explicit `[Height]` now that its tab body no longer imposes viewport height.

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

- b895f92: Angular DOM unit-testing — Phase 4 coverage push. Dev-only (test files + test-config/CI-gate scoping); no runtime change.

  Drives the Generic DOM-coverage ratchet (`scripts/dom-test-report.mjs … --max-none`) from **185 → 137** by writing DOM specs, in usage-ranked order, for every Generic Angular component appropriate for a DOM unit test. Highlights:
  - **Highest-leverage primitives** — `MjFormFieldComponent` (the field renderer behind ~4,000 usages) across its read/edit type matrix; the `ui-components` design system (`MJEmptyStateComponent`, the `mj-page-*` chrome family, `MJDropdown`/`MJCombobox`/`MJFilterPopover` via a new CDK-overlay test helper in `ng-test-utils`, the `mj-dialog` family, tabs, filter panel, left-nav).
  - **Form host stack** — `MjRecordFormContainer`, `MjFormToolbar`, `MjEntityFormHost`, `MjIsaRelatedPanel`, `FormPanelSlot`, `ExplorerEntityDataGrid`, `InteractiveForm`.
  - **Viewers, grids & dialogs** — `EntityDataGrid` + `QueryDataGrid` (AG-Grid chrome), `EntityViewer`, `ArtifactViewerPanel`, the ERD component family (`ERDComposite`/`MJEntityERD`/`ERDDiagram`), plus a broad set of panels/editors/dialogs across agents, artifacts, search, composer, list-management, scheduling, record-process-studio, user-routines, entity-action-ux, actions, and testing.
  - **`Angular/Bootstrap` onboarded** — the last untracked library tree gains a DOM test tier (`MJAuthShell`, `MJBootstrap`) and its own `--max-none=0` CI gate, so every shipped Angular library tree (Explorer, Generic, Bootstrap) is now gated.

  Reusable patterns established for the harder components: drive internal state before the first render (`setup`) rather than mutating post-render (unreliable under zoneless CD); stub the heavy core (AG-Grid, React bridge, SVG layout, plugin viewers) and spy async loaders so specs exercise the component's own chrome/wiring; add each component **and its injected services** to enumerated `tsconfig.spec.json` files (or AOT drops decorator metadata → NG0202).

  Deliberately **not** covered, and left at the 137 floor: five integration/e2e-tier orchestrators (`ConversationChatArea`, `MessageInput`, `RealtimeWhiteboardBoard`, `AITestHarness`, `RealtimeSessionOverlay`) — 1,800–4,600-line components with realtime/WebRTC/canvas cores or 14–30 dependencies, which belong in the browser regression suite rather than DOM units.

- 394d276: Declare @angular/\* peer dependencies as ranges (^21.1.3) instead of exact pins across all Angular library packages. Peer declarations are compatibility claims, not install instructions: the exact pins falsely claimed incompatibility with every other Angular 21.x build, produced 502 peer-resolution errors under strict pnpm workspaces, and structurally blocked Angular security patches behind a full republish. Installed versions remain pinned by consuming apps and the era platform manifest; dependencies/devDependencies keep their exact pins.
- Updated dependencies [394d276]
- Updated dependencies [b915983]
- Updated dependencies [b895f92]
- Updated dependencies [4c1de04]
- Updated dependencies [c09c818]
- Updated dependencies [d26e202]
- Updated dependencies [394d276]
- Updated dependencies [6ecfaa0]
- Updated dependencies [cf2484c]
- Updated dependencies [394d276]
  - @memberjunction/ng-ui-components@6.1.0
  - @memberjunction/ng-container-directives@6.1.0

## 6.1.0-edge.7

### Patch Changes

- Updated dependencies [cf2484c]
  - @memberjunction/ng-ui-components@6.1.0-edge.7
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

- Updated dependencies [b915983]
- Updated dependencies [4c1de04]
  - @memberjunction/ng-container-directives@6.1.0-edge.6
  - @memberjunction/ng-ui-components@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- Updated dependencies [c09c818]
  - @memberjunction/ng-ui-components@6.1.0-edge.5
  - @memberjunction/ng-container-directives@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- @memberjunction/ng-container-directives@6.1.0-edge.4
- @memberjunction/ng-ui-components@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- Updated dependencies [6ecfaa0]
  - @memberjunction/ng-ui-components@6.1.0-edge.3
  - @memberjunction/ng-container-directives@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- @memberjunction/ng-container-directives@6.1.0-edge.2
- @memberjunction/ng-ui-components@6.1.0-edge.2

## 6.1.0-edge.1

### Minor Changes

- 394d276: One look and one keyboard contract for MJ's tab strips.
  - **`ng-ui-components`** ships the shared `.mj-tabs*` tab chrome as a global stylesheet (`dist/lib/tabs/tabs.scss`) and `mjTabList`, the ARIA tabs keyboard directive: roving tabindex (one Tab stop per strip), Arrow/Home/End navigation with focus-follows-selection, Enter/Space activation, Delete/Backspace close, hidden-tab skipping, and editable-content passthrough. `mj-workspace-tab-strip` now renders the shared chrome, puts `role="tab"` on the focusable element, and folds unsaved/rejected state into each tab's accessible name. An active tab's border and top accent line follow its STATUS color (brand primary for an ordinary tab, warning when rejected, success when complete) via the `--mj-tab-accent` custom property, overridable per host. Touch devices get hold-to-drag reordering (400ms, the platform idiom) so a horizontal swipe scrolls an overflowing tab list instead of grabbing a tab; a new `AllowReorder` input (strip + card) disables reordering entirely for hosts where every touch gesture should scroll. **Standalone hosts (anything not running inside MJ Explorer's `explorer-app` shell — e.g. the BizApps apps) must add `@import '@memberjunction/ng-ui-components/dist/lib/tabs/tabs';` to their global stylesheet or tab strips render unstyled.**
  - **`ng-tabstrip`** adopts the same chrome and directive (new dependency on `ng-ui-components`): tokens replace the legacy `--gray-*` styling that never adapted to dark mode, tabs gain full keyboard support plus `aria-controls`/`tabpanel` linkage, and the close button is Font Awesome. **Behavioral change:** the strip and its tab bodies now size to content instead of hardcoding viewport height (`calc(100vh - …)`) — hosts that relied on the old fixed-height, internally-scrolling body should set a height on their own container. Overflow scrolling is native (`scrollLeft`) rather than the old offset animation. `FillWidth`/`FillHeight` inputs are deprecated no-ops. The package's stale "DEPRECATED — use Kendo" notice is gone.
  - **`ng-core-entity-forms`**: the Entity Actions form's Filters grid gets an explicit `[Height]` now that its tab body no longer imposes viewport height.

### Patch Changes

- 394d276: Declare @angular/\* peer dependencies as ranges (^21.1.3) instead of exact pins across all Angular library packages. Peer declarations are compatibility claims, not install instructions: the exact pins falsely claimed incompatibility with every other Angular 21.x build, produced 502 peer-resolution errors under strict pnpm workspaces, and structurally blocked Angular security patches behind a full republish. Installed versions remain pinned by consuming apps and the era platform manifest; dependencies/devDependencies keep their exact pins.
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
  - @memberjunction/ng-ui-components@6.1.0-edge.1
  - @memberjunction/ng-container-directives@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- b895f92: Angular DOM unit-testing — Phase 4 coverage push. Dev-only (test files + test-config/CI-gate scoping); no runtime change.

  Drives the Generic DOM-coverage ratchet (`scripts/dom-test-report.mjs … --max-none`) from **185 → 137** by writing DOM specs, in usage-ranked order, for every Generic Angular component appropriate for a DOM unit test. Highlights:
  - **Highest-leverage primitives** — `MjFormFieldComponent` (the field renderer behind ~4,000 usages) across its read/edit type matrix; the `ui-components` design system (`MJEmptyStateComponent`, the `mj-page-*` chrome family, `MJDropdown`/`MJCombobox`/`MJFilterPopover` via a new CDK-overlay test helper in `ng-test-utils`, the `mj-dialog` family, tabs, filter panel, left-nav).
  - **Form host stack** — `MjRecordFormContainer`, `MjFormToolbar`, `MjEntityFormHost`, `MjIsaRelatedPanel`, `FormPanelSlot`, `ExplorerEntityDataGrid`, `InteractiveForm`.
  - **Viewers, grids & dialogs** — `EntityDataGrid` + `QueryDataGrid` (AG-Grid chrome), `EntityViewer`, `ArtifactViewerPanel`, the ERD component family (`ERDComposite`/`MJEntityERD`/`ERDDiagram`), plus a broad set of panels/editors/dialogs across agents, artifacts, search, composer, list-management, scheduling, record-process-studio, user-routines, entity-action-ux, actions, and testing.
  - **`Angular/Bootstrap` onboarded** — the last untracked library tree gains a DOM test tier (`MJAuthShell`, `MJBootstrap`) and its own `--max-none=0` CI gate, so every shipped Angular library tree (Explorer, Generic, Bootstrap) is now gated.

  Reusable patterns established for the harder components: drive internal state before the first render (`setup`) rather than mutating post-render (unreliable under zoneless CD); stub the heavy core (AG-Grid, React bridge, SVG layout, plugin viewers) and spy async loaders so specs exercise the component's own chrome/wiring; add each component **and its injected services** to enumerated `tsconfig.spec.json` files (or AOT drops decorator metadata → NG0202).

  Deliberately **not** covered, and left at the 137 floor: five integration/e2e-tier orchestrators (`ConversationChatArea`, `MessageInput`, `RealtimeWhiteboardBoard`, `AITestHarness`, `RealtimeSessionOverlay`) — 1,800–4,600-line components with realtime/WebRTC/canvas cores or 14–30 dependencies, which belong in the browser regression suite rather than DOM units.
  - @memberjunction/ng-container-directives@6.1.0-edge.0

## 6.0.0

### Patch Changes

- @memberjunction/ng-container-directives@6.0.0

## 5.51.0

### Patch Changes

- @memberjunction/ng-container-directives@5.51.0

## 5.50.0

### Patch Changes

- @memberjunction/ng-container-directives@5.50.0

## 5.49.0

### Patch Changes

- @memberjunction/ng-container-directives@5.49.0

## 5.48.0

### Patch Changes

- @memberjunction/ng-container-directives@5.48.0

## 5.47.0

### Patch Changes

- @memberjunction/ng-container-directives@5.47.0

## 5.46.0

### Patch Changes

- @memberjunction/ng-container-directives@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/ng-container-directives@5.45.1

## 5.45.0

### Patch Changes

- @memberjunction/ng-container-directives@5.45.0

## 5.44.0

### Patch Changes

- @memberjunction/ng-container-directives@5.44.0

## 5.43.0

### Patch Changes

- 54183aa: Add the Angular DOM unit-testing foundation: a new `@memberjunction/ng-test-utils` package providing `renderComponentFixture` (standalone/leaf components) and `renderTemplate` (compound / module-declared components) helpers, the Vitest + jsdom DOM-testing harness, coverage reporting in the DOM preset, a `scaffold-tests.mjs --dom` flag (with a spaces-in-path fix), and DOM specs across `ng-ui-components`, `ng-pagination`, `ng-tabstrip`, and `ng-livekit-room`.

  `ng-livekit-room` is the headline pilot (now that PR #2860 is on `next`): DOM specs for the media-free leaf components (`control-bar`, `agent-state`, `connection-overlay`, `chat-panel`, `device-menu`) plus `participant-tile` as the §7 media-split worked example — the media-free surface is tested while `track.attach()` and the audio-meter `requestAnimationFrame` loop are left to live tests — on a dual node+dom preset that preserves the package's existing logic specs. The `LiveKitRoomComponent` injectable-controller refactor (the one production-code change) is deferred to the Phase 2 component rollout; the injected-fake-container pattern it would prove is already demonstrated via the `providers` seam.

  Also hardens the harness wiring flagged in review: correct `@memberjunction/ng-test-utils` devDependency declarations (`ng-tabstrip`, `ng-livekit-room`) and Turbo cache inputs covering `tsconfig.spec.json` + the root shared-harness files. Code-only, no schema changes.
  - @memberjunction/ng-container-directives@5.43.0

## 5.42.0

### Patch Changes

- @memberjunction/ng-container-directives@5.42.0

## 5.41.0

### Patch Changes

- @memberjunction/ng-container-directives@5.41.0

## 5.40.2

### Patch Changes

- @memberjunction/ng-container-directives@5.40.2

## 5.40.1

### Patch Changes

- @memberjunction/ng-container-directives@5.40.1

## 5.40.0

### Patch Changes

- @memberjunction/ng-container-directives@5.40.0

## 5.39.0

### Patch Changes

- @memberjunction/ng-container-directives@5.39.0

## 5.38.0

### Patch Changes

- @memberjunction/ng-container-directives@5.38.0

## 5.37.0

### Patch Changes

- @memberjunction/ng-container-directives@5.37.0

## 5.36.0

### Patch Changes

- @memberjunction/ng-container-directives@5.36.0

## 5.35.0

### Patch Changes

- @memberjunction/ng-container-directives@5.35.0

## 5.34.1

### Patch Changes

- @memberjunction/ng-container-directives@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [7d8a0f9]
  - @memberjunction/ng-container-directives@5.34.0

## 5.33.0

### Patch Changes

- @memberjunction/ng-container-directives@5.33.0

## 5.32.0

### Patch Changes

- @memberjunction/ng-container-directives@5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- Updated dependencies [7ed7a4b]
  - @memberjunction/ng-container-directives@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ng-container-directives@5.30.1

## 5.30.0

### Patch Changes

- @memberjunction/ng-container-directives@5.30.0

## 5.29.0

### Patch Changes

- @memberjunction/ng-container-directives@5.29.0

## 5.28.0

### Patch Changes

- @memberjunction/ng-container-directives@5.28.0

## 5.27.1

### Patch Changes

- @memberjunction/ng-container-directives@5.27.1

## 5.27.0

### Patch Changes

- @memberjunction/ng-container-directives@5.27.0

## 5.26.0

### Patch Changes

- @memberjunction/ng-container-directives@5.26.0

## 5.25.0

### Patch Changes

- @memberjunction/ng-container-directives@5.25.0

## 5.24.0

### Patch Changes

- @memberjunction/ng-container-directives@5.24.0

## 5.23.0

### Patch Changes

- @memberjunction/ng-container-directives@5.23.0

## 5.22.0

### Patch Changes

- @memberjunction/ng-container-directives@5.22.0

## 5.21.0

### Patch Changes

- @memberjunction/ng-container-directives@5.21.0

## 5.20.0

### Patch Changes

- @memberjunction/ng-container-directives@5.20.0

## 5.19.0

### Patch Changes

- @memberjunction/ng-container-directives@5.19.0

## 5.18.0

### Patch Changes

- @memberjunction/ng-container-directives@5.18.0

## 5.17.0

### Patch Changes

- @memberjunction/ng-container-directives@5.17.0

## 5.16.0

### Patch Changes

- @memberjunction/ng-container-directives@5.16.0

## 5.15.0

### Patch Changes

- @memberjunction/ng-container-directives@5.15.0

## 5.14.0

### Patch Changes

- @memberjunction/ng-container-directives@5.14.0

## 5.13.0

### Patch Changes

- @memberjunction/ng-container-directives@5.13.0

## 5.12.0

### Patch Changes

- a57b8d5: Migrate all hardcoded CSS colors to design tokens for dark mode and white-label support. Introduces `--mj-*` semantic CSS custom properties in `_tokens.scss` with full `[data-theme="dark"]` overrides. Migrates 1,544 of 1,659 hardcoded hex values (93%) across 72+ CSS files to semantic tokens. Adds logo token system (`--mj-logo-mark`, `--mj-logo-color`) for themeable branding. Fixes dark mode theming for CodeMirror, AG Grid v35, and Kendo popups. No API or behavioral changes — CSS only.
- e87d153: design tokens phase 1
  - @memberjunction/ng-container-directives@5.12.0

## 5.11.0

### Patch Changes

- @memberjunction/ng-container-directives@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/ng-container-directives@5.10.1

## 5.10.0

### Patch Changes

- @memberjunction/ng-container-directives@5.10.0

## 5.9.0

### Patch Changes

- @memberjunction/ng-container-directives@5.9.0

## 5.8.0

### Patch Changes

- @memberjunction/ng-container-directives@5.8.0

## 5.7.0

### Patch Changes

- @memberjunction/ng-container-directives@5.7.0

## 5.6.0

### Patch Changes

- @memberjunction/ng-container-directives@5.6.0

## 5.5.0

### Patch Changes

- df2457c: no migration, just small code changes
- Updated dependencies [df2457c]
  - @memberjunction/ng-container-directives@5.5.0

## 5.4.1

### Patch Changes

- @memberjunction/ng-container-directives@5.4.1

## 5.4.0

### Patch Changes

- @memberjunction/ng-container-directives@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/ng-container-directives@5.3.1

## 5.3.0

### Patch Changes

- @memberjunction/ng-container-directives@5.3.0

## 5.2.0

### Patch Changes

- @memberjunction/ng-container-directives@5.2.0

## 5.1.0

### Patch Changes

- @memberjunction/ng-container-directives@5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

### Patch Changes

- Updated dependencies [4aa1b54]
  - @memberjunction/ng-container-directives@5.0.0

## 4.4.0

### Patch Changes

- @memberjunction/ng-container-directives@4.4.0

## 4.3.1

### Patch Changes

- @memberjunction/ng-container-directives@4.3.1

## 4.3.0

### Patch Changes

- @memberjunction/ng-container-directives@4.3.0

## 4.2.0

### Patch Changes

- @memberjunction/ng-container-directives@4.2.0

## 4.1.0

### Patch Changes

- @memberjunction/ng-container-directives@4.1.0

## 4.0.0

### Major Changes

- 8366d44: we goin' to 4.0!
- fe73344: Angular 21/Node 24/ESM everywhere, and more
- 5f6306c: 4.0

### Minor Changes

- e06f81c: changed SO much!

### Patch Changes

- Updated dependencies [8366d44]
- Updated dependencies [fe73344]
- Updated dependencies [5f6306c]
- Updated dependencies [e06f81c]
  - @memberjunction/ng-container-directives@4.0.0

## 3.4.0

### Patch Changes

- @memberjunction/ng-container-directives@3.4.0

## 3.3.0

### Patch Changes

- @memberjunction/ng-container-directives@3.3.0

## 3.2.0

### Patch Changes

- @memberjunction/ng-container-directives@3.2.0

## 3.1.1

### Patch Changes

- @memberjunction/ng-container-directives@3.1.1

## 3.0.0

### Patch Changes

- @memberjunction/ng-container-directives@3.0.0

## 2.133.0

### Patch Changes

- @memberjunction/ng-container-directives@2.133.0

## 2.132.0

### Patch Changes

- @memberjunction/ng-container-directives@2.132.0

## 2.131.0

### Patch Changes

- @memberjunction/ng-container-directives@2.131.0

## 2.130.1

### Patch Changes

- @memberjunction/ng-container-directives@2.130.1

## 2.130.0

### Patch Changes

- @memberjunction/ng-container-directives@2.130.0

## 2.129.0

### Patch Changes

- @memberjunction/ng-container-directives@2.129.0

## 2.128.0

### Patch Changes

- @memberjunction/ng-container-directives@2.128.0

## 2.127.0

### Patch Changes

- @memberjunction/ng-container-directives@2.127.0

## 2.126.1

### Patch Changes

- @memberjunction/ng-container-directives@2.126.1

## 2.126.0

### Patch Changes

- @memberjunction/ng-container-directives@2.126.0

## 2.125.0

### Patch Changes

- @memberjunction/ng-container-directives@2.125.0

## 2.124.0

### Patch Changes

- @memberjunction/ng-container-directives@2.124.0

## 2.123.1

### Patch Changes

- @memberjunction/ng-container-directives@2.123.1

## 2.123.0

### Patch Changes

- @memberjunction/ng-container-directives@2.123.0

## 2.122.2

### Patch Changes

- Updated dependencies [81f0c44]
  - @memberjunction/ng-container-directives@2.122.2

## 2.122.1

### Patch Changes

- @memberjunction/ng-container-directives@2.122.1

## 2.122.0

### Patch Changes

- @memberjunction/ng-container-directives@2.122.0

## 2.121.0

### Patch Changes

- @memberjunction/ng-container-directives@2.121.0

## 2.120.0

### Patch Changes

- @memberjunction/ng-container-directives@2.120.0

## 2.119.0

### Patch Changes

- @memberjunction/ng-container-directives@2.119.0

## 2.118.0

### Patch Changes

- @memberjunction/ng-container-directives@2.118.0

## 2.117.0

### Patch Changes

- @memberjunction/ng-container-directives@2.117.0

## 2.116.0

### Patch Changes

- @memberjunction/ng-container-directives@2.116.0

## 2.115.0

### Patch Changes

- @memberjunction/ng-container-directives@2.115.0

## 2.114.0

### Patch Changes

- @memberjunction/ng-container-directives@2.114.0

## 2.113.2

### Patch Changes

- @memberjunction/ng-container-directives@2.113.2

## 2.112.0

### Patch Changes

- @memberjunction/ng-container-directives@2.112.0

## 2.110.1

### Patch Changes

- @memberjunction/ng-container-directives@2.110.1

## 2.110.0

### Patch Changes

- @memberjunction/ng-container-directives@2.110.0

## 2.109.0

### Patch Changes

- @memberjunction/ng-container-directives@2.109.0

## 2.108.0

### Patch Changes

- @memberjunction/ng-container-directives@2.108.0

## 2.107.0

### Patch Changes

- @memberjunction/ng-container-directives@2.107.0

## 2.106.0

### Patch Changes

- @memberjunction/ng-container-directives@2.106.0

## 2.105.0

### Patch Changes

- @memberjunction/ng-container-directives@2.105.0

## 2.104.0

### Patch Changes

- @memberjunction/ng-container-directives@2.104.0

## 2.103.0

### Patch Changes

- addf572: Bump all packages to 2.101.0
- Updated dependencies [addf572]
  - @memberjunction/ng-container-directives@2.103.0

## 2.100.3

### Patch Changes

- @memberjunction/ng-container-directives@2.100.3

## 2.100.2

### Patch Changes

- @memberjunction/ng-container-directives@2.100.2

## 2.100.1

### Patch Changes

- @memberjunction/ng-container-directives@2.100.1

## 2.100.0

### Patch Changes

- @memberjunction/ng-container-directives@2.100.0

## 2.99.0

### Patch Changes

- @memberjunction/ng-container-directives@2.99.0

## 2.98.0

### Patch Changes

- @memberjunction/ng-container-directives@2.98.0

## 2.97.0

### Patch Changes

- @memberjunction/ng-container-directives@2.97.0

## 2.96.0

### Patch Changes

- @memberjunction/ng-container-directives@2.96.0

## 2.95.0

### Patch Changes

- @memberjunction/ng-container-directives@2.95.0

## 2.94.0

### Patch Changes

- @memberjunction/ng-container-directives@2.94.0

## 2.93.0

### Patch Changes

- @memberjunction/ng-container-directives@2.93.0

## 2.92.0

### Patch Changes

- @memberjunction/ng-container-directives@2.92.0

## 2.91.0

### Patch Changes

- @memberjunction/ng-container-directives@2.91.0

## 2.90.0

### Patch Changes

- @memberjunction/ng-container-directives@2.90.0

## 2.89.0

### Patch Changes

- @memberjunction/ng-container-directives@2.89.0

## 2.88.0

### Patch Changes

- @memberjunction/ng-container-directives@2.88.0

## 2.87.0

### Patch Changes

- @memberjunction/ng-container-directives@2.87.0

## 2.86.0

### Patch Changes

- @memberjunction/ng-container-directives@2.86.0

## 2.85.0

### Patch Changes

- @memberjunction/ng-container-directives@2.85.0

## 2.84.0

### Patch Changes

- @memberjunction/ng-container-directives@2.84.0

## 2.83.0

### Patch Changes

- @memberjunction/ng-container-directives@2.83.0

## 2.82.0

### Patch Changes

- @memberjunction/ng-container-directives@2.82.0

## 2.81.0

### Patch Changes

- @memberjunction/ng-container-directives@2.81.0

## 2.80.1

### Patch Changes

- @memberjunction/ng-container-directives@2.80.1

## 2.80.0

### Patch Changes

- @memberjunction/ng-container-directives@2.80.0

## 2.79.0

### Patch Changes

- @memberjunction/ng-container-directives@2.79.0

## 2.78.0

### Patch Changes

- @memberjunction/ng-container-directives@2.78.0

## 2.77.0

### Patch Changes

- @memberjunction/ng-container-directives@2.77.0

## 2.76.0

### Patch Changes

- @memberjunction/ng-container-directives@2.76.0

## 2.75.0

### Patch Changes

- Updated dependencies [b403003]
  - @memberjunction/ng-container-directives@2.75.0

## 2.74.0

### Patch Changes

- @memberjunction/ng-container-directives@2.74.0

## 2.73.0

### Patch Changes

- @memberjunction/ng-container-directives@2.73.0

## 2.72.0

### Patch Changes

- @memberjunction/ng-container-directives@2.72.0

## 2.71.0

### Patch Changes

- 5a127bb: Remove status badge dots
- Updated dependencies [5a127bb]
  - @memberjunction/ng-container-directives@2.71.0

## 2.70.0

### Patch Changes

- @memberjunction/ng-container-directives@2.70.0

## 2.69.1

### Patch Changes

- @memberjunction/ng-container-directives@2.69.1

## 2.69.0

### Patch Changes

- @memberjunction/ng-container-directives@2.69.0

## 2.68.0

### Patch Changes

- @memberjunction/ng-container-directives@2.68.0

## 2.67.0

### Patch Changes

- @memberjunction/ng-container-directives@2.67.0

## 2.66.0

### Patch Changes

- @memberjunction/ng-container-directives@2.66.0

## 2.65.0

### Patch Changes

- @memberjunction/ng-container-directives@2.65.0

## 2.64.0

### Patch Changes

- @memberjunction/ng-container-directives@2.64.0

## 2.63.1

### Patch Changes

- @memberjunction/ng-container-directives@2.63.1

## 2.63.0

### Patch Changes

- @memberjunction/ng-container-directives@2.63.0

## 2.62.0

### Patch Changes

- @memberjunction/ng-container-directives@2.62.0

## 2.61.0

### Patch Changes

- @memberjunction/ng-container-directives@2.61.0

## 2.60.0

### Patch Changes

- @memberjunction/ng-container-directives@2.60.0

## 2.59.0

### Patch Changes

- @memberjunction/ng-container-directives@2.59.0

## 2.58.0

### Patch Changes

- @memberjunction/ng-container-directives@2.58.0

## 2.57.0

### Patch Changes

- @memberjunction/ng-container-directives@2.57.0

## 2.56.0

### Patch Changes

- @memberjunction/ng-container-directives@2.56.0

## 2.55.0

### Patch Changes

- @memberjunction/ng-container-directives@2.55.0

## 2.54.0

### Patch Changes

- b21ba9e: This PR addresses multiple UI issues and improvements across the MemberJunction Explorer and Angular components, enhancing user experience and visual consistency throughout the platform.
  - @memberjunction/ng-container-directives@2.54.0

## 2.53.0

### Patch Changes

- 51fe03b: This PR introduces comprehensive UI enhancements and responsive design improvements to the MemberJunction platform. The changes focus on modernizing the user interface, improving mobile responsiveness, standardizing Kendo UI styling, and creating a cohesive design system.
- Updated dependencies [51fe03b]
  - @memberjunction/ng-container-directives@2.53.0

## 2.52.0

### Patch Changes

- @memberjunction/ng-container-directives@2.52.0

## 2.51.0

### Patch Changes

- @memberjunction/ng-container-directives@2.51.0

## 2.50.0

### Patch Changes

- @memberjunction/ng-container-directives@2.50.0

## 2.49.0

### Minor Changes

- 62cf1b6: Removed TypeORM which resulted in changes to nearly every package

### Patch Changes

- Updated dependencies [62cf1b6]
  - @memberjunction/ng-container-directives@2.49.0

## 2.48.0

### Patch Changes

- @memberjunction/ng-container-directives@2.48.0

## 2.47.0

### Patch Changes

- @memberjunction/ng-container-directives@2.47.0

## 2.46.0

### Patch Changes

- @memberjunction/ng-container-directives@2.46.0

## 2.45.0

### Patch Changes

- @memberjunction/ng-container-directives@2.45.0

## 2.44.0

### Patch Changes

- @memberjunction/ng-container-directives@2.44.0

## 2.43.0

### Patch Changes

- @memberjunction/ng-container-directives@2.43.0

## 2.42.1

### Patch Changes

- @memberjunction/ng-container-directives@2.42.1

## 2.42.0

### Patch Changes

- @memberjunction/ng-container-directives@2.42.0

## 2.41.0

### Patch Changes

- @memberjunction/ng-container-directives@2.41.0

## 2.40.0

### Patch Changes

- @memberjunction/ng-container-directives@2.40.0

## 2.39.0

### Patch Changes

- @memberjunction/ng-container-directives@2.39.0

## 2.38.0

### Patch Changes

- @memberjunction/ng-container-directives@2.38.0

## 2.37.1

### Patch Changes

- @memberjunction/ng-container-directives@2.37.1

## 2.37.0

### Patch Changes

- Updated dependencies [6a75f8d]
  - @memberjunction/ng-container-directives@2.37.0

## 2.36.1

### Patch Changes

- @memberjunction/ng-container-directives@2.36.1

## 2.36.0

### Minor Changes

- 920867c: This PR mainly introduces the components to wire up the new Skip Learning Cycle. It also includes the addition of several reasoning models. Changes include:Additions to the AskSkipResolver.ts file: Includes methods to build the necessary entities for a call to the learning cycle API, the actual call to the API, and post-processing of resulting note changes.Addition of a LearningCycleScheduler: This class handles the asynchronous calls to the learning cycle API on an interval that defaults to 60 minutes.Reasoning models from OpenAI and Gemini added to AI Models tableNew field "SupportsEffortLevel" added to AI Models table
- 2e6fd3c: This PR mainly introduces the components to wire up the new Skip Learning Cycle. It also includes the addition of several reasoning models. Changes include:Additions to the AskSkipResolver.ts file: Includes methods to build the necessary entities for a call to the learning cycle API, the actual call to the API, and post-processing of resulting note changes.Addition of a LearningCycleScheduler: This class handles the asynchronous calls to the learning cycle API on an interval that defaults to 60 minutes.Reasoning models from OpenAI and Gemini added to AI Models tableNew field "SupportsEffortLevel" added to AI Models table

### Patch Changes

- Updated dependencies [920867c]
- Updated dependencies [2e6fd3c]
  - @memberjunction/ng-container-directives@2.36.0

## 2.35.1

### Patch Changes

- @memberjunction/ng-container-directives@2.35.1

## 2.35.0

### Patch Changes

- @memberjunction/ng-container-directives@2.35.0

## 2.34.2

### Patch Changes

- @memberjunction/ng-container-directives@2.34.2

## 2.34.1

### Patch Changes

- @memberjunction/ng-container-directives@2.34.1

## 2.34.0

### Patch Changes

- @memberjunction/ng-container-directives@2.34.0

## 2.33.0

### Patch Changes

- @memberjunction/ng-container-directives@2.33.0

## 2.32.2

### Patch Changes

- @memberjunction/ng-container-directives@2.32.2

## 2.32.1

### Patch Changes

- @memberjunction/ng-container-directives@2.32.1

## 2.32.0

### Patch Changes

- @memberjunction/ng-container-directives@2.32.0

## 2.31.0

### Patch Changes

- @memberjunction/ng-container-directives@2.31.0

## 2.30.0

### Patch Changes

- @memberjunction/ng-container-directives@2.30.0

## 2.29.2

### Patch Changes

- @memberjunction/ng-container-directives@2.29.2

## 2.28.0

### Patch Changes

- @memberjunction/ng-container-directives@2.28.0

## 2.27.1

### Patch Changes

- @memberjunction/ng-container-directives@2.27.1

## 2.27.0

### Patch Changes

- @memberjunction/ng-container-directives@2.27.0

## 2.26.1

### Patch Changes

- @memberjunction/ng-container-directives@2.26.1

## 2.26.0

### Patch Changes

- @memberjunction/ng-container-directives@2.26.0

## 2.25.0

### Patch Changes

- @memberjunction/ng-container-directives@2.25.0

## 2.24.1

### Patch Changes

- @memberjunction/ng-container-directives@2.24.1

## 2.24.0

### Patch Changes

- @memberjunction/ng-container-directives@2.24.0

## 2.23.2

### Patch Changes

- @memberjunction/ng-container-directives@2.23.2

## 2.23.1

### Patch Changes

- @memberjunction/ng-container-directives@2.23.1

## 2.23.0

### Patch Changes

- @memberjunction/ng-container-directives@2.23.0

## 2.22.2

### Patch Changes

- @memberjunction/ng-container-directives@2.22.2

## 2.22.1

### Patch Changes

- @memberjunction/ng-container-directives@2.22.1

## 2.22.0

### Patch Changes

- @memberjunction/ng-container-directives@2.22.0

This log was last generated on Thu, 06 Feb 2025 05:11:44 GMT and should not be manually modified.

<!-- Start content -->

## 2.21.0

Thu, 06 Feb 2025 05:11:44 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/ng-container-directives to v2.21.0

## 2.20.3

Thu, 06 Feb 2025 04:34:26 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)

### Patches

- Bump @memberjunction/ng-container-directives to v2.20.3

## 2.20.2

Mon, 03 Feb 2025 01:16:07 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.20.2

## 2.20.1

Mon, 27 Jan 2025 02:32:09 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.20.1

## 2.20.0

Sun, 26 Jan 2025 20:07:04 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/ng-container-directives to v2.20.0

## 2.19.5

Thu, 23 Jan 2025 21:51:08 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.19.5

## 2.19.4

Thu, 23 Jan 2025 17:28:51 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.19.4

## 2.19.3

Wed, 22 Jan 2025 21:05:42 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.19.3

## 2.19.2

Wed, 22 Jan 2025 16:39:41 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.19.2

## 2.19.1

Tue, 21 Jan 2025 14:07:27 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.19.1

## 2.19.0

Tue, 21 Jan 2025 00:15:47 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/ng-container-directives to v2.19.0

## 2.18.3

Fri, 17 Jan 2025 01:58:34 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.18.3

## 2.18.2

Thu, 16 Jan 2025 22:06:37 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.18.2

## 2.18.1

Thu, 16 Jan 2025 16:25:06 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.18.1

## 2.18.0

Thu, 16 Jan 2025 06:06:20 GMT

### Minor changes

- Bump @memberjunction/ng-container-directives to v2.18.0

## 2.17.0

Wed, 15 Jan 2025 03:17:08 GMT

### Minor changes

- Bump @memberjunction/ng-container-directives to v2.17.0

## 2.16.1

Tue, 14 Jan 2025 14:12:27 GMT

### Patches

- Fix for SQL scripts (craig@memberjunction.com)
- Bump @memberjunction/ng-container-directives to v2.16.1

## 2.16.0

Tue, 14 Jan 2025 03:59:31 GMT

### Minor changes

- Bump @memberjunction/ng-container-directives to v2.16.0

## 2.15.2

Mon, 13 Jan 2025 18:14:28 GMT

### Patches

- Bump patch version (craig@memberjunction.com)
- Bump patch version (craig@memberjunction.com)
- Bump @memberjunction/ng-container-directives to v2.15.2

## 2.14.0

Wed, 08 Jan 2025 04:33:32 GMT

### Minor changes

- Bump @memberjunction/ng-container-directives to v2.14.0

## 2.13.4

Sun, 22 Dec 2024 04:19:34 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.13.4

## 2.13.3

Sat, 21 Dec 2024 21:46:44 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ng-container-directives to v2.13.3

## 2.13.2

Tue, 03 Dec 2024 23:30:43 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.13.2
- Bump @memberjunction/ng-shared to v2.13.2

## 2.13.1

Wed, 27 Nov 2024 20:42:53 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.13.1
- Bump @memberjunction/ng-shared to v2.13.1

## 2.13.0

Wed, 20 Nov 2024 19:21:35 GMT

### Minor changes

- Bump @memberjunction/ng-container-directives to v2.13.0
- Bump @memberjunction/ng-shared to v2.13.0

## 2.12.0

Mon, 04 Nov 2024 23:07:22 GMT

### Minor changes

- Bump @memberjunction/ng-container-directives to v2.12.0
- Bump @memberjunction/ng-shared to v2.12.0

## 2.11.0

Thu, 24 Oct 2024 15:33:07 GMT

### Minor changes

- Bump @memberjunction/ng-container-directives to v2.11.0
- Bump @memberjunction/ng-shared to v2.11.0

## 2.10.0

Wed, 23 Oct 2024 22:49:59 GMT

### Minor changes

- Bump @memberjunction/ng-container-directives to v2.10.0
- Bump @memberjunction/ng-shared to v2.10.0

## 2.9.0

Tue, 22 Oct 2024 14:57:08 GMT

### Minor changes

- Bump @memberjunction/ng-container-directives to v2.9.0
- Bump @memberjunction/ng-shared to v2.9.0

## 2.8.0

Tue, 15 Oct 2024 17:01:03 GMT

### Minor changes

- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump @memberjunction/ng-container-directives to v2.8.0
- Bump @memberjunction/ng-shared to v2.8.0

## 2.7.1

Tue, 08 Oct 2024 22:16:58 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.7.1
- Bump @memberjunction/ng-shared to v2.7.1

## 2.7.0

Thu, 03 Oct 2024 23:03:31 GMT

### Minor changes

- Bump minor version (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/ng-container-directives to v2.7.0
- Bump @memberjunction/ng-shared to v2.7.0

## 2.6.1

Mon, 30 Sep 2024 15:55:48 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.6.1
- Bump @memberjunction/ng-shared to v2.6.1

## 2.6.0

Sat, 28 Sep 2024 00:19:39 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/ng-container-directives to v2.6.0
- Bump @memberjunction/ng-shared to v2.6.0

## 2.5.2

Sat, 28 Sep 2024 00:06:02 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)

### Patches

- Bump @memberjunction/ng-container-directives to v2.5.2
- Bump @memberjunction/ng-shared to v2.5.2

## 2.5.1

Fri, 20 Sep 2024 17:51:58 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.5.1
- Bump @memberjunction/ng-shared to v2.5.1

## 2.5.0

Fri, 20 Sep 2024 16:17:06 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/ng-container-directives to v2.5.0
- Bump @memberjunction/ng-shared to v2.5.0

## 2.4.1

Sun, 08 Sep 2024 19:33:23 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.4.1
- Bump @memberjunction/ng-shared to v2.4.1

## 2.4.0

Sat, 07 Sep 2024 18:07:40 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/ng-container-directives to v2.4.0
- Bump @memberjunction/ng-shared to v2.4.0

## 2.3.3

Sat, 07 Sep 2024 17:28:16 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.3.3
- Bump @memberjunction/ng-shared to v2.3.3

## 2.3.2

Fri, 30 Aug 2024 18:25:54 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.3.2
- Bump @memberjunction/ng-shared to v2.3.2

## 2.3.1

Fri, 16 Aug 2024 03:57:15 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.3.1
- Bump @memberjunction/ng-shared to v2.3.1

## 2.3.0

Fri, 16 Aug 2024 03:10:41 GMT

### Minor changes

- Bump @memberjunction/ng-container-directives to v2.3.0
- Bump @memberjunction/ng-shared to v2.3.0

## 2.2.1

Fri, 09 Aug 2024 01:29:44 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.2.1
- Bump @memberjunction/ng-shared to v2.2.1

## 2.2.0

Thu, 08 Aug 2024 02:53:16 GMT

### Minor changes

- Bump @memberjunction/ng-container-directives to v2.2.0
- Bump @memberjunction/ng-shared to v2.2.0

## 2.1.5

Thu, 01 Aug 2024 17:23:11 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.1.5
- Bump @memberjunction/ng-shared to v2.1.5

## 2.1.4

Thu, 01 Aug 2024 14:43:41 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.1.4
- Bump @memberjunction/ng-shared to v2.1.4

## 2.1.3

Wed, 31 Jul 2024 19:36:47 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.1.3
- Bump @memberjunction/ng-shared to v2.1.3

## 2.1.2

Mon, 29 Jul 2024 22:52:11 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.1.2
- Bump @memberjunction/ng-shared to v2.1.2

## 2.1.1

Fri, 26 Jul 2024 17:54:29 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v2.1.1
- Bump @memberjunction/ng-shared to v2.1.1

## 1.8.1

Fri, 21 Jun 2024 13:15:28 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v1.8.1
- Bump @memberjunction/ng-shared to v1.8.1

## 1.8.0

Wed, 19 Jun 2024 16:32:44 GMT

### Minor changes

- Bump @memberjunction/ng-container-directives to v1.8.0
- Bump @memberjunction/ng-shared to v1.8.0

## 1.7.1

Wed, 12 Jun 2024 20:13:29 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v1.7.1
- Bump @memberjunction/ng-shared to v1.7.1

## 1.7.0

Wed, 12 Jun 2024 18:53:39 GMT

### Minor changes

- Bump @memberjunction/ng-container-directives to v1.7.0
- Bump @memberjunction/ng-shared to v1.7.0

## 1.6.1

Tue, 11 Jun 2024 06:50:06 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v1.6.1
- Bump @memberjunction/ng-shared to v1.6.1

## 1.6.0

Tue, 11 Jun 2024 04:59:29 GMT

### Minor changes

- Bump @memberjunction/ng-container-directives to v1.6.0
- Bump @memberjunction/ng-shared to v1.6.0

## 1.5.3

Tue, 11 Jun 2024 04:01:37 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Bump @memberjunction/ng-container-directives to v1.5.3
- Bump @memberjunction/ng-shared to v1.5.3

## 1.5.2

Fri, 07 Jun 2024 15:05:21 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v1.5.2
- Bump @memberjunction/ng-shared to v1.5.2

## 1.5.1

Fri, 07 Jun 2024 14:26:47 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v1.5.1
- Bump @memberjunction/ng-shared to v1.5.1

## 1.5.0

Fri, 07 Jun 2024 05:45:57 GMT

### Minor changes

- Update minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/ng-container-directives to v1.5.0
- Bump @memberjunction/ng-shared to v1.5.0

## 1.4.1

Fri, 07 Jun 2024 04:36:54 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ng-container-directives to v1.4.1
- Bump @memberjunction/ng-shared to v1.4.1

## 1.4.0

Sat, 25 May 2024 15:30:17 GMT

### Minor changes

- Updates to SQL scripts (craig.adam@bluecypress.io)
- Bump @memberjunction/ng-container-directives to v1.4.0
- Bump @memberjunction/ng-shared to v1.4.0

## 1.3.3

Thu, 23 May 2024 18:35:52 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v1.3.3
- Bump @memberjunction/ng-shared to v1.3.3

## 1.3.2

Thu, 23 May 2024 14:19:50 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v1.3.2
- Bump @memberjunction/ng-shared to v1.3.2

## 1.3.1

Thu, 23 May 2024 02:29:25 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v1.3.1
- Bump @memberjunction/ng-shared to v1.3.1

## 1.3.0

Wed, 22 May 2024 02:26:03 GMT

### Minor changes

- Bump @memberjunction/ng-container-directives to v1.3.0
- Bump @memberjunction/ng-shared to v1.3.0

## 1.2.2

Thu, 02 May 2024 19:46:38 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v1.2.2
- Bump @memberjunction/ng-shared to v1.2.2

## 1.2.1

Thu, 02 May 2024 16:46:11 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v1.2.1
- Bump @memberjunction/ng-shared to v1.2.1

## 1.2.0

Mon, 29 Apr 2024 18:51:58 GMT

### Minor changes

- Bump @memberjunction/ng-container-directives to v1.2.0
- Bump @memberjunction/ng-shared to v1.2.0

## 1.1.3

Fri, 26 Apr 2024 23:48:54 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v1.1.3
- Bump @memberjunction/ng-shared to v1.1.3

## 1.1.2

Fri, 26 Apr 2024 21:11:21 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v1.1.2
- Bump @memberjunction/ng-shared to v1.1.2

## 1.1.1

Fri, 26 Apr 2024 17:57:09 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v1.1.1
- Bump @memberjunction/ng-shared to v1.1.1

## 1.1.0

Fri, 26 Apr 2024 15:23:26 GMT

### Minor changes

- Bump @memberjunction/ng-container-directives to v1.1.0
- Bump @memberjunction/ng-shared to v1.1.0

## 1.0.11

Wed, 24 Apr 2024 20:57:42 GMT

### Patches

- - bug fixes in Skip UI \* added exception handling to ReportResolver (97354817+AN-BC@users.noreply.github.com)
- - Completed removed Kendo SVG Icons and standardized on Font Awesome. Done for consistency, simplicity and also because Kendo SVG Icons seem to be having a major impact on rendering performance/resizing/etc * In several areas while removing KendoSVG and replacing with Font Awesome, implemented the new Angular 17 style control flow (@if instead of *ngIf as an example) (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ng-container-directives to v1.0.11
- Bump @memberjunction/ng-shared to v1.0.11

## 1.0.9

Sun, 14 Apr 2024 15:50:05 GMT

### Patches

- Bump @memberjunction/ng-container-directives to v1.0.9
- Bump @memberjunction/ng-shared to v1.0.9

## 1.0.8

Sat, 13 Apr 2024 02:32:44 GMT

### Patches

- Update build and publish automation (craig.adam@bluecypress.io)
- Bump @memberjunction/ng-container-directives to v1.0.8
- Bump @memberjunction/ng-shared to v1.0.8
