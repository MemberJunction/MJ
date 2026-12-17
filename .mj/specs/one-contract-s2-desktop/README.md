# S2-Desktop: Native Desktop Electron Shell (`packages/DesktopApp`)

- **Package:** `@memberjunction/desktop-app` (`packages/DesktopApp`, `version: 6.3.0-edge.2`, `private: true`, `license: BUSL-1.1`)
- **Primary Docs:** [DesktopApp README](../../../packages/DesktopApp/README.md) · [UI Primitives Core](../../../packages/UI/primitives-core/README.md) · [Wave S1 Shell Update](../one-contract-s1-shell-update/README.md) · [Wave S1 Sandbox](../one-contract-s1-sandbox/README.md) · [Wave S1 Libs](../one-contract-s1-libs/README.md)

## Scope & Architecture

1. **Deterministic Typed Electron Host Contracts (`AC-DESK-1`):**
   - `packages/DesktopApp` builds cleanly with `tsc` and runs all Vitest suites deterministically using injectable Electron runtime host interfaces (`src/contracts/electron-host.ts`) with zero native Electron binary downloads in CI.
   - Depends strictly on workspace contracts pinned at `6.3.0-edge.2` (`@memberjunction/interactive-component-types`, `@memberjunction/ui-primitives-core`, `@memberjunction/react-runtime`, `@memberjunction/global`).
2. **Offline `app://` P7 Assets & `#5257` Preload Sandbox Isolation (`AC-DESK-2`):**
   - `src/main/local-asset-protocol.ts` (`LocalAssetProtocolHandler`) serves packaged `tokens.css`, `primitives.css`, React 19, Babel Standalone, and approved P7 assets over `app://mj-libs` offline with zero public CDN requests, strict path-traversal rejection, and fail-closed Gate G10 SRI digest verification.
   - `src/preload/desktop-preload-bridge.ts` (`RegisterDesktopPreloadBridge`, `CreateFrozenDesktopPreloadBridge`) exposes a deeply `Object.freeze`'d `window.mjDesktopBridge` limited to allowlisted IPC channels (`DESKTOP_IPC_CHANNELS`), denying exposure to nested or opaque-origin (`origin === 'null'`) ComponentSpec iframes (`sandbox="allow-scripts"`).
3. **`safeStorage` PKCE Auth & P18 One-Click Auto-Update Restore (`AC-DESK-3`):**
   - `src/adapters/keychain-auth-adapter.ts` (`KeychainAuthAdapter`) implements `ShellAuthAdapter` (`Platform: 'desktop'`) encrypting RFC 7636 PKCE S256 sessions exclusively via Electron `safeStorage` (zero `localStorage`, fail-closed when OS keychain encryption is unavailable).
   - `src/adapters/electron-update-host-adapter.ts` (`ElectronUpdateHostAdapter`) implements `UpdateHostAdapter` (`platform: 'desktop'`) over `electron-updater` background staging, SemVer `minSupportedClientVersion` policy enforcement (`store-upgrade-required`), one-click `'Update ready · Restart'` (`QuitAndInstall()`), and workspace open-window/Chat/Dashboard state snapshot and one-shot restore across relaunch.
4. **Shortcuts, Tear-Off Dashboards, OS Notifications, `mj://` Deep Links, Tray & Pinned Widgets (`AC-DESK-4`):**
   - `src/main/desktop-app-shell.ts` (`DesktopAppShell`, `DesktopShortcutManager`) registers global `Option+Space` / `Alt+Space` quick Chat + Realtime Voice summon, manages Card Grid Dashboard multi-window tear-offs, and routes Data Explorer record intents.
   - `src/main/notifications-and-deeplinks.ts` (`DesktopNotificationManager`, `DesktopDeepLinkRouter`) delivers OS notifications with action buttons, unread badge counting, and Do Not Disturb awareness, and routes `mj://chat/:id`, `mj://dashboard/:id`, `mj://record/:entity/:id`, and `mj://approval/:id`.
   - `src/main/tray-and-pinned-widgets.ts` (`DesktopTrayController`, `PinnedDesktopWidgetsManager`) manages the Tray Card Grid popover (`surfaceKind: 'tray'`) and Tier 1 Pinned Desktop Widgets (`surfaceKind: 'desktop-widget'`, `wallpaper` / `floating-hud` pin modes, multi-display persistence + disconnected monitor clamping, upward `RecordOpenRequested` routing).
5. **Interactive Preview Harness & Compliance (`AC-DESK-5`, `AC-DESK-6`):**
   - `src/renderer/desktop-shell-host.ts` and `src/renderer/desktop-preview.html` render the custom drag/no-drag titlebar with the one-click `'Update ready · Restart'` pill, Chat/Dashboards/Explorer navigation, Tray popover, and Pinned Desktop Widget frame using real `tokens.css` and `primitives.css` semantic `--mj-*` tokens.
   - Zero `any`, zero lazy `unknown`, zero `localStorage`, zero hardcoded colors, and zero legacy trademarks.

## Verification

```bash
pnpm --filter @memberjunction/desktop-app build
pnpm --filter @memberjunction/desktop-app test
```
