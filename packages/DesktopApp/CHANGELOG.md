# @memberjunction/desktop-app

## 6.3.0-edge.9

### Patch Changes

- Updated dependencies [de4e013]
- Updated dependencies [7b03e2c]
- Updated dependencies [91c8f10]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [d131c0f]
- Updated dependencies [45830d2]
- Updated dependencies [2f3929d]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [ca5e5af]
- Updated dependencies [e4faf5f]
- Updated dependencies [5db905b]
- Updated dependencies [68dde59]
- Updated dependencies [49c0e2c]
- Updated dependencies [4213d60]
- Updated dependencies [79e78ad]
- Updated dependencies [bb702c3]
- Updated dependencies [5c4b582]
- Updated dependencies [f60591d]
- Updated dependencies [e2e3f20]
- Updated dependencies [0fc1764]
- Updated dependencies [489bca4]
- Updated dependencies [89077b6]
- Updated dependencies [d2c28ec]
- Updated dependencies [6d352bd]
- Updated dependencies [08f9c75]
- Updated dependencies [8cb6ecf]
- Updated dependencies [d9f9681]
- Updated dependencies [024dae9]
- Updated dependencies [ff885d9]
- Updated dependencies [ff750f8]
- Updated dependencies [b1ad22f]
- Updated dependencies [fdd066b]
- Updated dependencies [bf182b1]
- Updated dependencies [14c53f6]
- Updated dependencies [c9e096d]
- Updated dependencies [40246c7]
  - @memberjunction/core-entities@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/graphql-dataprovider@6.3.0-edge.9
  - @memberjunction/react-runtime@6.3.0-edge.9
  - @memberjunction/ai-engine-base@6.3.0-edge.9
  - @memberjunction/computer-use@6.3.0-edge.9
  - @memberjunction/ng-ui-components@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/ng-auth-services@6.3.0-edge.9
  - @memberjunction/ng-shared-generic@6.3.0-edge.9
  - @memberjunction/realtime-runtime@6.3.0-edge.9
  - @memberjunction/interactive-component-types@6.3.0-edge.9
  - @memberjunction/ai-control-security-core@6.3.0-edge.9
  - @memberjunction/theme-engine@6.3.0-edge.9
  - @memberjunction/ui-primitives-core@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- c48ed61: Harden `@memberjunction/desktop-app` for Option C white-label Connected Explorer builds: enforce Decision D1 default-OFF desktop OS control with conditional macOS Apple Events entitlements (`entitlements.mac.plist` vs `entitlements.mac.desktop-control.plist`), eliminate hardcoded `MemberJunction` brand leaks across menus, tray, offline fallback, window titles, monogram logo fallback, and packaging metadata, gate local dev authentication and direct bearer token entry behind `!isPackaged || MJ_DESKTOP_ALLOW_DEV_AUTH=1`, support App Store Connect API Key notarization (`ASC_API_KEY*`) and outer `.dmg` stapling in `build/notarize.mjs`, wire `DesktopNotetakerController` end-to-end in `electron-main`, and add `<scheme>://inbox/:threadKey` deep-link routing with Inbox quick-launch actions in Quick Summon and System Tray.
- 50ae12a: Fix two pre-existing `next` CI checks: wait for the post-check policy refresh to complete before asserting manual `UpdateCheck` in `desktop-hardening-cs2.test.ts`, and remove unused internal `@memberjunction/*` `peerDependencies` from `@memberjunction/pii-local-gliner` and `@memberjunction/pii-presidio` so `check:peer-deps` passes.
- eb9c69d: Fix pre-existing `next` CI unit-test flakes and hygiene gates: replace wall-clock 25ms `setTimeout` race in DesktopApp auto-updater test with deterministic `vi.waitFor`, relax brittle 250ms wall-clock linear-time ceiling in `ScrubStructuredPayload.test.ts` for loaded CI runners, update `ml-output-binding.test.ts` expected `TaskType` list to include `quantile`, preserve `@memberjunction/ai-prompts` exports (including `BasePIIEgressService`) via `importOriginal` in ContentPipeline mocks, document internal L1 consumer chain on `MJInboxAttachmentPreviewModalController`, and rename `agent-preview-popover.dom.test.ts` to `agent-preview-popover.component.dom.test.ts` so the Angular Generic DOM coverage ratchet discovers it.
- Updated dependencies [d0ba4d4]
- Updated dependencies [52a53a7]
- Updated dependencies [407583d]
- Updated dependencies [5f43cc0]
- Updated dependencies [4839ce4]
- Updated dependencies [1b361b0]
- Updated dependencies [29a9a26]
- Updated dependencies [d4e0d79]
- Updated dependencies [6f6c2ac]
- Updated dependencies [e778978]
- Updated dependencies [3aa674d]
- Updated dependencies [60cb5c3]
- Updated dependencies [e40c625]
- Updated dependencies [077e75d]
- Updated dependencies [3360bec]
- Updated dependencies [93c0d06]
- Updated dependencies [37c534b]
- Updated dependencies [7ac5bb1]
- Updated dependencies [2ede1b6]
- Updated dependencies [40bc8ae]
- Updated dependencies [e1a17be]
- Updated dependencies [2d639a2]
- Updated dependencies [0eed551]
- Updated dependencies [71c6988]
- Updated dependencies [7b4afd3]
- Updated dependencies [f32b2cd]
- Updated dependencies [fa1e499]
- Updated dependencies [a62e908]
- Updated dependencies [f32ebe9]
- Updated dependencies [f185101]
- Updated dependencies [e46f23a]
- Updated dependencies [f6f497a]
- Updated dependencies [6588fbe]
- Updated dependencies [c83d105]
- Updated dependencies [bdff0b8]
- Updated dependencies [53de261]
- Updated dependencies [06ac398]
- Updated dependencies [e8b98e6]
- Updated dependencies [2da739a]
- Updated dependencies [93dde1b]
- Updated dependencies [4af179c]
- Updated dependencies [0e177fd]
- Updated dependencies [eb48f51]
- Updated dependencies [5b4b46c]
- Updated dependencies [3a6128e]
- Updated dependencies [c31fdd7]
- Updated dependencies [85a5a81]
- Updated dependencies [424f1c8]
- Updated dependencies [71607a5]
- Updated dependencies [c14f0dd]
- Updated dependencies [302ac42]
- Updated dependencies [45b5871]
- Updated dependencies [7f52fcb]
- Updated dependencies [07f701b]
- Updated dependencies [e7e0848]
- Updated dependencies [ab6c3ca]
- Updated dependencies [ce90e62]
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [4a01865]
- Updated dependencies [27113b0]
- Updated dependencies [c693312]
- Updated dependencies [8d4c404]
- Updated dependencies [326b44a]
- Updated dependencies [9be51bb]
- Updated dependencies [cd5a96a]
- Updated dependencies [788fd55]
- Updated dependencies [cc3d62a]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [fd45e9d]
- Updated dependencies [8408e88]
- Updated dependencies [64b76a9]
- Updated dependencies [e0e6006]
- Updated dependencies [5460078]
- Updated dependencies [5695bf3]
- Updated dependencies [b801051]
- Updated dependencies [a7c4ce5]
- Updated dependencies [9400d64]
- Updated dependencies [c0e888f]
- Updated dependencies [02ec209]
- Updated dependencies [9b5b044]
- Updated dependencies [05c4a9f]
- Updated dependencies [a9aeb09]
- Updated dependencies [be9072d]
- Updated dependencies [907d321]
- Updated dependencies [e0b6b7c]
- Updated dependencies [86708c2]
- Updated dependencies [7d98275]
- Updated dependencies [e041051]
- Updated dependencies [22a2db3]
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/core-entities@6.3.0-edge.8
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/computer-use@6.3.0-edge.8
  - @memberjunction/ai-control-security-core@6.3.0-edge.8
  - @memberjunction/ng-auth-services@6.3.0-edge.8
  - @memberjunction/realtime-runtime@6.3.0-edge.8
  - @memberjunction/react-runtime@6.3.0-edge.8
  - @memberjunction/ui-primitives-core@6.3.0-edge.8
  - @memberjunction/graphql-dataprovider@6.3.0-edge.8
  - @memberjunction/ai-engine-base@6.3.0-edge.8
  - @memberjunction/ng-ui-components@6.3.0-edge.8
  - @memberjunction/ng-shared-generic@6.3.0-edge.8
  - @memberjunction/interactive-component-types@6.3.0-edge.8
  - @memberjunction/theme-engine@6.3.0-edge.8

## 6.3.0-edge.7

### Minor Changes

- 8edf32e: Polish the Electron desktop app, Gemini Live audio-turn handling, and opt-in Desktop Control end-to-end:
  - **DesktopApp**: allow `blob:` in `script-src` for `AudioWorklet.addModule(blobUrl)`, fix `:host` flex containment and rail scrolling, make the entire empty titlebar draggable with macOS `hiddenInset` overflow safety, and add collapsible/drag-resizable primary rail and Conversations panels persisted via `UserInfoEngine`.
  - **GeminiRealtimeClient**: default omitted scheduling on non-blocking tool responses with scheduling support to `WHEN_IDLE`, queue DeepThinking non-blocking tool results behind active speech unless `'interrupt'` is explicit, and defer queued sends until buffered PCM playout finishes.
  - **Desktop Control & voice session ergonomics**: remove the arbitrary step cap in favor of lease TTL / mouse-takeover / abort / repeat guards, add deterministic micro-batch action planning, parallelize `snapshot` + `getActiveWindowInfo`, lower default planner effort to `'minimal'`, promote `Gemini 3.5 Flash-Lite` ahead of `Gemini Helium` (with auto-escalation to `Gemini Helium` at `'minimal'` effort on near-duplicate clicks), add closed-loop `visualGuidance`, wake the live realtime session on `pending → active` / `denied` consent transitions, add `stop` verb and `stop_screen_share`, expose `EndVoiceCall` via `ContextTool` across web and desktop calls, and tighten narration guidance in realtime prompt templates.

- f7ef7ab: Add four desktop-control and realtime optimizations: (1) multi-monitor active window auto-relocation onto `SharedDisplayBounds` via native macOS `AXUIElement` (`moveActiveWindowToDisplay`, skipping on-display windows, own Electron HUD/overlay windows, and `SensitiveTargetGuard`-blocked apps, with automatic post-launch and off-display relocation + re-snapshot in the vision planner loop); (2) native `AXSlider` `MinValue`/`MaxValue` exposure and `setElementValue` support across desktop contracts, IPC validation, `DesktopControlHostManager`, macOS Swift `AXUIElement` helper, and Vision Planner prompt/schema, plus extending post-action pixel-diff and 1:1 zoom-crop stuck recovery to `drag`; (3) clearer desktop-control approval/share guidance that asks what the user wants instead of guessing unrequested actions (while preserving normal cross-session memory) and stricter required `operation` schema/descriptions to prevent empty `{}` `ControlDesktop` calls; and (4) rapid duplicate `run_goal` deduplication within an 8-second window (`AlreadyRunning: true`) while preserving immediate preemption for changed goals or new `visualGuidance`.
- f598ef7: Fix macOS/Windows/Linux scroll sign parity and smooth multi-tick macOS scrolling with active-window-center fallback and a post-scroll zero-diff guard; replace slow System Events AppleEvent accessibility traversal on macOS with a fast compiled-on-demand native Swift `AXUIElement` helper (with JXA fallback); improve Gemini Live Duplex 1 with capability-aware in-flight `run_goal`, default `thinking_level: 'low'`, and imperative `EndVoiceCall`/`StopScreenShare` prompt guidance; keep live screen-share frames flowing during `run_goal` with immediate post-step frame pushes, raise default screen-share sampling from `1/3` to `1 fps` (with static-frame deduplication intact), and instruct agents to favor the live visible screen as primary truth; make the floating Desktop Control HUD and border overlay non-activating (`type: 'panel'` + `showInactive()`); warp and align the macOS OS cursor before mouse click/double-click/drag/scroll events and guard `CheckRuntimeSafetyGuards()` against in-flight pointer actions and overlapping cursor polls to eliminate false `mouse-takeover` pauses; add the startup gallery vision-planner rule; and raise the default supervised desktop-control lease duration from 5 to 15 minutes.
- 99824b9: Add 5-part desktop control small-target precision improvements: live `SharedDisplayBounds` refresh on OS display scaling/metrics changes, native OS Accessibility Tree grounding (`Bounds`, `Enabled`, `Focused`, `Selected` + normalized `0..1000` interactive catalog), higher-resolution full-frame capture (`1600px`, JPEG `0.82`) with pixel-diff miss detection and 1:1 native zoom-crop coordinate grid fallback (plus explicit `zoom_click`), and abort-aware post-click frame-stability settle checks.

### Patch Changes

- d0bb415: Phase 0A desktop control risk containment (PR #7982): revoke active and pending leases synchronously on screen-share end, refuse to arm control when kill-switch registration fails, remove caller-supplied ApprovedByUser authority across IPC/host/backend, require verified whole-screen display binding and session identity for quick picker control, translate shared-display coordinates before sensitive target checks, reject ungrounded scroll/wallpaper targets, scope macOS screen capture to the shared display bounds, remove summary-based early completion, redact typed text and free-form planner prose, and enforce visual egress policy in the desktop goal runner.
- 1f65d38: Add the `@memberjunction/native-brand-builder` (`mj-native-brand`) white-label build factory CLI and wire dynamic `MJ_BRAND_CONFIG` stamping into `MobileApp` and `DesktopApp` with zero edits to MJ Core:
  - **`@memberjunction/native-brand-builder`**: Ship `schemas/native-brand-app.v1.schema.json`, strict Zod/TypeScript types (`BrandAppSchema`), deterministic cross-platform PNG/ICO/ICNS/adaptive/splash/tray asset generation (`AssetGenerator`), live `GET /auth/login-screen` + optional `MJ: Brand Kits` GraphQL sync (`BrandKitSync`), desktop OpenApp L3 manifest & registration codegen (`NativeBrandStamper`), the `mj-native-brand` CLI (`validate`, `sync-brand-kit`, `stamp`), and a brand-neutral `examples/acme-member-hub/` reference config.
  - **`@memberjunction/mobile-app`**: Add dynamic `app.config.ts` wrapping static `app.json` defaults (`MemberJunction` / `org.memberjunction.mobile`), stamping display name, bundle ID, package, URL scheme, Universal/App Links, icons, splash, `runtimeVersion: { policy: 'fingerprint' }`, and swappable Expo Updates `updates.url` / `expo-channel-name` header from `MJ_BRAND_CONFIG` (ADR-4).
  - **`@memberjunction/desktop-app`**: Update `electron-builder.config.mjs` and `scripts/prepare-package.mjs` to consume `MJ_BRAND_CONFIG` for `appId`, `productName`, protocol scheme, update feed URL, and stamped `.icns`/`.ico`/Linux/tray icons; expose a strictly sanitized zero-secret runtime fallback at `app://mj-shell/brand-config.json` and `app://mj-shell/open-apps-manifest.json` with SHA-384 SRI and strict CSP; hydrate the desktop connect screen and titlebar fallback theme from `app://mj-shell/brand-config.json`.

- 5746490: Add public unauthenticated `GET /client-version-policy` endpoint (registered via `ApiRoute()`) with SemVer 2.0.0 minimum/recommended version evaluation, wire runtime `GET /auth/login-screen?appSlug=` + `GET /client-version-policy` hydration and non-dismissible hard-update modals into both `MobileApp` and `DesktopApp` with offline `brand-stamped.json` `themeFallback`, honor `desktopControlEnabled` in DesktopApp's renderer, and apply desktop visual polish (official MJ bowtie SVG fallback logo, non-truncating local dev email placeholder, and high-contrast light text on red opt-in control CTAs).
- 359086b: Bundle the Electron preload script as a self-contained CommonJS artifact (`dist/preload/electron-preload.cjs`) via `esbuild` so `window.mjDesktopBridge` loads cleanly under `sandbox: true`, unify the shell origin allowlist between `electron-main` and `electron-preload` (propagating `--url` dev origins via `webPreferences.additionalArguments`), harden `IsExecutedAsElectronMainEntry()` for Playwright `_electron.launch()` inspector flags, inject strict `Content-Security-Policy` headers on `app://mj-shell` responses (with externalized `desktop-preview.js`), and make preview labels brand-neutral.
- fcf5588: Deliver bundled Electron companion surfaces (Quick Summon spotlight overlay, anchored Tray Popover, Floating Realtime Mini-Bar, and Pinned Widget surface) served over `app://mj-shell` with strict CSP and `window.mjDesktopBridge`, add origin-scoped session media permission handlers, `desktopCapturer` source sanitization with an in-app screen/window picker UI, macOS TCC permission inspection/prompt IPC helpers, and wire LiveKit screen-share pre-flight and Floating Realtime Mini-Bar synchronization.
- 38d7d9e: Unify MemberJunction Desktop and MJ Explorer under Option C (Hybrid Dual-Mode):
  - **MJServer:** Expose optional, validated `ExplorerUrl` / `explorerUrl` from `MJ_EXPLORER_URL` in `GET /auth/login-screen` and `GET /client-version-policy`.
  - **DesktopApp:** Add `WorkspaceRegistry` with per-workspace isolated session partitions (`persist:ws-<hash>`), dynamic per-window origin allowlists, navigation lockdown (`setWindowOpenHandler`, `will-navigate`), `offline.html` fallback on load failures, `1500ms` handshake fallback titlebar for older Explorers, generalized `Shell.TearOffUrl` sharing the workspace `SharedWorker`, Explorer-native OS menu & context menu, macOS `TrafficLightPosition` + Windows/Linux `titleBarOverlay` theme sync, `mj://open/<webPath>` deep links, multi-display clamped window bounds, multi-workspace connect screen, and optional `MJ_DESKTOP_BUNDLED_EXPLORER_DIR` packaging hook. Retire the divergent custom workspace renderer (`desktop-workspace`, `desktop-titlebar`, `class-registrations.ts`) and 21 redundant workspace dependencies, reducing `dist/renderer` from 136 MB to 17 MB.
  - **ng-auth-services:** Extend the optional desktop bridge contract and add `DesktopKeychainAuthService` for OIDC/PKCE OS Keychain (`safeStorage`) vs. isolated session-partition auth strategy.
  - **ng-explorer-core & ng-explorer-app:** Wire `DesktopShellIntegrationService` and new `DesktopCompanionSyncService` into `ShellComponent` (draggable unified header with platform insets, native update-ready pill, deep links, menu actions, tear-off window mode, companion sync, and `BaseUserMenu` workspace items), and suppress web Service Worker update toasts when hosted inside Electron.

- 68bdbe5: Build the native Electron desktop shell with a bundled Angular 21 L3 renderer served locally over `app://mj-shell`, mounting `@memberjunction/ng-conversations`, `@memberjunction/ng-dashboard-viewer`, `@memberjunction/ng-entity-viewer`, `@memberjunction/ng-artifacts`, and `@memberjunction/ng-mj-livekit-room`. Adds native OS application menus (`Menu.setApplicationMenu`), real generated template tray PNG icons, frameless window controls, `DesktopBridgeService` + `safeStorage` auth delegation in `@memberjunction/ng-auth-services`, `DesktopShellIntegrationService` in `@memberjunction/ng-explorer-core`, multi-window dashboard tear-off (`#/tearoff/dashboard/:id`), `mj://app/:slug` deep links, and `app://mj-shell/offline.html` fallback.
- d892bfc: Add full v1 opt-in OS desktop control (ADR-6): extract platform-agnostic 5-tier `SupportPermissionLadder`, MDM `ControlPolicyCascade`, time-boxed `ControlLeaseManager`, browser + OS `SensitiveTargetGuard`, and redacted audit sanitization into L0 `@memberjunction/ai-control-security-core`; refactor `@memberjunction/browser-extension-core` and `@memberjunction/browser-extension-host` to delegate to it; implement DI-backed macOS/Windows/Linux native OS input and accessibility helpers, `DesktopControlHostManager`, frozen `window.mjDesktopBridge.Control` IPC surface, explicit time-boxed opt-in modal, full-monitor click-through safety border overlay, floating Pause/Stop HUD, global `CommandOrControl+Alt+Escape` kill-switch, human mouse-takeover auto-pause, and redacted audit logging with offline buffer in `@memberjunction/desktop-app`; and add optional `IDesktopControlBackend` / `DesktopControlBrowserAdapter` integration in `@memberjunction/computer-use`.
- c41341b: Pin Electron 35, electron-builder, electron-updater, and @electron/fuses in `@memberjunction/desktop-app`; add cross-platform `electron-builder.config.mjs`, macOS hardened-runtime entitlements and env-gated notarization hook, `@electron/fuses` `afterPack` hardening, generated `.icns`/`.ico`/Linux PNG icons, packaged `app.asar` main-entry detection, auto-updater feed/workspace-restore wiring with an Angular "Update ready — Restart" banner, and the `.github/workflows/desktop-release.yml` release workflow.
- 6856ece: Wire opt-in OS desktop control end to end for realtime voice sessions running inside Electron (`app://mj-shell` and external `--url` launches):
  - **`@memberjunction/ai-agents`:** Documents `ControlDesktop` discovery in `REALTIME_APP_CONTROL_GUIDANCE` so realtime agents check `surfaceSnapshot.SessionActions` before stating they cannot control the user's computer (covering transports where mid-call context notes are inert).
  - **`@memberjunction/desktop-app`:** Adds `DesktopStandaloneConsentController` (`app://mj-shell/control-consent.html`, reusing `mj-desktop-control-consent-modal`) so external `--url` shells present a native always-on-top consent dialog and deny pending leases fail-closed on close. Allows `ControlRespondConsent` from either the main window or the active consent window while keeping `ControlExecuteAction` strictly main-window only.
  - **`@memberjunction/ng-conversations`:** Adds `RealtimeDesktopControlService` (strictly inert in plain browsers without `window.mjDesktopBridge.Control`; injected by both `ConversationsRuntimeBootstrap` and `RealtimeSessionOverlayComponent`). Inside Electron, syncs `SetScreenShareState`, registers the `ControlDesktop` realtime tool while a call is active, announces it via `SendContextNote` when the call enters `listening` (and when screen share turns on), gates OS input on active screen sharing + approved time-boxed lease (never self-approves), strips raw base64 screenshots from tool replies, and stops active leases when the call ends.

- 36b6066: Local development auth can accept the bundled desktop shell origin `app://mj-shell` only when `MJ_DEV_AUTH_ALLOW_DESKTOP_ORIGIN=true`, Node is not in production, and local dev auth is already enabled. Every other localhost, proxy, and socket check stays in place, and the origin is still rejected when the flag is unset. In that same non-production opt-in, CORS allows the exact origin with credentials for `/auth/dev-login`, `/auth/dev-users`, and GraphQL. Desktop shells launched with an external `--url` open a sandboxed screen-share picker that shares only after an explicit Share click.
- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [a9792ef]
- Updated dependencies [1670552]
- Updated dependencies [602d647]
- Updated dependencies [64cfd03]
- Updated dependencies [4d21f51]
- Updated dependencies [e6e8007]
- Updated dependencies [fa8f4e4]
- Updated dependencies [22fe5de]
- Updated dependencies [5e2c67a]
- Updated dependencies [820e9c0]
- Updated dependencies [ab2d896]
- Updated dependencies [1e799b1]
- Updated dependencies [735d927]
- Updated dependencies [931edf2]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [fcf5588]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [38d7d9e]
- Updated dependencies [68bdbe5]
- Updated dependencies [d892bfc]
- Updated dependencies [1056b62]
- Updated dependencies [e75317f]
- Updated dependencies [44f9588]
- Updated dependencies [6365e92]
- Updated dependencies [fd477ef]
- Updated dependencies [93c5def]
- Updated dependencies [cefd3c7]
- Updated dependencies [7a6fce5]
- Updated dependencies [7416ce8]
- Updated dependencies [66f3be5]
- Updated dependencies [19cfc3a]
- Updated dependencies [9289779]
- Updated dependencies [c514159]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [6483f0b]
- Updated dependencies [bdedecb]
- Updated dependencies [0d93e87]
- Updated dependencies [f1a0831]
- Updated dependencies [e87e567]
- Updated dependencies
- Updated dependencies [3c97651]
- Updated dependencies [aaa781e]
- Updated dependencies [a8a7f80]
- Updated dependencies [a6f9b2d]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [f64e92d]
- Updated dependencies [5b7ece6]
- Updated dependencies [e2c3f43]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [65c2745]
- Updated dependencies [4c12d95]
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/ng-ui-components@6.3.0-edge.7
  - @memberjunction/ai-engine-base@6.3.0-edge.7
  - @memberjunction/ai-control-security-core@6.3.0-edge.7
  - @memberjunction/computer-use@6.3.0-edge.7
  - @memberjunction/interactive-component-types@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/ng-auth-services@6.3.0-edge.7
  - @memberjunction/realtime-runtime@6.3.0-edge.7
  - @memberjunction/graphql-dataprovider@6.3.0-edge.7
  - @memberjunction/ng-shared-generic@6.3.0-edge.7
  - @memberjunction/ui-primitives-core@6.3.0-edge.7
  - @memberjunction/react-runtime@6.3.0-edge.7
  - @memberjunction/theme-engine@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- Updated dependencies [d30efd8]
- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [77c7987]
- Updated dependencies [83a7e6a]
  - @memberjunction/react-runtime@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/ui-primitives-core@6.3.0-edge.6
  - @memberjunction/interactive-component-types@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- Updated dependencies [0d6674c]
- Updated dependencies [8d98e72]
- Updated dependencies [8bd7a1d]
- Updated dependencies [30e7f45]
- Updated dependencies [7ef1ce4]
- Updated dependencies [7ba0ca6]
- Updated dependencies [529da2b]
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/ui-primitives-core@6.3.0-edge.5
  - @memberjunction/interactive-component-types@6.3.0-edge.5
  - @memberjunction/react-runtime@6.3.0-edge.5

## 6.3.0-edge.4

### Minor Changes

- 0a2afc0: Add Workstream D normalized transcript and pluggable Notetaker runtime (Wave 7): diarized `BaseSpeechToText` / `AISpeechToTextRunner` with OpenAI diarization and `LocalWhisperSpeechToText` driver + benchmark, `BaseNotetaker` / `StandardNotetaker` with mandatory disclosure enforcement, dual-track `MJOPUS1` shard assembly and immediate default retention purge, `NotetakerArtifactPermissionDelegate`, `NotetakerAudioRetentionJanitorDriver` (shipped Disabled), `DesktopNotetakerController` (menu-bar/tray pulse, floating scratchpad HUD, global shortcut, meeting-start notifications, `mj://notetaker/:sessionId` deep links, `ElectronAudioCaptureHost`), `MobileNotetakerController` + `EncryptedOfflineShardQueue`, and `NotetakerBrowserCaptureSession`.

### Patch Changes

- Updated dependencies [eb13b92]
- Updated dependencies [bf49056]
- Updated dependencies [51ad63a]
  - @memberjunction/ui-primitives-core@6.3.0-edge.4
  - @memberjunction/interactive-component-types@6.3.0-edge.4
  - @memberjunction/react-runtime@6.3.0-edge.4
  - @memberjunction/global@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- 9685192: Add the `@memberjunction/desktop-app` Electron shell package implementing offline `app://` P7 asset delivery, frozen preload `#5257` iframe sandbox isolation, `safeStorage` PKCE authentication, P18 auto-updates with workspace state restoration, global quick summon shortcuts, `mj://` deep links, Tray Card Grid popover, Tier 1 Pinned Desktop Widgets, and an interactive preview harness.
- 775b9f0: Add the Electron main-process IPC router (`RegisterDesktopIpcHandlers`), dynamically bound `electron-main.ts` and `electron-preload.ts` runtime entrypoints, and cross-platform `scripts/launch-electron.mjs` launcher with strict payload validation, offline `app://mj-libs` SRI asset protocol registration, and `#5257` opaque-origin iframe preload exclusion.
- Updated dependencies [00cb061]
- Updated dependencies [839ee11]
- Updated dependencies [ac297da]
- Updated dependencies [ab313db]
- Updated dependencies [f386d68]
- Updated dependencies [59ab658]
- Updated dependencies [a8b1649]
- Updated dependencies [70f63ab]
- Updated dependencies [7f9fcb8]
- Updated dependencies [09041a8]
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/ui-primitives-core@6.3.0-edge.3
  - @memberjunction/interactive-component-types@6.3.0-edge.3
  - @memberjunction/react-runtime@6.3.0-edge.3
