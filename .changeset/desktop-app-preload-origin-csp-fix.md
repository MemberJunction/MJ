---
"@memberjunction/desktop-app": patch
---

Bundle the Electron preload script as a self-contained CommonJS artifact (`dist/preload/electron-preload.cjs`) via `esbuild` so `window.mjDesktopBridge` loads cleanly under `sandbox: true`, unify the shell origin allowlist between `electron-main` and `electron-preload` (propagating `--url` dev origins via `webPreferences.additionalArguments`), harden `IsExecutedAsElectronMainEntry()` for Playwright `_electron.launch()` inspector flags, inject strict `Content-Security-Policy` headers on `app://mj-shell` responses (with externalized `desktop-preview.js`), and make preview labels brand-neutral.
