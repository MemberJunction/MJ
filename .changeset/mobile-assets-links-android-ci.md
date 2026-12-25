---
"@memberjunction/mobile-app": patch
---

Add production store PNG assets (`icon.png`, `adaptive-icon.png`, `splash-icon.png`, `notification-icon.png`, `favicon.png`) generated deterministically via `scripts/generate-assets.mjs`, remove hardcoded `app.memberjunction.example` Universal/App Link placeholders in favor of sanitized `EXPO_PUBLIC_UNIVERSAL_LINK_HOST` / brand configuration, add the `android-ci-validation` job to `.github/workflows/mobile-ci.yml`, and ship the `scripts/preflight-store-check.mjs` store-readiness verifier with unit tests.
