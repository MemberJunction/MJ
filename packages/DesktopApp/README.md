# @memberjunction/desktop-app

Native Desktop Electron shell package (`packages/DesktopApp`, private, BUSL-1.1) for Windows, macOS, and Linux.

## Architecture

`@memberjunction/desktop-app` isolates Electron runtime APIs behind clean, strongly typed host interfaces (`src/contracts/electron-host.ts`) so production Electron wiring and headless Linux/macOS/Windows CI Vitest suites execute identical business logic with zero `any`, zero lazy `unknown`, zero `localStorage`, and zero native Electron binary downloads during CI runs.

### Modules

| Module | Purpose |
|---|---|
| `src/contracts/electron-host.ts` | Strongly typed host contracts (`ElectronAppHost`, `ElectronBrowserWindow`, `ElectronScreenHost`, `ElectronProtocolHost`, `ElectronSafeStorageHost`, `ElectronGlobalShortcutHost`, `ElectronTrayHost`, `ElectronNotificationFactory`, `ElectronAutoUpdaterHost`, `ElectronIpcMainHost`, `ElectronIpcRendererHost`, `ElectronContextBridgeHost`, `DesktopStateStore`). |
| `src/main/local-asset-protocol.ts` | Offline `app://` custom protocol handler serving packaged `@memberjunction/ui-primitives-core` `tokens.css` & `primitives.css`, React 19, Babel Standalone, and approved P7 assets with zero public CDN requests, path-traversal blocking, and fail-closed Gate G10 SRI digest verification. |
| `src/preload/desktop-preload-bridge.ts` | Frozen, context-isolated `contextBridge` API (`window.mjDesktopBridge`) limited strictly to allowlisted IPC channels (`DESKTOP_IPC_CHANNELS`), verifying `#5257` opaque-origin iframe sandbox isolation (`sandbox="allow-scripts"`) with zero Node/IPC leakage. |
| `src/adapters/keychain-auth-adapter.ts` | `ShellAuthAdapter` (`KeychainAuthAdapter`) persisting OAuth 2.0 PKCE S256 sessions exclusively via Electron `safeStorage` OS keychain encryption (zero `localStorage`, fails closed when encryption is unavailable). |
| `src/adapters/electron-update-host-adapter.ts` | `UpdateHostAdapter` (`ElectronUpdateHostAdapter`, `platform: 'desktop'`) bridging `electron-updater` background staging, SemVer `minSupportedClientVersion` policy enforcement, one-click `'Update ready · Restart'` titlebar pill (`QuitAndInstall()`), and full workspace window/Chat/Dashboard snapshot & restore across relaunch. |
| `src/main/notifications-and-deeplinks.ts` | `DesktopNotificationManager` (OS notifications with action buttons, unread badge counting, Do Not Disturb awareness) and `DesktopDeepLinkRouter` (`mj://chat/:id`, `mj://dashboard/:id`, `mj://record/:entity/:id`, `mj://approval/:id`). |
| `src/main/tray-and-pinned-widgets.ts` | `DesktopTrayController` (macOS Menu Bar / Windows-Linux System Tray Card Grid popover with `surfaceKind: 'tray'`) and `PinnedDesktopWidgetsManager` (Tier 1 Pinned Desktop Widgets with `surfaceKind: 'desktop-widget'`, `wallpaper`/`floating-hud` pin modes, multi-display persistence, disconnected-display clamping, and upward `RecordOpenRequested` routing). |
| `src/main/desktop-app-shell.ts` | `DesktopAppShell` orchestrator + `DesktopShortcutManager` (`Option+Space` / `Alt+Space` global Chat + Realtime Voice summon), Card Grid Dashboard tear-off windows, and Data Explorer record routing. |
| `src/renderer/desktop-shell-host.ts` | Typed `<mj-desktop-app />` shell host config, titlebar pill state helpers, and prototype-safe `SafeHasOwnProperty` guard. |
| `src/renderer/desktop-preview.html` | Interactive standalone preview harness using real `tokens.css` and `primitives.css` semantic `--mj-*` tokens across custom drag/no-drag titlebar, Chat/Dashboards/Explorer navigation, Tray popover, and Tier 1 Pinned Desktop Widget frame. |

## Verification

```bash
pnpm --filter @memberjunction/desktop-app build
pnpm --filter @memberjunction/desktop-app test
```
