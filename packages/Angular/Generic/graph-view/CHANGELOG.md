# @memberjunction/ng-graph-view

## 6.1.15

### Patch Changes

- Updated dependencies [989fa01]
  - @memberjunction/global@6.1.15
  - @memberjunction/ng-ui-components@6.1.15

## 6.1.14

### Patch Changes

- Updated dependencies [7d957d7]
- Updated dependencies [6ce6293]
  - @memberjunction/global@6.1.14
  - @memberjunction/ng-ui-components@6.1.14

## 6.1.13

### Patch Changes

- @memberjunction/ng-ui-components@6.1.13
- @memberjunction/global@6.1.13

## 6.1.12

### Patch Changes

- @memberjunction/ng-ui-components@6.1.12
- @memberjunction/global@6.1.12

## 6.1.11

### Patch Changes

- @memberjunction/ng-ui-components@6.1.11
- @memberjunction/global@6.1.11

## 6.1.10

### Patch Changes

- Updated dependencies [bbcd63a]
  - @memberjunction/global@6.1.10
  - @memberjunction/ng-ui-components@6.1.10

## 6.1.9

### Patch Changes

- Updated dependencies [146e8da]
  - @memberjunction/global@6.1.9
  - @memberjunction/ng-ui-components@6.1.9

## 6.1.8

### Patch Changes

- @memberjunction/ng-ui-components@6.1.8
- @memberjunction/global@6.1.8

## 6.1.7

### Patch Changes

- @memberjunction/ng-ui-components@6.1.7
- @memberjunction/global@6.1.7

## 6.1.6

### Patch Changes

- Updated dependencies [7ad9613]
  - @memberjunction/global@6.1.6
  - @memberjunction/ng-ui-components@6.1.6

## 6.1.5

### Patch Changes

- @memberjunction/ng-ui-components@6.1.5
- @memberjunction/global@6.1.5

## 6.1.4

### Patch Changes

- @memberjunction/ng-ui-components@6.1.4
- @memberjunction/global@6.1.4

## 6.1.3

### Patch Changes

- @memberjunction/ng-ui-components@6.1.3
- @memberjunction/global@6.1.3

## 6.1.2

### Patch Changes

- @memberjunction/ng-ui-components@6.1.2
- @memberjunction/global@6.1.2

## 6.1.1

### Patch Changes

- @memberjunction/ng-ui-components@6.1.1
- @memberjunction/global@6.1.1

## 6.1.0

### Minor Changes

- 47930ef: Add reusable generic `@memberjunction/ng-graph-view` Angular component with physics force relaxation, circular layouts, zoom/pan controls, search filtering, and cancelable Before/After event suite. Add modern hero headers and 4-card overview mini-dashboards for AIAgentCategories, Conversations, Employees, Companies, and Users in `@memberjunction/ng-core-entity-forms`.
- b5fd530: Record graph-view's d3 / @types/d3 in the lockfile so CI frozen-lockfile install succeeds, and reword a CodeGen comment that tripped the hard-coded `__mj` schema gate.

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

- c581b4f: Close the #3874 adversarial review. SkipRelatedCollections persists embeds while collections stay with the caller. The graph-node recursion guard is private on BaseEntity (IsGraphNodeSave is gone from EntitySaveOptions). Result serialize adopts saved peers; a rolled-back graph reverts in-memory saved/dirty so retry works. Two same-entity embeds no longer false-cycle. Ensure, Load, NewRecord FK, CodeName emission, core-schema imports, IT85/EE5, graph-view UUID links, focal-node dblclick, and default excludeSchemas no longer dropping core form tabs.
- 8624f1e: Compare graph node/edge record IDs with `UUIDsEqual()` instead of `===`.

  These are entity primary keys — `NavigateToEntity` passes `node.ID` through `CompositeKey.FromID()` into `OpenEntityRecord` — and SQL Server returns UUIDs uppercase while JS-generated ones are lowercase, so `===` silently failed to match across that boundary. Node selection, edge highlighting, hop expansion and edge-count all missed depending on where the ID came from.

  Twelve comparisons changed. Eleven were reported by `UUIDCompliance.test.ts`, whose failure also took the whole unit-test job down (it runs in `@memberjunction/global` but scans the repo, and turbo fails fast). The twelfth — `GetNodeEdgeCount`'s `e.SourceID === id || e.TargetID === id` — was not flagged, because the test's pattern matches `.ID ===` and those read `.SourceID ===` / `.TargetID ===`: the same UUIDs and the same defect, invisible to the gate.

  The template comparison became a component method (`IsNodeSelected(node)`), since an Angular template cannot call an imported function. Null semantics are unchanged: `UUIDsEqual` treats null-vs-value as false, exactly as `SelectedNode?.ID === node.ID` did when nothing was selected.

- Updated dependencies [394d276]
- Updated dependencies [834f8d7]
- Updated dependencies [b915983]
- Updated dependencies [b895f92]
- Updated dependencies [4586215]
- Updated dependencies [197fdf8]
- Updated dependencies [4c1de04]
- Updated dependencies [1940a4d]
- Updated dependencies [c09c818]
- Updated dependencies [a5f92d2]
- Updated dependencies [cefc302]
- Updated dependencies [080f4cd]
- Updated dependencies [be0bdb2]
- Updated dependencies [d26e202]
- Updated dependencies [48ff99f]
- Updated dependencies [23c2521]
- Updated dependencies [394d276]
- Updated dependencies [6ecfaa0]
- Updated dependencies [cf2484c]
- Updated dependencies [f5ec13b]
- Updated dependencies [de343b5]
- Updated dependencies [394d276]
- Updated dependencies [1bd9674]
- Updated dependencies [7fcdc2d]
  - @memberjunction/ng-ui-components@6.1.0
  - @memberjunction/global@6.1.0

## 6.1.0-edge.7

### Patch Changes

- Updated dependencies [cf2484c]
- Updated dependencies [7fcdc2d]
  - @memberjunction/ng-ui-components@6.1.0-edge.7
  - @memberjunction/global@6.1.0-edge.7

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
- Updated dependencies [197fdf8]
- Updated dependencies [4c1de04]
  - @memberjunction/ng-ui-components@6.1.0-edge.6
  - @memberjunction/global@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- Updated dependencies [1940a4d]
- Updated dependencies [c09c818]
- Updated dependencies [23c2521]
  - @memberjunction/global@6.1.0-edge.5
  - @memberjunction/ng-ui-components@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- Updated dependencies [4586215]
- Updated dependencies [a5f92d2]
  - @memberjunction/global@6.1.0-edge.4
  - @memberjunction/ng-ui-components@6.1.0-edge.4

## 6.1.0-edge.3

### Minor Changes

- 47930ef: Add reusable generic `@memberjunction/ng-graph-view` Angular component with physics force relaxation, circular layouts, zoom/pan controls, search filtering, and cancelable Before/After event suite. Add modern hero headers and 4-card overview mini-dashboards for AIAgentCategories, Conversations, Employees, Companies, and Users in `@memberjunction/ng-core-entity-forms`.
- b5fd530: Record graph-view's d3 / @types/d3 in the lockfile so CI frozen-lockfile install succeeds, and reword a CodeGen comment that tripped the hard-coded `__mj` schema gate.

### Patch Changes

- c581b4f: Close the #3874 adversarial review. SkipRelatedCollections persists embeds while collections stay with the caller. The graph-node recursion guard is private on BaseEntity (IsGraphNodeSave is gone from EntitySaveOptions). Result serialize adopts saved peers; a rolled-back graph reverts in-memory saved/dirty so retry works. Two same-entity embeds no longer false-cycle. Ensure, Load, NewRecord FK, CodeName emission, core-schema imports, IT85/EE5, graph-view UUID links, focal-node dblclick, and default excludeSchemas no longer dropping core form tabs.
- 8624f1e: Compare graph node/edge record IDs with `UUIDsEqual()` instead of `===`.

  These are entity primary keys — `NavigateToEntity` passes `node.ID` through `CompositeKey.FromID()` into `OpenEntityRecord` — and SQL Server returns UUIDs uppercase while JS-generated ones are lowercase, so `===` silently failed to match across that boundary. Node selection, edge highlighting, hop expansion and edge-count all missed depending on where the ID came from.

  Twelve comparisons changed. Eleven were reported by `UUIDCompliance.test.ts`, whose failure also took the whole unit-test job down (it runs in `@memberjunction/global` but scans the repo, and turbo fails fast). The twelfth — `GetNodeEdgeCount`'s `e.SourceID === id || e.TargetID === id` — was not flagged, because the test's pattern matches `.ID ===` and those read `.SourceID ===` / `.TargetID ===`: the same UUIDs and the same defect, invisible to the gate.

  The template comparison became a component method (`IsNodeSelected(node)`), since an Angular template cannot call an imported function. Null semantics are unchanged: `UUIDsEqual` treats null-vs-value as false, exactly as `SelectedNode?.ID === node.ID` did when nothing was selected.

- Updated dependencies [834f8d7]
- Updated dependencies [cefc302]
- Updated dependencies [be0bdb2]
- Updated dependencies [6ecfaa0]
- Updated dependencies [f5ec13b]
- Updated dependencies [1bd9674]
  - @memberjunction/global@6.1.0-edge.3
  - @memberjunction/ng-ui-components@6.1.0-edge.3
