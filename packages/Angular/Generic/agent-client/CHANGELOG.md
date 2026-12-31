# @memberjunction/ng-agent-client

## 6.1.15

### Patch Changes

- Updated dependencies [989fa01]
  - @memberjunction/global@6.1.15
  - @memberjunction/ai-agent-client@6.1.15

## 6.1.14

### Patch Changes

- Updated dependencies [7d957d7]
- Updated dependencies [6ce6293]
  - @memberjunction/global@6.1.14
  - @memberjunction/ai-agent-client@6.1.14

## 6.1.13

### Patch Changes

- @memberjunction/ai-agent-client@6.1.13
- @memberjunction/global@6.1.13

## 6.1.12

### Patch Changes

- @memberjunction/ai-agent-client@6.1.12
- @memberjunction/global@6.1.12

## 6.1.11

### Patch Changes

- @memberjunction/ai-agent-client@6.1.11
- @memberjunction/global@6.1.11

## 6.1.10

### Patch Changes

- Updated dependencies [bbcd63a]
  - @memberjunction/global@6.1.10
  - @memberjunction/ai-agent-client@6.1.10

## 6.1.9

### Patch Changes

- Updated dependencies [146e8da]
  - @memberjunction/global@6.1.9
  - @memberjunction/ai-agent-client@6.1.9

## 6.1.8

### Patch Changes

- @memberjunction/ai-agent-client@6.1.8
- @memberjunction/global@6.1.8

## 6.1.7

### Patch Changes

- @memberjunction/ai-agent-client@6.1.7
- @memberjunction/global@6.1.7

## 6.1.6

### Patch Changes

- Updated dependencies [7ad9613]
  - @memberjunction/global@6.1.6
  - @memberjunction/ai-agent-client@6.1.6

## 6.1.5

### Patch Changes

- @memberjunction/ai-agent-client@6.1.5
- @memberjunction/global@6.1.5

## 6.1.4

### Patch Changes

- @memberjunction/ai-agent-client@6.1.4
- @memberjunction/global@6.1.4

## 6.1.3

### Patch Changes

- @memberjunction/ai-agent-client@6.1.3
- @memberjunction/global@6.1.3

## 6.1.2

### Patch Changes

- @memberjunction/ai-agent-client@6.1.2
- @memberjunction/global@6.1.2

## 6.1.1

### Patch Changes

- @memberjunction/ai-agent-client@6.1.1
- @memberjunction/global@6.1.1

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
- Updated dependencies [834f8d7]
- Updated dependencies [4586215]
- Updated dependencies [197fdf8]
- Updated dependencies [1940a4d]
- Updated dependencies [a5f92d2]
- Updated dependencies [cefc302]
- Updated dependencies [080f4cd]
- Updated dependencies [be0bdb2]
- Updated dependencies [48ff99f]
- Updated dependencies [23c2521]
- Updated dependencies [f5ec13b]
- Updated dependencies [de343b5]
- Updated dependencies [1bd9674]
- Updated dependencies [7fcdc2d]
  - @memberjunction/global@6.1.0
  - @memberjunction/ai-agent-client@6.1.0

## 6.1.0-edge.7

### Patch Changes

- Updated dependencies [7fcdc2d]
  - @memberjunction/global@6.1.0-edge.7
  - @memberjunction/ai-agent-client@6.1.0-edge.7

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

- Updated dependencies [197fdf8]
  - @memberjunction/global@6.1.0-edge.6
  - @memberjunction/ai-agent-client@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- Updated dependencies [1940a4d]
- Updated dependencies [23c2521]
  - @memberjunction/global@6.1.0-edge.5
  - @memberjunction/ai-agent-client@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- Updated dependencies [4586215]
- Updated dependencies [a5f92d2]
  - @memberjunction/global@6.1.0-edge.4
  - @memberjunction/ai-agent-client@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- Updated dependencies [834f8d7]
- Updated dependencies [cefc302]
- Updated dependencies [be0bdb2]
- Updated dependencies [f5ec13b]
- Updated dependencies [1bd9674]
  - @memberjunction/global@6.1.0-edge.3
  - @memberjunction/ai-agent-client@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- Updated dependencies [080f4cd]
- Updated dependencies [48ff99f]
- Updated dependencies [de343b5]
  - @memberjunction/global@6.1.0-edge.2
  - @memberjunction/ai-agent-client@6.1.0-edge.2

## 6.1.0-edge.1

### Patch Changes

- 394d276: Declare @angular/\* peer dependencies as ranges (^21.1.3) instead of exact pins across all Angular library packages. Peer declarations are compatibility claims, not install instructions: the exact pins falsely claimed incompatibility with every other Angular 21.x build, produced 502 peer-resolution errors under strict pnpm workspaces, and structurally blocked Angular security patches behind a full republish. Installed versions remain pinned by consuming apps and the era platform manifest; dependencies/devDependencies keep their exact pins.
  - @memberjunction/ai-agent-client@6.1.0-edge.1
  - @memberjunction/global@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- @memberjunction/ai-agent-client@6.1.0-edge.0
- @memberjunction/global@6.1.0-edge.0

## 6.0.0

### Patch Changes

- @memberjunction/ai-agent-client@6.0.0
- @memberjunction/global@6.0.0

## 5.51.0

### Patch Changes

- @memberjunction/ai-agent-client@5.51.0
- @memberjunction/global@5.51.0

## 5.50.0

### Patch Changes

- @memberjunction/ai-agent-client@5.50.0
- @memberjunction/global@5.50.0

## 5.49.0

### Patch Changes

- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [9c07270]
  - @memberjunction/global@5.49.0
  - @memberjunction/ai-agent-client@5.49.0

## 5.48.0

### Patch Changes

- @memberjunction/ai-agent-client@5.48.0
- @memberjunction/global@5.48.0

## 5.47.0

### Patch Changes

- @memberjunction/ai-agent-client@5.47.0
- @memberjunction/global@5.47.0

## 5.46.0

### Patch Changes

- @memberjunction/ai-agent-client@5.46.0
- @memberjunction/global@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/ai-agent-client@5.45.1
- @memberjunction/global@5.45.1

## 5.45.0

### Patch Changes

- Updated dependencies [c1f2d3d]
  - @memberjunction/global@5.45.0
  - @memberjunction/ai-agent-client@5.45.0

## 5.44.0

### Patch Changes

- Updated dependencies [3633fbb]
- Updated dependencies [1367fbb]
- Updated dependencies [5396d90]
  - @memberjunction/ai-agent-client@5.44.0
  - @memberjunction/global@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [9f6aa87]
  - @memberjunction/global@5.43.0
  - @memberjunction/ai-agent-client@5.43.0

## 5.42.0

### Patch Changes

- Updated dependencies [0fa3cbc]
  - @memberjunction/global@5.42.0
  - @memberjunction/ai-agent-client@5.42.0

## 5.41.0

### Patch Changes

- Updated dependencies [c5d93a0]
  - @memberjunction/ai-agent-client@5.41.0
  - @memberjunction/global@5.41.0

## 5.40.2

### Patch Changes

- @memberjunction/ai-agent-client@5.40.2
- @memberjunction/global@5.40.2

## 5.40.1

### Patch Changes

- @memberjunction/ai-agent-client@5.40.1
- @memberjunction/global@5.40.1

## 5.40.0

### Patch Changes

- @memberjunction/ai-agent-client@5.40.0
- @memberjunction/global@5.40.0

## 5.39.0

### Patch Changes

- Updated dependencies [ae74fd5]
  - @memberjunction/global@5.39.0
  - @memberjunction/ai-agent-client@5.39.0

## 5.38.0

### Patch Changes

- Updated dependencies [30f598d]
- Updated dependencies [3d739a3]
  - @memberjunction/global@5.38.0
  - @memberjunction/ai-agent-client@5.38.0

## 5.37.0

### Patch Changes

- @memberjunction/ai-agent-client@5.37.0
- @memberjunction/global@5.37.0

## 5.36.0

### Patch Changes

- @memberjunction/ai-agent-client@5.36.0
- @memberjunction/global@5.36.0

## 5.35.0

### Patch Changes

- Updated dependencies [32c4a02]
- Updated dependencies [ac4b9a5]
  - @memberjunction/ai-agent-client@5.35.0
  - @memberjunction/global@5.35.0

## 5.34.1

### Patch Changes

- @memberjunction/ai-agent-client@5.34.1
- @memberjunction/global@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [7d8a0f9]
- Updated dependencies [389d356]
  - @memberjunction/ai-agent-client@5.34.0
  - @memberjunction/global@5.34.0

## 5.33.0

### Patch Changes

- Updated dependencies [5cc5326]
  - @memberjunction/global@5.33.0
  - @memberjunction/ai-agent-client@5.33.0

## 5.32.0

### Patch Changes

- @memberjunction/ai-agent-client@5.32.0
- @memberjunction/global@5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- Updated dependencies [7ed7a4b]
  - @memberjunction/ai-agent-client@5.31.0
  - @memberjunction/global@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ai-agent-client@5.30.1
- @memberjunction/global@5.30.1

## 5.30.0

### Patch Changes

- @memberjunction/ai-agent-client@5.30.0
- @memberjunction/global@5.30.0

## 5.29.0

### Patch Changes

- @memberjunction/ai-agent-client@5.29.0
- @memberjunction/global@5.29.0

## 5.28.0

### Patch Changes

- @memberjunction/ai-agent-client@5.28.0
- @memberjunction/global@5.28.0

## 5.27.1

### Patch Changes

- Updated dependencies [d18aa6c]
  - @memberjunction/global@5.27.1
  - @memberjunction/ai-agent-client@5.27.1

## 5.27.0

### Patch Changes

- @memberjunction/ai-agent-client@5.27.0
- @memberjunction/global@5.27.0

## 5.26.0

### Patch Changes

- @memberjunction/ai-agent-client@5.26.0
- @memberjunction/global@5.26.0

## 5.25.0

### Patch Changes

- @memberjunction/ai-agent-client@5.25.0
- @memberjunction/global@5.25.0

## 5.24.0

### Patch Changes

- @memberjunction/ai-agent-client@5.24.0
- @memberjunction/global@5.24.0

## 5.23.0

### Patch Changes

- Updated dependencies [247df16]
- Updated dependencies [1d1e02e]
  - @memberjunction/global@5.23.0
  - @memberjunction/ai-agent-client@5.23.0

## 5.22.0

### Minor Changes

- a42aba6: metadata

### Patch Changes

- Updated dependencies [a42aba6]
- Updated dependencies [f2a6bec]
  - @memberjunction/ai-agent-client@5.22.0
  - @memberjunction/global@5.22.0
