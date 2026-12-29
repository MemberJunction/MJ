# @memberjunction/mobile-app

React Native (Expo SDK 54 / React Native 0.81.5 / React 19.1 / Expo Router 6) mobile
companion to MemberJunction — built for **AI agent conversations**, **realtime voice**,
**Data Explorer (browse & edit)**, **Dashboards & interactive components**, and **hosted
MemberJunction applications**.

Every screen talks to a live MJAPI through the shared `@memberjunction/*` TypeScript core
(`Metadata`, `RunView`, `RunQuery`, `GetEntityObject`, `GraphQLDataProvider`,
`@memberjunction/conversations-runtime`, `@memberjunction/realtime-runtime`,
`@memberjunction/markdown-core`, and `@memberjunction/ui-primitives-core`).

- Visual walkthrough: [`docs/VISUAL_TOUR.md`](docs/VISUAL_TOUR.md)
- Deep dives: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) ·
  [`docs/SCREENS.md`](docs/SCREENS.md) · [`docs/RENDERING.md`](docs/RENDERING.md) ·
  [`docs/ADMINISTRATION.md`](docs/ADMINISTRATION.md) · [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md)

---

## Architecture at a glance

```
┌──────────────────────────────────────────────────────────────────────┐
│  RootErrorBoundary (CrashTelemetry hook)                             │
│  └─ GestureHandlerRootView › SafeAreaProvider › MJProviderRoot       │
│     └─ PushNotificationsBoot › AppLockGate › BootGate › UpdateBanner │
│        └─ Expo Router 6 Stack (4-tab shell: Home · Chats · Apps · You)│
│           app/** screens  →  src/hooks/*  →  src/data/services/*     │
└───────────────────────────────────┬──────────────────────────────────┘
                                    │  MJ object model (shared L0)
                    Metadata · RunView · RunQuery · GetEntityObject
                    ConversationsRuntime · RealtimeSessionRuntime
                                    │  GraphQL over HTTP / WebSocket
┌───────────────────────────────────▼──────────────────────────────────┐
│  MJAPI (default http://localhost:4000/graphql) → MJ Database         │
└──────────────────────────────────────────────────────────────────────┘
```

### Hybrid Hermes + Sandboxed WebView Execution (ADR-3)

The native UI shell runs on **Hermes** with New Architecture enabled (`newArchEnabled: true`):

- **Lean Hermes entry bundle (`< 12 MB` `.hbc` per platform):** `@babel/standalone`, heavy
  visualization/spreadsheet/math/date libraries (`xlsx`, `mathjs`, `d3`, `lodash`, `moment`,
  `luxon`, `dayjs`, `chroma-js`, `simple-statistics`, `topojson-client`, `axios`), and
  `prismjs` are intentionally excluded from the main Hermes `.hbc` bundle.
- **Sandboxed `DomComponentHost` WebView (`src/interactive/dom-host/`):** Interactive
  `ComponentSpec` artifacts and dashboard widgets requiring runtime JSX/TSX compilation or
  heavy third-party libraries execute lazily inside `DomComponentHost`, loading React 19,
  Babel Standalone, `@memberjunction/react-runtime`, `tokens.css`, `primitives.css`, and
  declared libraries on demand from packaged P7 static assets (`EXPO_PUBLIC_MJ_ASSET_BASE_URL`
  or `/assets/mj-libs`) with Gate G10 SRI verification, P11 `RunView` Date revival,
  `WidgetHostProps`, and closed allowlist-enforced `utilities.ops.Execute`.
- **Native UI Primitives & Zero-Dep Code Highlighting:** All 10 core MJ UI Primitives
  (`src/interactive/rn-primitives.ts`) bind to `@memberjunction/ui-primitives-core/react-native`,
  markdown renders natively via `@memberjunction/markdown-core` AST, SVG charts render via
  `react-native-svg`, and code blocks highlight via a zero-dependency pure-TS tokenizer
  (`src/components/markdown/highlight.ts`).
- **Metro Bundle Diet (`metro.config.js`):** `src/config/metro-bundle-diet.cjs` and
  `src/config/metro-entity-transformer.cjs` omit server/desktop-only transitive modules
  (Zod entity schemas, spreadsheet/graph/slide engines, unsupported WebSocket voice SDKs,
  and unreferenced admin-only generated entity boilerplate) while preserving every mobile
  entity subclass and `@RegisterClass` registration.

**Key dependencies:** Expo `~54`, React Native `0.81.5`, React `19.1.0`,
`expo-router ~6`, `expo-auth-session ~7` (Auth0 / MSAL PKCE), `expo-secure-store` (tokens),
`expo-updates` (OTA), `react-native-mmkv` (preferences & cache), `react-native-svg` (charts),
`react-native-webrtc` (voice), `react-native-webview` (sandboxed `DomComponentHost`),
`@memberjunction/markdown-core`, `@memberjunction/ui-primitives-core`.

---

## Prerequisites & setup

| Requirement | Notes |
|---|---|
| **Node 22+ & pnpm** | Monorepo uses `pnpm` workspaces. Always run `pnpm install` at the repository root. |
| **Xcode + iOS Simulator** | Required for `pnpm run ios` (macOS). |
| **Android Studio / SDK** | Required for `pnpm run android`. |
| **MJAPI** | Running MemberJunction API server (defaults to `http://localhost:4000/graphql` on iOS and `http://10.0.2.2:4000/graphql` on Android emulator). |
| **Auth0 or Microsoft Entra ID** | Configure via `EXPO_PUBLIC_*` env vars (see `.env.example`) and register `memberjunction://auth` as a native callback URI. |

Install workspace dependencies from the **monorepo root** (never run `npm install` or install inside this package):

```bash
# from the MJ repo root
pnpm install
```

### Configuration (`.env`)

Copy [`.env.example`](.env.example) to `packages/MobileApp/.env` (gitignored) and configure your deployment. Zero tenant IDs, client IDs, or private API hosts are hardcoded in [`src/config/env.ts`](src/config/env.ts):

- `EXPO_PUBLIC_MJ_GRAPHQL_URL` / `EXPO_PUBLIC_MJ_GRAPHQL_WS_URL` — Explicit MJAPI HTTP & WebSocket endpoints (optional; WebSocket URL auto-derives from HTTP/HTTPS when omitted).
- `EXPO_PUBLIC_MJ_API_HOST` / `EXPO_PUBLIC_MJ_API_PORT` — Local host/port overrides (default `localhost` on iOS, `10.0.2.2` on Android, port `4000`).
- `EXPO_PUBLIC_AUTH0_DOMAIN` / `EXPO_PUBLIC_AUTH0_CLIENT_ID` / `EXPO_PUBLIC_AUTH0_SCOPES` — Auth0 Native OAuth + PKCE configuration.
- `EXPO_PUBLIC_MSAL_TENANT_ID` / `EXPO_PUBLIC_MSAL_CLIENT_ID` / `EXPO_PUBLIC_MSAL_SCOPES` — Microsoft Entra ID (MSAL) Native OAuth + PKCE configuration.
- `EXPO_PUBLIC_MJ_ASSET_BASE_URL` — P7 asset base URL for local/packaged WebView assets (default `/assets/mj-libs`).
- `EXPO_PUBLIC_MJ_DEV_JWT` — Optional dev-only JWT fallback for ad-hoc local testing (unset in CI and production).

---

## Running & verifying the app

```bash
# from packages/MobileApp/
pnpm run start       # Expo Metro bundler
pnpm run ios         # build + run on iOS Simulator
pnpm run android     # build + run on Android Emulator
pnpm run typecheck   # tsc --noEmit
pnpm test            # Vitest unit suite (53 files, 589 tests)
pnpm run lint        # expo lint
```

### Headless Verification & Hermes Bundle-Size Gate

`scripts/verify-mobile-preview.mjs` validates Expo config, Metro config, `@memberjunction/ui-primitives-core/react-native` wiring, and exported Hermes `.hbc` bundle sizes (ADR-3 budget: target `< 12.0 MB`, warn `12.0–15.0 MB`, fail `>= 15.0 MB`) cleanly in headless Linux CI without Xcode or `react-native-web`:

```bash
# Export iOS and Android Hermes .hbc bundles
npx expo export --platform ios --platform android

# Human-readable report (including .hbc sizes when dist/ exists)
node scripts/verify-mobile-preview.mjs

# Strict JSON gate requiring exported .hbc bundles under budget
node scripts/verify-mobile-preview.mjs --json --require-bundle
```

---

## Project structure

```
packages/MobileApp/
├── .env.example                       # Documented EXPO_PUBLIC_* template (zero secrets)
├── app.json                           # Expo SDK 54 CNG configuration
├── metro.config.js                    # Workspace resolution + ADR-3 bundle-diet hooks
├── scripts/verify-mobile-preview.mjs  # Headless config, primitives & .hbc size verifier
├── app/                               # Expo Router 6 screens (file-based routing)
│   ├── _layout.tsx                    # RootErrorBoundary › gestures › safe-area › MJProviderRoot › BootGate › Stack
│   ├── login.tsx                      # Auth0 / Microsoft / dev-JWT sign-in
│   ├── new-conversation.tsx           # New thread composer + agent rail
│   ├── voice-mode.tsx                 # Fullscreen realtime voice over @memberjunction/realtime-runtime
│   ├── (tabs)/                        # 4-tab native shell: Home · Chats · Apps · You
│   │   ├── _layout.tsx                #   Bottom tab navigator
│   │   ├── (home)/                    #   Home, Artifacts, Data Explorer (entities/records/edit/queries/dashboards)
│   │   ├── (chats)/                   #   Conversation list & Chat thread (mentions, attachments, streaming)
│   │   ├── (apps)/                    #   Dynamic MJ: Applications launcher + BaseMobileResource host
│   │   └── (you)/profile.tsx          #   Identity, preferences, biometrics, push toggle, dynamic app version
│   └── devchat.tsx / interactive-demo.tsx / markdown-preview.tsx  # Unlinked dev harnesses
└── src/
    ├── auth/                          # Auth0 PKCE, MSAL PKCE, biometric AppLockGate
    ├── boot/                          # BootGate shell wrapper
    ├── chat/                          # MJComposer, mentions, slots, timeline
    ├── components/                    # RootErrorBoundary, MarkdownView, zero-dep highlight.ts, SVG charts, DashboardView, RecordForm
    ├── config/                        # env.ts (EXPO_PUBLIC_*), app-version.ts, metro-bundle-diet.cjs, metro-entity-transformer.cjs
    ├── dashboards/                    # Golden Layout + Card Grid config & widget part parser
    ├── data/                          # Services, adapters, MMKV prefs, offline mutation queue
    ├── hooks/                         # Data & device hooks (useConversations, useAgents, useExplorer, useOfflineQueue, usePushRegistration)
    ├── host/                          # BaseMobileResource, MJ: Applications loader, generic & Data Explorer resources
    ├── interactive/                   # Hybrid renderer: rn-primitives (10 RN primitives) + sandboxed P7 DomComponentHost WebView
    ├── providers/                     # MJProviderRoot + MMKVStorageProvider
    ├── telemetry/                     # Pluggable CrashTelemetry singleton & ICrashTelemetryAdapter (no-op default)
    ├── theme/tokens.ts                # Design tokens derived from @memberjunction/ui-primitives-core
    ├── updates/                       # MobileUpdateHostAdapter + UpdateBanner (expo-updates + SemVer gating)
    └── voice/                         # MobileVoiceSession + react-native-webrtc drivers
```

---

## Error handling & crash telemetry

`app/_layout.tsx` wraps the root navigation shell in [`RootErrorBoundary`](src/components/RootErrorBoundary.tsx), which catches uncaught render/lifecycle exceptions, forwards them to [`CrashTelemetry`](src/telemetry/crash-telemetry.ts), and displays a native recovery UI with **"Try again"** (subtree remount) and **"Reload app"** (`expo-updates` reload with reset fallback).

`CrashTelemetry.Instance` defaults to `NoopCrashTelemetryAdapter` (zero network calls, zero hardcoded DSN). To integrate Sentry, Crashlytics, or a custom backend, call `CrashTelemetry.Instance.SetAdapter(yourAdapter)` during app boot.

---

## Auth model

Three auth paths are tried in priority order at boot ([`src/providers/mj-provider.tsx`](src/providers/mj-provider.tsx)):

1. **Auth0 OAuth + PKCE** (`EXPO_PUBLIC_AUTH0_*`) — via `expo-auth-session`, redirect `memberjunction://auth`, rotating refresh tokens stored in `expo-secure-store`.
2. **Microsoft Entra ID / MSAL** (`EXPO_PUBLIC_MSAL_*`) — same PKCE flow and secure storage against `login.microsoftonline.com/<tenantId>`.
3. **Dev-JWT paste** (`EXPO_PUBLIC_MJ_DEV_JWT` or in-app Developer options) — dev-only fallback stored in `expo-secure-store`.

If an identity provider's `EXPO_PUBLIC_*` variables are not set, the login screen disables that provider cleanly and `AssertAuth0Configured()` / `AssertMsalConfigured()` throw actionable setup errors rather than issuing malformed OAuth requests.

#### Catalog vs. `EXPO_PUBLIC_*` Precedence

When MJAPI serves a non-empty `GET /auth/providers` catalog, `ResolveLoginAuthOptions` applies the following precedence:

1. **Same tenant as build-time native config:** when a catalog Auth0 or MSAL row targets the same tenant (`domain` or Entra authority) as `EXPO_PUBLIC_AUTH0_DOMAIN` / `EXPO_PUBLIC_MSAL_TENANT_ID`, mobile prefers the build-time native `clientId` so sign-in uses the Native OAuth client with `memberjunction://auth` registered rather than Explorer's web SPA client.
2. **Incomplete catalog row on the default workspace:** when a catalog row omits its tenant or `clientId` on the default workspace (with no conflicting tenant), mobile falls back to the complete `EXPO_PUBLIC_*` configuration.
3. **Different tenant:** build-time `EXPO_PUBLIC_*` client IDs are never applied to a different tenant; discovered third-party workspaces always use their own catalog `clientId` and tenant endpoints.
4. **Mandatory native scopes:** Auth0 and MSAL mobile auth always union catalog or env scopes with `openid`, `profile`, and `offline_access` (de-duplicated) so an `idToken` and rotating refresh token are always issued.

---

## Testing

| Suite | Command | Scope |
|---|---|---|
| TypeScript check | `pnpm run typecheck` | `tsc --noEmit` across `app/` and `src/` |
| Unit tests | `pnpm test` | **53 files / 589 tests** (Vitest) covering config, bundle diet, telemetry, error boundary, auth, chat, dashboards, explorer, interactive DOM host, primitives, updates, voice, and preview script |
| Live integration | `pnpm run test:integration` | 9 `*.itest.ts` suites gated on `MJ_TEST_JWT` |
| Maestro E2E | `.maestro/01`–`09` | Device/simulator flows |
| Headless preview & bundle gate | `node scripts/verify-mobile-preview.mjs --json` | Config, Metro, RN primitives, and `.hbc` budget (`< 12 MB` target / `< 15 MB` gate) |

---

## Historical documents

- [`WORKING_MEMORY.md`](WORKING_MEMORY.md) — Archived Phase 1 bring-up log (superseded by this README).
- [`mobile-app-next-steps.md`](mobile-app-next-steps.md) — Archived Phase 1 setup guide (superseded by this README and `.env.example`).
- [`PLAN_CHECKLIST.md`](PLAN_CHECKLIST.md) — Historical Phase 1–4 feature checklist.
