# S3-Desktop-Electron-Runtime: Main-Process IPC Router & Real Electron Bootstrap (`packages/DesktopApp`)

- **Package:** `@memberjunction/desktop-app` (`packages/DesktopApp`, `version: 6.3.0-edge.2`, `private: true`, `license: BUSL-1.1`)
- **Primary Docs:** [DesktopApp README](../../../packages/DesktopApp/README.md) · [S2-Desktop Spec](../one-contract-s2-desktop/README.md)

## Scope & Architecture

1. **Main-Process IPC Router (`src/main/ipc-router.ts`):**
   - Exports `RegisterDesktopIpcHandlers()` and strongly typed router interfaces (`DesktopIpcRouterOptions`, `DesktopIpcRouterHandle`, `DESKTOP_INVOKE_IPC_CHANNELS`, `DESKTOP_EVENT_IPC_CHANNELS`) with zero `any` and zero `as unknown` casts.
   - Wires every channel in `DESKTOP_IPC_CHANNELS` across `KeychainAuthAdapter`, `ElectronUpdateHostAdapter`, `DesktopNotificationManager`, `DesktopDeepLinkRouter`, `DesktopTrayController`, `PinnedDesktopWidgetsManager`, and `DesktopAppShell`:
     - Auth: `mj:auth:get-session`, `mj:auth:save-session`, `mj:auth:clear-session`, `mj:auth:has-session`
     - Updates: `mj:update:get-snapshot`, `mj:update:check`, `mj:update:apply`, `mj:update:state-changed` (live push)
     - Notifications: `mj:notify:show`, `mj:notify:set-badge`, `mj:notify:action-clicked` (live push)
     - Deep links: `mj:deeplink:open-external`, `mj:deeplink:received` (live push)
     - Shell & Widgets: `mj:shell:navigate`, `mj:shell:tear-off-dashboard`, `mj:shell:record-open-requested`, `mj:widget:pin-desktop`, `mj:widget:unpin-desktop`, `mj:widget:emit-intent`
   - Enforces strict runtime payload validation and fail-closed unknown/event-only channel rejection (`DesktopSecurityError`), plus idempotent `Dispose()` cleanup unregistering all handlers and update subscriptions.
2. **Real Electron Main Bootstrap (`src/main/electron-main.ts`):**
   - Dynamically binds Electron runtime modules (`app`, `BrowserWindow`, `protocol`, `safeStorage`, `ipcMain`, `Tray`, `Notification`, `globalShortcut`, `screen`, `shell`) and optional `electron-updater` behind typed `Electron*Host` interfaces without adding native `electron` to `package.json` or `pnpm-lock.yaml`.
   - Registers privileged `app://` scheme (`app://mj-libs`, `app://mj-shell`) with `LocalAssetProtocolHandler` serving `tokens.css`, `primitives.css`, and `desktop-preview.html` offline with SHA-384 SRI digests.
   - Enforces hardened `BrowserWindow` `webPreferences` (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, `allowRunningInsecureContent: false`), `setWindowOpenHandler` / `will-navigate` containment, and `ipcMain` sender-frame origin validation.
   - Supports `--url=<MJExplorerUrl>`, `--preview` (defaulting to `app://mj-shell/desktop-preview.html`), and `--capture-screenshot=<outputPath>` via `webContents.capturePage()`.
3. **Real Electron Preload Runtime (`src/preload/electron-preload.ts`):**
   - Dynamically binds Electron `contextBridge` and `ipcRenderer`, resolves `PreloadFrameContext` from `window.location`, fails closed via `AssertTrustedShellFrame` prior to module loading, and exposes the frozen `window.mjDesktopBridge` only to top-level `app://mj-shell` and `app://mj-libs` frames (never inside `#5257` opaque-origin iframes).
4. **Cross-Platform Launcher (`scripts/launch-electron.mjs` & `package.json`):**
   - `packages/DesktopApp/package.json` declares `"main": "dist/main/electron-main.js"` and `"launch": "node scripts/launch-electron.mjs"`, preserving `"private": true` with zero native Electron dependencies.
   - `scripts/launch-electron.mjs` builds `dist/` if missing, resolves `ELECTRON_BIN`, workspace `.bin/electron`, or `npx --yes electron@35`, and forwards `--url`, `--preview`, and `--capture-screenshot` across macOS, Linux, and Windows.

## Verification

```bash
pnpm --filter @memberjunction/desktop-app build
pnpm --filter @memberjunction/desktop-app test
```
