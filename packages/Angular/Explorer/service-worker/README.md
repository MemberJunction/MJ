# @memberjunction/ng-explorer-service-worker

Service worker app-shell pre-cache, unified `UpdateHostAdapter` integration, multi-window-safe shell host adapters, and update-notification toast UI for MJ Explorer and custom shells (Web, Electron Desktop, Mobile).

## What this package gives you

- **`ngsw-config.json`** shipped at the package root — pre-tuned cache strategy (app-shell, lazy assets, GraphQL exclusions) that updates with package upgrades.
- **`MJServiceWorkerModule.ForRoot({ enabled })`** (`forRoot` alias preserved) — wraps `ServiceWorkerModule.register(...)` with deferred registration so the SW doesn't compete with initial boot for bandwidth.
- **`UPDATE_HOST_ADAPTER` & `SwUpdateHostAdapter`** — Angular DI seam implementing `UpdateHostAdapter` from `@memberjunction/interactive-component-types` with validated state transitions, singleflight `checkForUpdates()`, SemVer minimum-version enforcement (`'store-upgrade-required'`), structured `UpdateErrorDescriptor` recovery, and `inject(DOCUMENT)` multi-window isolation.
- **Swappable Shell Host Adapters** — `SHELL_NOTIFICATION_HOST_ADAPTER`, `SHELL_DEEP_LINK_HOST_ADAPTER`, and `SHELL_WINDOW_HOST_ADAPTER` with `inject(DOCUMENT)` browser defaults that Desktop (Electron) and Mobile shells can override without forking Explorer.
- **`UpdateNotificationService`** — RxJS facade over `UPDATE_HOST_ADAPTER` exposing `UpdateState$`, `CurrentUpdateState`, and 100% backward-compatible `UpdateAvailable$` / `ApplyUpdate()` / `DismissForSession()` / `CheckForUpdate()` APIs (with `@deprecated` camelCase aliases).
- **`<mj-update-notification>`** — standalone `@if`-based toast component composing `<mj-surface>` and `<mj-badge>` from `@memberjunction/ui-primitives-core/angular` with distinct `'ready-to-apply'` (dismissible) vs `'store-upgrade-required'` (non-dismissible) states, semantic `--mj-*` design tokens, `OnPush` change detection, and `-webkit-app-region: no-drag` on interactive controls.

If you're using `@memberjunction/ng-explorer-app`, `MJExplorerAppModule.ForRoot(environment)` already wires this up internally.

## Unified Update & Shell Adapter Architecture

### Web Explorer (Default)

No additional DI configuration is required. `UPDATE_HOST_ADAPTER` defaults to `SwUpdateHostAdapter`, and `SHELL_*_HOST_ADAPTER` tokens default to `inject(DOCUMENT)`-backed browser adapters.

To enforce a minimum supported client version or supply a release-notes URL in Web Explorer, provide `UPDATE_HOST_ADAPTER_CONFIG`:

```typescript
import { UPDATE_HOST_ADAPTER_CONFIG } from '@memberjunction/ng-explorer-service-worker';

providers: [
    {
        provide: UPDATE_HOST_ADAPTER_CONFIG,
        useValue: {
            currentVersion: environment.appVersion,
            minSupportedClientVersion: '6.3.0',
            releaseNotesUrl: 'https://releases.memberjunction.org',
        },
    },
];
```

### Desktop (Electron) & Mobile Shells

Provide platform-specific adapters in your shell's root providers without modifying Explorer components:

```typescript
import {
    SHELL_DEEP_LINK_HOST_ADAPTER,
    SHELL_NOTIFICATION_HOST_ADAPTER,
    SHELL_WINDOW_HOST_ADAPTER,
    UPDATE_HOST_ADAPTER,
} from '@memberjunction/ng-explorer-service-worker';

providers: [
    { provide: UPDATE_HOST_ADAPTER, useClass: DesktopUpdateHostAdapter },
    { provide: SHELL_NOTIFICATION_HOST_ADAPTER, useClass: DesktopNotificationHostAdapter },
    { provide: SHELL_DEEP_LINK_HOST_ADAPTER, useClass: DesktopDeepLinkHostAdapter },
    { provide: SHELL_WINDOW_HOST_ADAPTER, useClass: DesktopWindowHostAdapter },
];
```

> **Note on contract types:** Import `UpdateHostAdapter`, `UpdateStateSnapshot`, `UpdateStatus`, `UpdateErrorDescriptor`, and transition validators directly from `@memberjunction/interactive-component-types`. This package does not re-export external package symbols.

## Consumer setup

For a typical MJ Explorer-style app, edit two files:

### 1. `angular.json` — point the SW config at our shipped file

```json
{
  "projects": {
    "your-app": {
      "architect": {
        "build": {
          "configurations": {
            "production": {
              "serviceWorker": "node_modules/@memberjunction/ng-explorer-service-worker/ngsw-config.json"
            }
          }
        }
      }
    }
  }
}
```

### 2. `environment.ts` — opt-in kill switch

```typescript
export const environment = {
    production: true,
    enableServiceWorker: true,    // master kill switch — turn off in an emergency
    // ...
};
```

`MJExplorerAppModule.ForRoot(environment)` reads `environment.enableServiceWorker` and turns the SW on when (and only when) `production && enableServiceWorker` are both true.

If you skip the `angular.json` edit, no `ngsw-worker.js` is built and the runtime registration silently no-ops. App behaves as before.

## Optional consumer enhancements

### Backport for older versions: build-time SW cache-shape gate

MJExplorer ships this build-time defense automatically. If you maintain a custom Explorer host, add to your app's `package.json` scripts:

```json
{
  "scripts": {
    "postbuild": "node node_modules/@memberjunction/ng-explorer-service-worker/scripts/verify-sw-cache-shape.js dist/<your-app-name>/browser"
  }
}
```

Replace `<your-app-name>` with your Angular `outputPath`. The script exits `0` when every root-level `.js` and `.css` file matches a known prefix (`main-`, `polyfills-`, `chunk-`, `styles-`) and ignores SW infrastructure files (`ngsw-worker.js`, `ngsw.json`, `safety-worker.js`, `worker-basic.min.js`).

## Manual wiring (non-Explorer apps)

```typescript
import { MJServiceWorkerModule } from '@memberjunction/ng-explorer-service-worker';

@NgModule({
    imports: [
        MJServiceWorkerModule.ForRoot({
            enabled: environment.production && environment.enableServiceWorker
        })
    ]
})
export class AppModule {}
```

And drop the toast somewhere in your shell template:

```html
<mj-update-notification />
```

## How update notifications work

1. `UpdateNotificationService` subscribes to `UPDATE_HOST_ADAPTER` (defaulting to `SwUpdateHostAdapter`).
2. When a new version is detected and ready, `SwUpdateHostAdapter` validates transitions via `ValidateUpdateTransition` (`idle -> checking -> downloading -> ready-to-apply`) and notifies subscribers.
3. If `currentVersion < minSupportedClientVersion` (checked deterministically via `CompareSemVer`), the adapter enters `'store-upgrade-required'`.
4. `UpdateNotificationService` emits `UpdateState$` and flips `UpdateAvailable$` to `true`.
5. `<mj-update-notification>` renders either the dismissible `'ready-to-apply'` toast (**Reload now** / **Later**) or the non-dismissible `'store-upgrade-required'` prompt (**Update now**).
6. **Reload now** calls `ApplyUpdate()`, activating the SW update and reloading via `inject(DOCUMENT).defaultView?.location.reload()` (or the configured reload seam).
7. **Later** dismisses optional updates strictly in memory for the current session; `'store-upgrade-required'` cannot be dismissed.

## Customization

To override the cache strategy for your app, copy `ngsw-config.json` into your repo and point `angular.json` at the local copy.

## Ops runbook

See `docs/operations/SERVICE_WORKER_RUNBOOK.md` in the MJ repo for kill-switch procedures, cache invalidation, and rollback playbook.
