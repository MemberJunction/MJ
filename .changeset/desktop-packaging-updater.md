---
"@memberjunction/desktop-app": patch
---

Pin Electron 35, electron-builder, electron-updater, and @electron/fuses in `@memberjunction/desktop-app`; add cross-platform `electron-builder.config.mjs`, macOS hardened-runtime entitlements and env-gated notarization hook, `@electron/fuses` `afterPack` hardening, generated `.icns`/`.ico`/Linux PNG icons, packaged `app.asar` main-entry detection, auto-updater feed/workspace-restore wiring with an Angular "Update ready — Restart" banner, and the `.github/workflows/desktop-release.yml` release workflow.
