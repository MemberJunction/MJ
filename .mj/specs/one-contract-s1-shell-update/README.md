# One Contract — Wave S1 Shell Update & Multi-Window Seams (`one-contract-s1-shell-update`)

**Package:** `@memberjunction/ng-explorer-service-worker` (`packages/Angular/Explorer/service-worker`)  
**Scope:** Wave S1 Slice 2 (`P18` Web Adapter, Multi-Window `inject(DOCUMENT)` Safety, Shell Host Adapter Seams)  
**Contract Dependency:** `@memberjunction/interactive-component-types@6.3.0-edge.2`

---

## 1. Purpose & Architectural Invariants

Wave S1 replaces direct Angular `SwUpdate` and bare global `document`/`window` coupling inside Explorer's update-notification stack with injectable host adapter contracts so Web, Desktop (Electron), and Mobile (Expo / React Native) shells share one Explorer codebase without forks.

### Non-Negotiable Rules

1. **Zero Cross-Package Re-Exports**: `@memberjunction/ng-explorer-service-worker` exports only symbols defined locally. Consumers import `UpdateHostAdapter`, `UpdateStateSnapshot`, `UpdateStatus`, and `UpdateErrorDescriptor` directly from `@memberjunction/interactive-component-types`.
2. **Multi-Window Safety via `inject(DOCUMENT)`**: Every browser DOM, `location.reload()`, `window.open()`, and `visibilitychange` touchpoint flows through Angular's `inject(DOCUMENT)` token rather than bare globals, isolating multi-window Electron/browser hosts.
3. **Zero `any`, Zero Lazy `unknown`, Zero `localStorage`**: Session dismissal state stays strictly in memory on `UpdateNotificationService`, debug handles use typed `Window` augmentation on `DOCUMENT.defaultView`, and all styling uses semantic `--mj-*` CSS design tokens.
4. **100% Backward Compatibility**: Existing `UpdateNotificationService` and `UpdateNotificationComponent` PascalCase members and `@deprecated` camelCase aliases (`updateAvailable$`, `isUpdateAvailable`, `isServiceWorkerEnabled`, `lastVersionEvent`, `applyUpdate()`, `dismissForSession()`, `checkForUpdate()`, `startAutoCheck()`, `stopAutoCheck()`) continue working identically.

---

## 2. Architecture & DI Contracts

### 2.1 `UPDATE_HOST_ADAPTER` & `UPDATE_HOST_ADAPTER_CONFIG`

- **`UPDATE_HOST_ADAPTER`** (`InjectionToken<UpdateHostAdapter>`): Root-provided token defaulting to `SwUpdateHostAdapter`. Desktop and Mobile shells override this token in their root providers.
- **`UPDATE_HOST_ADAPTER_CONFIG`** (`InjectionToken<UpdateHostAdapterConfig>`): Optional policy and test-seam config (`currentVersion`, `minSupportedClientVersion`, `releaseNotesUrl`, `reloadHandler`).

### 2.2 `SwUpdateHostAdapter`

Implements `UpdateHostAdapter` (`platform = 'web'`) on top of optional `SwUpdate` and `inject(DOCUMENT)`:

- **Validated State Machine**: Every transition (`idle -> checking -> downloading -> ready-to-apply -> idle` and `store-upgrade-required`) is validated with `ValidateUpdateTransition()` from `@memberjunction/interactive-component-types`.
- **Singleflight Coalescing**: Concurrent `checkForUpdates()` calls share one in-flight promise until settlement.
- **Deterministic SemVer Policy**: `ParseSemVer`, `CompareSemVer`, and `IsVersionBelowMinimum` enforce `currentVersion < minSupportedClientVersion` (including prerelease tags like `6.3.0-edge.2`), transitioning to non-dismissible `'store-upgrade-required'`.
- **Structured Error Recovery**: Network, offline, download-installation, and unrecoverable SW failures recover cleanly to `'idle'` with a typed `UpdateErrorDescriptor` (`code`, `message`, `recoverable`, `timestamp`) instead of throwing unhandled rejections.
- **Injectable Reload Seam**: `PerformReload()` delegates to `config.reloadHandler`, `SHELL_WINDOW_HOST_ADAPTER.Reload()`, or `DOCUMENT.defaultView?.location.reload()`.
- **Idempotent Unsubscribe**: `subscribe(listener)` returns an idempotent `UpdateUnsubscribe` callback.

### 2.3 Swappable Shell Host Adapters

Defined in `src/lib/shell-host-adapters.ts` with `inject(DOCUMENT)` browser defaults:

| Token | Interface | Default Implementation | Responsibility |
|---|---|---|---|
| `SHELL_NOTIFICATION_HOST_ADAPTER` | `ShellNotificationHostAdapter` | `BrowserShellNotificationHostAdapter` | OS/shell notifications, permission requests, app badge counts |
| `SHELL_DEEP_LINK_HOST_ADAPTER` | `ShellDeepLinkHostAdapter` | `BrowserShellDeepLinkHostAdapter` | Safe external URL opening (`https:`/`http:`/relative) and deep-link subscription |
| `SHELL_WINDOW_HOST_ADAPTER` | `ShellWindowHostAdapter` | `BrowserShellWindowHostAdapter` | Per-window visibility checks, `visibilitychange` stream, `Reload()`, `Focus()` |

### 2.4 `UpdateNotificationService` & `UpdateNotificationComponent`

- **`UpdateNotificationService`** exposes `UpdateState$` (`Observable<UpdateStateSnapshot>`), `CurrentUpdateState`, `IsStoreUpgradeRequired`, `IsSessionDismissed`, and `AdapterPlatform` alongside all legacy `UpdateAvailable$` / `ApplyUpdate()` / `DismissForSession()` members.
- **`'store-upgrade-required'` Invariant**: `DismissForSession()` is a strict no-op during `'store-upgrade-required'`, and transitioning into `'store-upgrade-required'` overrides any prior optional-update session dismissal.
- **`UpdateNotificationComponent`** uses `@if` control flow to render distinct `'ready-to-apply'` (reload + dismissible) and `'store-upgrade-required'` (warning icon, `role="alert"`, CTA wired to `SHELL_DEEP_LINK_HOST_ADAPTER` / `ApplyUpdate()`, no dismiss controls) UI states, and sets `-webkit-app-region: no-drag` on the toast and interactive buttons.

---

## 3. Verification

```bash
pnpm --filter @memberjunction/ng-explorer-service-worker build
pnpm --filter @memberjunction/ng-explorer-service-worker test
```
