# Cross-Platform Native v1 Architecture & Execution Plan

> **Status:** Locked v1 Execution Plan (from comprehensive code, docs, build/test, and live-execution audit)  
> **Baseline Snapshot:** `origin/next` (`7b0aee9d62`, `@memberjunction/*` `6.3.0-edge.5`)  
> **Scope:** Desktop App (Electron), Mobile App (React Native / Expo), 5-OS Self-Updating, Generic OS-Level Notifications, Responsive Web Polish, White-Label Branding, and L0/L1/L2 Consolidation  
> **Deferred to v1.1:** Wearables (`watchOS`, `WearOS`) and Automotive (`CarPlay`, `Android Auto`) — see [V1_1_WEARABLES_AND_AUTO.md](./V1_1_WEARABLES_AND_AUTO.md)

---

## 1. Executive Summary & Baseline Readiness

MemberJunction already has strong L0/L1/L2/L3 architectural foundations across Angular (`85` packages declaring `mjUILayer`), React Native (`packages/MobileApp`, `26,439` prod LOC, `563/563` unit tests), Electron (`packages/DesktopApp`, `7,642` prod LOC, `38/38` mocked unit tests), Browser Extension (`packages/BrowserExtension/*`, `46,944` LOC including a proven brand-stamping CLI and 5-tier support permission ladder), and zero-DOM theming (`packages/ThemeEngine`, `2,261` LOC, `125/125` tests).

Live execution against real Electron 35, `expo export`, and responsive Chromium viewports (`390×844`, `430×932`, `768×1024`, `1440×900`) exposed concrete runtime and wiring gaps hidden by mocked unit tests:

| # | Dimension | Baseline Maturity | Verified Working Today | Key Gaps to Close in v1 |
|---|---|---:|---|---|
| 1 | **Desktop App (`packages/DesktopApp`)** | **1.5 / 5** | Clean DI contracts, strict IPC router (20 invoke + 4 event channels), `safeStorage` PKCE adapter, `electron-updater` adapter, `38/38` unit tests | **P0 preload crash on every Electron 35 launch** (ESM `import` in `dist/preload/electron-preload.js` under `sandbox: true` → `window.mjDesktopBridge` is `undefined`); currently a remote-URL wrapper/preview mock rather than a true native-shell Angular bundle; missing menus, tray icon, `desktopCapturer`, signing/notarization, and OS desktop control |
| 2 | **Mobile App (`packages/MobileApp`)** | **3.0 / 5** | 4-tab RN/Expo 54 app, Chat, OpenAI WebRTC voice, Data Explorer + edit, Dashboards + composer, Auth0/MSAL + FaceID, `563/563` tests, iOS & Android `expo export` succeed | **30.1 MB** Hermes `.hbc` bundle per platform; hardcoded dev auth/API in `src/config/env.ts`; missing `app.json` icons/splash/OTA/Universal Links/background audio; unwired dark mode (`ColorsDark`), `MMKVStorageProvider`, and `MobileNotetakerController`; no LiveKit/Meet or WebSocket voice providers; bypasses `viewing-core`, `theme-engine`, and `ConversationStreaming` |
| 3 | **Self-Updating Native Apps (5 OSes)** | **1.5 / 5** | Shared `UpdateHostAdapter` contract + unit-tested RN/Electron adapters with SemVer minimum-version gating | No `app.json` `updates`/`runtimeVersion`/`projectId`; no `electron-builder` publish/signing/notarization config; **0 of 44** GitHub Actions workflows build/release Mobile or Desktop (`43/44` are `ubuntu-latest` only) |
| 4 | **Generic OS-Level Notifications** | **2.0 / 5** | `NotificationEngine` (`54/54` tests, 4 channels: `inApp`/`email`/`sms`/`messaging`), `ExpoPushProvider` (`17/17` tests), `DesktopNotificationManager`, Explorer bell & page | No `push` / `desktopOS` channel in schema or `NotificationEngine`; zero server code reads saved `mobile.pushDeviceToken` or invokes `ExpoPushProvider`; two browser `Notification` adapters exist, both unwired; zero Web Push (`PushManager`) or mobile tap deep-linking |
| 5 | **Responsive Web Polish** | **3.0 / 5** | Wave 1+2 responsive CSS, phone-friendly entity forms, bottom-sheet `100dvh` dialogs, `0px` document overflow on authenticated `390`/`430`/`768` viewports | `36×36px` / `50×32px` header buttons (`< 44px` touch target); missing `viewport-fit=cover`, `manifest.webmanifest`, `theme-color`, and PNG icons in `angular.json`; `ng-entity-viewer` does not auto-switch to Card view on phones; `12+` dashboards at zero `@media` rules; card search input overflow observed at `430×932` |
| 6 | **White-Label Branding** | **2.5 / 5** | Zero-DOM `@memberjunction/theme-engine` (`125/125` tests), `MJ: Brand Kits`, live `GET /auth/login-screen` (`200 OK`), `BrowserExtension/Builder` stamping pattern | Neither `MobileApp` nor `DesktopApp` hooks into `ThemeEngine`, `Brand Kits`, or `GET /auth/login-screen`; `workspace-initializer` skips `ResolveThemeWithBrandKit()`; no native brand-factory CLI or 3-tier distribution pipeline |
| 7 | **Unified UI & L0 Sharing** | **3.0 / 5** | `BrowserExtension/Host` proves Angular L1/L2 reuse; `MobileVoiceSession` subclasses `RealtimeSessionRuntime`; shared `react-runtime` & `markdown-core` | Card Grid / Golden Layout config engine duplicated (`2,597` LOC Angular vs `796` LOC Mobile); `ng-mj-livekit-room` holds MJ token-minting/GraphQL binding in Angular instead of L0; `<mj-card>` selector collision between `ng-ui-components` and `ui-primitives-core`; Mobile skips `viewing-core` & `theme-engine` |
| 8 | **Wearables & Automotive** | **0.0 / 5** | `@memberjunction/realtime-runtime` & `livekit-room-core` reusable on phone/server | Deferred to v1.1 ([V1_1_WEARABLES_AND_AUTO.md](./V1_1_WEARABLES_AND_AUTO.md)); v1 keeps Expo CNG & LiveKit clean so v1.1 plugs straight in |

---

## 2. Locked-In Architecture Decisions (ADRs)

| # | Decision Topic | Locked Decision | Rationale & Key Design Notes |
|---|---|---|---|
| **ADR-1** | **DesktopApp Renderer Architecture** | **True Native Electron Shell with Bundled Angular L1/L2 Renderer** *(NOT framing/wrapping a remote MJ Explorer URL)* | Rebuilds the **L3 shell** to be 100% native-feeling on macOS, Windows, and Linux (native traffic lights/drag regions, OS menus, tray popover, `Option+Space` Quick Summon, Floating Realtime Mini-Bar, multi-window tear-off dashboards, offline-first caching, `app://mj-shell` origin). Reuses the **highest-level Angular L1/L2 widgets** (`@memberjunction/ng-conversations`, `@memberjunction/ng-dashboard-viewer`, `@memberjunction/ng-entity-viewer`, `@memberjunction/ng-artifacts`, `@memberjunction/ng-mj-livekit-room`, `@memberjunction/ng-explorer-core`, etc.) plus L0 runtimes — following the proven `packages/BrowserExtension/Host` Side Panel pattern. Standard entities, views, dashboards, queries, and dynamic `ComponentSpec` artifacts load dynamically from MJAPI metadata/GraphQL at runtime; custom compiled Angular L3 OpenApps are bundled into branded desktop builds via the `mj-native-brand` CLI (same composition model as `MJExplorer`). |
| **ADR-2** | **Mobile / Desktop / Future Wearable Realtime Transport** | **LiveKit-Only** for Mobile (and future Watch/CarPlay); push MJ binding down to L0 | `@memberjunction/livekit-room-core` (`10k` LOC) is already a pure-TS L0 wrapper around `livekit-client`. Extract the MJ token-minting & `RealtimeBridge` GraphQL binding out of `@memberjunction/ng-mj-livekit-room` into L0 (gating browser-only audio processors such as Krisp/track-processors behind lazy dynamic imports). `MobileApp` adopts `@livekit/react-native` so **every** agent voice provider (OpenAI Realtime, Gemini Live, Grok Voice, ElevenLabs, AssemblyAI, and future providers) works through one server-bridged audio/video stack alongside MJ Meet rooms, with superior Wi-Fi/cellular handoff and zero vendor API keys on device. Drop the legacy direct OpenAI WebRTC client path from `MobileApp`. |
| **ADR-3** | **Mobile 30.1 MB Hermes Bundle Diet** | **Move `@babel/standalone` & heavy viz/spreadsheet/date libs to lazy local WebView `DomComponentHost` assets** | Target: reduce each platform's `.hbc` bundle from **30.1 MB** to **`< 12 MB`** (enforced as a CI gate `< 15 MB`). Keeps native RN screens fast on cold start and makes OTA payloads small. |
| **ADR-4** | **Mobile OTA Update Hosting** | **EAS Update for v1** (first 3–5 brands), keeping `updates.url` swappable to self-hosted Expo Updates at `> 10` external brands | Both use the exact same open-source Expo Updates protocol (code signing, staged rollouts, rollback). Lock `runtimeVersion: { policy: "fingerprint" }` and per-brand isolated channels from Day 1 so switching to self-hosted S3/R2 later is a single config change. |
| **ADR-5** | **White-Label App Store Distribution** | **3-Tier Distribution Model** | **Tier 1:** Default multi-tenant MJ container app + installable branded PWA (zero store overhead). **Tier 2:** Apple Business Manager (ABM) Custom Apps + Managed Google Play Private Apps for staff/B2B endpoints. **Tier 3:** Client-owned Apple Developer & Google Play accounts automated via CI (`App Manager` API key / Play service account) for public member apps. Fully compliant with Apple Guidelines 4.2.6 / 4.3 (never publish external client white-label apps under a single vendor App Store account). |
| **ADR-6** | **Opt-In OS Desktop Control Scope** | **Ship in Desktop v1** *(do not defer)* | Extract the 5-tier `SupportPermissionLadder` and MDM `ControlModeCascade` from `packages/BrowserExtension/Core` into L0 `packages/AI/ControlSecurityCore`. Add native OS accessibility/input helpers (macOS `AXUIElement`/`CGEvent`, Windows `UIAutomation`/`SendInput`, Linux AT-SPI/`xdotool`/`ydotool`), explicit time-boxed opt-in modal, full-monitor active-control indicator + floating Pause/Stop HUD, `Cmd+Opt+Esc` + mouse-takeover kill-switch, Sensitive-App Guard, and immutable server audit log. |
| **ADR-7** | **Responsive Web Navigation & UI Kit** | **Keep full responsive MJ Explorer shell** (hamburger drawer, no forced 4-tab bottom bar) + fix PWA, safe areas, touch targets, auto-Card, and `<mj-card>` collision | Responsive web = full MJ Explorer cleanly adapted for small screens; native mobile = focused, thumb-first companion. Keep `@memberjunction/ng-ui-components` as the Angular L1/L2 house UI kit (most recently maintained) while delegating base primitives/tokens to L0 `@memberjunction/ui-primitives-core` and resolving the `<mj-card>` selector collision. |
| **ADR-8** | **Wearables & Automotive Timing** | **Deferred to v1.1** | Keeps v1 tightly focused on Desktop (incl. opt-in OS control), Mobile, Notifications, Self-Update, Branding, and Responsive Web. See [V1_1_WEARABLES_AND_AUTO.md](./V1_1_WEARABLES_AND_AUTO.md) (note: apply for Apple `com.apple.developer.carplay-communication` entitlement 4–6 weeks prior to v1.1). |

---

## 3. Target Unified Architecture (L0 → L1/L2 → L3)

```mermaid
flowchart TB
    subgraph L0["L0 Pure-TS Runtimes (Zero UI Framework, Zero DOM Core)"]
        Core["core + core-entities + graphql-dataprovider"]
        Theme["theme-engine (OKLCH, 0 DOM)"]
        DashCore["dashboards-core (NEW: Card Grid + Golden Layout model)"]
        ViewCore["viewing-core (QueryPlanner, Formatters, Filters, Charts)"]
        PrimCore["ui-primitives-core (tokens + base primitives)"]
        ConvRT["conversations-runtime (Streaming, Tail, Liveness, AgentRunner)"]
        RealRT["realtime-runtime + ai-realtime-client"]
        LKCore["livekit-room-core + MJ RealtimeBridge binding (L0)"]
        NotifCore["IOSNotificationHostAdapter + NotificationEngine (incl. push)"]
        CtrlSec["AI/ControlSecurityCore (NEW: PermissionLadder + ControlModeCascade)"]
        ReactRT["react-runtime + markdown-core"]
    end

    subgraph L1L2["L1 / L2 Reusable Widget Layers"]
        NgKit["ng-ui-components (Angular house kit → delegates tokens to ui-primitives-core)"]
        NgWidgets["ng-conversations, ng-dashboard-viewer (thin Golden Layout), ng-entity-viewer, ng-artifacts, ng-mj-livekit-room, ng-notifications"]
        RNWidgets["MobileApp RN screens & thin LiveKit/Dashboard/Viewer bindings"]
    end

    subgraph L3["L3 Thin Host Shells"]
        Web["MJExplorer (Responsive Full Explorer + PWA)"]
        Desktop["DesktopApp (Native Electron Shell + Bundled Angular Renderer + Companion HUDs + OS Control Helper)"]
        Mobile["MobileApp (Expo CNG 54 / RN 0.81 — iOS & Android)"]
        Ext["BrowserExtension (MV3 Side Panel)"]
        V11["v1.1: watchOS / WearOS / CarPlay / Android Auto"]
    end

    NgKit --> PrimCore & Theme
    NgWidgets --> Core & Theme & DashCore & ViewCore & ConvRT & RealRT & LKCore & NotifCore & ReactRT & NgKit
    RNWidgets --> Core & Theme & DashCore & ViewCore & PrimCore & ConvRT & RealRT & LKCore & NotifCore & ReactRT

    Web --> NgWidgets
    Desktop --> NgWidgets & CtrlSec
    Mobile --> RNWidgets
    Ext --> NgWidgets & CtrlSec
    V11 -. "v1.1" .-> LKCore & RealRT
```

### Mandatory L0 Reuse Rules Across All Slices
1. **Golden Layout & Card Grid:** `golden-layout` (`^2.6.0`) is plain JS, not Angular. Extract the pure-TS layout model/parser (`card-grid-layout.ts`, `roleLayouts`, `userOverrides`, part-type registry) into L0 `@memberjunction/dashboards-core`, with an optional thin DOM wrapper for Golden Layout panel hosting on web. `@memberjunction/ng-dashboard-viewer` becomes thin on top; `MobileApp` deletes its 796-LOC duplicate parser.
2. **LiveKit / Meet:** Move MJ token-minting & `RealtimeBridge` GraphQL wiring out of `@memberjunction/ng-mj-livekit-room` into L0 alongside `@memberjunction/livekit-room-core`. Gate browser-only audio processors (`@livekit/krisp-noise-filter`, `@livekit/track-processors`) behind lazy dynamic imports so React Native / Hermes imports cleanly.
3. **Mobile & Desktop on the Same Stack:** `MobileApp` must adopt `viewing-core`, `theme-engine`, `dashboards-core`, `livekit-room-core`, and full `conversations-runtime` (`ConversationStreaming`, `ConversationTail`, `ConversationLiveness`, `DefaultAgentResolver`, syncing `defaultAgentId` via `UserInfoEngine`).
4. **Core Brand Neutrality:** All code, configs, preview mocks, and documentation in `MemberJunction/MJ` remain strictly brand-neutral (e.g., `acme-member-hub`, `northstar-ops`, `contoso-assist`). Remove hardcoded dev auth/API values in `packages/MobileApp/src/config/env.ts` and any internal-product label in `packages/DesktopApp/src/renderer/desktop-preview.html`.

---

## 4. Phased v1 Execution Roadmap

### Phase 0: Critical Unblockers & Shared L0 Foundations (~2–3 Weeks, High Parallelism)

| Slice | Packages / Paths Touched | Deps | Parallel? | Acceptance Criteria | Est. |
|---|---|---|---|---|---:|
| **0A: DesktopApp Preload, Origin & Entrypoint Fix** | `packages/DesktopApp` | None | Yes | Bundle `electron-preload` as self-contained `.cjs` via `esbuild`; fix `isExecutedAsElectronMainEntry()` for Playwright `_electron.launch()`; inject strict CSP headers on `app://mj-shell` responses; real Electron E2E verifies `window.mjDesktopBridge` is defined & frozen; scrub internal-product label from `desktop-preview.html` | 3–4d |
| **0B: Unified OS Notifications L0 + Push Schema** | `packages/InteractiveComponents`, `packages/Communication/notifications`, `packages/Communication/providers/expo-push`, `migrations/v6/` + `migrations-pg/v6/`, `metadata/` | None | Yes | `MJ: User Push Devices` entity + `DefaultPush`/`PushEnabled` columns (SQL Server + `pg-migrate-v2` PG parity); `NotificationEngine` dispatches to `ExpoPushProvider` for active devices; L0 `IOSNotificationHostAdapter` contract published | 5–6d |
| **0C: Extract `@memberjunction/dashboards-core` & Push MJ LiveKit Binding to L0** | `packages/UI/dashboards-core` (new), `packages/Angular/Generic/dashboard-viewer`, `packages/LiveKitRoomCore`, `packages/Angular/Generic/mj-livekit-room` | None | Yes | Pure-TS Card Grid + Golden Layout model shared by Angular & MobileApp (with thin Golden Layout DOM helper); `ng-dashboard-viewer` delegates to it; MJ token-minting & `RealtimeBridge` GraphQL wiring lives in L0 with lazy-gated Krisp/track-processors; `ng-mj-livekit-room` stays thin on top | 7–9d |
| **0D: `ThemeEngine` BrandKit Wiring & Multi-Host Pre-Auth** | `packages/Angular/Explorer/workspace-initializer`, `packages/MJServer` (`LoginScreenEngine`) | None | Yes | `ThemeService` invokes `ThemeEngine.ResolveThemeWithBrandKit()`; `GET /auth/login-screen` supports `?appSlug=` / host scoping for multi-tenant & white-label pre-auth resolution | 3–4d |
| **0E: MobileApp Bundle Diet & Config Hygiene** | `packages/MobileApp` | None | Yes | Remove hardcoded dev Auth0/MSAL/API from `src/config/env.ts`; move `@babel/standalone`, `xlsx`, `mathjs`, `d3`, `prismjs`, and redundant date libs out of main Hermes entry into lazy local WebView `DomComponentHost` assets (`.hbc` `30.1 MB → < 12 MB`); add root `ErrorBoundary` + crash telemetry hook; update stale docs | 4–5d |

### Phase 1: Native Desktop App v1 (Incl. Opt-In OS Control) & Unified Notifications (~6–8 Weeks)

| Slice | Packages / Paths Touched | Deps | Parallel? | Acceptance Criteria | Est. |
|---|---|---|---|---|---:|
| **1A: Native Electron Shell + Bundled Angular L1/L2 Renderer** | `packages/DesktopApp`, `packages/Angular/Explorer/explorer-core`, `packages/Angular/Generic/auth-services` | 0A, 0C, 0D | Yes | Bundled Angular desktop renderer hosted via `app://mj-shell` (no remote-URL iframe/wrapper); mounts `ng-conversations`, `ng-dashboard-viewer`, `ng-entity-viewer`, `ng-artifacts`, `ng-mj-livekit-room`, and full Explorer workspace; native macOS traffic-light insets + draggable titlebar, Windows/Linux frameless chrome; `Menu.setApplicationMenu` (File/Edit/View/Window/Help); real template tray icons; `MJAuthBase` delegates PKCE + token storage to `safeStorage`; multi-window dashboard tear-off; offline fallback shell; `mj://` deep links route to tabs/records; Playwright `_electron` E2E passes | 12–15d |
| **1B: Generic Browser + Desktop OS Notifications Primitive** | `packages/Angular/Generic/notifications`, `packages/Angular/Explorer/service-worker`, `packages/Angular/Explorer/explorer-core`, `packages/Angular/Explorer/explorer-settings`, `packages/Angular/Generic/conversations` (remove duplicate adapter) | 0A, 0B | Yes | `OSNotificationService` auto-selects Electron adapter (via `window.mjDesktopBridge`) or Browser `Notification` adapter; `<mj-os-notification-permission-banner>` in Bell popover & Settings (persisted via `UserInfoEngine`); OS notifications fire when tab/window unfocused, click focuses & deep-links, badge count updates dock/app icon; optional Web Push Service Worker handler | 6–8d |
| **1C: 1-Click Realtime Companion & Screen/Cam/Mic Sharing** | `packages/DesktopApp`, `packages/Angular/Generic/mj-livekit-room` | 1A | Yes | Real `quick-summon` (`Option+Space`), `tray` popover, and Floating Realtime Mini-Bar rendered from bundled `app://mj-shell` views; `setDisplayMediaRequestHandler` + `desktopCapturer` source picker + `setPermissionRequestHandler` + macOS TCC status/prompt IPC; verified live LiveKit voice + screen + webcam call inside Electron on macOS & Windows | 8–10d |
| **1D: Opt-In Agent Desktop Control (v1)** | `packages/AI/ControlSecurityCore` (extracted from `BrowserExtension/Core`), `packages/DesktopApp`, `packages/AI/ComputerUse`, `packages/BrowserExtension/Host` | 1C | After 1C | Shared 5-tier `SupportPermissionLadder` + MDM `ControlModeCascade`; native OS accessibility/input helpers (macOS `AXUIElement`/`CGEvent`, Windows `UIAutomation`/`SendInput`, Linux AT-SPI/`xdotool`/`ydotool`); explicit time-boxed opt-in modal; full-monitor active-control border + floating Pause/Stop HUD; `Cmd+Opt+Esc` + mouse-takeover kill-switch; Sensitive-App Guard (password fields/keychain/banking blocklist); immutable server audit log | 15–20d |
| **1E: Desktop Packaging, Signing & Auto-Updater (`electron-builder`)** | `packages/DesktopApp`, `.github/workflows/desktop-release.yml` | 1A, 1D | After 1A | Declare & pin `electron`, `electron-updater`, `electron-builder`, `@electron/fuses` in `package.json`; build signed + notarized macOS universal `.dmg`/`.zip`, Azure-Trusted-Signed Windows NSIS `.exe` + `.blockmap`, Linux AppImage + `.deb`; verified end-to-end auto-update + workspace-restore smoke test on all 3 OSes | 6–8d |

### Phase 2: Mobile App v1 & Responsive Web Polish (~4–5 Weeks, Can Overlap Phase 1)

| Slice | Packages / Paths Touched | Deps | Parallel? | Acceptance Criteria | Est. |
|---|---|---|---|---|---:|
| **2A: MobileApp LiveKit-Only Realtime & Background Audio** | `packages/MobileApp`, `packages/LiveKitRoomCore` | 0C, 0E | Yes | Integrate `@livekit/react-native` backed by L0 `livekit-room-core` + MJ `RealtimeBridge` binding; remove legacy direct OpenAI WebRTC client path; supports all server-bridged voice providers + MJ Meet rooms; add iOS `UIBackgroundModes: ["audio"]` & Android foreground mic service; verify live voice + barge-in on physical iOS & Android hardware | 8–10d |
| **2B: MobileApp L0 Convergence & Core Polish** | `packages/MobileApp` | 0B, 0C, 0E | Yes | Wire `ThemeEngine.Derive()` + `ColorsDark` + dynamic `StatusBar`; adopt `@memberjunction/dashboards-core` (deleting 796-LOC duplicate parser); adopt `ConversationStreaming`/`Tail`/`Liveness` & `DefaultAgentResolver` (removing polling loop); sync `defaultAgentId` via `UserInfoEngine`; wire `MMKVStorageProvider` + global `useOfflineQueue`; adopt `@memberjunction/viewing-core` (`ViewerQueryPlanner`/`FieldFormatterCore`) for paginated Data Explorer; wire `addNotificationResponseReceivedListener` deep links + Universal/App Links; enable `supportsTablet: true` | 10–12d |
| **2C: Responsive Web PWA, Safe Areas, Touch Targets & `<mj-card>` Fix** | `packages/MJExplorer`, `packages/Angular/Explorer/explorer-core`, `packages/Angular/Generic/entity-viewer`, `packages/Angular/Explorer/dashboards`, `packages/Angular/Generic/ui-components` | None | Yes | Keep full responsive MJ Explorer shell (hamburger drawer, no forced 4-tab bottom bar); add `viewport-fit=cover`, `manifest.webmanifest`, `theme-color`, and PNG icons in `angular.json`; raise mobile header/nav touch targets from `32–36px` to `>= 44px`; fix card search-input overflow on phones (`<= 430px`); auto-Card view in `ng-entity-viewer` on phones; add `@media` rules to remaining `12+` dashboards; unify `700px` → `768px` breakpoint; resolve `<mj-card>` selector collision (`ng-ui-components` delegates base primitives/tokens to `ui-primitives-core`) | 8–10d |
| **2D: Mobile CI & Device QA Gate** | `.github/workflows/mobile-ci.yml`, `packages/MobileApp/.maestro/` | 2A, 2B | After 2A/2B | GitHub Actions PR gate (`tsc`, `vitest`, `verify-mobile-preview`, `expo export` bundle budget `< 15 MB`); macOS runner Maestro smoke suite on iOS Simulator; Android Emulator smoke run; physical iPhone + Android QA sign-off (push, biometric lock, LiveKit voice, offline queue, OTA) | 5–6d |

### Phase 3: White-Label Brand Factory & 5-OS Self-Update Pipeline (~3–4 Weeks)

| Slice | Packages / Paths Touched | Deps | Parallel? | Acceptance Criteria | Est. |
|---|---|---|---|---|---:|
| **3A: `mj-native-brand` Build Factory CLI** | `packages/NativeBrandBuilder` (new, modeled on `packages/BrowserExtension/Builder`), `packages/MobileApp/app.config.ts`, `packages/DesktopApp/electron-builder.config.mjs` | 1E, 2B | Yes | Single `brand-app.config.json` (or `MJ: Brand Kits` sync) stamps `app.config.ts` (icons, splash, bundleId, scheme, Universal Links, EAS project/channel), `electron-builder` config (`.icns`/`.ico`, `appId`, update feed URL), and optional OpenApp L3 modules compiled into the branded Desktop Angular bundle — zero edits to MJ Core | 8–10d |
| **3B: Runtime Brand Hydration & Version Policy** | `packages/MJServer`, `packages/MobileApp`, `packages/DesktopApp` | 0D, 3A | Yes | Both MobileApp and DesktopApp fetch `GET /auth/login-screen` + `GET /client-version-policy` on boot; apply `ThemeEngine.Derive(seeds)` tokens (light + dark) + logos pre-auth and post-auth; enforce `minSupportedClientVersion` hard-update modal | 5–6d |
| **3C: Multi-Brand CI/CD Matrix & Update Channels** | `.github/workflows/native-brand-release.yml` | 1E, 3A, 3B | After 3A | Matrix release workflow builds, signs, notarizes, and publishes EAS Update OTA + native binaries per brand with isolated channels, rollback procedure, and automated 3-tier distribution (default container app, ABM Custom Apps / Managed Play Private, client-owned dev account API-key submission) | 6–8d |

---

## 5. Execution Model & Quality Gates

- **Execution Engine:** Because v1 relies heavily on OS-level integrations (Electron preload/IPC/TCC/signing, Expo CNG/Xcode/iOS Simulator/Android Emulator, live macOS GUI testing), slices execute on a dedicated macOS builder host using coordinated coding agents with cross-model adversarial review rather than unattended cloud-only pipelines.
- **PR Cadence:** Separate, focused PR per slice (e.g., `0A`, `0B`, `0C`, `0D`, `0E` in parallel), each with:
  - `.changeset/<slug>.md` whenever touching `packages/`, `migrations/`, or `metadata/` (`minor` only for schema/metadata migrations, else `patch`)
  - Unit tests + integration tests (where server/schema seams change) + `npm run check:guards` + `npm run check:standards` + `npm run check:ui` (for CSS/SCSS)
  - Real, visually verified screenshots / live runtime evidence (strictly synthetic user data, zero PII, zero internal-brand references)
  - Standard merge commit (`--merge`, preserving full commit history; never squash-merge) after maintainer approval of each PR/phase.

---

## 6. Baseline Visual Evidence (Verified Live Captures)

All screenshots below were captured live against Electron 35 and `MJExplorer` (`v6.3.0-edge.5`) using synthetic/demo workspace data (zero personal PII):

| Capture | Viewport / Host | Key Verified Observation |
|---|---|---|
| [DesktopApp Electron 35 (Live Explorer)](./assets/01-desktop-electron-live-explorer.png) | `1280×820` (`2×`) · Electron 35 macOS | Live `MJExplorer` rendered inside Electron 35; empirically exposed ESM preload crash (`hasBridge: false`), missing CSP header warning, and frameless titlebar inset gap |
| [Explorer Login — Phone](./assets/02-explorer-login-390.png) | `390×844` · Chromium Mobile | Pre-auth login stacks cleanly with `0px` overflow; theme toggle `40×40px` (`< 44px`); missing `viewport-fit=cover` & `manifest.webmanifest` |
| [Explorer Home — Large Phone](./assets/03-explorer-home-430.png) | `430×932` (`2×`) · Chromium Mobile | `0px` document overflow, **but** exposes real card search-input overflow past the rounded border, header buttons at `36×36px` / `50×32px` (`< 44px`), and crowded hero pill |
| [Explorer Nav Drawer — Phone](./assets/04-explorer-drawer-390.png) | `390×844` (`2×`) · Chromium Mobile | Hamburger slide-in drawer works cleanly (retained per ADR-7) |
| [Explorer Home — Tablet](./assets/05-explorer-home-768.png) | `768×1024` (`2×`) · Chromium Tablet | 2-column KPI grid stacks cleanly with `0px` overflow |
| [Explorer Data Explorer — Tablet](./assets/06-explorer-data-explorer-768.png) | `768×1024` (`2×`) · Chromium Tablet | 2-column Saved Views cards render cleanly at tablet width |
| [Explorer Data Explorer — Phone](./assets/07-explorer-data-explorer-390.png) | `390×844` (`2×`) · Chromium Mobile | Authenticated phone Data Explorer (`0px` overflow); KPI cards stack cleanly, though title renders raw slug `data-explorer` and the floating chat FAB overlaps the bottom-right `Shared` badge |

![DesktopApp Electron 35 Live Explorer](./assets/01-desktop-electron-live-explorer.png)
![Explorer Home 430x932](./assets/03-explorer-home-430.png)
![Explorer Drawer 390x844](./assets/04-explorer-drawer-390.png)
![Explorer Data Explorer 390x844](./assets/07-explorer-data-explorer-390.png)
![Explorer Data Explorer 768x1024](./assets/06-explorer-data-explorer-768.png)
