---
"@memberjunction/mobile-app": patch
---

Add Mobile CI GitHub Actions workflow (`.github/workflows/mobile-ci.yml`) enforcing typecheck, Vitest unit tests, iOS/Android Hermes bundle export (< 15 MB budget), and optional macOS iOS Simulator native build & boot smoke; update all 9 Maestro E2E flows to `memberjunction://` with brand-neutral 4-tab, dark-mode, and LiveKit/voice assertions; fix pnpm strict `babel-preset-expo` resolution for native Xcode/Gradle builds, handle missing Keychain entitlements gracefully during unsigned simulator boot, and add static barrel/stub safety guards.
