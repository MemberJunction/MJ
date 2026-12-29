# @memberjunction/dashboards-core

## 6.3.0-edge.7

### Minor Changes

- d760c66: Add namespace-aware Dashboard Widget Picker and Dashboard Studio Left-Rail Palette (`<mj-widget-namespace-browser>`) with Option A hierarchical `/` namespace tree sidebar, Option B responsive drill-down fallback below 640px, `MJ: Applications`-derived root icons/colors/descriptions, `UserInfoEngine`-persisted grouping/pinned/recent preferences, and zero-migration hybrid semantic search via a new `Components Search` EntityDocument (`gte-small (Local)`).

### Patch Changes

- 1e799b1: Extract pure-TypeScript L0 packages `@memberjunction/dashboards-core` (Card Grid + Golden Layout config models, role-layout priority resolution, user override merging, part-type registry, and optional `./golden-layout-dom` host) and `@memberjunction/mj-livekit-core` (MemberJunction `RealtimeBridge` token minting, agent room session lifecycle, roster management, recording egress controls, agent catalog, and turn-state polling). Harden `@memberjunction/livekit-room-core` with runtime environment guards for React Native / Hermes / Node, and refactor `@memberjunction/ng-dashboard-viewer` and `@memberjunction/ng-mj-livekit-room` into thin Angular wrappers delegating to the L0 runtimes.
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
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [e2c3f43]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [65c2745]
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/interactive-component-types@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
