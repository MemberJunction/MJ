# @memberjunction/ng-test-utils

## 6.1.15

### Patch Changes

- Updated dependencies [a5688af]
- Updated dependencies [989fa01]
  - @memberjunction/core@6.1.15

## 6.1.14

### Patch Changes

- Updated dependencies [bb1ac0b]
- Updated dependencies [2491d68]
- Updated dependencies [0844834]
- Updated dependencies [4b5b31c]
- Updated dependencies [954c743]
  - @memberjunction/core@6.1.14

## 6.1.13

### Patch Changes

- Updated dependencies [656c48c]
- Updated dependencies [ce4ac8b]
- Updated dependencies [3504ef6]
- Updated dependencies [c7fed43]
  - @memberjunction/core@6.1.13

## 6.1.12

### Patch Changes

- Updated dependencies [634c80a]
  - @memberjunction/core@6.1.12

## 6.1.11

### Patch Changes

- Updated dependencies [8799d1a]
  - @memberjunction/core@6.1.11

## 6.1.10

### Patch Changes

- Updated dependencies [6e0a473]
- Updated dependencies [1a940d5]
- Updated dependencies [a7d012e]
- Updated dependencies [98d07ba]
  - @memberjunction/core@6.1.10

## 6.1.9

### Patch Changes

- @memberjunction/core@6.1.9

## 6.1.8

### Patch Changes

- Updated dependencies [179ca30]
- Updated dependencies [9b68fcb]
  - @memberjunction/core@6.1.8

## 6.1.7

### Patch Changes

- Updated dependencies [1e9bd0f]
- Updated dependencies [12663f0]
  - @memberjunction/core@6.1.7

## 6.1.6

### Patch Changes

- Updated dependencies [d1631cc]
- Updated dependencies [8b24792]
- Updated dependencies [337ac76]
- Updated dependencies [46dbac9]
- Updated dependencies [6c0b399]
- Updated dependencies [7ad9613]
- Updated dependencies [b2ff821]
- Updated dependencies [210155c]
- Updated dependencies [ae444b4]
  - @memberjunction/core@6.1.6

## 6.1.5

### Patch Changes

- Updated dependencies [3910bd5]
- Updated dependencies [ad65a01]
- Updated dependencies [ec5f382]
  - @memberjunction/core@6.1.5

## 6.1.4

### Patch Changes

- Updated dependencies [6a3e1d2]
  - @memberjunction/core@6.1.4

## 6.1.3

### Patch Changes

- Updated dependencies [7cdf2cc]
- Updated dependencies [3707f26]
- Updated dependencies [5e937c4]
  - @memberjunction/core@6.1.3

## 6.1.2

### Patch Changes

- @memberjunction/core@6.1.2

## 6.1.1

### Patch Changes

- Updated dependencies [f219477]
  - @memberjunction/core@6.1.1

## 6.1.0

### Patch Changes

- c09c818: MJDropdown can finally be given an accessible name (#3860)

  `mj-dropdown` renders a `div[role="combobox"]` with no way to name it, so every one of the ~94 call
  sites in this repo announced as "combobox, collapsed" with no hint of what it selects — WCAG 2.1
  4.1.2 (Name, Role, Value). Four optional passthroughs close it, all applied to the popup listbox as
  well as the trigger so both halves announce the same name:
  - **`AriaLabelledBy`** — the id of a VISIBLE label, and the preferred wiring when one exists. Not
    `<label for>`: the trigger is a `div`, which label-for neither names nor focuses.
  - **`AriaLabel`** — for when no visible label exists.
  - **`AriaDescribedBy`** — hint and error text.
  - **`InputId`** — an id on the trigger so other markup can reference it.

  Absent beats empty: none of the four renders an attribute when unset, because `aria-label=""` is
  worse than no attribute — it overrides every other naming source with an explicitly empty name.

  The filterable panel's filter box is named from the same source rather than being a second unnamed
  control. Under `AriaLabelledBy` it composes "Filter" with the visible label's own text through an
  `aria-labelledby` id list, so six filterable dropdowns on one form no longer announce as six
  identical "Filter options" boxes. A name that already begins with "Filter" (this repo's house habit,
  e.g. `AriaLabel="Filter roles"`) is not prefixed again.

  Also in the same attribute cluster:
  - The trigger now points `aria-controls` at a generated listbox id while open — `aria-expanded`
    alone says something expanded without saying what.
  - A disabled dropdown renders `aria-disabled` and leaves the tab order. Previously `tabindex` was
    static, and since the SCSS suppresses the focus ring when disabled, a keyboard user landed on
    something invisible that then silently ignored Enter.

  **One visible change for existing `Filterable` callers:** the filter box's placeholder is now
  "Filter..." rather than "Search...". This is deliberate — the accessible name is "Filter <name>", and
  a visible "Search" that is not in the accessible name breaks WCAG 2.5.3 (Label in Name): a
  voice-control user says "click Search" and nothing matches.

  `StubDropdownComponent` in `@memberjunction/ng-test-utils` gains the same four inputs, keeping its
  "mirrors the real inputs" contract true. Without it the first consumer spec binding `[AriaLabel]` on
  a stubbed dropdown throws NG0303 under `errorOnUnknownProperties`, and a static attribute would land
  silently as a vacuous pass.

- 394d276: Declare @angular/\* peer dependencies as ranges (^21.1.3) instead of exact pins across all Angular library packages. Peer declarations are compatibility claims, not install instructions: the exact pins falsely claimed incompatibility with every other Angular 21.x build, produced 502 peer-resolution errors under strict pnpm workspaces, and structurally blocked Angular security patches behind a full republish. Installed versions remain pinned by consuming apps and the era platform manifest; dependencies/devDependencies keep their exact pins.
- Updated dependencies [834f8d7]
- Updated dependencies [394d276]
- Updated dependencies [c42c0e8]
- Updated dependencies [197fdf8]
- Updated dependencies [67e4c9e]
- Updated dependencies [0ec1980]
- Updated dependencies [07cb22e]
- Updated dependencies [1d2ffd4]
- Updated dependencies [e2ad3c0]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [9699d0e]
- Updated dependencies [394d276]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [2d14c62]
- Updated dependencies [c996a56]
- Updated dependencies [38d4482]
- Updated dependencies [052b4c7]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [c996a56]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [8d880cc]
- Updated dependencies [cefc302]
- Updated dependencies [841e6ea]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [d66a26a]
- Updated dependencies [1d88e00]
- Updated dependencies [647bd71]
- Updated dependencies [8288711]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [9f73528]
- Updated dependencies [68b9cf0]
- Updated dependencies [27e4d09]
- Updated dependencies [d90a3ea]
- Updated dependencies [048c5ce]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [8ad04e8]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [98841bb]
- Updated dependencies [53c341c]
- Updated dependencies [b46330e]
- Updated dependencies [fccd0b2]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [2be2960]
- Updated dependencies [cf2484c]
- Updated dependencies [7f3c60c]
- Updated dependencies [97aefcc]
- Updated dependencies [0967ba7]
- Updated dependencies [5fc861f]
- Updated dependencies [1748491]
- Updated dependencies [a1a8989]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [905820a]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [7fcdc2d]
- Updated dependencies [15319b4]
- Updated dependencies [d0a2a55]
  - @memberjunction/core@6.1.0

## 6.1.0-edge.7

### Patch Changes

- Updated dependencies [c996a56]
- Updated dependencies [c996a56]
- Updated dependencies [cf2484c]
- Updated dependencies [97aefcc]
- Updated dependencies [7fcdc2d]
  - @memberjunction/core@6.1.0-edge.7

## 6.1.0-edge.6

### Patch Changes

- Updated dependencies [197fdf8]
- Updated dependencies [67e4c9e]
- Updated dependencies [0ec1980]
- Updated dependencies [2d14c62]
- Updated dependencies [38d4482]
- Updated dependencies [8d880cc]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [9f73528]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [98841bb]
- Updated dependencies [2be2960]
- Updated dependencies [7f3c60c]
- Updated dependencies [1748491]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
  - @memberjunction/core@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- c09c818: MJDropdown can finally be given an accessible name (#3860)

  `mj-dropdown` renders a `div[role="combobox"]` with no way to name it, so every one of the ~94 call
  sites in this repo announced as "combobox, collapsed" with no hint of what it selects — WCAG 2.1
  4.1.2 (Name, Role, Value). Four optional passthroughs close it, all applied to the popup listbox as
  well as the trigger so both halves announce the same name:
  - **`AriaLabelledBy`** — the id of a VISIBLE label, and the preferred wiring when one exists. Not
    `<label for>`: the trigger is a `div`, which label-for neither names nor focuses.
  - **`AriaLabel`** — for when no visible label exists.
  - **`AriaDescribedBy`** — hint and error text.
  - **`InputId`** — an id on the trigger so other markup can reference it.

  Absent beats empty: none of the four renders an attribute when unset, because `aria-label=""` is
  worse than no attribute — it overrides every other naming source with an explicitly empty name.

  The filterable panel's filter box is named from the same source rather than being a second unnamed
  control. Under `AriaLabelledBy` it composes "Filter" with the visible label's own text through an
  `aria-labelledby` id list, so six filterable dropdowns on one form no longer announce as six
  identical "Filter options" boxes. A name that already begins with "Filter" (this repo's house habit,
  e.g. `AriaLabel="Filter roles"`) is not prefixed again.

  Also in the same attribute cluster:
  - The trigger now points `aria-controls` at a generated listbox id while open — `aria-expanded`
    alone says something expanded without saying what.
  - A disabled dropdown renders `aria-disabled` and leaves the tab order. Previously `tabindex` was
    static, and since the SCSS suppresses the focus ring when disabled, a keyboard user landed on
    something invisible that then silently ignored Enter.

  **One visible change for existing `Filterable` callers:** the filter box's placeholder is now
  "Filter..." rather than "Search...". This is deliberate — the accessible name is "Filter <name>", and
  a visible "Search" that is not in the accessible name breaks WCAG 2.5.3 (Label in Name): a
  voice-control user says "click Search" and nothing matches.

  `StubDropdownComponent` in `@memberjunction/ng-test-utils` gains the same four inputs, keeping its
  "mirrors the real inputs" contract true. Without it the first consumer spec binding `[AriaLabel]` on
  a stubbed dropdown throws NG0303 under `errorOnUnknownProperties`, and a static attribute would land
  silently as a vacuous pass.

- Updated dependencies [c42c0e8]
- Updated dependencies [1d2ffd4]
- Updated dependencies [d66a26a]
- Updated dependencies [5fc861f]
- Updated dependencies [905820a]
  - @memberjunction/core@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- Updated dependencies [e2ad3c0]
- Updated dependencies [647bd71]
- Updated dependencies [d90a3ea]
- Updated dependencies [8ad04e8]
- Updated dependencies [53c341c]
- Updated dependencies [a1a8989]
  - @memberjunction/core@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- Updated dependencies [834f8d7]
- Updated dependencies [07cb22e]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [cefc302]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [68b9cf0]
- Updated dependencies [048c5ce]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [b46330e]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [d0a2a55]
  - @memberjunction/core@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- Updated dependencies [8288711]
- Updated dependencies [fccd0b2]
- Updated dependencies [0967ba7]
- Updated dependencies [15319b4]
  - @memberjunction/core@6.1.0-edge.2

## 6.1.0-edge.1

### Patch Changes

- 394d276: Declare @angular/\* peer dependencies as ranges (^21.1.3) instead of exact pins across all Angular library packages. Peer declarations are compatibility claims, not install instructions: the exact pins falsely claimed incompatibility with every other Angular 21.x build, produced 502 peer-resolution errors under strict pnpm workspaces, and structurally blocked Angular security patches behind a full republish. Installed versions remain pinned by consuming apps and the era platform manifest; dependencies/devDependencies keep their exact pins.
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
  - @memberjunction/core@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- Updated dependencies [9699d0e]
- Updated dependencies [052b4c7]
- Updated dependencies [841e6ea]
- Updated dependencies [1d88e00]
- Updated dependencies [27e4d09]
  - @memberjunction/core@6.1.0-edge.0

## 6.0.0

## 5.51.0

## 5.50.0

### Patch Changes

- 6237f22: Remove the internal `@memberjunction/core` peerDependency — the repo's only internal peer. Semver ranges exclude prereleases, so during an Edge (changesets pre-mode) window any internal peer range is out of range for every `-edge.N` version and, with `onlyUpdatePeerDependentsWhenOutOfRange` plus the repo-wide fixed group, escalates all packages to a silent major bump. Core stays available via devDependencies (the package is private and never published). A new CI guard (`npm run check:peer-deps`, "No internal peerDependencies" workflow) blocks internal peerDependencies repo-wide.

## 5.49.0

### Minor Changes

- d3f9d77: Angular DOM unit-testing — Phase 3 (`Angular/Explorer/**` rollout) toolkit growth.

  `createFakeProvider` gains an additive **`roles`** option that populates `provider.Roles`, for DOM
  specs of permission/role UIs that read `ProviderToUse.Roles` (e.g. the Explorer entity-permissions
  grid). Mirrors the existing `entities` option; defaults to `[]` when omitted, so it's non-breaking.

## 5.48.0

## 5.47.0

## 5.46.0

## 5.45.1

## 5.45.0

## 5.44.0

### Minor Changes

- 5de2d37: Angular DOM unit-testing — Phase 2 (`Angular/Generic/**` rollout). Extends the shared test toolkit and rolls DOM specs across the Generic packages.

  `@memberjunction/ng-test-utils` gains (additive):
  - **`providers` / `imports` / `declarations`** options on `renderComponentFixture` — inject stub services so service-backed presentational components can be constructed and rendered.
  - **`createFakeProvider`** (+ an `entities` option) — a fake `IMetadataProvider` / `RunView` supplied through a component's `[Provider]` input.
  - **`useFakeGlobalProvider`** — scoped save/restore of the global `RunView.Provider` / `Metadata.Provider` for components that use a bare `new RunView()`.
  - **dom-helpers** — `query` / `queryAll` / `text` / `attr` / `hasClass` / `typeInto` / `capture`.

  Tooling (repo scripts, no package version impact):
  - `scripts/gen-dom-stub.mjs` — scaffolds specs against the shared dom-helpers and bootstraps a package's DOM config (auto single-vs-dual vitest preset + `tsconfig.spec.json` + the `ng-test-utils` devDependency).
  - `scripts/dom-test-report.mjs` — a DOM-test **visibility report**: scores each component `solid`/`partial`/`stub`/`none` by how much of its named surface (`@Output`s, `[class.X]`, `[attr.X]`) its spec exercises, weighted by how heavily the component is used, so the backlog ranks by leverage. Skipped/deferred components still count as gaps (annotated).
  - `scripts/lib/component-surface.mjs` — a shared Angular-component parser used by **both** the generator and the report, so they always agree on what a component's testable surface is.

  DOM specs were added across ~49 Generic packages plus a `ng-conversations` deep-dive (~19 components). Those additions are test-only (specs + devDependencies) with no runtime change to the packages under test, so they are not individually version-bumped here. Media / realtime / WebRTC surfaces remain live-tested, never faked.

## 5.43.0

### Patch Changes

- 54183aa: Add the Angular DOM unit-testing foundation: a new `@memberjunction/ng-test-utils` package providing `renderComponentFixture` (standalone/leaf components) and `renderTemplate` (compound / module-declared components) helpers, the Vitest + jsdom DOM-testing harness, coverage reporting in the DOM preset, a `scaffold-tests.mjs --dom` flag (with a spaces-in-path fix), and DOM specs across `ng-ui-components`, `ng-pagination`, `ng-tabstrip`, and `ng-livekit-room`.

  `ng-livekit-room` is the headline pilot (now that PR #2860 is on `next`): DOM specs for the media-free leaf components (`control-bar`, `agent-state`, `connection-overlay`, `chat-panel`, `device-menu`) plus `participant-tile` as the §7 media-split worked example — the media-free surface is tested while `track.attach()` and the audio-meter `requestAnimationFrame` loop are left to live tests — on a dual node+dom preset that preserves the package's existing logic specs. The `LiveKitRoomComponent` injectable-controller refactor (the one production-code change) is deferred to the Phase 2 component rollout; the injected-fake-container pattern it would prove is already demonstrated via the `providers` seam.

  Also hardens the harness wiring flagged in review: correct `@memberjunction/ng-test-utils` devDependency declarations (`ng-tabstrip`, `ng-livekit-room`) and Turbo cache inputs covering `tsconfig.spec.json` + the root shared-harness files. Code-only, no schema changes.
