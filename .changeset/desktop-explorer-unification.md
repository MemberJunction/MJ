---
"@memberjunction/server": patch
"@memberjunction/ng-auth-services": patch
"@memberjunction/ng-explorer-core": patch
"@memberjunction/ng-explorer-app": patch
"@memberjunction/desktop-app": patch
---

Unify MemberJunction Desktop and MJ Explorer under Option C (Hybrid Dual-Mode):

- **MJServer:** Expose optional, validated `ExplorerUrl` / `explorerUrl` from `MJ_EXPLORER_URL` in `GET /auth/login-screen` and `GET /client-version-policy`.
- **DesktopApp:** Add `WorkspaceRegistry` with per-workspace isolated session partitions (`persist:ws-<hash>`), dynamic per-window origin allowlists, navigation lockdown (`setWindowOpenHandler`, `will-navigate`), `offline.html` fallback on load failures, `1500ms` handshake fallback titlebar for older Explorers, generalized `Shell.TearOffUrl` sharing the workspace `SharedWorker`, Explorer-native OS menu & context menu, macOS `TrafficLightPosition` + Windows/Linux `titleBarOverlay` theme sync, `mj://open/<webPath>` deep links, multi-display clamped window bounds, multi-workspace connect screen, and optional `MJ_DESKTOP_BUNDLED_EXPLORER_DIR` packaging hook. Retire the divergent custom workspace renderer (`desktop-workspace`, `desktop-titlebar`, `class-registrations.ts`) and 21 redundant workspace dependencies, reducing `dist/renderer` from 136 MB to 17 MB.
- **ng-auth-services:** Extend the optional desktop bridge contract and add `DesktopKeychainAuthService` for OIDC/PKCE OS Keychain (`safeStorage`) vs. isolated session-partition auth strategy.
- **ng-explorer-core & ng-explorer-app:** Wire `DesktopShellIntegrationService` and new `DesktopCompanionSyncService` into `ShellComponent` (draggable unified header with platform insets, native update-ready pill, deep links, menu actions, tear-off window mode, companion sync, and `BaseUserMenu` workspace items), and suppress web Service Worker update toasts when hosted inside Electron.
