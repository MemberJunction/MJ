---
"@memberjunction/mobile-app": patch
---

Reduce `@memberjunction/mobile-app` Hermes `.hbc` bundles from 30.2 MB to 11.4 MB per platform (ADR-3) by moving `@babel/standalone` and heavy visualization/spreadsheet/date libraries out of the main Hermes entry into lazy `DomComponentHost` WebView assets, replacing `prismjs` with a zero-dependency syntax tokenizer, and trimming server/desktop-only transitive modules and unreferenced generated entity boilerplate via Metro configuration. Remove hardcoded development Auth0/MSAL IDs and `:4001` API URLs from `src/config/env.ts` in favor of `EXPO_PUBLIC_*` variables (with `.env.example`), add a root `RootErrorBoundary` with a pluggable no-op-by-default `CrashTelemetry` adapter, add `.hbc` bundle-size verification to `scripts/verify-mobile-preview.mjs`, and refresh documentation and dynamic app version display.
