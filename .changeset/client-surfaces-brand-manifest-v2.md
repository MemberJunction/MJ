---
"@memberjunction/native-brand-builder": patch
"@memberjunction/browser-extension-core": patch
"@memberjunction/browser-extension-host": patch
"@memberjunction/browser-extension-builder": patch
---

Upgrade white-label `BrandManifest` and `NativeBrandBuilder` to v2 (`--target mobile|desktop|extension|all`) with backward-compatible Option C Desktop `api.explorerUrl`/`api.allowedExplorerOrigins` support, legal/support `links` propagation, Decisions D1–D3 enforcement (desktop control default OFF, dual-tier mobile distribution with Apple PrivacyInfo.xcprivacy manifest and Apple Sign In toggle, and public-CWS vs enterprise-MDM browser extension stamping), and a single shared `@resvg/resvg-js` SVG-to-PNG rasterizer wired into `ExtensionBrandBuilder`.
