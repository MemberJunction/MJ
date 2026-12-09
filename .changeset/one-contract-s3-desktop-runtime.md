---
"@memberjunction/desktop-app": patch
---

Add the Electron main-process IPC router (`RegisterDesktopIpcHandlers`), dynamically bound `electron-main.ts` and `electron-preload.ts` runtime entrypoints, and cross-platform `scripts/launch-electron.mjs` launcher with strict payload validation, offline `app://mj-libs` SRI asset protocol registration, and `#5257` opaque-origin iframe preload exclusion.
