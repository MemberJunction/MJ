# @memberjunction/ng-word-cloud

## 6.3.0-edge.9

### Patch Changes

- Updated dependencies [a043941]
- Updated dependencies [ca5e5af]
- Updated dependencies [b744825]
- Updated dependencies [9dac291]
- Updated dependencies [a5054b0]
  - @memberjunction/display-core@6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- 41dd067: Implement true L0 -> L1 -> thin L1A (Angular) & L1R (React) containment across all 14 display widgets and eliminate L3 split-brain:
  - Lift all 14 production L1 controllers in `@memberjunction/display-core/dom` (real MIT `ag-grid-community` with full-width master-detail rows, `d3` Charts/Graph/Hierarchy `<foreignObject>` cards/Cluster Scatter, `leaflet` OpenStreetMap Map, Pure MJ Gantt, plus lifted `origin/next` Pivot/Cards/Calendar/Timeline/Kanban/TreeView/WordCloud) backed by one shared `--mj-*` token stylesheet (`@memberjunction/display-core/display-widgets.css`).
  - Convert all 15 React `L1R` components (`@memberjunction/display-react`) and all 14 Angular `L1A` packages (`ng-*`) into pure containment shells over `@memberjunction/display-core/dom` with portal / `EmbeddedViewRef` slot projection and synchronous `MJCancellableEventArgs` bridging.
  - Unify `<mj-entity-viewer>` (`DataViewerMode = "always"`, deleting 9 duplicate legacy view renderers) and `<mj-query-viewer>` (removing the hardcoded Grid bypass) onto the exact same `<mj-data-viewer> -> L1A -> L1 -> L0` path; delegate `<mj-tree>` to `<mj-tree-view>`; deduplicate all 5 remaining `viewing-core` engines onto `@memberjunction/display-core`.

### Patch Changes

- e1a17be: Implement WCAG 2.1 AA Display Widget Accessibility Criteria across the L0–L5 display layer (singleton document-scoped live-region announcer, unified roving tabindex, CancelReason announcements, focus survival, forced-colors / reduced-motion / 320px reflow / 44px touch targets CSS, accessible View-as-table & keyboard-action parity across all 13 display widgets + tree, L1A/L1R/L2/L3 host parity, canonical WIDGET_KEYBOARD_MAP docs, and axe-core + Playwright automated accessibility suites).
- 907d321: Disable AG Grid per-column client-side filters by default (with opt-in `showColumnFilters`), add declarative L0-L3 expandable Master-Detail rows with dynamic ResizeObserver auto-height, UUID cycle-safe recursive nesting, Grid Property Sheet smart presets and `UserInfoEngine` first-time discovery, and add the DEV-only runtime visual L0-L5 Layer X-Ray overlay (`?mjLayerXRay=1` / `Ctrl+Shift+L`).
- 6af2e3c: Upgrade `ng-graph-view` and polish `ng-kanban`, `ng-charts`, `ng-word-cloud`, `ng-pagination`, and `ng-filter-builder` to pure zero-MJ, zero-global `L1A` widgets powered by `@memberjunction/display-core`:
  - Drop `@memberjunction/global` from `ng-graph-view` and `ng-kanban`, and drop `@memberjunction/core` from `ng-charts` and `ng-filter-builder`, declaring `"mjUILayer": "L1A"` on all six packages.
  - Standardize `Before*`/`After*` events onto canonical L0 `MJCancellableEventArgs` / `MJEventArgs` with synchronous cancellation support and uniform imperative APIs (`Refresh`, `GetState`, `ApplyState`, export, selection/navigation helpers).
  - Wire `@memberjunction/display-core` `GraphLayoutEngine` (all four layouts + N-hop neighborhood filtering + cycle/component stats) into `ng-graph-view` and refactor KnowledgeHub `SemanticGraphExplorerComponent` onto the upgraded upstream `L1A` contract.
  - Add WCAG 2.1 AA accessibility across all six widgets: keyboard navigation equivalents, screen-reader fallback data tables (Graph, Chart, WordCloud), ARIA landmarks/roles, polite `aria-live` announcements, and `prefers-reduced-motion` support.
  - Add missing READMEs for `ng-kanban` and `ng-pagination`, and update `ng-graph-view` documentation.

- Updated dependencies [6f6c2ac]
- Updated dependencies [e778978]
- Updated dependencies [c4d326f]
- Updated dependencies [e1a17be]
- Updated dependencies [66dc9a0]
- Updated dependencies [0e8dbd5]
- Updated dependencies [61532b0]
- Updated dependencies [326b44a]
- Updated dependencies [5460078]
- Updated dependencies [52f4165]
- Updated dependencies [be9072d]
- Updated dependencies [41dd067]
- Updated dependencies [907d321]
- Updated dependencies [d3afc3d]
- Updated dependencies [617a495]
- Updated dependencies [e041051]
- Updated dependencies [311ef47]
- Updated dependencies [c9d6d34]
  - @memberjunction/display-core@6.3.0-edge.8

## 6.3.0-edge.7

## 6.3.0-edge.6

## 6.3.0-edge.5

## 6.3.0-edge.4

## 6.3.0-edge.3

## 6.3.0-edge.2

## 6.3.0-edge.1

## 6.3.0-edge.0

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

## 6.2.0-edge.8

## 6.2.0-edge.7

## 6.2.0-edge.6

## 6.2.0-edge.5

## 6.2.0-edge.4

## 6.2.0-edge.3

## 6.2.0-edge.2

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

## 6.2.0-edge.0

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

## 6.1.0-edge.7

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

## 6.1.0-edge.5

## 6.1.0-edge.4

## 6.1.0-edge.3

## 6.1.0-edge.2

## 6.1.0-edge.1

### Patch Changes

- 394d276: Declare @angular/\* peer dependencies as ranges (^21.1.3) instead of exact pins across all Angular library packages. Peer declarations are compatibility claims, not install instructions: the exact pins falsely claimed incompatibility with every other Angular 21.x build, produced 502 peer-resolution errors under strict pnpm workspaces, and structurally blocked Angular security patches behind a full republish. Installed versions remain pinned by consuming apps and the era platform manifest; dependencies/devDependencies keep their exact pins.

## 6.1.0-edge.0

## 6.0.0

## 5.51.0

## 5.50.0

## 5.49.0

## 5.48.0

## 5.47.0

## 5.46.0

## 5.45.1

## 5.45.0

## 5.44.0

## 5.43.0

## 5.42.0

## 5.41.0

## 5.40.2

## 5.40.1

## 5.40.0

## 5.39.0

## 5.38.0

## 5.37.0

## 5.36.0

## 5.35.0

## 5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.

## 5.33.0

## 5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes

## 5.30.1

## 5.30.0

## 5.29.0

## 5.28.0

## 5.27.1

## 5.27.0

## 5.26.0

## 5.25.0

## 5.24.0
