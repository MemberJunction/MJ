---
"@memberjunction/desktop-app": patch
"@memberjunction/ng-auth-services": patch
"@memberjunction/ng-explorer-core": patch
---

Build the native Electron desktop shell with a bundled Angular 21 L3 renderer served locally over `app://mj-shell`, mounting `@memberjunction/ng-conversations`, `@memberjunction/ng-dashboard-viewer`, `@memberjunction/ng-entity-viewer`, `@memberjunction/ng-artifacts`, and `@memberjunction/ng-mj-livekit-room`. Adds native OS application menus (`Menu.setApplicationMenu`), real generated template tray PNG icons, frameless window controls, `DesktopBridgeService` + `safeStorage` auth delegation in `@memberjunction/ng-auth-services`, `DesktopShellIntegrationService` in `@memberjunction/ng-explorer-core`, multi-window dashboard tear-off (`#/tearoff/dashboard/:id`), `mj://app/:slug` deep links, and `app://mj-shell/offline.html` fallback.
