---
"@memberjunction/ng-shared": patch
"@memberjunction/ng-explorer-core": patch
---

Add the remaining five typed hooks for embedded apps (Related to #7805), keeping all default behaviors unchanged:

- **`ServerConnectivityService.DisconnectGraceMs`** (`ng-explorer-core`): Optional grace period in milliseconds (default `0`, immediate) before emitting `false` on `IsConnected$`. Repeated `'disconnected'` samples do not reset the pending timer, and recovery, `Stop()`, or `ngOnDestroy()` cancels it.
- **Cancelable `BeforeNavigate$` guard** (`ng-shared`, `ng-explorer-core`): Synchronous typed `BeforeNavigateEvent` / `BeforeNavigateTarget` stream wired into all 10 `NavigationService.Open*` methods (firing once per call) and direct shell click paths (`user-menu`, `mobile-nav`, `nav-bar` new-tab, and `logo`) via `CheckBeforeNavigate`.
- **Extended `ShellChromeFlags`** (`ng-explorer-core`): Narrow-only, backward-compatible `activity`, `mobileNavActions`, `tabStrip`, and `appConfigure` flags (all default `true`), removing hidden chrome from the DOM with `@if` and gating `<mj-app-switcher [ShowConfigure]>`.
- **`shiftClickOpensNewTab` flag** (`ng-shared`, `ng-explorer-core`): Narrow-only `ShellChromeFlags.shiftClickOpensNewTab` (default `true`) synced to `NavigationService.ShiftClickOpensNewTab`, with `protected shouldForceNewTab(options)` still honoring explicit `options.forceNewTab`.
- **Clickable, accessible header logo** (`ng-explorer-core`): Converts `.mj-logo` into a `<button type="button">` with dynamic `LogoAriaLabel`, design-token `:focus-visible` styling, cancelable `@Output() LogoClicked`, and `BeforeNavigate$` (`Kind: 'logo'`) check before opening the active app's default nav item.
