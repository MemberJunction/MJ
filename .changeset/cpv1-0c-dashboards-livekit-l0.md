---
"@memberjunction/dashboards-core": patch
"@memberjunction/ng-dashboard-viewer": patch
"@memberjunction/livekit-room-core": patch
"@memberjunction/mj-livekit-core": patch
"@memberjunction/ng-mj-livekit-room": patch
"@memberjunction/global": patch
---

Extract pure-TypeScript L0 packages `@memberjunction/dashboards-core` (Card Grid + Golden Layout config models, role-layout priority resolution, user override merging, part-type registry, and optional `./golden-layout-dom` host) and `@memberjunction/mj-livekit-core` (MemberJunction `RealtimeBridge` token minting, agent room session lifecycle, roster management, recording egress controls, agent catalog, and turn-state polling). Harden `@memberjunction/livekit-room-core` with runtime environment guards for React Native / Hermes / Node, and refactor `@memberjunction/ng-dashboard-viewer` and `@memberjunction/ng-mj-livekit-room` into thin Angular wrappers delegating to the L0 runtimes.
