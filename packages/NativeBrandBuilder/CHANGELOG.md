# @memberjunction/native-brand-builder

## 6.3.0-edge.9

### Patch Changes

- @memberjunction/theme-engine@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- 1fb69a3: Upgrade white-label `BrandManifest` and `NativeBrandBuilder` to v2 (`--target mobile|desktop|extension|all`) with backward-compatible Option C Desktop `api.explorerUrl`/`api.allowedExplorerOrigins` support, legal/support `links` propagation, Decisions D1–D3 enforcement (desktop control default OFF, dual-tier mobile distribution with Apple PrivacyInfo.xcprivacy manifest and Apple Sign In toggle, and public-CWS vs enterprise-MDM browser extension stamping), and a single shared `@resvg/resvg-js` SVG-to-PNG rasterizer wired into `ExtensionBrandBuilder`.
  - @memberjunction/theme-engine@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- 1f65d38: Add the `@memberjunction/native-brand-builder` (`mj-native-brand`) white-label build factory CLI and wire dynamic `MJ_BRAND_CONFIG` stamping into `MobileApp` and `DesktopApp` with zero edits to MJ Core:
  - **`@memberjunction/native-brand-builder`**: Ship `schemas/native-brand-app.v1.schema.json`, strict Zod/TypeScript types (`BrandAppSchema`), deterministic cross-platform PNG/ICO/ICNS/adaptive/splash/tray asset generation (`AssetGenerator`), live `GET /auth/login-screen` + optional `MJ: Brand Kits` GraphQL sync (`BrandKitSync`), desktop OpenApp L3 manifest & registration codegen (`NativeBrandStamper`), the `mj-native-brand` CLI (`validate`, `sync-brand-kit`, `stamp`), and a brand-neutral `examples/acme-member-hub/` reference config.
  - **`@memberjunction/mobile-app`**: Add dynamic `app.config.ts` wrapping static `app.json` defaults (`MemberJunction` / `org.memberjunction.mobile`), stamping display name, bundle ID, package, URL scheme, Universal/App Links, icons, splash, `runtimeVersion: { policy: 'fingerprint' }`, and swappable Expo Updates `updates.url` / `expo-channel-name` header from `MJ_BRAND_CONFIG` (ADR-4).
  - **`@memberjunction/desktop-app`**: Update `electron-builder.config.mjs` and `scripts/prepare-package.mjs` to consume `MJ_BRAND_CONFIG` for `appId`, `productName`, protocol scheme, update feed URL, and stamped `.icns`/`.ico`/Linux/tray icons; expose a strictly sanitized zero-secret runtime fallback at `app://mj-shell/brand-config.json` and `app://mj-shell/open-apps-manifest.json` with SHA-384 SRI and strict CSP; hydrate the desktop connect screen and titlebar fallback theme from `app://mj-shell/brand-config.json`.
  - @memberjunction/theme-engine@6.3.0-edge.7
