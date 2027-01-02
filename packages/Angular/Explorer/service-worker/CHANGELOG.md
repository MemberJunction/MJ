# @memberjunction/ng-explorer-service-worker

## 6.3.0-edge.9

### Patch Changes

- @memberjunction/interactive-component-types@6.3.0-edge.9
- @memberjunction/ui-primitives-core@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- 7d98275: Migrate all 102 legacy `mjUILayer` declarations (`runtime`, `widgets`, `surface`, `shell`) to the canonical `L0`–`L5` framework-suffix taxonomy (`L0`, `L1`, `L1A`, `L1R`, `L1RN`, `L2`, `L2A`, `L3`, `L3A`, `L4A`, `L5A`, `L5R`) based on an explicit dependency and source-import audit (`scripts/audit-ui-layers.mjs` + `plans/archive/UI_LAYER_MIGRATION_TABLE.md`). Adds per-subpath `mjUILayerExports` to `@memberjunction/ui-primitives-core` and updates `UI_LAYERING_GUIDE.md`, `CLAUDE.md`, `AGENTS.md`, and Angular nested guides.
- Updated dependencies [e1a17be]
- Updated dependencies [5460078]
- Updated dependencies [be9072d]
- Updated dependencies [7d98275]
  - @memberjunction/ui-primitives-core@6.3.0-edge.8
  - @memberjunction/interactive-component-types@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- 80eec02: Add generic Browser + Desktop OS notifications primitive, permission UX, `PushEnabled` channel controls, and Web Push Service Worker handlers:
  - **`@memberjunction/ng-notifications`**: Introduce `OSNotificationService` implementing the L0 `IOSNotificationHostAdapter` contract with automatic host selection across Electron (`window.mjDesktopBridge.Notifications`), Browser Web Notifications + Service Worker `showNotification` + App Badging API, and unsupported/SSR no-op fallback. Enforce unfocused-only dispatch gating (preventing duplicate in-app toast + OS banner spam while the tab is focused unless `ForceOS: true`), persist opt-in/pause and banner dismissal via `UserInfoEngine.Instance` (`MJ: User Settings`), bridge `MJNotificationService` server pushes to unfocused OS banners, add `SubscribeWebPush(vapidPublicKey)` persisting `WebPush` subscriptions to `MJ: User Push Devices`, and ship the standalone `<mj-os-notification-permission-banner>` component (`banner` and `settings` modes).
  - **`@memberjunction/ng-explorer-core`**: Embed `<mj-os-notification-permission-banner Mode="banner">` in the Notification Bell popover (never cold-prompting on load), sync unread notification counts to OS dock/app-icon badges in `ShellComponent`, route OS notification click deep links via `NavigateToOSNotificationDeepLink` through `NavigationService`, and include the `Push` channel in profile notification switches.
  - **`@memberjunction/ng-explorer-settings`**: Embed `<mj-os-notification-permission-banner Mode="settings">` in `NotificationPreferencesComponent` showing exact permission status (`Not enabled` / `Enabled` / `Paused` / `Blocked in browser settings`) and expose the per-type `Push` (`PushEnabled`) delivery channel toggle alongside `In-App`, `Email`, `SMS`, and `Chat Apps`.
  - **`@memberjunction/ng-explorer-service-worker`**: Add strongly-typed `push` and `notificationclick` Service Worker handlers (`ParseWebPushPayload`, `ResolveSafeServiceWorkerTargetUrl`, `HandleServiceWorkerPushEvent`, `HandleServiceWorkerNotificationClickEvent`, `RegisterWebPushServiceWorkerListeners`), composable `mj-push-sw.js` entry script, and `AdaptOSNotificationHostToShell` bridge.
  - **`@memberjunction/ng-conversations`**: Remove the duplicate unwired `notification.service.ts` and update `ConversationListComponent` to dismiss conversation OS notifications via `OSNotificationService`.

- Updated dependencies [ab2d896]
- Updated dependencies [bdedecb]
- Updated dependencies [aaa781e]
  - @memberjunction/interactive-component-types@6.3.0-edge.7
  - @memberjunction/ui-primitives-core@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- Updated dependencies [77c7987]
  - @memberjunction/ui-primitives-core@6.3.0-edge.6
  - @memberjunction/interactive-component-types@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- Updated dependencies [8d98e72]
- Updated dependencies [8bd7a1d]
- Updated dependencies [529da2b]
  - @memberjunction/ui-primitives-core@6.3.0-edge.5
  - @memberjunction/interactive-component-types@6.3.0-edge.5

## 6.3.0-edge.4

### Patch Changes

- Updated dependencies [eb13b92]
- Updated dependencies [bf49056]
- Updated dependencies [51ad63a]
  - @memberjunction/ui-primitives-core@6.3.0-edge.4
  - @memberjunction/interactive-component-types@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- e466bea: Add unified `UpdateHostAdapter` integration (`SwUpdateHostAdapter`), multi-window-safe `inject(DOCUMENT)` refactoring, swappable `SHELL_*_HOST_ADAPTER` DI tokens, SemVer minimum-version enforcement (`'store-upgrade-required'`), and updated `UpdateNotificationService` / `UpdateNotificationComponent` UX while preserving full backward compatibility.
- c9251cb: Adopt standalone `@memberjunction/ui-primitives-core/angular` primitives (`<mj-surface>`, `<mj-card>`, `<mj-stat-tile>`, `<mj-badge>`, `<mj-row>`, `<mj-icon>`) across Core Home KPI strip and default widgets, Dashboard Browser & Dashboard Card, and `UpdateNotificationComponent`, and fix `kbd.search-input-shortcut` Light-mode WCAG 2.1 AA contrast (`--mj-text-secondary` on `--mj-bg-surface-sunken`).
- Updated dependencies [839ee11]
- Updated dependencies [ac297da]
- Updated dependencies [ab313db]
- Updated dependencies [59ab658]
- Updated dependencies [70f63ab]
- Updated dependencies [7f9fcb8]
  - @memberjunction/ui-primitives-core@6.3.0-edge.3
  - @memberjunction/interactive-component-types@6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- 81a62ec: Adds `@memberjunction/ng-public-host`, which serves public pages from Open Apps at `/p/<slug>` before sign-in, and `StartExplorer()` in the new `@memberjunction/ng-explorer-app/bootstrap` entry. A host's `main.ts` now only calls `StartExplorer()`: a path under `/p/` starts the public host, which loads only the page, and every other path starts Explorer as before. Start-up changes now reach a host with a package update. For a wrong address the public host shows the nearest error page an installed app ships, or its own. Public pages extend `BasePublicPage` and use `PublicPageContext` for the brand, MJAPI URLs, the sign-in link and `ShowNotFound()`. Explorer's service worker no longer answers `/p/` addresses, so the web host always receives them and can serve each page's own HTML file.

## 6.3.0-edge.1

### Patch Changes

- 7231715: Add cross-tab `SharedWorker` kernel (`SharedTabKernelClient`, `SharedTabKernelHost`, `SharedTabKernelStorageProvider`) multiplexing a single origin `graphql-ws` WebSocket across open tabs for `cacheInvalidation`, per-session `PushStatusUpdates`, generic `Subscribe`, sequence catch-up, and single-flight JWT refresh sync, alongside a shared Worker L1 `RunView`/`RunViews` coalescing cache and single-owner IndexedDB L1 + write deduplication layer with automatic `BroadcastChannel` + Web Locks fallback when `SharedWorker` is unavailable. Wire the worker into `MJExplorer`, update service-worker `ngsw-config.json` and `verify-sw-cache-shape.js` for `worker-*.js` bundles, and add `performance-benchmark.PB22`.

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

- cc2dea9: Add service worker app-shell pre-cache for MJExplorer-style apps via new shipped package `@memberjunction/ng-explorer-service-worker`. Targets ~700ms perceived warm-load improvement by serving the JS/CSS/HTML shell from a local cache on subsequent visits.

  **New package** `@memberjunction/ng-explorer-service-worker`:
  - `MJServiceWorkerModule.forRoot({ enabled, pollIntervalMs })` wraps `ServiceWorkerModule.register` with `registerWhenStable:30000`.
  - `UpdateNotificationService` — RxJS wrapper around `SwUpdate.versionUpdates`. Auto-polls every 15 minutes (default) while the tab is visible; suspends polling when hidden; fires an immediate check when the tab regains visibility. Exposes `window.__mjUpdateNotificationService__` debug hook for ops/QA console use.
  - `<mj-update-notification>` standalone toast — slide-up entrance, pulsing brand-tinted icon, two-line title/subtitle, "Reload now" + "Later" + × close. All MJ design tokens, `prefers-reduced-motion` aware.
  - `ngsw-config.json` shipped at the package root — pre-tuned (app-shell prefetch, lazy assets, GraphQL/auth/MSAL exclusions). Cache strategy updates flow to consumers via `npm update`.

  **Wired into `@memberjunction/ng-explorer-app`**: `MJExplorerAppModule.forRoot(environment)` now internally calls `MJServiceWorkerModule.forRoot({ enabled: production && enableServiceWorker })` and renders `<mj-update-notification />` in the shell. Consumers get SW + UI transparently — no `app.module.ts` / `app.component.ts` edits required. Adds `@memberjunction/ng-explorer-service-worker` as a regular dep (transitively pulls in `@angular/service-worker`).

  **Typed kill switch**: `enableServiceWorker?: boolean` added to `MJEnvironmentConfig` in `@memberjunction/ng-bootstrap` with JSDoc. When false (default) or `production: false`, no SW is registered — app behaves exactly as today. Combined gate is `production && enableServiceWorker`.

  **Consumer enablement (two opt-in edits, both required)**:
  1. `angular.json` production config: `"serviceWorker": "../../node_modules/@memberjunction/ng-explorer-service-worker/ngsw-config.json"`
  2. `environment.ts`: `enableServiceWorker: true`

  Either omitted = no SW. No code changes required in MJExplorer or any downstream consumer.

  **Safety**: Single-line kill switch in `environment.ts` plus removal of the `serviceWorker` line from `angular.json` fully disables the system. Worst-case incident response is one config flip + redeploy. Failure mode is bounded — users see the previous working version until reload.

  **Verified end-to-end locally** across multiple successive prod-build cycles: SW registration, asset caching, manifest detection on tab refocus, manual `checkForUpdate()` from console, downloaded-version waiting state, reload-to-activate, wipe-and-reinstall recovery. 11 unit tests cover the service. See plan doc `plans/service-worker-app-shell.md` for design rationale, mermaid diagrams, and honest pros/cons review.

  Remaining work (post-merge, tracked in plan doc): ops runbook, cross-browser smoke (Safari iOS, Firefox, Edge), staged production rollout, copy cleanup of `(test build #N)` markers left in toast text from verification cycles.

- 0e3365f: Unify the theme storage system to a single localStorage key (`mj-theme`) and eliminate the brief light-mode flash dark-mode users saw on every page load.

  **Root cause of the original flash:** the inline pre-paint script in `index.html` correctly set `data-theme` on first paint based on the user's preference, but `MJExplorerAppComponent.applyLoginTheme()` then ran during Angular bootstrap and re-read a _different_ localStorage key (`'mj-login-theme'`), overriding the script's correct decision before `ThemeService` eventually overrode it back. Result: visible flash on every reload.

  **Fix:** all three theme-aware paths now read/write the same `mj-theme` key.

  `@memberjunction/ng-shared-generic`:
  - `ThemeService.applyBaseThemeAttribute()` mirrors the resolved base theme (`light` or `dark`) to `localStorage['mj-theme']` on every theme application — including initial load from server preference, manual `SetTheme()` calls, and OS-change responses for `'system'` preference. The mirrored value is the _resolved_ base, so the inline pre-paint script can apply the right theme synchronously without needing to read server preference or evaluate `'system'`.
  - `ThemeService.Reset()` deliberately preserves the key (commented why) so the login screen retains the correct theme through logout.

  `@memberjunction/ng-auth-services`:
  - `MJExplorerAuthBase.preservedLocalStorageKeys` now contains `'mj-theme'` (was `'mj-login-theme'`) so the unified key survives logout.

  `@memberjunction/ng-explorer-app`:
  - `MJExplorerAppComponent.THEME_STORAGE_KEY` changed from `'mj-login-theme'` to `'mj-theme'`. The login-screen toggle (`ToggleTheme()`) now writes the unified key. `applyLoginTheme()` reads the unified key with the same lookup the inline script uses, so Angular bootstrap doesn't override the script's decision.

  `@memberjunction/ng-explorer-service-worker`:
  - README backport snippet updated to read only `mj-theme`.

  **Migration impact:** Users with `mj-theme` already populated (most logged-in users after the previous Option B work) see zero impact and instant correct theme on every reload. Users with only the legacy `mj-login-theme` from older versions see one flash on their first visit after this lands; `ThemeService` then writes `mj-theme` on next theme application and they're flash-free forever after. The legacy fallback read was deliberately dropped for code simplicity — the one-time migration flash is an acceptable cost.

  Verified end-to-end via Playwright in a logged-in browser session against a production build: `data-theme` is correctly set at `DOMContentLoaded` and stays consistent through Angular bootstrap. No flash observed. Logout/preserve unit tests in `@memberjunction/ng-auth-services` updated and all 5 pass.
