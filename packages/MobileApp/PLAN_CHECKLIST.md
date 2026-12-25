# MJ Mobile App — Plan Checklist

Tracks [`plans/mobile-app-react-native/`](../../plans/mobile-app-react-native/) against verified
state on `origin/next` (`@memberjunction/mobile-app@6.3.0-edge.7`).

**Legend:** `[x]` implemented and verified via automated tests / CI / documented device run ·
`[~]` partial or gated on external environment/config · `[ ]` not verified or not yet implemented.

Everything below avoids stale version/count claims. Live device items (WebRTC audio, APNs/FCM
delivery, Android emulator runs) are explicitly marked `[~]` or `[ ]` where automated headless CI
cannot prove hardware behavior.

## Foundation

- [x] MJ **v6.3.0-edge.7** — pnpm workspace package (`@memberjunction/mobile-app`), Expo SDK 54 /
      React Native 0.81.5 / React 19.1.0 / Expo Router 6
- [x] Dynamic Expo config (`app.config.ts`) wrapping brand-neutral `app.json` (`memberjunction://`,
      `org.memberjunction.mobile`), supporting `MJ_BRAND_CONFIG` white-label stamping,
      `runtimeVersion: { policy: 'fingerprint' }`, and swappable Expo Updates
- [x] Environment config (`src/config/env.ts`) sourced from `EXPO_PUBLIC_*` variables (default
      MJAPI port `4000`, override via `EXPO_PUBLIC_MJ_GRAPHQL_URL` / `EXPO_PUBLIC_MJ_API_PORT`)
- [x] Root shell (`app/_layout.tsx`): `RootErrorBoundary`, `ThemeProvider`
      (`@memberjunction/theme-engine`), `MJProviderRoot`, `PushNotificationsBoot`,
      `OfflineQueueBoot`, `AppLockGate`, `BootGate`, and `UpdateBanner`
- [x] Auth — Auth0 PKCE (`useAuth0Auth`), Microsoft Entra ID / MSAL (`useMsalAuth`), and dev-JWT
      modal stored via `expo-secure-store`
- [x] Hermes bundle-diet guardrails (`src/config/metro-bundle-diet.cjs` declarative `STUB_MANIFEST`,
      `src/config/metro-entity-transformer.cjs`, `scripts/verify-mobile-preview.mjs`, and
      `scripts/check-bundle-budget.mjs` enforcing `warn > 12 MB`, `fail > 15 MB`)

## Navigation & Shell

- [x] 4-tab layout (`app/(tabs)/_layout.tsx`): **Home** (`/`), **Chats** (`/conversations`),
      **Apps** (`/apps`), **You** (`/profile`) with explicit `tabBarButtonTestID` targets
- [x] Cold-launch `BootGate` (`src/boot/BootGate.tsx`) wrapping the stack instead of a racing
      `app/index.tsx` route

## Application hosting

- [x] Reads `MJ: Applications` + `MJ: User Applications` (same metadata as MJ Explorer)
- [x] `BaseMobileResource` resolved through `MJGlobal.ClassFactory` by `DriverClass` or generic
      resource type (`src/host/registry.ts`, `src/host/generic-resources.tsx`)
- [x] `/apps` launcher and `/apps/[appId]` shell; neither imports any application's code
- [x] "Open on desktop" fallback for nav items without a registered mobile surface
- [x] Sample hosted application (`src/sample-app/FieldNotesResource.tsx`)
- [x] Authoring guide: [`guides/MOBILE_APP_HOSTING_GUIDE.md`](../../guides/MOBILE_APP_HOSTING_GUIDE.md)

## Chat & agents

- [x] Runs on `@memberjunction/conversations-runtime` — permission-filtered routing, mentions
      (`@`, `#`, `/`), client tools, `planMode`, and `requestedSkillIDs`
- [x] Live completion over push WebSocket (with timeout/status reconciliation)
- [x] Markdown rendering via `@memberjunction/markdown-core` AST — headings, syntax-highlighted
      code with zero-dependency tokenizer (`prismjs` removed from Hermes), tables, SVG charts
- [x] Artifacts: markdown / html / json / json-table / code / chart / interactive (sandboxed
      `DomComponentHost` WebView — `@babel/standalone` kept out of Hermes)
- [x] Profile's default-agent preference persisted and applied to sends

## Data & Explorer

- [x] Entities, records, saved queries (`RunQuery`), dashboards (`@memberjunction/dashboards-core`
      & `@memberjunction/viewing-core` planner/formatter closure)
- [x] Config dashboard composer (`/explorer/dashboard/new`)
- [x] Record editing (`/explorer/record/[id]/edit`) via `BaseEntity.Validate()` + `Save()`
- [x] Offline mutation queue with replay (`OfflineQueueBoot`, `OfflineQueueBadge`)

## Attachments

- [x] Capture from camera, photo library, and Files
- [x] Stored as `MJ: Conversation Detail Attachments` with resolved `ModalityID`
- [x] Inline-vs-storage decided by `ConversationUtility.ShouldStoreInline`
- [~] Large attachments require a storage-capable host/role; stock `UI`-role users cannot write to
      `MJ: Files`, so inline is the standard end-user path

## Voice

- [x] Session lifecycle (`MobileVoiceSession`) over `@memberjunction/realtime-runtime` with clean
      decline + server-side session close when a provider lacks a supported Hermes audio plane
- [x] WebRTC drivers for OpenAI Realtime and GPT-Live (`src/voice/rn-realtime-driver.ts`)
- [x] Graceful `AvatarNotice` banner when a call has no avatar
- [ ] **Live WebRTC audio on physical hardware is unverified in CI** — requires a WebRTC-capable
      provider key and physical microphone/audio path (simulators are unsuitable for barge-in proof)

## Notifications & Updates

- [x] Per-device token storage (`src/data/services/push-token-store.ts`), multi-device safe,
      survives malformed JSON recovery
- [x] OTA update banner and hard-update modal (`src/updates/`) wired in root shell
- [x] Pluggable `CrashTelemetry` adapter behind `RootErrorBoundary` (`src/telemetry/`)
- [ ] **APNs/FCM push delivery is unverified in CI** — requires a physical device and APNs/FCM
      credentials

## Testing & CI

- [x] **64 Vitest unit test files** (`pnpm --filter @memberjunction/mobile-app run test`), including
      bundle-diet manifest & forbidden server-package guards, stub safety analysis, bundle budget
      evaluator tests, and integration preflight tests
- [~] **32 live integration tests across 9 `*.itest.ts` files** (31 active with `MJ_TEST_JWT`,
      1 opt-in `.skip` agent-send test) with fail-fast `globalSetup` preflight
      (`MJ_TEST_REQUIRE_LIVE=1`). Wired as a **non-blocking opt-in/nightly job**
      (`mobile-integration-nightly`) in `.github/workflows/mobile-ci.yml` — executes only when
      `MJ_MOBILE_TEST_JWT` and `MJ_MOBILE_TEST_GRAPHQL_URL` are configured
- [x] **9 Maestro E2E flows** in `.maestro/` (`01-boot-smoke.yaml` through
      `09-dashboard-composer.yaml`); opt-in in CI via `workflow_dispatch` `run_maestro: true`
- [x] **CI gates (`.github/workflows/mobile-ci.yml`)**: `mobile-pr-gate` runs typecheck, unit
      tests, iOS/Android Expo export (`--source-maps`), `check-bundle-budget.mjs --require-bundle`
      (top-module diagnostics + 12/15 MB budget enforcement in log and `$GITHUB_STEP_SUMMARY`), and
      `verify-mobile-preview.mjs --require-bundle`; `ios-simulator-smoke` runs nightly and on
      `mobile-ios-sim` PR label
- [~] **Android native CI build**: Expo Android Hermes bundle export is verified in PR CI; full
      Android emulator runtime smoke is not currently wired into `mobile-ci.yml`

## Known gaps

- Dashboard `Type = 'Code'` parts render best-effort with an "Open on desktop" fallback
- WebSocket + PCM16 realtime providers (Gemini Live, ElevenLabs, AssemblyAI, xAI, HuggingFace)
  need a native Web Audio plane absent under Hermes; their drivers are stubbed in
  `metro-bundle-diet.cjs` and declined cleanly by name
- `src/notetaker/MobileNotetakerController.ts` exists as a controller module, with no dedicated
  app route registered under `app/` on `origin/next` yet
