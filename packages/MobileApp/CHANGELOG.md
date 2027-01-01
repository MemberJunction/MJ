# @memberjunction/mobile-app

## 6.3.0-edge.9

### Minor Changes

- b09fde2: Declared (virtual) columns: an entity's `Configuration.AdditionalSchemaInfo` (or `additionalSchemaInfo.json`) can declare columns CodeGen calculates in the base view or adds to the table, and settings for existing fields.
  - Eleven junction and action entities gain a `RecordName` name field, and four entities gain an `EntityAction` name column.
  - A name field someone pinned by hand stays the name, also when an upgrade adds a declared one; CodeGen warns about it.
  - A declared column is hidden from users who may not read what it is built from, and from everyone when it reads a server-only field, or an encrypted field the API may not decrypt.
  - CodeGen applies and retracts value lists, and materializes base views, only for entities in the schemas it manages.
  - A comment that quotes a hidden declared column or is anchored to one is hidden from the same users, and a comment is refused when the server cannot read the record to check it.
  - `spDeleteUnneededEntityFields` keeps the field of every declared column until CodeGen has finished removing the column.
  - Only a metadata push may set `Entity.Configuration.AdditionalSchemaInfo`, and only CodeGen may set `EntityField.Configuration.DeclaredColumn`.
  - `GetEntityRecordNames` makes one query per entity batch and reports a failed lookup separately from "no name".
  - `baseViewExcludedFields` no longer leaves out other computed columns.
  - On PostgreSQL, user search covers a declared text column that is marked searchable, although its field has no recorded length.
  - On PostgreSQL, rewriting a base view keeps the grants and the comment a database administrator gave it.
  - Sort, date and total pickers in views no longer offer fields hidden from the user.

- ca5e5af: Introduce the MJ Diagrams 4th office pillar and unify Workflow Studio visual overlays across MemberJunction with zero database schema migrations:
  - **L0/L1 Diagram Engine & Isolated Multi-Format Codecs (`@memberjunction/diagram-core`, `./formats`, `./dom`)**: Schema version 2 multi-page/multi-layer `DiagramDocument`, shared immutable `BuildDiagramScene` and concrete palette resolver (`ResolveDiagramExportTheme`), deterministic vector SVG and multi-page vector PDF writers, browser `@2x` Canvas 2D PNG export (`PNG_BROWSER_ONLY` server guard), cancellable module Web Worker layout runner, and XXE/ZIP-bomb-hardened `.vsdx`, `.drawio`, `.lucid`, 5-dialect Mermaid, and SVG import/export.
  - **CRDT Collaboration, Frozen FLS Projection & Opt-In Tool Inheritance (`@memberjunction/artifacts-core`, `@memberjunction/core-entities`, `@memberjunction/core-entities-server`, `@memberjunction/server`, `@memberjunction/ai-agents`, `@memberjunction/ai-core-plus`)**: Leaf `RoomKind: 'diagram' | 'workflow'` rooms with keyed `Y.Map` roots, deterministic `MaterializeDiagram` repair, selective undo, `ProjectDiagramForFreeze` card masking (`"Restricted card"`) and Workflow secret stripping, typed `Mutates`/`Permission` tool definitions, `DiagramToolLibrary`, opt-in immediate-parent inheritance (`JSON -> Diagram -> Workflow`), and `Diagram Builder` AI skill + Realtime `ArtifactWorkspace` presence.
  - **Standalone Studio, 4-Pillar Library & Unified Workflow Studio (`@memberjunction/ng-diagram-studio`, `@memberjunction/ng-artifacts`, `@memberjunction/ng-workflow-studio`, `@memberjunction/ng-flow-editor`, `@memberjunction/ng-conversations`, `@memberjunction/ng-explorer-core`, `@memberjunction/ng-core-entity-forms`, `@memberjunction/workflow-studio-core`)**: New L2A `<mj-diagram-studio>`, registered `DiagramArtifactViewerPlugin`, 4-pillar Library Create (`Docs · Sheets · Slides · Diagrams`) and connected-drive transfer, Workflow lifted visual overlays (`AIAgent.TypeConfiguration.diagram`), decorative annotation palette, concise 2–5 word connector pills (`EdgesByPathID[*].Label`), and refreshed class-registration manifests.
  - **All 15 Shipped MJ Core Flow Agents & Documentation (`metadata/agents/`, `metadata/CLAUDE.md`, `guides/`)**: Upgraded all 8 C1–C8 Core Workflows and all existing shipped Flow agents with TB vertical layouts, shaded phase zones, decision diamonds, callout annotations, crisp connector pills, and 100% compiler equivalence (preserving User Onboarding's unreachable `Permission Denied - Employees` baseline), plus permanent Shipped Workflow Visual Quality SOP and updated guides.

- d2c28ec: Add two complementary Explorer and Chat navigation primitives:
  1. **Pluggable Entity → App Record Opener Registry (`BaseEntityRecordOpener`)**: `NavigationService.OpenEntityRecord` now resolves priority-ordered `BaseEntityRecordOpener` subclasses (registered via `@RegisterClassEx`, with lazy chunk discovery and `{ ForceEntityForm: true }` opt-out for raw-table surfaces like Data Explorer) before falling back to the generic Entity Form. Ships built-in `InboxThreadRecordOpener` (`MJ: Inbox Threads`) and `InboxMessageRecordOpener` (`MJ: Inbox Messages`, minimal `ResultType: 'simple'`, `Fields: ['ThreadID']` lookup) so clicking Inbox citations opens Unified Inbox zoomed directly to `?thread=<id>`.
  2. **Direct `OpenApp` Navigation Chips in Chat**: Extends `@memberjunction/ai-core-plus` and `@memberjunction/ng-conversations` to parse, sanitize (rejecting prototype-pollution keys, unsafe schemes, control characters, and XSS), and render both `@{type:"app",...}` and `[[app:...]]` inline app-navigation chips, bubbling a Router-free `(OpenApp)` event up to Explorer Chat hosts wired to `NavigationService.SwitchToAppByNameOrID`, with matching guidance in the Loop agent system prompt and Inbox Management skill.

### Patch Changes

- f4e83bb: Upgrade Mobile Unified Inbox, Calendar, and Scheduling to parity with web L0 primitives: wire instance-scoped `CalendarWindowCache` with debounced adjacent prefetch (`ComputeAdjacentPrefetchWindows`) and mutation/refresh/unmount/user-switch invalidation; persist Inbox and Calendar preferences (`UnreadOnly`, `HasAttachmentsOnly`, `Density`, `ActiveView`, `CalendarViewMode`, `HiddenCalendarSourceIDs`, `SchedulingOpen`) via `UserInfoEngine.Instance` (`INBOX_USER_SETTINGS_KEY`); introduce a single 3-way `Inbox | Calendar | Scheduling` switcher with crisp single-line 30-minute calendar event rendering across Agenda, Day, Week, and Month views; add a live Mobile Scheduling tab backed by `Inbox.GetUnifiedAvailability` and `MJ: Scheduling Event Types` with Copy/Share booking links and honest empty states; and add `guides/MOBILE_APP_GUIDE.md` alongside updated `packages/MobileApp/README.md`.
- a5054b0: Consolidate Data Viewing and Unified Inbox calendars onto a single canonical L0/L1 calendar stack (`@memberjunction/calendar-core`) with thin Angular (`@memberjunction/ng-calendar`, L1A) and React 19 (`@memberjunction/calendar-react`, L1R) adapters. Multi-account Inbox features (calendar sources sidebar, mini-month, conflict indicators, RSVP actions, live current-time line, loading skeleton, and Meeting Prep Dossier drawer) are strictly prop/event-gated and disabled by default so Data Viewing surfaces remain clean and 100% backwards-compatible. Eliminates duplicated calendar engines, DOM controllers, and CSS across `@memberjunction/inbox-core`, `@memberjunction/display-core`, `@memberjunction/inbox-react`, and `@memberjunction/mobile-app`, and documents the standing Lift-and-Gate anti-reinvention rule in `guides/UI_LAYERING_GUIDE.md`.
- Updated dependencies [de4e013]
- Updated dependencies [7b03e2c]
- Updated dependencies [91c8f10]
- Updated dependencies [b50cb91]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [0f4c647]
- Updated dependencies [d131c0f]
- Updated dependencies [45830d2]
- Updated dependencies [ad93126]
- Updated dependencies [2f3929d]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [ca5e5af]
- Updated dependencies [e4faf5f]
- Updated dependencies [5db905b]
- Updated dependencies [68dde59]
- Updated dependencies [c416f75]
- Updated dependencies [222197a]
- Updated dependencies [49c0e2c]
- Updated dependencies [4213d60]
- Updated dependencies [79e78ad]
- Updated dependencies [bb702c3]
- Updated dependencies [5c4b582]
- Updated dependencies [3ffd2a8]
- Updated dependencies [f60591d]
- Updated dependencies [f076491]
- Updated dependencies [d914fb5]
- Updated dependencies [e2e3f20]
- Updated dependencies [7559c6b]
- Updated dependencies [f343fae]
- Updated dependencies [0fc1764]
- Updated dependencies [489bca4]
- Updated dependencies [345e3d8]
- Updated dependencies [89077b6]
- Updated dependencies [d2c28ec]
- Updated dependencies [6d352bd]
- Updated dependencies [08f9c75]
- Updated dependencies [b70c735]
- Updated dependencies [8cb6ecf]
- Updated dependencies [d9f9681]
- Updated dependencies [024dae9]
- Updated dependencies [ff750f8]
- Updated dependencies [b1ad22f]
- Updated dependencies [fdd066b]
- Updated dependencies [bf182b1]
- Updated dependencies [14c53f6]
- Updated dependencies [84c62db]
- Updated dependencies [a5054b0]
- Updated dependencies [c9e096d]
- Updated dependencies [40246c7]
  - @memberjunction/core-entities@6.3.0-edge.9
  - @memberjunction/ai-core-plus@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/inbox-core@6.3.0-edge.9
  - @memberjunction/calendar-core@6.3.0-edge.9
  - @memberjunction/graphql-dataprovider@6.3.0-edge.9
  - @memberjunction/react-runtime@6.3.0-edge.9
  - @memberjunction/viewing-core@6.3.0-edge.9
  - @memberjunction/conversations-runtime@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/ai@6.3.0-edge.9
  - @memberjunction/mj-livekit-core@6.3.0-edge.9
  - @memberjunction/dashboards-core@6.3.0-edge.9
  - @memberjunction/interactive-component-types@6.3.0-edge.9
  - @memberjunction/livekit-room-core@6.3.0-edge.9
  - @memberjunction/markdown-core@6.3.0-edge.9
  - @memberjunction/theme-engine@6.3.0-edge.9
  - @memberjunction/ui-primitives-core@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- e114147: Declare `rxjs` in the mobile app, whose Metro configuration resolves it for the bundle. The required check "Detect missing and unused dependencies" now runs to its end: Knip may use 12 GB of memory, the check fails when Knip does not finish, and it also runs when a pull request changes only JavaScript files, `knip.json` or the workflow.
- 3e3aceb: Smoke-test UX polish across Inbox and MobileApp: elevate Teams/Slack multi-party group-chat titles as primary in thread list rows with vendor channel icon badge, unread count pill, and speaker-prefixed snippets; allow Teams re-sync to upgrade legacy `"Teams: ..."` / generic thread subjects to clean chat topics or non-self participant titles; add a 250ms hover-close grace timer and popover hover bridge to slim-rail flyouts (`Accounts`, `Views`, `Channels & Folders`); and register native `InboxResource`, `ChatConversationsResource`, and `ChatCollectionsResource` drivers in MobileApp so **Apps → Inbox** and **Apps → Chat** open natively instead of falling back to "opens on desktop".
- 092e1f1: Add production store PNG assets (`icon.png`, `adaptive-icon.png`, `splash-icon.png`, `notification-icon.png`, `favicon.png`) generated deterministically via `scripts/generate-assets.mjs`, remove hardcoded `app.memberjunction.example` Universal/App Link placeholders in favor of sanitized `EXPO_PUBLIC_UNIVERSAL_LINK_HOST` / brand configuration, add the `android-ci-validation` job to `.github/workflows/mobile-ci.yml`, and ship the `scripts/preflight-store-check.mjs` store-readiness verifier with unit tests.
- afe32ab: Refactor Metro bundle-diet stubs into a declarative, self-documented manifest (`STUB_MANIFEST`) with rationale and owning package metadata, add bundle-diet guards verifying all stub targets exist and no server-only packages enter the mobile dependency graph, add `scripts/check-bundle-budget.mjs` (`check:bundle-budget`) with delta and top-module attribution diagnostics, harden the live integration test harness with fail-fast `globalSetup` preflight checks and an opt-in nightly non-blocking CI job, and refresh `PLAN_CHECKLIST.md` and `docs/SCREENS.md` to match current state on `next`.
- c693312: Port and harden LiveKit-only realtime voice and MJ Meet room support (`cpv1-2A`) onto `origin/next`, backed by `@livekit/react-native`, `@memberjunction/livekit-room-core`, and `@memberjunction/mj-livekit-core`. Pin `@livekit/react-native-expo-plugin` to `1.1.0` so peer ranges and native WebRTC imports match `@livekit/react-native@2.12.0` and `@livekit/react-native-webrtc@144.2.0`. Add canonical `mj.callControl` L0 call-control messaging (`EndVoiceCall`, `StopScreenShare`, `StopCamera`) with server-side bridge host tools, server-originated/agent-only client authorization, and composed local tool handlers. Forward optional `ConversationID` through `StartLiveKitAgentRoomSession`, `MJLiveKitSessionBinding`, `MobileVoiceSession`, and `app/voice-mode.tsx` with server-side ownership validation and `CreateBridgeSessionTranscriptSink` transcript persistence. Expand Metro bundle-diet rules and polyfill deduplication (`web-streams-polyfill`, `buffer`, `expo/virtual/streams`, ES built-in shims, unused `@livekit/react-native` and server-only transitive modules) so exported iOS and Android Hermes `.hbc` bundles remain below the 12.0 MB target.
- b4b514f: Add the extensible `BaseMobileModulePlugin` & `MobileModulePluginRegistry` framework SDK with built-in `MJInbox`, `MJApprovals`, and reference `BizAppsEvents` OpenApp plugins; upgrade Mobile Home (KPI pulse strip, 1-tap pending approvals, Continue on Desktop handoff) and Unified Inbox triage (filter chips, 10s Undo, 0px AI chrome); harden App Store / Google Play compliance (`PrivacyInfo.xcprivacy` verification, remove `READ_MEDIA_IMAGES`, eliminate hardcoded `id0` store URL); enforce zero-leak white-label branding across Face ID lock, version footer, and profile; and upgrade Login for Decision D2 dual-tier auth (`GET /auth/providers` discovery, Tier 1 server switcher, clickable https Terms/Privacy links, `__DEV__` dev-options gate, and Apple Sign In capability hook).
- d95005e: Add accessible React Native UI components, lifecycle presenter, runtime factory, route (`/notetaker`), and Home/Voice/Chat entry points wired to `MobileNotetakerController` for typed note-taking with explicit disclosure, leave/swipe-back/overwrite confirmation guards, non-unmounting biometric `AppLockGate` overlay preservation, duplicate-free conversation save retries, and persist-only conversation note saves (no agent invocation). `MobileNotetakerController` now supports typed-notes-only mode without requiring fake/throwing shard stubs or unreachable queue UI; native microphone audio capture, hardware-backed AES-GCM shard storage, and live transcription are tracked for a dedicated follow-up native dev-client + server slice, and the shipped screen states that audio is not recorded or transcribed. Replace desktop-only placeholders in mobile dashboards for supported `View`, `Query`, `Artifact`, and spec-backed `Component` parts using `@memberjunction/viewing-core` (preserving saved view sort order and `GridState` columns), `@memberjunction/dashboards-core`, and `ComponentRenderer` (`DomComponentHost`) with memoized embedded specs, preserving graceful fallback only for desktop-only compiled Angular widgets, WebURL embeds, and unknown custom panels.
- c494c62: Salvage Android OAuth redirect handling, Auth0 sign-out SSO handover, and deep-link chat handoff hardening from PR #6179:
  - Intercept Android OAuth callback Intents (`<scheme>://auth?...` / `/auth?...`) in `app/+native-intent.tsx` and call `WebBrowser.maybeCompleteAuthSession()` in `useAuth0Auth` / `useMsalAuth` so Chrome Custom Tabs callbacks never hit `+not-found`.
  - Add one-shot `fresh-login` (`prompt=login`) flag and optional `/v2/logout` (`auth0-session`) teardown so shared-device Auth0 sign-out hands over to the next user.
  - Replace URL-query `autosendAttachment` with an in-memory one-time `pending-chat-handoff` store and gate URL `?autosend` and `/devchat` strictly behind `__DEV__`.
  - Bound `UnregisterDeviceToken()` with a 3s timeout and wipe `MMKVStorageProvider` directly on sign-out, plus clean up stale `:4001` port references in docs.
- 9d27548: Add concrete, PII-redacting crash telemetry sinks (`HttpTelemetrySink` and `MjApiTelemetrySink` with bounded retry ring-buffers) wired at app boot and auth lifecycle, add `AttachmentUploadResolver` on MJServer providing a narrowly scoped server-side upload path for `UI`-role users, wire `AttachmentUploadService` with progress and cancel UI into the mobile chat send path, and harden `native-brand-release.yml` preflight checks while preserving `dry_run: true` by default.
- ae9b2c2: Upgrade Mobile Inbox to automatically load real Unified Inbox threads (`MJ: Inbox Threads`, `Status = 'Open' AND DeletionState = 'Active'`, ordered by `LastMessageAt DESC`) when installed on the connected tenant, add a mobile Thread Detail view reading `MJ: Inbox Messages` with quick Reply (`Inbox.QueueReply` / `Inbox.ReplyToThread` / `Inbox.SendMessage`), Mark Read, and Archive actions, and provide an `Inbox | Notifications` segmented toggle with graceful fallback to `MJ: User Notifications` on tenants without Unified Inbox.
- 7b26f94: After sign-out, the mobile app no longer writes the signed-out session's metadata back to local storage. Before, a save that was waiting or running, or a sign-in cancelled by the sign-out, could store it again after sign-out cleared it. The next sign-in, to any workspace, now saves metadata only once it has loaded its own. The workspace-switch tests also no longer hang now and then on a save left over from an earlier test.
- Updated dependencies [d0ba4d4]
- Updated dependencies [7e0a44c]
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
- Updated dependencies [c4d326f]
- Updated dependencies [37c534b]
- Updated dependencies [7ac5bb1]
- Updated dependencies [2ede1b6]
- Updated dependencies
- Updated dependencies [40bc8ae]
- Updated dependencies [e1a17be]
- Updated dependencies [2d639a2]
- Updated dependencies [0eed551]
- Updated dependencies [71c6988]
- Updated dependencies [66dc9a0]
- Updated dependencies [7b4afd3]
- Updated dependencies [f32b2cd]
- Updated dependencies [fa1e499]
- Updated dependencies [a62e908]
- Updated dependencies [2d92085]
- Updated dependencies [0e8dbd5]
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
- Updated dependencies [f226e57]
- Updated dependencies [07f701b]
- Updated dependencies [b3db50e]
- Updated dependencies [ce90e62]
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [4a01865]
- Updated dependencies [27113b0]
- Updated dependencies [c693312]
- Updated dependencies [8d4c404]
- Updated dependencies [326b44a]
- Updated dependencies [cd5a96a]
- Updated dependencies [cab949c]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [fd45e9d]
- Updated dependencies [64b76a9]
- Updated dependencies [77e8490]
- Updated dependencies [e0e6006]
- Updated dependencies [5460078]
- Updated dependencies [5695bf3]
- Updated dependencies [b801051]
- Updated dependencies [9400d64]
- Updated dependencies [c0e888f]
- Updated dependencies [05c4a9f]
- Updated dependencies [a9aeb09]
- Updated dependencies [0d53669]
- Updated dependencies [52f4165]
- Updated dependencies [be9072d]
- Updated dependencies [41dd067]
- Updated dependencies [907d321]
- Updated dependencies [e0b6b7c]
- Updated dependencies [86708c2]
- Updated dependencies [7d98275]
- Updated dependencies [617a495]
- Updated dependencies [e041051]
- Updated dependencies [311ef47]
- Updated dependencies [22a2db3]
  - @memberjunction/ai-core-plus@6.3.0-edge.8
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/core-entities@6.3.0-edge.8
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/ai@6.3.0-edge.8
  - @memberjunction/viewing-core@6.3.0-edge.8
  - @memberjunction/conversations-runtime@6.3.0-edge.8
  - @memberjunction/livekit-room-core@6.3.0-edge.8
  - @memberjunction/dashboards-core@6.3.0-edge.8
  - @memberjunction/react-runtime@6.3.0-edge.8
  - @memberjunction/ui-primitives-core@6.3.0-edge.8
  - @memberjunction/graphql-dataprovider@6.3.0-edge.8
  - @memberjunction/markdown-core@6.3.0-edge.8
  - @memberjunction/mj-livekit-core@6.3.0-edge.8
  - @memberjunction/interactive-component-types@6.3.0-edge.8
  - @memberjunction/theme-engine@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- 1f65d38: Add the `@memberjunction/native-brand-builder` (`mj-native-brand`) white-label build factory CLI and wire dynamic `MJ_BRAND_CONFIG` stamping into `MobileApp` and `DesktopApp` with zero edits to MJ Core:
  - **`@memberjunction/native-brand-builder`**: Ship `schemas/native-brand-app.v1.schema.json`, strict Zod/TypeScript types (`BrandAppSchema`), deterministic cross-platform PNG/ICO/ICNS/adaptive/splash/tray asset generation (`AssetGenerator`), live `GET /auth/login-screen` + optional `MJ: Brand Kits` GraphQL sync (`BrandKitSync`), desktop OpenApp L3 manifest & registration codegen (`NativeBrandStamper`), the `mj-native-brand` CLI (`validate`, `sync-brand-kit`, `stamp`), and a brand-neutral `examples/acme-member-hub/` reference config.
  - **`@memberjunction/mobile-app`**: Add dynamic `app.config.ts` wrapping static `app.json` defaults (`MemberJunction` / `org.memberjunction.mobile`), stamping display name, bundle ID, package, URL scheme, Universal/App Links, icons, splash, `runtimeVersion: { policy: 'fingerprint' }`, and swappable Expo Updates `updates.url` / `expo-channel-name` header from `MJ_BRAND_CONFIG` (ADR-4).
  - **`@memberjunction/desktop-app`**: Update `electron-builder.config.mjs` and `scripts/prepare-package.mjs` to consume `MJ_BRAND_CONFIG` for `appId`, `productName`, protocol scheme, update feed URL, and stamped `.icns`/`.ico`/Linux/tray icons; expose a strictly sanitized zero-secret runtime fallback at `app://mj-shell/brand-config.json` and `app://mj-shell/open-apps-manifest.json` with SHA-384 SRI and strict CSP; hydrate the desktop connect screen and titlebar fallback theme from `app://mj-shell/brand-config.json`.

- 5746490: Add public unauthenticated `GET /client-version-policy` endpoint (registered via `ApiRoute()`) with SemVer 2.0.0 minimum/recommended version evaluation, wire runtime `GET /auth/login-screen?appSlug=` + `GET /client-version-policy` hydration and non-dismissible hard-update modals into both `MobileApp` and `DesktopApp` with offline `brand-stamped.json` `themeFallback`, honor `desktopControlEnabled` in DesktopApp's renderer, and apply desktop visual polish (official MJ bowtie SVG fallback logo, non-truncating local dev email placeholder, and high-contrast light text on red opt-in control CTAs).
- 7b1a4d9: Keep the Data Explorer next-page control clear of the floating chat bubble, and trim two duplicated graphs out of the mobile Hermes bundle.

  `mj-pagination` reads `--mj-pagination-padding-right`, which defaults to `--mj-space-3`, so grids and modals that do not set it stay compact. Data Explorer sets the variable on the entity canvas: the desktop inset is the bubble's right margin plus its diameter plus a small gap, and only while the record drawer is closed (the drawer already covers that corner). At 768px and below the split pane stacks, so the smaller phone bubble's inset applies whether or not the drawer is open. The sticky grid totals bar uses the same variable. The pager wraps instead of clipping when the inset and the controls no longer fit on one line.

  The iOS Hermes entry already includes the ADR-3 entity trim. Two further cuts stay on the existing diet: `rxjs` and `rxjs/operators` both resolve to the esm5 entry (the cjs operator graph was a second copy of the same Observable), and `@memberjunction/viewing-core` modules that MobileApp does not call — pulled in only by the package barrel's `export *` — resolve to an empty ESM module. `FieldFormatterCore`, `ViewerQueryPlanner`, and the two modules they import stay intact. The package specifier itself is not stubbed.

- c25153b: Reduce `@memberjunction/mobile-app` Hermes `.hbc` bundles from 30.2 MB to 11.4 MB per platform (ADR-3) by moving `@babel/standalone` and heavy visualization/spreadsheet/date libraries out of the main Hermes entry into lazy `DomComponentHost` WebView assets, replacing `prismjs` with a zero-dependency syntax tokenizer, and trimming server/desktop-only transitive modules and unreferenced generated entity boilerplate via Metro configuration. Remove hardcoded development Auth0/MSAL IDs and `:4001` API URLs from `src/config/env.ts` in favor of `EXPO_PUBLIC_*` variables (with `.env.example`), add a root `RootErrorBoundary` with a pluggable no-op-by-default `CrashTelemetry` adapter, add `.hbc` bundle-size verification to `scripts/verify-mobile-preview.mjs`, and refresh documentation and dynamic app version display.
- 418ebaf: Converge MobileApp onto the shared L0 stack (`@memberjunction/theme-engine`, `@memberjunction/dashboards-core`, `@memberjunction/viewing-core`, and full `@memberjunction/conversations-runtime`), wire reactive dark mode and dynamic StatusBar, persist push devices to `MJ: User Push Devices` with warm/cold notification tap deep-link routing, sync user preferences via `UserInfoEngine`, bind `MMKVStorageProvider` to `LocalCacheManager`, mount global offline queue replay, and enable tablet & universal link configuration.
- 9316c97: Add Mobile CI GitHub Actions workflow (`.github/workflows/mobile-ci.yml`) enforcing typecheck, Vitest unit tests, iOS/Android Hermes bundle export (< 15 MB budget), and optional macOS iOS Simulator native build & boot smoke; update all 9 Maestro E2E flows to `memberjunction://` with brand-neutral 4-tab, dark-mode, and LiveKit/voice assertions; fix pnpm strict `babel-preset-expo` resolution for native Xcode/Gradle builds, handle missing Keychain entitlements gracefully during unsigned simulator boot, and add static barrel/stub safety guards.
- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [a9792ef]
- Updated dependencies [08ca097]
- Updated dependencies [1670552]
- Updated dependencies [602d647]
- Updated dependencies [64cfd03]
- Updated dependencies [4d21f51]
- Updated dependencies [e6e8007]
- Updated dependencies [fa8f4e4]
- Updated dependencies [22fe5de]
- Updated dependencies [ab2d896]
- Updated dependencies [1e799b1]
- Updated dependencies [931edf2]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [1056b62]
- Updated dependencies [e75317f]
- Updated dependencies [44f9588]
- Updated dependencies [6365e92]
- Updated dependencies [c4d4cf1]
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
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/ai@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/ai-core-plus@6.3.0-edge.7
  - @memberjunction/interactive-component-types@6.3.0-edge.7
  - @memberjunction/dashboards-core@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/ai-realtime-client@6.3.0-edge.7
  - @memberjunction/realtime-runtime@6.3.0-edge.7
  - @memberjunction/graphql-dataprovider@6.3.0-edge.7
  - @memberjunction/ui-primitives-core@6.3.0-edge.7
  - @memberjunction/react-runtime@6.3.0-edge.7
  - @memberjunction/conversations-runtime@6.3.0-edge.7
  - @memberjunction/viewing-core@6.3.0-edge.7
  - @memberjunction/markdown-core@6.3.0-edge.7
  - @memberjunction/theme-engine@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- 910f3e1: Raise four dependency floors to the versions that fix open security advisories: `form-data` to `^4.0.6` (doc-utils), `unzipper` to `^0.12.5` (core-actions), `lodash` to `^4.18.1` (ai-agents, code-execution, global; `4.18.1` exactly in mobile-app), and the `esbuild` development dependency to `^0.28.1` (excel-addin, realtime-widget, work-queue-aws, work-queue-azure, work-queue-gcp).
- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [849fbd7]
- Updated dependencies [d30efd8]
- Updated dependencies [9455f9c]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [57a3e8c]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [4763f00]
- Updated dependencies [f0507b7]
- Updated dependencies [e3eb91a]
- Updated dependencies [303c70b]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [0a6bfe6]
- Updated dependencies [eaa1a53]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [bcdf4ca]
- Updated dependencies [57a3e8c]
- Updated dependencies [efc5416]
- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [e055a4f]
- Updated dependencies [77c7987]
- Updated dependencies [83a7e6a]
- Updated dependencies [0c72686]
- Updated dependencies [5305047]
- Updated dependencies [daf4f82]
- Updated dependencies [1d34911]
- Updated dependencies [b1f263f]
  - @memberjunction/core@6.3.0-edge.6
  - @memberjunction/core-entities@6.3.0-edge.6
  - @memberjunction/graphql-dataprovider@6.3.0-edge.6
  - @memberjunction/ai@6.3.0-edge.6
  - @memberjunction/ai-core-plus@6.3.0-edge.6
  - @memberjunction/conversations-runtime@6.3.0-edge.6
  - @memberjunction/react-runtime@6.3.0-edge.6
  - @memberjunction/ai-realtime-client@6.3.0-edge.6
  - @memberjunction/realtime-runtime@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/ui-primitives-core@6.3.0-edge.6
  - @memberjunction/interactive-component-types@6.3.0-edge.6
  - @memberjunction/markdown-core@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- Updated dependencies [d1ee189]
- Updated dependencies [0d6674c]
- Updated dependencies [cdbe74b]
- Updated dependencies [7bb2acf]
- Updated dependencies [c3d8b49]
- Updated dependencies [8d98e72]
- Updated dependencies [a5ca48e]
- Updated dependencies [8bd7a1d]
- Updated dependencies [0dff249]
- Updated dependencies [1084584]
- Updated dependencies [8032d59]
- Updated dependencies [26f4e93]
- Updated dependencies [b2d3c8e]
- Updated dependencies [f1a1e37]
- Updated dependencies [a49cb28]
- Updated dependencies [57852d7]
- Updated dependencies [1ec9030]
- Updated dependencies [ff4f26e]
- Updated dependencies [30e7f45]
- Updated dependencies [c61bb75]
- Updated dependencies [7ef1ce4]
- Updated dependencies [f683a69]
- Updated dependencies [e8ca954]
- Updated dependencies [d445f8c]
- Updated dependencies [7ba0ca6]
- Updated dependencies [c72a3e3]
- Updated dependencies [8ac2001]
- Updated dependencies [3d22d7c]
- Updated dependencies [5623123]
- Updated dependencies [706e28f]
- Updated dependencies [ed2e38b]
- Updated dependencies [0d6674c]
- Updated dependencies [529da2b]
- Updated dependencies [57852d7]
- Updated dependencies [20fe755]
- Updated dependencies [57852d7]
- Updated dependencies [8894a30]
  - @memberjunction/core@6.3.0-edge.5
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/core-entities@6.3.0-edge.5
  - @memberjunction/ai@6.3.0-edge.5
  - @memberjunction/ui-primitives-core@6.3.0-edge.5
  - @memberjunction/graphql-dataprovider@6.3.0-edge.5
  - @memberjunction/interactive-component-types@6.3.0-edge.5
  - @memberjunction/react-runtime@6.3.0-edge.5
  - @memberjunction/ai-core-plus@6.3.0-edge.5
  - @memberjunction/conversations-runtime@6.3.0-edge.5
  - @memberjunction/realtime-runtime@6.3.0-edge.5
  - @memberjunction/ai-realtime-client@6.3.0-edge.5
  - @memberjunction/markdown-core@6.3.0-edge.5

## 6.3.0-edge.4

### Patch Changes

- Updated dependencies [7df23fc]
- Updated dependencies [5ef6e11]
- Updated dependencies [7bbef32]
- Updated dependencies [662eb16]
- Updated dependencies [5a7e203]
- Updated dependencies [b1d94ee]
- Updated dependencies [2206a9d]
- Updated dependencies [e0a9b18]
- Updated dependencies [89d161b]
- Updated dependencies [63a0a01]
- Updated dependencies [44c3aa4]
- Updated dependencies [2ae81c7]
- Updated dependencies [d9e5bb0]
- Updated dependencies [432accc]
- Updated dependencies [029bb81]
- Updated dependencies [8600c9c]
- Updated dependencies [24fdcd5]
- Updated dependencies [1b0908b]
- Updated dependencies [0d74614]
- Updated dependencies [27ecc39]
- Updated dependencies [e75d0be]
- Updated dependencies [825c48c]
- Updated dependencies [9ccfb50]
- Updated dependencies [bed927d]
- Updated dependencies [f7bacaf]
- Updated dependencies [9c7c6f9]
- Updated dependencies [8d49a6c]
- Updated dependencies [8953400]
- Updated dependencies [879b310]
- Updated dependencies [b09a7c5]
- Updated dependencies [05b3c73]
- Updated dependencies [23f0b1d]
- Updated dependencies [dbba158]
- Updated dependencies [8092e61]
- Updated dependencies [67d5c39]
- Updated dependencies [6e30e7a]
- Updated dependencies [0a2afc0]
- Updated dependencies [2226ab6]
- Updated dependencies [eb9ec88]
- Updated dependencies [c42ab64]
- Updated dependencies [1cab9bb]
- Updated dependencies [145b3d3]
- Updated dependencies [5dbb9bf]
- Updated dependencies [e384333]
- Updated dependencies [b122654]
- Updated dependencies [d764d60]
- Updated dependencies [5553c61]
- Updated dependencies [87241a9]
- Updated dependencies [b770f6c]
- Updated dependencies [7394157]
- Updated dependencies [8a333a1]
- Updated dependencies [6f3880c]
- Updated dependencies [01848f5]
- Updated dependencies [41f9a49]
- Updated dependencies [1aa7a89]
- Updated dependencies [31b3b9c]
- Updated dependencies [2e2c80e]
- Updated dependencies [14efaa9]
- Updated dependencies [eb13b92]
- Updated dependencies [a6ae336]
- Updated dependencies [8c7acb8]
- Updated dependencies [de0e568]
- Updated dependencies [f0e2e42]
- Updated dependencies [312ea76]
- Updated dependencies [1b9337e]
- Updated dependencies [f208eb1]
- Updated dependencies [a02f882]
- Updated dependencies [311bca9]
- Updated dependencies [8e8b713]
- Updated dependencies [8b89d4c]
- Updated dependencies [590017c]
- Updated dependencies [35a7a9b]
- Updated dependencies [cb62cb6]
- Updated dependencies [68b4778]
- Updated dependencies [f0cea80]
- Updated dependencies [8755efd]
- Updated dependencies [b063e05]
- Updated dependencies [10e23d3]
- Updated dependencies [e7dcc1d]
- Updated dependencies [611f4a4]
- Updated dependencies [8d1a878]
- Updated dependencies [9745fa2]
- Updated dependencies [8713092]
- Updated dependencies [272c84c]
- Updated dependencies [29f39b5]
- Updated dependencies [569a39a]
- Updated dependencies [eed908a]
- Updated dependencies [4ba07bc]
- Updated dependencies [7f8082b]
- Updated dependencies [286b142]
- Updated dependencies [35eb436]
- Updated dependencies [aec9c43]
- Updated dependencies [0cea10e]
- Updated dependencies [d2c20d6]
- Updated dependencies [33cdef4]
- Updated dependencies [f58e880]
- Updated dependencies [87c7784]
- Updated dependencies [7ae044e]
- Updated dependencies [b9cb4a1]
- Updated dependencies [b3f7d63]
- Updated dependencies [f4d0a03]
- Updated dependencies [bf49056]
- Updated dependencies [51ad63a]
- Updated dependencies [3ffb4e4]
- Updated dependencies [93c92f6]
- Updated dependencies [4abeff5]
  - @memberjunction/core@6.3.0-edge.4
  - @memberjunction/conversations-runtime@6.3.0-edge.4
  - @memberjunction/core-entities@6.3.0-edge.4
  - @memberjunction/ai-core-plus@6.3.0-edge.4
  - @memberjunction/graphql-dataprovider@6.3.0-edge.4
  - @memberjunction/ai@6.3.0-edge.4
  - @memberjunction/realtime-runtime@6.3.0-edge.4
  - @memberjunction/ui-primitives-core@6.3.0-edge.4
  - @memberjunction/ai-realtime-client@6.3.0-edge.4
  - @memberjunction/interactive-component-types@6.3.0-edge.4
  - @memberjunction/react-runtime@6.3.0-edge.4
  - @memberjunction/global@6.3.0-edge.4
  - @memberjunction/markdown-core@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- a8b1649: Add typed TSX `ComponentSpec` Babel compilation with JSX parity (Gate G9), extended `BuildStylesFromTheme` design and container surface contrast tokens, `GenerateComponentSpecDeclarations` + strict `erasableSyntaxOnly` Gate G8 `TypeCheckTsxComponentSpec`, TSX mode in `ComponentLinter` with `no-unsafe-eval-or-dom`, Hermes compiler preset preservation, and offline `axe-core` `RunAccessibilityAudit` in `@memberjunction/react-test-harness`.
- c6f8909: Add MobileApp S2 Wave 1 support for Component dashboard parts (`COMPONENT_PART_TYPE_ID`) and Card Grid layouts, `WidgetHostProps` (`sizeClass`, `placementId`, `surfaceKind`, `settings`, record/action intents), P11 `RunView` Date vs `RunQuery` ISO-string WebView bridge normalization, closed `ops.Execute` allowlist enforcement against `spec.dataRequirements.remoteOperations`, P7 local React 19 WebView bundle + Gate G10 SRI + `tokens.css`/`primitives.css` asset resolution with `props.primitives` injection, `@memberjunction/ui-primitives-core` token derivation and all 10 native RN MJ UI Primitives with primitive-only swap-in detection, and P18 `MobileUpdateHostAdapter` (`expo-updates` + SemVer `minSupportedClientVersion` store-upgrade gate + one-tap `UpdateBanner`).
- 7f9fcb8: Add deterministic UI primitives adoption audit script (`scripts/audit-ui-primitives-adoption.mjs`) and headless-CI-safe MobileApp preview verification script (`packages/MobileApp/scripts/verify-mobile-preview.mjs`) with full Vitest unit test coverage and updated package documentation.
- Updated dependencies [574531f]
- Updated dependencies [a7b17a7]
- Updated dependencies [00cb061]
- Updated dependencies [746f69d]
- Updated dependencies [1be3deb]
- Updated dependencies [f1c190c]
- Updated dependencies [bed80a1]
- Updated dependencies [e7a45da]
- Updated dependencies [0dafd1c]
- Updated dependencies [3a1d657]
- Updated dependencies [3d45d8d]
- Updated dependencies [c1bcf3e]
- Updated dependencies [27fb947]
- Updated dependencies [082de8a]
- Updated dependencies [c0a0ef2]
- Updated dependencies [ee1eeae]
- Updated dependencies [313d7a2]
- Updated dependencies [8b16556]
- Updated dependencies [0c36252]
- Updated dependencies [290aa17]
- Updated dependencies [a944b44]
- Updated dependencies [bd20bab]
- Updated dependencies [77de7d0]
- Updated dependencies [be86b49]
- Updated dependencies [839ee11]
- Updated dependencies [ac297da]
- Updated dependencies [ab313db]
- Updated dependencies [f386d68]
- Updated dependencies [59ab658]
- Updated dependencies [a8b1649]
- Updated dependencies [5f12dcd]
- Updated dependencies [70f63ab]
- Updated dependencies [b628e28]
- Updated dependencies [44fb6a6]
- Updated dependencies [71817de]
- Updated dependencies [7f9fcb8]
- Updated dependencies [497b754]
- Updated dependencies [619fbbd]
- Updated dependencies [005b4e6]
- Updated dependencies [09041a8]
  - @memberjunction/core-entities@6.3.0-edge.3
  - @memberjunction/ai-core-plus@6.3.0-edge.3
  - @memberjunction/core@6.3.0-edge.3
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/ai@6.3.0-edge.3
  - @memberjunction/graphql-dataprovider@6.3.0-edge.3
  - @memberjunction/ui-primitives-core@6.3.0-edge.3
  - @memberjunction/interactive-component-types@6.3.0-edge.3
  - @memberjunction/react-runtime@6.3.0-edge.3
  - @memberjunction/conversations-runtime@6.3.0-edge.3
  - @memberjunction/realtime-runtime@6.3.0-edge.3
  - @memberjunction/ai-realtime-client@6.3.0-edge.3
  - @memberjunction/markdown-core@6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- Updated dependencies [4d51997]
- Updated dependencies [c6b3913]
- Updated dependencies [f41ea95]
- Updated dependencies [0360f3f]
- Updated dependencies [3c70bf7]
- Updated dependencies [2f41586]
- Updated dependencies [03e803d]
- Updated dependencies [30460b0]
- Updated dependencies [4fe5106]
- Updated dependencies [cd98580]
- Updated dependencies [916fe91]
- Updated dependencies [d7a630c]
- Updated dependencies [d7a630c]
- Updated dependencies [3c2a521]
- Updated dependencies [dfc0449]
- Updated dependencies [1b3ae5f]
- Updated dependencies [2122c07]
- Updated dependencies [0711e70]
- Updated dependencies [90174df]
- Updated dependencies [29f6a8b]
- Updated dependencies [c799eea]
- Updated dependencies [a1ed57b]
- Updated dependencies [7df9dfd]
- Updated dependencies [4feb8ad]
- Updated dependencies [60b406c]
- Updated dependencies [d7a630c]
- Updated dependencies [59afb5f]
- Updated dependencies [9499d4b]
- Updated dependencies [8369c1c]
- Updated dependencies [d635ec5]
- Updated dependencies [5f514f2]
- Updated dependencies [3d5adab]
- Updated dependencies [9471265]
- Updated dependencies [d529e66]
- Updated dependencies [942e220]
- Updated dependencies [df69cd5]
- Updated dependencies [62f6560]
- Updated dependencies [ba46ec9]
- Updated dependencies [346795c]
- Updated dependencies [6d26f4f]
- Updated dependencies [a5dbc84]
- Updated dependencies [c63e493]
- Updated dependencies [96bf010]
- Updated dependencies [b7ee801]
- Updated dependencies [93dbc99]
- Updated dependencies [193d979]
- Updated dependencies [49a5866]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
- Updated dependencies [ab9f8e8]
  - @memberjunction/ai-core-plus@6.3.0-edge.2
  - @memberjunction/conversations-runtime@6.3.0-edge.2
  - @memberjunction/core-entities@6.3.0-edge.2
  - @memberjunction/core@6.3.0-edge.2
  - @memberjunction/ai@6.3.0-edge.2
  - @memberjunction/ai-realtime-client@6.3.0-edge.2
  - @memberjunction/realtime-runtime@6.3.0-edge.2
  - @memberjunction/graphql-dataprovider@6.3.0-edge.2
  - @memberjunction/global@6.3.0-edge.2
  - @memberjunction/react-runtime@6.3.0-edge.2
  - @memberjunction/interactive-component-types@6.3.0-edge.2
  - @memberjunction/markdown-core@6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- f53f828: Saved-query metadata is no longer loaded into the metadata object by default. Providers skip the query items of the `MJ_Metadata` dataset (no SQL runs for them, and their status stays constant), so saving a query no longer refreshes metadata on every server and client. The deprecated `Queries`, `QueryFields`, `QueryCategories`, `QueryPermissions`, `QueryEntities`, `QueryParameters`, `QueryDependencies`, `SQLDialects` and `QuerySQLs` getters return empty arrays and log one warning; set `LoadQueryMetadata: true` on the provider configuration (`databaseSettings.loadQueryMetadata` on MJAPI) to restore them until 7.0. Use the same setting on every server that shares a metadata cache. Every MJ consumer of those getters now reads `QueryEngine`.

  The typed-query API (`DefineTypedQuery`, `TypedQuery`, `ComputeTypedQuerySignature`, `SetTypedQueryDriftMode`, …) moved from `@memberjunction/core` to `@memberjunction/core-entities`, and signature drift is checked against `QueryEngine`. Projects that generated typed queries for their own schema on a 6.3.0 edge build must re-run CodeGen, which now emits the new import.

  The server's metadata build no longer edits the `MJ_Metadata` dataset rows it reads: it assembles from copies, and the dataset cache freezes those rows like every other dataset's. The edited rows were being served to every client, so each cold boot downloaded every entity's fields, permissions and relationships twice (43 MB instead of 23 MB raw on a 455-entity schema). With a Redis cache configured, the two-tier cache froze those rows before the build edited them, so the server started with no metadata.

- Updated dependencies [13a71da]
- Updated dependencies [d4350c0]
- Updated dependencies [ae69eec]
- Updated dependencies [a1d83dc]
- Updated dependencies [49731ee]
- Updated dependencies [b5c4a3c]
- Updated dependencies [2f64a46]
- Updated dependencies [e5a392f]
- Updated dependencies [5c0fba9]
- Updated dependencies [2d938cf]
- Updated dependencies [a1c367b]
- Updated dependencies [2006748]
- Updated dependencies [7a3333e]
- Updated dependencies [0f4d357]
- Updated dependencies [1351528]
- Updated dependencies [3abebb3]
- Updated dependencies [4ba5642]
- Updated dependencies [44b885a]
- Updated dependencies [e768fd4]
- Updated dependencies [e912249]
- Updated dependencies [acd082e]
- Updated dependencies [e73f729]
- Updated dependencies [7b84db6]
- Updated dependencies [8c2b0d0]
- Updated dependencies [c5a5197]
- Updated dependencies [8c2b0d0]
- Updated dependencies [0fdcb51]
- Updated dependencies [880a114]
- Updated dependencies [fa811cc]
- Updated dependencies [bc39181]
- Updated dependencies [09cdf29]
- Updated dependencies [c67470e]
- Updated dependencies [1f24d8a]
- Updated dependencies [c51c6f3]
- Updated dependencies [35bffba]
- Updated dependencies [86326f2]
- Updated dependencies [a9e640a]
- Updated dependencies [46173bd]
- Updated dependencies [9d82caa]
- Updated dependencies [4262206]
- Updated dependencies [f53f828]
- Updated dependencies [8977a00]
- Updated dependencies [346a8d6]
- Updated dependencies [2b4969f]
- Updated dependencies [dc30912]
- Updated dependencies [1864853]
- Updated dependencies [d1bf1c9]
- Updated dependencies [0af123e]
- Updated dependencies [cdcbfd1]
- Updated dependencies [05100bd]
- Updated dependencies [fff3a52]
- Updated dependencies [f5ccd44]
- Updated dependencies [38ca94f]
- Updated dependencies [6ea73e6]
- Updated dependencies [7ad8b8a]
- Updated dependencies [7231715]
- Updated dependencies [9066253]
- Updated dependencies [e781aec]
- Updated dependencies [1197598]
- Updated dependencies [44f7869]
- Updated dependencies [ce32cbf]
- Updated dependencies [64cc6f4]
- Updated dependencies [7747b73]
- Updated dependencies [3e9d745]
- Updated dependencies [687393c]
  - @memberjunction/ai-core-plus@6.3.0-edge.1
  - @memberjunction/core@6.3.0-edge.1
  - @memberjunction/core-entities@6.3.0-edge.1
  - @memberjunction/global@6.3.0-edge.1
  - @memberjunction/ai@6.3.0-edge.1
  - @memberjunction/interactive-component-types@6.3.0-edge.1
  - @memberjunction/react-runtime@6.3.0-edge.1
  - @memberjunction/ai-realtime-client@6.3.0-edge.1
  - @memberjunction/realtime-runtime@6.3.0-edge.1
  - @memberjunction/graphql-dataprovider@6.3.0-edge.1
  - @memberjunction/conversations-runtime@6.3.0-edge.1
  - @memberjunction/markdown-core@6.3.0-edge.1

## 6.3.0-edge.0

### Patch Changes

- 3c4de2b: Fix escaping order in string handling flagged by CodeQL: Google Drive queries escape backslashes before quotes, and folder lookups, file-type filters and provider-specific values are escaped too (a name with a quote no longer breaks the query), skill frontmatter and `WWW-Authenticate` descriptions escape backslashes, Component Studio emits valid accessors for non-identifier display fields and quotes field names as string literals, HTML entity decoders decode each entity once (`&amp;lt;` stays `&lt;`), the mobile HTML renderer drops out-of-range numeric entities instead of throwing, new-user domain patterns treat regex metacharacters literally, and two no-op replaces in the LinkedIn article action are removed.
- Updated dependencies [62eca59]
- Updated dependencies [4d2c52d]
- Updated dependencies [7ed32af]
- Updated dependencies [567d7b9]
- Updated dependencies [c07f654]
- Updated dependencies [9ec4dce]
- Updated dependencies [0d484c2]
- Updated dependencies [03bb8b6]
- Updated dependencies [a01e840]
- Updated dependencies [6555a44]
- Updated dependencies [0ebebfe]
- Updated dependencies [9eb002d]
- Updated dependencies [1dd1af1]
- Updated dependencies [87ac205]
- Updated dependencies [18bb8fa]
- Updated dependencies [6049806]
- Updated dependencies [63636e0]
- Updated dependencies [abb285b]
- Updated dependencies [4884a47]
- Updated dependencies [5c3d369]
- Updated dependencies [b2789ee]
- Updated dependencies [31cc053]
- Updated dependencies [2641e47]
- Updated dependencies [0693b9b]
- Updated dependencies [b332459]
- Updated dependencies [100b9c2]
- Updated dependencies [6bd8271]
- Updated dependencies [6fd9fb7]
- Updated dependencies [70b5e38]
- Updated dependencies [755b210]
- Updated dependencies [7eff627]
- Updated dependencies [b5df80e]
- Updated dependencies [28cec7d]
- Updated dependencies [b9fda3f]
- Updated dependencies [9c4f458]
- Updated dependencies [b68d388]
- Updated dependencies [5c4fa7c]
- Updated dependencies [8c3c8a4]
- Updated dependencies [fbbc06a]
- Updated dependencies [7ace3ee]
- Updated dependencies [2b349b9]
- Updated dependencies [07b7840]
- Updated dependencies [d87bb40]
- Updated dependencies [c889b72]
  - @memberjunction/core@6.3.0-edge.0
  - @memberjunction/core-entities@6.3.0-edge.0
  - @memberjunction/react-runtime@6.3.0-edge.0
  - @memberjunction/global@6.3.0-edge.0
  - @memberjunction/graphql-dataprovider@6.3.0-edge.0
  - @memberjunction/ai-core-plus@6.3.0-edge.0
  - @memberjunction/ai@6.3.0-edge.0
  - @memberjunction/ai-realtime-client@6.3.0-edge.0
  - @memberjunction/realtime-runtime@6.3.0-edge.0
  - @memberjunction/conversations-runtime@6.3.0-edge.0
  - @memberjunction/interactive-component-types@6.3.0-edge.0
  - @memberjunction/markdown-core@6.3.0-edge.0

## 6.2.0

### Minor Changes

- 7658d68: Mobile app v6: make realtime voice actually resolve on a device, route hosted applications' generic nav items, and scope the new agent-session grants with row-level security.

  **Why `minor`.** The branch adds metadata — two `MJ: Row Level Security Filters` rows and the `UI` role's `MJ: AI Agent Sessions` / `MJ: AI Agent Session Channels` permissions — which becomes a consolidated metadata-sync migration at release.

  **Realtime voice could not have worked on a device.** The React Native WebRTC drivers registered against `OpenAILiveClient` / `OpenAIRealtimeClient`, but `ClassFactory` matches on the registered base class's _name_ and the session runtime resolves against `BaseRealtimeClient` — so the RN drivers were filed in a bucket lookup never reads, the browser driver won, and `new RTCPeerConnection()` threw under Hermes. They now register against `BaseRealtimeClient` under the same provider keys the browser drivers use, `registerGlobals()` from `react-native-webrtc` runs at module load, and a unit test asserts on the resolved _class_ rather than merely that something resolves.

  Two related corrections: the RN drivers now override `createAudioSink()` rather than `attachRemoteAudio()` — the latter is where the base driver installs `pc.ontrack`, so overriding it silently removed the remote stream, its subscribers and the output audio meter — and `'xai'` is no longer advertised as supported. Grok Voice speaks the OpenAI protocol but over a websocket with a client-owned PCM plane, so it would have hit the `AudioContext` crash the provider filter exists to prevent.

  **Session lifecycle.** `RealtimeSessionRuntime` gains three fixes that apply to every host, Explorer included: a start abandoned mid-flight (the user leaves while the mint is in progress) now releases the microphone, the provider connection and the server-side session instead of leaking all three; concurrent teardowns coalesce onto one run instead of racing into two `Disconnect()` calls and two `CloseAgentSession` mutations; and a host that declines the resolved provider now unwinds through the shared teardown, so channel plugins are disposed rather than left published with live tool handlers. `IRealtimeMediaHost` gains an optional `ReleaseMicrophone()` — iOS is put into a record-and-play audio category for a call, and nothing was putting it back. `LastStartError` lets a host tell a denied microphone apart from a provider failure.

  **Agent runs reported failure as success.** `ConversationAgentRunner.processMessage` returns `null` only when no agent resolves; every other failure — a quota rejection, an agent that threw, a transport error — comes back as a well-formed result carrying `success: false`. The mobile send path tested only for `null`, so those turns reported success and left a permanently spinning bubble with no error anywhere in the UI.

  **Attachments were uploaded after the agent had already answered.** Photograph an invoice, ask for the totals, and the agent replied "I don't see an attachment" while the file appeared a second later. `SendMessage` now takes an `onUserMessageSaved` hook that runs in the window between the user's row existing and the run starting.

  **Hosted applications.** Nav items are parsed into a shape derived from the generated `MJApplicationEntity_IDefaultNavItem` rather than a hand-copy, which restores `RecordID` — the field identifying which record a non-`Custom` item opens. Generic resource types now resolve through the same registry as `Custom` ones, keyed by the type name, and this build ships a `Dashboards` surface backed by the same `DashboardView` the Explorer route mounts. Retired applications and deactivated nav items are filtered the way MJ Explorer filters them, and the launcher's ordering now matches `compareUserApplications`.

  **Storage seam corrections.** `MJStorageBlobStore` restores the compensating `DeleteObject` when the `MJ: Files` row fails to save (otherwise a successful upload with a failed row leaves permanently orphaned bytes) and configures `FileStorageEngine` before reading its accounts, so a cold process does not silently fall back to environment-only credentials. `ConversationAttachmentService.DeleteAttachment` now honours the store's return value instead of deleting the row regardless — the anti-orphan guarantee three doc comments promised. The browser store implements `GetDownloadUrl` through `CreateMediaAccessToken`, which is what makes Explorer's new storage-backed attachments readable rather than write-only, and `saveAttachments` accepts the agent whose `InlineStorageThresholdBytes` the decision should honour.

  **Security.** The `UI` role's new read/update permissions on agent sessions and session channels are scoped by two new RLS filters (`UI: Own Agent Sessions`, `UI: Own Agent Session Channels`), matching the pattern the Widget Guest rows already use. Unscoped, any signed-in user could read and modify another user's sessions.

  The sample application no longer sets `DefaultForNewUser` — a worked example should not install itself into every deployment's new users — and its screen now handles transport failures rather than showing "Loading…" forever on a dead network.

### Patch Changes

- 51634e7: A picked voice's avatar now shows only when the voiced agent's own video setting is on, so a pick no longer turns on billed avatar video by itself. The runtime override can't turn `realtime.video.enabled` on in `ResolveEffectiveRealtimeConfig` (it can still turn it off), and both override builders (`BuildRealtimeOverridesJson`, `BuildRealtimeConfigOverridesJson`) send the pick as `realtime.video.avatarId` alone. A call that picked an avatar while the setting is off is audio only with the new reason `video-off` (`RealtimeAvatarUnavailableReason`, `ResolveRealtimeAvatar`'s `AvatarPicked`), which stands whatever the model renders; the call and mobile notices say "Audio only: this agent's avatar isn't turned on". An older client reads the reason as unknown and says "Audio only: the avatar can't be shown in this call".
- a4b23b7: A call whose mint gives an avatar reason this version doesn't know, such as a newer server's, now says it is audio only instead of showing no notice. `ParseRealtimeAvatarStatus` keeps such a status without the reason and marks it `ReasonUnknown` (`ParsedRealtimeAvatarStatus`); a reason that isn't text still reads as no status. The runtime's notice then has no `Reason` (`RealtimeAvatarNotice.Reason` is optional), and the call overlay and the mobile voice screen say "Audio only: the avatar can't be shown in this call" (`AVATAR_NOTICE_CALL_UNKNOWN_REASON_TEXT` in `ng-realtime-media`, with a copy in the mobile app). `AvatarNoticeText` gives a `null` reason that line without `NameAgent` and the meeting's `AVATAR_NOTICE_UNKNOWN_REASON_TEXT` with it, so the meeting room reads as before. A host words it with `unknown` in the call overlay's `AvatarNoticeLabels`, as in the meeting room.
- 676f0dc: The words a call shows now match across the web and the phone. The phone's red call button is named "End call" for screen readers, as the web names it, and its hint says "Tap to end the call · swipe right for keyboard" (it said "Stop" and "Tap to stop"). The words for what agents see are plural only in a room with more than one agent: the participant tile's chip says "Agents can see", the self-view's badge "Agents can see this" and the control "Let agents see me" / "Hide from agents" (named "Let agents in this room see your camera and screen") there, and "Agent can see", "Agent can see this" and "Let the agent see me" / "Hide from the agent" (named "Let the agent see your camera and screen") in a call with one agent. `mj-media-tile`, `mj-self-view`, `mj-media-controls` and `mj-livekit-control-bar` take an `AgentCount` input (1 by default); `mj-livekit-room` passes its number of agents (`AgentCount`, participants whose role is `agent`), and the words are exported as `AgentVisionText(agentCount)`.
- a3d6182: fix: a date-only (SQL `date`) column reads as its stored day in the query viewer, the record change history and restore preview, and the timeline, and exports as `YYYY-MM-DD`

  These paths still formatted a calendar day, which arrives as UTC midnight, in the reader's local zone, so a stored 2026-10-01 read as Sep 30 west of Greenwich: as "Sep 30, 2026" in a query viewer cell and row detail, as "Sep 30, 2026, 7:00 PM" in the change history, and in a "September 30" timeline segment. The query viewer now branches on `IsDateOnlySQLType` and formats with `FormatDateOnly`, and the row detail no longer adds an "hours ago" suffix to a day. The change history and the restore preview share one formatter, so a date-only field shows its day with no time, and the restore preview's live value for a date field is no longer blank. The timeline carries a date-only event as local midnight of its stored day, so its segments and labels land on that day. The export engine gains a `dateonly` column type: CSV and JSON write ISO 8601 `YYYY-MM-DD`, and Excel writes a date cell on the stored day. The entity grid and the query viewer mark SQL `date` columns with it, and the query viewer's export columns now set `dataType` (they set an ignored `type` key before).

  The entity viewer's Timeline view now reads its date field the same way: its rows are plain objects with no entity metadata, so the renderer hands the timeline group the entity (`TimelineGroup.EntityInfo`, used when a record carries none) and drops the time from the card date for a date-only field. The restore preview decides whether a field changed by value, not by its display string, so a timestamp that moved by under a minute is no longer reported unchanged and a snapshot day matches the same live day. The fallback export for Cards, Map and Timeline (the view workspace and Explorer's view resource) types its columns as the grid does, through a shared `ExportColumnTypeForSQLType`, so a date-only field exports as its day there too. The export engine writes a `dateonly` value whose leading `YYYY-MM-DD` is not a real day (`2026-13-45`, `2026-02-30`) as its original text instead of "Invalid Date" or a rolled-over day. The mobile app's entity explorer shows a date-only field in card subtitles and the record detail as its stored day. Closes MJ#4966.

- ae0a662: Markdown now renders math: TeX the way language models write it (`$…$` and `\(…\)` inline, `$$…$$` and `\[…\]` for display) and MathML markup, including the prefixed `<mml:math>` that JATS article XML uses.
  - **markdown-core:** a new `CreateMathExtension` recognizes the math and emits a `code.mj-math` placeholder holding the TeX (a `math` / `mathBlock` token on the AST path). It is tokenized first, so `_` and `*` inside a formula no longer become emphasis, and smartypants leaves its quotes and dashes alone. Single dollars follow Pandoc's rule, so prices stay prices ("$5 and $10", "$5-$10"), and `\[…\]`/`\(…\)` count only around something that reads as TeX, so escaped brackets like "\[1\]" stay brackets. MathML elements (`<math>` or `<mml:math>`) are matched whole, emitted with their prefixes removed, and kept away from markdown, so pretty-printed formulas don't turn into code blocks or emphasis. On by default; `enableMath: false` turns it off.
  - **ng-markdown:** `MarkdownService.RenderMath(container)` typesets the placeholders with KaTeX as MathML, which browsers lay out natively, so hosts need no KaTeX stylesheet or fonts. KaTeX is loaded on first use, like Mermaid, so documents without math never download it. `<mj-markdown>` calls it after render (new `EnableMath` input). TeX that KaTeX can't parse, or that defines macros, stays visible as source; user sizes are capped. The sanitizer now allows MathML (DOMPurify's MathML profile, plus `columnalign`/`columnspacing`, which its list misspells or lacks). Chrome ignores MathML's `mathvariant` and `columnalign`, so styled letters are spelled with Unicode math characters (\mathbf{E} as 𝐄, \mathbb{R} as ℝ) and the stylesheet aligns `aligned`/`cases` columns.
  - **ng-chat:** typesets math in its messages (`RenderMath` after `parse()`).
  - **mobile-app:** shows math as its source, without delimiters, until mobile has a typesetter.

- 08a4cfc: The meeting bot publishes an agent's avatar. Before an agent's meeting session opens, the room coordinator asks the native room module whether the bot can publish one (`describeAvatarVideo`: `@livekit/rtc-node` with video publishing, and ffmpeg 4.2 or later with the H.264 and AAC decoders, from `MJ_FFMPEG_PATH` or the `PATH`, probed once per thread); only then does the session ask for it (`RealtimeAvatarSettings.Delivery: 'room'`, threaded through the bridged session prep), and the Gemini driver grants it on an endpoint that renders avatars (VIDEO, the avatar at 2 Mbps), with the decision on `IRealtimeSession.AvatarStatus`. A granted bridged Gemini session sends the avatar's fragmented MP4 as typed frames through `IRealtimeSession.OnVideoFrame`, plays PCM only before a turn's first video, drops media from `interrupted` to that turn's `turnComplete`, and reports the avatar video it generated as `OutputTokenDetails.VideoSeconds` deltas through `OnUsage` (counted up to `generationComplete`). The engine sends the pieces on `video-out` with their MIME type; in a full-duplex multi-agent room each piece passes the floor gate by its audio's duration (`FullDuplexTurnGate.OnOutputDuration`). The LiveKit bridge routes `video/mp4` frames to the room client (`publishAvatarMedia`), which reads them with Core's fMP4 reader (`ReadFmp4Fragment`, `AvccToAnnexB`, `AdtsHeader`, and `Fmp4AudioSeconds` beside AV9's `Fmp4VideoSeconds`; `ReadFmp4Init` also reads a track's size, the trex sample size and flags, the H.264 parameter sets and the AAC config), decodes them in two long-lived ffmpeg child processes, queues the voice on the bot's audio track and shows each frame on a camera track (`agent-avatar`, LiveKit's default simulcast, published at the first frame) when the voice's playout reaches the frame's timestamp. A barge-in drops the queued frames and fences both decoders; the last frame stays on screen. A decoder that dies is restarted; three failures of one decoder within 60 s, or a refused camera track, take the avatar down: the track is unpublished, the bot sets `mj.agentAvatar` to `audio-only:<reason>` (agent bot tokens now carry `canUpdateOwnMetadata`), and the engine replaces the model session with an audio-only one (`StartBridgeSessionParams.RecoverRealtimeSessionWithoutAvatar`). The bot's join token carries `mj.agentAvatar` (`on`, or `audio-only:<reason>` with `decoder-missing` when the host has no usable ffmpeg); Core adds the attribute helpers and the reasons `decoder-missing`, `decoder-failed` and `publish-failed`, which `ParseRealtimeAvatarStatus` reads and `REALTIME_AVATAR_UNAVAILABLE_REASONS` lists (from the same table); the call and mobile notices word them "Audio only for {Agent}: the avatar couldn't be shown in this meeting". `GeminiEnterpriseRealtime` renders a bridged session's avatar the same way. With the media worker on, the pieces are transferred to the worker, a restarted worker gets the stream's init again, and one restarted after a take-down joins audio only. Integration check RD17 (the LiveKit provider allows video out, and the native module answers the avatar probe). The MJAPI image can install a pinned LGPL static ffmpeg (BtbN) checked against its sha256; it is off by default (`INSTALL_FFMPEG=false`, so meetings stay audio only): fill in the pin values and build with `--build-arg INSTALL_FFMPEG=true` to turn it on.
- 41c2c08: Stop serializing the whole metadata graph into a store nothing can read it back from

  `ProviderBase.SaveLocalMetadataToStorage()` ran `JSON.stringify` over the entire metadata graph on
  every metadata reload, then copied it into a `Blob`, gzipped it, and base64-encoded it one byte at a
  time. The snapshot exists so a cold process can start from a cached copy instead of querying — which
  only works if the store outlives the writer. On a server with no `REDIS_URL` the store is an
  in-process `Map`, so the only possible reader is the heap that already holds the live objects, and
  the whole round trip buys nothing.

  Measured on a 791-entity tenant: 131.5M characters per stringify, ~10s and ~1.2GB of transient heap
  per refresh against a 2.2GB steady state, and the final flatten of that string needs one contiguous
  ~500MB allocation. Saved queries are metadata members, so an agent writing them marks metadata stale
  and triggers a refresh roughly every 30 seconds; two overlapping refreshes exhausted the heap and
  MJAPI died with `Reached heap limit Allocation failed` inside `String::SlowFlatten`.

  `ILocalStorageProvider` gains an optional `SupportsCrossProcessPersistence`. `ProviderBase` skips
  both the save and the load when it is `false`, logging the reason once per process. A provider that
  does not declare it is treated as persistent, so Redis and browser behaviour is unchanged — the
  conservative direction, since a pointless save only wastes work while wrongly skipping a necessary
  one would leave a cache that never populates. Every in-repo provider now declares it, including the
  instrumented test wrapper, which delegates to the store it wraps.

  `arrayBufferToBase64` / `base64ToArrayBuffer` use Node's native codec when `Buffer` exists, falling
  back to the existing loops in the browser. The byte-at-a-time encoder built a rope the size of the
  payload and then forced a flatten, measured at 3702ms for an 8.6MB buffer under heap pressure
  against 191ms cold.

  `TelemetryManager.trimIfNeeded()` only ever trimmed `_events`. Three collections derived from it were
  never released for the life of the process: `_insights` grew by one entry per emitted warning,
  `_patterns` by one per distinct fingerprint (every new filter combination is a new fingerprint, so it
  grew with query variety), and `_insightDedupeWindow` by one per dedupe key. All three are now bound
  on the same schedule as the events they come from — `maxInsights` defaults to 1000, and the two map
  sweeps are O(n) so they run at most once a minute rather than on every recorded event.

  After the equivalent patch on a live tenant: the refresh cycle went from 10019/9372/8994 ms to
  330/214/298 ms, heap peak from 3597/3171/3171 MB to 1576/1575/1575 MB, the per-refresh transient
  spike from +1.0-1.2 GB to 0, and the retained baseline from 2204 MB to 1575 MB.

- 83ec55c: Artifacts render **in** a dashboard panel, including interactive components.

  A dashboard's artifact part rendered as a link row reading "Open artifact". A dashboard whose
  panels are doors to things is not a dashboard — the point is seeing several things at once without
  opening any of them. The panel now renders the artifact through `ArtifactContentView`, the same
  dispatch the artifact detail screen uses, extracted from that route so a component drawn on a
  dashboard and the same component drawn from a chat thread cannot diverge. A footer link still opens
  it full screen, because a panel is a summary.

  The dashboard composer offers artifacts alongside saved queries, narrowed to the types that render
  as a panel rather than a document. An agent-authored interactive component IS an artifact, so
  putting one on a dashboard is how a chart with a drill-down stops being something you open from a
  chat thread and becomes something you check. `BuildDashboardConfig` stamps the Artifact part type
  and writes `artifactId`, so these dashboards open on the desktop like any other.

  Also drops two weak casts introduced in the previous change: `MJConversationArtifactEntity` has a
  typed `ArtifactType` getter, and `MJ: Conversation Artifact Versions` has no content-type column at
  all — the cast was inventing a field rather than reading one.

- 5a90d4b: Artifacts in the chat thread, a renderer registry, and the query builder's output.

  **In the thread.** An artifact now appears as a card under the turn that produced it.
  `MJ: Conversation Details` carries `ArtifactID` directly, so the association is a column read. The
  dock above the composer stays — "what did this conversation produce" and "what did _that_ turn
  produce" are different questions and neither answer replaces the other.

  **A registry instead of a heuristic.** Renderers resolve by artifact type name and content type
  through `MJGlobal.ClassFactory`, with the same priority ordering and tie-break `ng-conversations`
  uses for its viewer plugins — so an artifact type added to MJ metadata reaches a renderer by
  registration. The previous path sniffed the type name and then the content to invent a `kind` the
  web has no concept of; it survives as the fallback for types not yet moved over, which is honest
  about being a guess.

  **The Data artifact renders.** Query-builder output shows its interpretation, its rows and the SQL
  behind them. `NormalizeToTables` from `@memberjunction/core` already collapses both the multi-table
  snapshot and the legacy single-table shape, so mobile uses it directly and cannot disagree with the
  web about what a row is. Rows stack as label/value cards rather than a grid: a 9-column grid on a
  390pt screen is a horizontal scrollbar with a table hidden behind it.

  **Percentage styles no longer vanish.** The web→RN style normalizer grouped `%` with `vh`/`vw` as a
  unit React Native "cannot resolve" and dropped it. RN resolves percentages natively on dimensions,
  position and spacing — so an agent-authored bar chart rendered as six identical full-width bars,
  every one reading 100%. Percentages are now kept on the properties RN resolves them for and dropped
  only where RN would ignore them anyway. Found by rendering a real interactive component, which is
  the only way this class of defect shows up.

- c1f1efe: feat(mobile-app): the voice screen says once per call why the call has no avatar

  The mobile voice screen shows the realtime runtime's avatar notice under its top row, in the same words as the web call overlay, for example "Audio only: this app can't show the avatar" when an agent's avatar was granted (the app has no surface to play it) or "Audio only: this voice model can't show an avatar". It shows once per call, has a ✕ named "Dismiss", hides itself after 10 seconds, and goes when the session ends; a new call (switching agent) can show it again. TalkBack reads it through a polite live region and VoiceOver through a queued announcement. `AvatarNoticePresenter` holds those rules and `AvatarNoticeText` the sentences, one per reason, keyed by every reason `@memberjunction/ai` defines.

- a865218: Compose dashboards from Data Explorer, and make dashboard tables readable on a phone.

  **The gap.** All 15 dashboards in MJ are `Type = 'Code'` — their panels are an Angular component,
  which is exactly why none of them render anywhere but Explorer, and why the mobile `Dashboards`
  resource had nothing real to show. `Config` dashboards are data, and data renders wherever there is
  a renderer. There were none, so nothing could demonstrate the generic path.

  **Compose one.** `/explorer/dashboard/new` picks approved saved queries, orders them, and saves a
  `Config` dashboard. It writes the same Golden Layout tree MJ Explorer reads — a mobile-only shape
  with a converter would produce dashboards only one client could open, which defeats building them
  from metadata. It composes from saved queries rather than arbitrary SQL because a query is already
  named, permissioned and approved.

  **Two fixes the first composed dashboard exposed immediately:**
  - Tabular panels rendered as a horizontally-scrolling four-column grid, so a phone showed a row of
    GUIDs clipped mid-value with the meaningful columns off the right edge. Rows now stack as
    label/value cards — the same decision the Data artifact renderer makes, and the only layout where
    a wide row stays readable without panning.
  - The composer offered queries requiring a parameter with no default. A dashboard panel supplies no
    parameters, so one of those renders `Parameter validation failed` where a panel should be. They
    are excluded, with a count of how many and why.

  ***

  **Data Explorer is now the app's own surface when opened from Apps.** The nav items declare
  `DataExplorerResource`, `QueryBrowserResource` and `DashboardBrowserResource`, and nothing had
  claimed those driver classes — so opening the application showed "opens on desktop" while the same
  lists sat one tab away on Home. They are registered through `MJGlobal.ClassFactory` against the
  same driver strings the Angular shell resolves, so it is one navigation model with two hosts and no
  branch anywhere that recognises Data Explorer by name. A deployment can still override any of them
  by registering a higher-priority subclass, which a special case in the host would have prevented.

  The list bodies moved to `src/explorer/ExplorerLists.tsx` and are shared by the Home routes and the
  hosted surfaces — the host already draws a header and back button, so a screen with its own would
  stack two, and a second implementation is how "the list in Apps" and "the list on Home" start
  behaving differently.

  **The dashboard list shows `Type = 'Config'` only.** A `Code` dashboard's panels ARE an Angular
  component and a `Dynamic Code` dashboard's are generated for a browser; neither has anything a
  native surface can render, which is why every one of them used to be listed and then apologise. A
  list whose rows mostly cannot be opened stops being a menu of what you can do. The standing "built
  for desktop" notice went with them, since it is no longer true of anything in the list.

- c8c29b0: Return sends the message in the mobile composer, with the web's exact precedence: an open mention
  picker with results completes the mention first, Shift+Return inserts a newline wherever the
  platform reports modifiers, and the policy is configurable per host via `SubmitOnEnter`. Defaults to
  sending only when a hardware keyboard is attached — an on-screen keyboard has no Shift to fall back
  on, so sending there would leave no way to type a second line.

  Also fixes mention tokens leaking into conversation titles and list snippets. A conversation opened
  with `@Sage …` was named from the wire format and showed as `@{"type":"agent","id":"55…` in the
  thread header and in every row of the conversation list; the conversion now happens where the view
  model is built, which also repairs conversations already named that way.

- aee203e: Pin the dashboard layout parser against the format MJ Explorer actually writes.

  `Dashboard.UIConfigDetails` holds Golden Layout's native `ResolvedLayoutConfig`. The mobile parser
  had only ever been fed its own composer's simplified tree, so nothing proved it could read a
  dashboard authored on the desktop. Verified against fixtures shaped like the real thing —
  components nested in `stack` nodes, `size`/`sizeUnit`, `componentType`, GL's `resolved: true` — and
  against two dashboards seeded in that exact format and opened on a device.

  It works, and now it is pinned. Two properties matter and are easy to break:
  - **Components live inside `stack` nodes**, always, even a stack of one. A walk that only descends
    rows and columns finds nothing in a real Explorer dashboard. A mutation restricting the walk fails
    four of the six new tests.
  - **Panels sharing a stack are tabs on a desktop.** A phone has no tabs, so they flatten into the
    list in order and stack vertically — nothing hidden behind a tab the user cannot reach.

  `parsePanels` is exported for this.

- 9160fd9: Interactive components get their declared libraries **and their child components** on mobile, the same way the Angular react bridge supplies them.

  **The gap.** An agent-authored component declares its libraries in the spec, and the compiler turns
  each declaration into a binding — `const _ = libraries['_']`. The mobile runtime context carried no
  libraries at all, so every component that used one (which is most of them) was refused up front with
  "this component uses external libraries that only run on desktop". A component asking for `lodash`
  was being sent to the desktop over a dependency that could have been sitting in the bundle.

  **The seam is the one the web already uses.** `RuntimeContext.libraries`, keyed by
  `globalVariable` — the same field `AngularReactAdapterService` fills from `LibraryLoader`'s CDN
  loads, merged by the compiler as `{ ...context.libraries }`. Mobile fills it from ordinary npm
  dependencies, pinned to the exact versions `__mj.ComponentLibrary` declares. Imports are lazy, so a
  component that declares nothing evaluates nothing.

  **Filling the map is not sufficient, and the reason is a scoping detail.** The compiler emits the
  `const _ = …` bindings _inside_ `DestructureWrapperUserComponent` but splices the component's source
  one scope out, so a component body referencing `_` reads a free variable. On the web that resolves
  because the UMD `<script>` already defined `window._` — the component is reading the global, not the
  runtime's map. Mobile therefore also publishes each library onto `globalThis` under its declared
  global name, which is the same act a UMD bundle performs, in the module system Hermes has. Existing
  globals are never overwritten, mirroring `LibraryLoader`'s own guard.

  **react-runtime: the browser check now tests for a DOM.** `loadRequiredLibraries` gated CDN loading
  on `typeof window === 'undefined'`. React Native defines `window` but has no `document`, so Hermes
  went down the script-loading path and threw
  `Failed to resolve dependencies: Library 'lodash' not found` for every component that declared one.
  It now tests for `document.createElement`, which is the capability it actually needs; browsers are
  unaffected, and DOM-less hosts fall through to the runtime context as intended.

  **Thirteen libraries, and honesty about the rest.** Provided: lodash, dayjs, moment, luxon, mathjs,
  simple-statistics, chroma-js, uuid, axios, marked, d3, topojson-client, xlsx. Declined: everything
  DOM- or canvas-bound (Chart.js, ApexCharts, AG Grid, Ant Design, Leaflet, Mapbox GL, GSAP,
  SortableJS, Popper, Emotion, DOMPurify, html2canvas, jsPDF, geo-maps) — shimming those renders
  nothing and reports no error, which is worse than declining. The fallback card now names the library
  and why, instead of the blanket "uses external libraries", and a spec is refused only for the
  libraries it actually cannot get rather than for having any.

  ***

  ## Child components

  **Mobile called `loadComponent`; the Angular bridge calls `loadHierarchy`.** That one-word
  difference was the whole gap. `loadComponent` compiles a single spec, so a component built out of
  sub-components — the shape `metadata/components/CLAUDE.md` prescribes for anything non-trivial — had
  nothing to render its children with, and `AssessSpec` refused any spec declaring `dependencies`
  rather than producing a component with holes in it.

  Mobile now makes the same call `MJReactComponent.loadComponentWithManager()` makes, with the same
  options (`defaultNamespace: 'Global'`, `defaultVersion`, `returnType: 'both'`), and passes
  `result.components` — the flat, unwrapped map of every loaded descendant — as the `components` prop,
  which is where the compiler's generated child bindings read them from. The `libraries` map is passed
  as a prop alongside it, as the bridge does, for components that read `libraries.d3` rather than the
  bare global.

  **Libraries are resolved for the whole tree, not the root.** `loadHierarchy` compiles each component
  against _its own_ `spec.libraries`, so a parent using lodash whose child uses d3 needs both loaded
  before any of it compiles. `CollectHierarchyLibraries` walks the tree once up front.

  **`generateComponentHierarchyHash` moved into the runtime.** It derives the registry version key for
  a spec with no explicit `version`, and it lived as a private method on the Angular component — so a
  second host had to reimplement it, and two implementations of a registry key is how two surfaces
  silently compile two copies of the same component. `MJReactComponent` now delegates to the runtime's
  copy.

  **What mobile still declines, and why it is not "dependencies".** A child whose code the spec does
  not carry: `location: 'registry'` without inline `code` needs a component-registry fetch this app
  cannot perform, and a child with no code at all cannot compile. The fallback names the missing part.

  ***

  ## The rest of the prop contract

  `MJReactComponent` hands a component eight things. Mobile was supplying three. The remaining gaps
  closed here, each by moving the implementation rather than writing a second one:

  **`utilities` — was `{}`.** `RuntimeUtilities` (452 lines, zero `@angular/*` imports) moves from
  `@memberjunction/ng-react` to `@memberjunction/react-runtime`. It builds `md`, `rv`, `rq`, `ai`,
  `geoDataEngine` and `ml` over MJ core — the data surface the component contract promises, and not an
  Angular concept. A native host previously had to reimplement it or pass `{}`, which meant any
  component with data requirements could not read a row. The `@RegisterClass` registration moves with it
  unchanged and ng-react now imports the factory instead of owning it.

  **And the override now works where it never did.** `createRuntimeUtilities` consulted
  `ClassFactory` only when `typeof window === 'undefined'`, returning `new RuntimeUtilities()`
  directly otherwise — so the `@RegisterClass` registration was inert on every browser and React
  Native host. The base class still built working utilities, which is exactly why this went
  unnoticed: nothing broke, a documented extension point simply did nothing. The guard is removed.
  For an app that registers no subclass this changes nothing — with a null key `CreateInstance`
  matches the base's own registration and constructs the same class the fallback would have — and for
  one that does, substitution finally happens. A jsdom test pins it: it fails against the old guard.

  **`styles` — was `undefined`**, which `buildComponentProps` turns into the runtime's frozen default
  palette, and silently discarded the spec's `styleOverrides` (the mechanism that keeps "make the
  charts blue" out of generated code as a hardcoded literal). `BuildStylesFromTheme` now accepts a
  `ThemeTokenReader` as well as an element, so React Native — which holds the same `--mj-*` token
  values but has no stylesheet to read them from — feeds them through the _identical_ mapping instead
  of a copy. Mobile then applies `ApplyStyleOverrides` on top, as the bridge does.

  **`savedUserSettings` / `onSaveUserSettings` — were absent**, so every sort order, selected tab and
  collapsed panel reset on each open while the same component remembered them on the web. Mobile now
  uses the same four `react-runtime` helpers and the same `UserInfoEngine` (`MJ: User Settings`)
  storage, which means the same key: settings saved on a desktop open on a phone. A mobile-only key
  format would have quietly given each user two profiles.

  **`callbacks.OpenEntityRecord` — was `key.GetValueByIndex(0)`.** Components routinely identify a
  record by something that is _not_ its primary key, because that is what their query returned. The
  Angular component did the full resolution inline; `resolveEntityRecordKey` now lives in the runtime
  and does it for both — coercing the three shapes a component may pass, then running a view to
  translate a non-primary-key field. `NotifyEvent` was missing entirely and is now accepted.

  **`CreateSimpleNotification` — was `console.log`.** It now renders above the component that raised
  it, dismissed by tap rather than a timer so a failed-save message cannot vanish unread.

  **Error boundary** now matches the bridge's options (`logErrors`, `recovery: 'retry'`).

  ## Manifest scoping

  `@memberjunction/react-runtime` is excluded from all four class-registration manifests
  (`ng-bootstrap`, `ng-bootstrap-lite`, `server-bootstrap`, `server-bootstrap-lite`). Moving a
  `@RegisterClass` into it made the package eagerly reachable from every bootstrap's dependency walk,
  which would have pulled `@babel/standalone` (~3 MB) out of Explorer's lazy ng-react chunk and into
  its initial bundle, and into the server bundle besides. `RuntimeUtilities` stays where it was
  behaviourally: registered lazily through `ng-react` via the existing `lazy-feature-config` entry.

  ## Still not at parity

  `utilities` is not wrapped for data capture (the bridge's fallback-snapshot support), and component
  methods (`print` / `refresh` / `invokeMethod`) are not exposed to the host.

  ***

  ## Registry-backed child components, and Hermes's async limit

  Two things were still stopping real agent-authored components from rendering, both found by
  running the deployment's actual component registry rather than hand-written samples.

  **Children named instead of inlined.** A spec routinely references `DataGrid`, `OpenRecordButton`,
  `SingleRecordView` by name with no code — that is what `metadata/components/CLAUDE.md` prescribes
  for anything non-trivial. `loadHierarchy` fetches those itself, but it _compiles each child as it
  fetches it_, and a component's library bindings are emitted at the top of its factory — so a
  registry child's libraries are unknowable until it is too late to load them. `hierarchy-resolver.ts`
  walks the tree first through the same `ComponentMetadataEngine.FindComponent` the runtime will use,
  purely to learn the library set; the specs it reads come back from `ComponentManager`'s own fetch
  cache, so the second read is free. `AssessSpec` no longer refuses children — it cannot judge them
  synchronously, and refusing them declined the majority of real components over a lookup the app can
  perform.

  **`async` in runtime-compiled code.** Hermes compiles the app's own modules ahead of time, where
  async is fully supported. Components take the other path — compiled at runtime, executed through
  `new Function` — and Hermes's runtime compiler rejects async outright: `async functions are
unsupported`. A component doing `const rows = await utilities.rv.RunView(…)` therefore failed to
  compile, with an error naming neither cause nor remedy. Mobile now compiles with
  `transform-async-to-generator`. Hermes accepts the generators that produces; it is only `async`
  syntax it refuses.

  `transform-regenerator` was tried and rejected on evidence: it would also remove the generators, but
  in this Babel version it miscompiles real component code (`Property name expected type of string but
got undefined`) — measured across the registry, it broke 12 components that otherwise transpile
  cleanly. The narrower transform is both sufficient and safe. A test asserts it stays out.

  Measured against this deployment's 118 registered components: 73 have a fully resolvable hierarchy
  and declare only libraries the native runtime can provide. The other 45 declare Chart.js, ApexCharts
  or ECharts — which the DOM host below now serves.

  ***

  ## Canvas and DOM components: a second renderer rather than a refusal

  Chart.js and ApexCharts are the two most-declared libraries in the component registry, and both draw
  into an `HTMLCanvasElement`. AG Grid, antd and Leaflet mount DOM nodes. None of that fails natively
  for want of effort — React Native has no canvas and no DOM. Reimplementing each library's
  configuration surface against `react-native-svg` would mean being subtly wrong forever against a
  moving target.

  A WebView is a browser, so a component that needs one gets one. `dom-host/` renders the component in
  a real document using the **same** react-runtime UMD bundle the Playwright test harness loads, the
  **same** CDN URLs recorded in `MJ: Component Libraries`, and the same compile path. That is parity by
  construction rather than parity by imitation.

  `AssessSpec` is no longer a yes/no gate: it returns a `RenderMode`. Components that can run natively
  still do — faster, native scrolling, the app's typography — and only the ones that genuinely need a
  browser take the other path. Which renderer is used is not a difference in what a component
  _receives_: both get the same `utilities`, `styles`, `savedUserSettings` and callbacks.

  **The page holds no credential.** It cannot call `RunView` — it has no provider and no token, and
  giving it one would put the app's session inside a document that just executed third-party library
  code. `utilities` and callbacks are proxied over a closed, named-method bridge to the native side,
  which owns the one authenticated provider. A component can ask for what the signed-in user could
  already read, and nothing else.

  **The UMD bundle is now minified, and 55% smaller.** It was 11 MB with minification disabled — for
  a real reason, not indifference: `MJGlobal.ClassFactory` keys every registration on `class.name`,
  and terser's default mangling renames classes, so distinct classes collapse onto one identifier and
  their registrations collide. `keep_classnames` / `keep_fnames` remove the cause rather than the
  symptom; everything else still minifies, taking it to 5.1 MB. That size is now a first-render wait
  on a phone rather than a number on disk, which is why it was worth fixing properly.

  A test evaluates the built bundle in a `vm` sandbox and asserts both that it initialises and that
  its class names survived — verified to fail when plain mangling is restored, so re-enabling it
  cannot pass silently here and break wherever a component is actually rendered.

  The first DOM-hosted render still needs a connection; the WebView caches the bundle afterwards.

  **Routing happens after resolution, not before.** `AssessSpec` is synchronous, so it can only see
  the spec it is handed — and a dashboard whose parent uses lodash while a registry-backed child draws
  a Chart.js canvas looks native-renderable right up until the child fails. The component that most
  needs the DOM host is exactly the one whose canvas library is buried a level down. The hierarchy is
  therefore resolved first and the renderer chosen against the resolved tree.

  The resolver also returns the tree with every registry child's code **inlined**, because the DOM host
  page has no provider: a child it still had to fetch would throw inside the WebView. The native
  renderer gets the same inlined spec, which costs nothing and means both paths reason about one thing.

  ***

  ## A crash no longer costs the reader the data

  By the time most components throw, the fetching has succeeded — the failure is in the drawing.
  Replacing the whole thing with "this component ran into an error" discards rows the reader came for
  and could still read perfectly well.

  `utilities` is wrapped so every view and query result is recorded, and a component that fails after
  loading shows those rows instead of a dead card, under an explanation that does not pretend anything
  worked. `MJReactComponent` captures for the same reason and calls it a fallback snapshot; the
  difference here is that it is _shown_, because on a phone there is no second pane to offer it in.

  In the DOM host the capture is nearly free — every data call already funnels through the one bridge
  handler — and only a page that never mounted is treated as failed, so a component that reports an
  error after rendering is not replaced by a table it did not ask for.

  Rendering goes through the Data artifact view, so captured rows and query-builder output cannot
  drift into describing a row differently.

  **Verified on both platforms.** The DOM host, its bridge, the canvas chart, registry-resolved
  children and the drill-down all behave identically on Android and iOS. `react-native-webview` is a
  native module, so the app needs a rebuild rather than a Metro reload.

  **Deliberately not built:** the rest of the host-facing method API (`validate`, `isDirty`, `reset`,
  `scrollTo`, `focus`, `invokeMethod`). Those exist on the web so an Angular container can drive an
  embedded component; mobile has no such container, and adding the surface with no caller would be
  speculative. `getCurrentDataState`'s purpose — a fallback when the component cannot show its own
  data — is served above.

- 6b2a6ea: The library-registry test that imports every mobile library for real now has a 30-second limit instead of vitest's 5-second default. Importing the whole registry cold on a busy CI shard occasionally ran past 5 seconds and failed unrelated PRs. Test-only; no runtime change.
- 230119c: Keep the tab bar on screen when you drill in.

  The bar existed but every drill-down — a chat thread, Data Explorer, an app, a record — was pushed
  on the ROOT stack, which covers it. So one level into Data Explorer there was nothing but a back
  chevron, and three levels in you pressed back three times to reach anywhere else. The bar was only
  doing half its job.

  Each tab now owns a stack (`app/(tabs)/(home|chats|apps|you)/`), and every drill-down reachable
  from a tab lives inside that tab's group. Route paths are unchanged — Expo Router groups are
  invisible in the URL — so deep links and existing navigation calls are unaffected.

  Screens that SHOULD cover the bar stay at the root: the voice call, login, the full-screen
  previews. Those are modes, not places. A test asserts that distinction so a new "place" cannot
  quietly land at the root and lose the bar again.

- 9a1a0db: Give the app a home screen and a tab bar.

  Navigation previously lived in exactly one place: a hamburger inside a chat thread that opened a
  modal sheet. The screen the app launches into could therefore not reach Apps, Data Explorer or
  Profile at all — you had to open a conversation to find the way out of conversations. The landing
  screen also carried two controls with no `onPress` at all: a filter button and a search button that
  rendered, depressed, and did nothing.

  There is now a persistent four-tab bar (Home, Chats, Apps, You) and a real Home: a greeting, the two
  primary actions (type, or talk), the threads worth continuing, the agents you can address, and doors
  to Data Explorer and Apps. Home is the app's INITIAL route rather than somewhere it redirects to
  after booting, and the boot gate wraps the shell instead of sitting in it as a route.

  MJ Explorer uses a sidebar and this deliberately does not mirror it: a phone has no room for one,
  and both platforms' users read a bottom bar as "these are the places this app has". The screens
  inside still match Explorer element for element — only the chrome differs.

  Also pins `@babel/core` and `@types/react` as singletons in the workspace overrides. Their peer
  variation was producing **two copies of `react-native@0.81.5`**, and therefore two copies of
  `@react-navigation/native` — so `expo-router` populated one `LinkingContext` while the tab bar read
  another and threw `MISSING_CONTEXT_ERROR` on render. Same failure mode as the CodeMirror singleton
  collapse, and it would have bitten anything else relying on a React context from those packages.

- e67ba34: The mobile app takes iOS out of the call audio category only when the last open voice call releases the microphone (#5421). The category is shared by the whole app, but each run of the voice screen makes its own realtime runtime and media host, and each releases the microphone on its own. A call abandoned while its microphone was opening releases once the opening returns, which could be after the user had started a newer call, and that release reset the category in the middle of the newer call. `ConfigureVoiceAudioSession` and `ResetVoiceAudioSession` now take the call they are for (the media host passes itself) and count the open calls: the category goes back to normal when the last one releases it, a call counts once however many times it configures or releases, and a release from a call that never set the category, such as one whose microphone permission was refused, does nothing.
- 78e9138: fix(mobile-app): the voice call's buttons have names a screen reader reads

  The voice call's three buttons had no accessibility role or label, so VoiceOver and TalkBack had no name to read for them (#5449). The red button is now a button named "End call", as the web call names it, and the screen's hint says "Tap to end the call". The two side buttons are the mobile plan's keyboard mode and menu, which nothing is wired to yet: they are buttons named "Keyboard" and "Menu", and disabled, so a screen reader says they can't be used rather than offering a button that does nothing. On screen only the hint's words change.

- 6e0a19e: fix(mobile-app): the voice call's transcript card stays above the controls on small phones

  The voice screen is now a column with the call controls and their hint in flow at the bottom, instead of pinned 80 and 36 pt above the screen's bottom edge on top of the rest, so nothing above them can run under them (#5344). The orb's stage and the transcript card share the space between the top row (and the avatar notice, while it shows) and the controls: the card always keeps room for its label and two caption lines at the phone's text size, and the stage takes the rest up to its full size, scaling the orb, its ripples and the waveform down evenly below that (`VoiceStageLayout`). A caption longer than the card's room scrolls inside the card, kept at its latest words. In a browser harness at 375 × 667, the card ran 64 pt under the controls, 120 pt with the notice shown and 250 pt with a long caption; it now ends above them in each case, with the orb at 162 pt, or 133 pt while the notice shows. Phones with room keep the full-size orb. The stage, the card and the controls move into `VoiceCallBody`, which holds no state, so the layout is tested without a renderer.

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

- 8704df6: A phone call never asks the model for an avatar. A caller hears the agent and sees no video, but a voiced agent whose persona has a face still asked for its avatar on a phone call: on a carrier call (Twilio, Vonage, RingCentral) the Gemini driver refused it as `bridged` and logged that on every call, and on a call that reached a LiveKit room through SIP the room coordinator asked for room delivery whenever its host could publish, so the model rendered avatar video, billed per minute, that the caller never saw. The session prep now decides before the driver: a session marked as a phone call (`PrepareClientSessionInput.PhoneCall`, set from `params.data.realtimePhoneCall`, which `CreateBridgeRealtimeSession` sets from `BridgeRealtimeSessionContext.PhoneCall`) carries no avatar request, keeps the avatar persona's voice so the agent sounds the same as in a call that shows its face, and the default model walk prefers no avatar model for it. The telephony call starter marks every carrier call as a phone call; the room call starter passes its channel to the coordinator (`AgentRoomHostOptions.Channel`), which on `'phone'` skips the native module's avatar probe, passes no room delivery, and marks the session (`RealtimeSessionStartContext.PhoneCall`). Core gains the reason `'phone'` (`RealtimeAvatarUnavailableReason`, read by `ParseRealtimeAvatarStatus` and the bot attribute reader); a phone call's bridged session reports `{ Requested: true, Granted: false, Reason: 'phone' }` as its `AvatarStatus`, so a SIP call's bot joins with `mj.agentAvatar` `audio-only:phone`, and the notice reads "Audio only for {Agent}: the avatar isn't shown on phone calls" (`ng-realtime-media` and the mobile app's copy). The `bridged` reason now covers only a server-side session whose host can't publish video into a room. Integration check RD13 also checks that a phone call in a room that could publish the avatar asks for none and keeps the persona's voice.
- 9845c00: A realtime session in a conversation now reads as a voice call that belongs to the thread, not a banner laid across it.
  - `ng-conversations`: the session card is laid out like a chat message, with the call icon in the avatar column, a header with the title and start time, and a bubble with the status, how long the call ran, how many messages were exchanged, the last line said, and a **Review call** button (**View call** while live). It keeps the message list's margins at every breakpoint. The card takes the viewer's id (`CurrentUserID`, passed by the message list), so the quoted line says "You" on your own call, names the caller on someone else's, and says "Caller" when the session row doesn't say whose call it was.
  - `conversations-runtime`: the wording both surfaces share. The title is "Voice call with Sage" rather than "Realtime session · Sage", a server-shutdown close reads "Interrupted", and there are new helpers: `SessionCardStartedAt`, `SessionCardDurationLabel` ("Under a minute", "12 min", "1 hr 5 min"), `SessionCardMessageCountLabel` and `SessionCardSpeakerLabel`. The session lookup (`REALTIME_SESSION_META_FIELDS`) also reads `UserID`, `User` and `__mj_CreatedAt`, and the new `RealtimeSessionTimelineMeta` fields are optional, so existing callers still type-check.
  - `mobile-app`: the session card takes the same title and message count as the web, and names the agent on its lines. The chat screen passes the viewer's id (`CurrentUserID`), so the preview and the expanded transcript label the user's lines by the web's rule.

- d61b425: Voice and text now share a conversation properly, in both directions and on both surfaces.

  **Context flows into a voice session.** `ConversationMessages` was a hardcoded `[]` with an MVP
  note, so a call started mid-thread opened knowing nothing about what had been typed — the symptom
  being the agent asking the user to repeat something they had just written. The consumer had been
  written all along; only the plumbing was missing. The conversation's turns are now hydrated at
  session mint under the same caps the session-resume path uses (newest 30 turns, 8,000 characters,
  oldest dropped first). Because voice turns are themselves conversation rows, a resumed session
  would otherwise receive its previous leg twice, so the prior-transcript loader returns its leg ids
  and those legs are excluded; earlier calls that are not being resumed stay in.

  **Voice sessions collapse in the mobile thread.** The realtime-session timeline grouping and the
  card's presentation logic move from `ng-conversations` to `@memberjunction/conversations-runtime`
  (`BuildConversationTimeline`, `SessionCardTitle`, `SessionCardStatusChip`,
  `SessionCardIsSameDayRange`, `CollectRealtimeSessionIDs`, `MapRealtimeSessionMeta`,
  `FindRealtimeSessionMeta`, `IsVisibleRealtimeTurn`). The module was always pure TypeScript — and
  its own header already said rendering session-stamped rows as chat bubbles was wrong — but living
  behind an Angular import meant the React Native thread did exactly that. Both surfaces now run the
  same pass. `ng-conversations` re-exports from `lib/utils/realtime-session-timeline`, so its call
  sites are unchanged, and the Angular card delegates to the promoted functions instead of keeping
  its own copies.

  Mobile renders the collapsed card natively, expandable in place to the turns it counted, with a new
  `realtimeSessionCard` slot so a host can replace it.

- afe9eb4: A relayed call (Gemini Enterprise) that reaches its 30-minute cap, or its shorter `MaxSessionSeconds`, now ends with its own message instead of a connection error. MJAPI's relay closes the browser leg with `REALTIME_RELAY_TIME_LIMIT_CLOSE_CODE` (4000, "Call time limit reached"; the upstream still gets 1000). `GeminiRealtimeClient` ends the call on that code with a fatal error whose `Code` is `REALTIME_CLIENT_TIME_LIMIT_ERROR_CODE` (`'time-limit'`), without trying to resume. `RealtimeSessionRuntime.LastSessionError` keeps the call's fatal client error until the next start, and `DescribeCallEnd` words a time-limit end (`REALTIME_CALL_TIME_LIMIT_END`): the call bar and the audio hero say "Time limit reached" (`RealtimeAgentBannerComponent.ErrorLabel`), and the widget (`mj-error` code `time-limit`) and the phone's error screen say "This call reached its time limit. Start a new call to keep talking." The avatar tile's state chip still says "Connection error".
- 5931f0d: Only the server writes an agent's reply (A19, second half). In `MJ: Conversation Details`, a reply (`Role` `AI` or
  `Error`, compared trimmed and in any case) is created, and what it says changed (`Message`, `Status`, `Error`, the
  response form and commands, `AgentID`, attachments and the other authored fields), only on an entity instance server
  code has marked with `MJConversationDetailEntityExtended.MarkServerAuthoredReply()`. The marker is not a field, so no
  GraphQL input, `OldValues___` or transaction variable can set it; a person's save of a reply is refused, and so is an
  unmarked save as the system user. A marked write still needs its user to own the conversation or hold a grant on it.
  The owner's rating, pinning, hiding and other bookkeeping keep the conversation-level rules.

  **Breaking API changes:**
  - `RunAIAgentFromConversationDetail` takes `userMessageId` (the person's saved message) in place of
    `conversationDetailId` (a reply row the caller created). The server creates the reply row (`ParentID` the user's
    message) before the run and names it in the fire-and-forget acknowledgement, `result` =
    `{ accepted, fireAndForget, conversationDetailId, createdAt }`; every progress, streaming and partial-result message
    now carries `conversationDetailId` too. Three optional arguments say where the reply sits: `replyParentId` (a message
    of the same conversation the caller can read; checked by the server), `announcedByAgentId` (an active agent whose
    fixed line "Continuing with **{agent}** for refinement..." the server posts first; the ack then names it as
    `announcementDetailId`), and `replyBranchId` (a fork of the conversation whose path contains the user's message, used
    when Regenerate or a forked turn runs on a newly created branch while the user's message remains on its original
    branch). `GraphQLAIClient.RunAIAgentFromConversationDetail` takes `userMessageId`, `onAccepted`, and optional
    `replyParentId` / `announcedByAgentId` / `replyBranchId`; `AgentClientSession.RunAgentFromConversationDetail` takes
    `UserMessageId`, `OnAccepted`, and optional `ReplyParentId` / `AnnouncedByAgentId` / `ReplyBranchId`
    (`RunAgentParams.ConversationDetailId` is now `UserMessageId`); `ConversationAgentRunner.ProcessMessage` drops
    `conversationDetailId` for `onReplyAccepted` and optional `ReplyBranchID`. `AgentRunner.CreateAgentReplyDetail()`
    creates a reply row and `RunAgentInConversation` takes it as `agentResponseDetail`. `FireAndForgetHelper` gains an
    opt-in `deferMessagesUntilAck`.
  - `RunAIAgent` and `RunAIAgentSystemUser` with a caller-supplied `conversationDetailId` no longer write progress or
    results into that row: `AgentRunner` only marks reply rows it creates itself, so a write into a caller-named detail ID
    is refused by the gate with `"Only the server writes an agent's reply."` Callers that want a server-written
    conversation reply must use `RunAIAgentFromConversationDetail` with `userMessageId` (or, in server code, pass a
    server-created row via `AgentRunner.CreateAgentReplyDetail()` / `agentResponseDetail`).
  - `TaskContinuationParams.SubmittedByUserID` (`string | null`) in `@memberjunction/task-graph` is now a **required**
    member on `TaskContinuationParams`, carrying the user who submitted the task graph so continuation delivery writes as
    the submitter rather than the conversation's owner.

  MJ's chat no longer creates or saves reply rows: it shows an unsaved "Starting…" placeholder until the
  acknowledgement, keys the turn's task and completion by the acknowledged ID, starts the reply's timer at the row's
  server creation time, and reloads the reply the server wrote. A delegate's reply still threads under the manager's
  reply, and the manager's "Continuing with X for refinement..." line still shows, both now written by the server; a
  failed reply is shown with the chat's usual `❌ **{agent}** failed` header, formatted when it renders. A delegate's
  failed first attempt is hidden when its retry takes over. `TaskGraph.Submit` takes an optional `postStatusMessage`:
  the server then writes the workflow's status bubble under the given reply (only facts it knows: the task count and
  whether the submission was accepted, never the spec's name or reasoning), binds the graph to it, and returns its ID as
  `statusConversationDetailID`; MJ's chat uses it in place of its own status row. The realtime
  session's transcript, tool and anchor rows, the task-graph outcome (now written as the **submitter**, `SubmittedByUserID`,
  because `TaskGraph.Submit` accepts any conversation detail ID and writing as the conversation owner would let an Edit
  grantee or non-owner post as the owner; a graph with no resolvable submitter is refused by the conversation gate and
  logged), the orphaned-reply reconciler, bridge transcripts and realtime agent transcripts all write as marked server
  code. The web widget and the mobile app stop creating reply rows.

  ### Migration Guide
  1. **Client conversation turns (`RunAIAgentFromConversationDetail` / `RunAgentFromConversationDetail`):** Stop
     pre-creating `Role = 'AI'` / `'Error'` `MJ: Conversation Details` rows (which `Validate()` now refuses unless
     authored on the server with `MarkServerAuthoredReply()`) and pass the saved `Role = 'User'` message ID instead:

  ```ts
  // Before
  const aiReply = await md.GetEntityObject<MJConversationDetailEntity>(
    "MJ: Conversation Details",
  );
  aiReply.ConversationID = conversationId;
  aiReply.ParentID = userMessage.ID;
  aiReply.Role = "AI";
  aiReply.Status = "In-Progress";
  await aiReply.Save();

  const result = await session.RunAgentFromConversationDetail({
    ConversationDetailId: aiReply.ID,
    AgentId: agentId,
  });

  // After
  const result = await session.RunAgentFromConversationDetail({
    UserMessageId: userMessage.ID,
    AgentId: agentId,
    OnAccepted: ({ ConversationDetailId, CreatedAt }) => {
      // Key streaming progress and completion tracking by ConversationDetailId
    },
  });
  ```

  2. **`RunAIAgent` / `RunAIAgentSystemUser` callers passing `conversationDetailId`:** Passing a caller-supplied
     `conversationDetailId` to `RunAIAgent` or `RunAIAgentSystemUser` no longer writes progress or results into that row
     (refused with `"Only the server writes an agent's reply."`). Use `RunAIAgentFromConversationDetail` with
     `userMessageId` for client-initiated conversation replies, or in server-side code create the reply with
     `AgentRunner.CreateAgentReplyDetail()` and pass it as `agentResponseDetail` to `RunAgentInConversation`.
  3. **Custom `ITaskContinuationDeliverer` / `TaskContinuationParams` callers (`@memberjunction/task-graph`):** Include the
     required `SubmittedByUserID: string | null` field when constructing `TaskContinuationParams`:

  ```ts
  const continuationParams: TaskContinuationParams = {
    // ...existing fields
    SubmittedByUserID: currentUser.ID,
  };
  ```

- Updated dependencies [0d81c53]
- Updated dependencies [622f166]
- Updated dependencies [f555162]
- Updated dependencies [043f418]
- Updated dependencies [1419ba7]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [96d6ec2]
- Updated dependencies [a709bb6]
- Updated dependencies [39b35f1]
- Updated dependencies [d17de94]
- Updated dependencies [c8409ce]
- Updated dependencies [7ada797]
- Updated dependencies [e97d95c]
- Updated dependencies [ff3097d]
- Updated dependencies [79279f2]
- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [a50948e]
- Updated dependencies [2552b1e]
- Updated dependencies [25bb295]
- Updated dependencies [432cb73]
- Updated dependencies [3080e83]
- Updated dependencies [4c6a28b]
- Updated dependencies [c93c0f8]
- Updated dependencies [6c36fb6]
- Updated dependencies [293c316]
- Updated dependencies [b518dfa]
- Updated dependencies [0eeb89d]
- Updated dependencies [ecf36eb]
- Updated dependencies [cc36de5]
- Updated dependencies [9cb815b]
- Updated dependencies [709de1a]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [37891d3]
- Updated dependencies [155aa45]
- Updated dependencies [e4c355e]
- Updated dependencies [4412e85]
- Updated dependencies [6dce70c]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1d6e3e8]
- Updated dependencies [de2dc2f]
- Updated dependencies [15a4333]
- Updated dependencies [d2db108]
- Updated dependencies [dfe40a4]
- Updated dependencies [1da00cb]
- Updated dependencies [d43d86e]
- Updated dependencies [b699a37]
- Updated dependencies [a3539d2]
- Updated dependencies [dde482c]
- Updated dependencies [db39145]
- Updated dependencies [41274aa]
- Updated dependencies [a4b23b7]
- Updated dependencies [91cba84]
- Updated dependencies [b14c72f]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [c671f85]
- Updated dependencies [49f26d9]
- Updated dependencies [660ef45]
- Updated dependencies [961d529]
- Updated dependencies [5e4205c]
- Updated dependencies [10c2311]
- Updated dependencies [5da3ad2]
- Updated dependencies [8f370b3]
- Updated dependencies [0cc6b08]
- Updated dependencies [7be1684]
- Updated dependencies [21f9e15]
- Updated dependencies [1090caa]
- Updated dependencies [c8c48e1]
- Updated dependencies [f2248d5]
- Updated dependencies [81aea34]
- Updated dependencies [7384dd6]
- Updated dependencies [6849b00]
- Updated dependencies [67f6c85]
- Updated dependencies [ac9b00b]
- Updated dependencies [eb3a8d3]
- Updated dependencies [5465489]
- Updated dependencies [3bace5a]
- Updated dependencies [88e6902]
- Updated dependencies [953086f]
- Updated dependencies [bb3028a]
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [f4cd5fb]
- Updated dependencies [e1fd4c1]
- Updated dependencies [28fdf22]
- Updated dependencies [4248fb3]
- Updated dependencies [e1dd673]
- Updated dependencies [f3c6161]
- Updated dependencies [c6b4b85]
- Updated dependencies [5148534]
- Updated dependencies [d29b5c2]
- Updated dependencies [c261eb8]
- Updated dependencies [59e32e0]
- Updated dependencies [d122a41]
- Updated dependencies [0a7c255]
- Updated dependencies [0adaf76]
- Updated dependencies [5ee02db]
- Updated dependencies [0ff7523]
- Updated dependencies [b5c11d3]
- Updated dependencies [c4645bc]
- Updated dependencies [ce1a5c3]
- Updated dependencies [d86bcbc]
- Updated dependencies [307da67]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [c4645bc]
- Updated dependencies [a65dfb8]
- Updated dependencies [d6b39c4]
- Updated dependencies [5f0baf7]
- Updated dependencies [f65fec7]
- Updated dependencies [ef43cf3]
- Updated dependencies [6e6e3f1]
- Updated dependencies [ea4080e]
- Updated dependencies [9b5b489]
- Updated dependencies [cb205de]
- Updated dependencies [b44c7cf]
- Updated dependencies [0c634ba]
- Updated dependencies [a6f8c1c]
- Updated dependencies [08f8966]
- Updated dependencies [48c9cd2]
- Updated dependencies [56d7614]
- Updated dependencies [223669e]
- Updated dependencies [683f652]
- Updated dependencies [26c0178]
- Updated dependencies [594f2e0]
- Updated dependencies [914e6ff]
- Updated dependencies [4889fb2]
- Updated dependencies [a8be410]
- Updated dependencies [b87e4ac]
- Updated dependencies [b2441c3]
- Updated dependencies [69e19c5]
- Updated dependencies [d665a6e]
- Updated dependencies [7316ac3]
- Updated dependencies [91be34f]
- Updated dependencies [8ef5e86]
- Updated dependencies [596855c]
- Updated dependencies [fdf6669]
- Updated dependencies [4c682c1]
- Updated dependencies [f325baa]
- Updated dependencies [2274f42]
- Updated dependencies [7e57b48]
- Updated dependencies [35ed364]
- Updated dependencies [9ce7cf4]
- Updated dependencies [0fb3649]
- Updated dependencies [131f3c4]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [705ab4e]
- Updated dependencies [5df9486]
- Updated dependencies [a7da50b]
- Updated dependencies [0f04590]
- Updated dependencies [dd34a5c]
- Updated dependencies [5fed75a]
- Updated dependencies [4c0eaec]
- Updated dependencies [1cb1d52]
- Updated dependencies [96daca8]
- Updated dependencies [aa912ca]
- Updated dependencies [1d43161]
- Updated dependencies [ae0a662]
- Updated dependencies [f26084f]
- Updated dependencies [08a4cfc]
- Updated dependencies [b09fe34]
- Updated dependencies [318084b]
- Updated dependencies [69bf67c]
- Updated dependencies [c157749]
- Updated dependencies [97a85b9]
- Updated dependencies [db39145]
- Updated dependencies [f48dffc]
- Updated dependencies [41c2c08]
- Updated dependencies [630bb88]
- Updated dependencies [e69634e]
- Updated dependencies [7658d68]
- Updated dependencies [9160fd9]
- Updated dependencies [7110019]
- Updated dependencies [6779eed]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [29b6ec3]
- Updated dependencies [1141164]
- Updated dependencies [44faf83]
- Updated dependencies [230cdad]
- Updated dependencies [efe4738]
- Updated dependencies [17cc774]
- Updated dependencies [dae1d31]
- Updated dependencies [bfd67c6]
- Updated dependencies [8bac4d6]
- Updated dependencies [575bfae]
- Updated dependencies [a610c6e]
- Updated dependencies [c018cb9]
- Updated dependencies [80905a1]
- Updated dependencies [4c97994]
- Updated dependencies [397ae9a]
- Updated dependencies [08b3d7b]
- Updated dependencies [7e72c86]
- Updated dependencies [dbc3462]
- Updated dependencies [d9da1ad]
- Updated dependencies [a17a228]
- Updated dependencies [6b08ebf]
- Updated dependencies [4e4c82d]
- Updated dependencies [5fed75a]
- Updated dependencies [ee1f0d9]
- Updated dependencies [ce758af]
- Updated dependencies [89a5b59]
- Updated dependencies [2a7a098]
- Updated dependencies [1c9ac95]
- Updated dependencies [c5472d2]
- Updated dependencies [4fb501e]
- Updated dependencies [2de7fe0]
- Updated dependencies [5a3de97]
- Updated dependencies [0d0ba18]
- Updated dependencies [b6fcb30]
- Updated dependencies [f73e192]
- Updated dependencies [ae78a45]
- Updated dependencies [8704df6]
- Updated dependencies [b2f8b5b]
- Updated dependencies [5345e3d]
- Updated dependencies [9845c00]
- Updated dependencies [dcfdda4]
- Updated dependencies [d714f25]
- Updated dependencies [a35b50f]
- Updated dependencies [3e7f8c8]
- Updated dependencies [4889ca0]
- Updated dependencies [ca2791b]
- Updated dependencies [1ea4085]
- Updated dependencies [975948b]
- Updated dependencies [22c9074]
- Updated dependencies [88b85fc]
- Updated dependencies [7f243eb]
- Updated dependencies [a3fcce8]
- Updated dependencies [a08ed58]
- Updated dependencies [2bc4677]
- Updated dependencies [42f8016]
- Updated dependencies [6b587b3]
- Updated dependencies [891dc77]
- Updated dependencies [98dbb78]
- Updated dependencies [0a952ee]
- Updated dependencies [efbe5f5]
- Updated dependencies [6b0de38]
- Updated dependencies [72827e6]
- Updated dependencies [cb1e602]
- Updated dependencies [aee2d53]
- Updated dependencies [279b93e]
- Updated dependencies [5dc3752]
- Updated dependencies [18c66ce]
- Updated dependencies [84a0c60]
- Updated dependencies [84fc9d4]
- Updated dependencies [5acbec6]
- Updated dependencies [8420f36]
- Updated dependencies [6328ed3]
- Updated dependencies [b3db2aa]
- Updated dependencies [6c8798b]
- Updated dependencies [b6b3990]
- Updated dependencies [50a2cf6]
- Updated dependencies [3977917]
- Updated dependencies [20d1f4a]
- Updated dependencies [c4645bc]
- Updated dependencies [f1fb411]
- Updated dependencies [f0c78c3]
- Updated dependencies [d61b425]
- Updated dependencies [4ef13d6]
- Updated dependencies [6a19f78]
- Updated dependencies [e402de5]
- Updated dependencies [74d9357]
- Updated dependencies [a5b4a72]
- Updated dependencies [72dd65c]
- Updated dependencies [25f7b82]
- Updated dependencies [8b90b41]
- Updated dependencies [35ed7b5]
- Updated dependencies [7fb8598]
- Updated dependencies [d0df5a1]
- Updated dependencies [d853bf8]
- Updated dependencies [e293b68]
- Updated dependencies [44428b5]
- Updated dependencies [1b8791e]
- Updated dependencies [02bb563]
- Updated dependencies [104125c]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [d296edd]
- Updated dependencies [66fd011]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [509d2aa]
- Updated dependencies [68f5c01]
- Updated dependencies [c26b355]
- Updated dependencies [196160a]
- Updated dependencies [afe9eb4]
- Updated dependencies [5513c2a]
- Updated dependencies [90829e3]
- Updated dependencies [1d29837]
- Updated dependencies [c9e1891]
- Updated dependencies [5986939]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [8c120db]
- Updated dependencies [bea2386]
- Updated dependencies [9a2d7cc]
- Updated dependencies [3ab85f9]
- Updated dependencies [aac148b]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [8d1a373]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [36a3f9e]
- Updated dependencies [539dfe3]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [c159f99]
- Updated dependencies [d2cb42e]
- Updated dependencies [0a3a56a]
- Updated dependencies [7a08dc1]
- Updated dependencies [cf50330]
- Updated dependencies [cbddadb]
- Updated dependencies [d046715]
- Updated dependencies [60bd774]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [ac18db8]
- Updated dependencies [35da130]
- Updated dependencies [c4645bc]
- Updated dependencies [72e082b]
- Updated dependencies [5b41d48]
- Updated dependencies [4b9542c]
- Updated dependencies [28c92e0]
- Updated dependencies [5f707d1]
- Updated dependencies [369e229]
- Updated dependencies [ba00ac7]
- Updated dependencies [8a5d2c0]
- Updated dependencies [d13cf6b]
- Updated dependencies [aca4317]
- Updated dependencies [d52f9ba]
- Updated dependencies [d0a8dbf]
- Updated dependencies [ec97ad4]
- Updated dependencies [b1b6d3d]
- Updated dependencies [0e5a4cd]
- Updated dependencies [e962151]
- Updated dependencies [b968642]
- Updated dependencies [af57e8d]
- Updated dependencies [68a7e3b]
- Updated dependencies [718b01c]
- Updated dependencies [57fea6a]
- Updated dependencies [374b1a4]
- Updated dependencies [2c590b0]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
- Updated dependencies [2854a2e]
- Updated dependencies [f00d5fc]
- Updated dependencies [6b487b8]
- Updated dependencies [b0b2cc9]
- Updated dependencies [dc38250]
- Updated dependencies [fc3da91]
- Updated dependencies [49e0bd8]
  - @memberjunction/core-entities@6.2.0
  - @memberjunction/ai@6.2.0
  - @memberjunction/ai-core-plus@6.2.0
  - @memberjunction/global@6.2.0
  - @memberjunction/conversations-runtime@6.2.0
  - @memberjunction/core@6.2.0
  - @memberjunction/graphql-dataprovider@6.2.0
  - @memberjunction/ai-realtime-client@6.2.0
  - @memberjunction/realtime-runtime@6.2.0
  - @memberjunction/interactive-component-types@6.2.0
  - @memberjunction/react-runtime@6.2.0
  - @memberjunction/markdown-core@6.2.0

## 6.2.0-edge.8

### Patch Changes

- Updated dependencies [6c36fb6]
- Updated dependencies [9cb815b]
- Updated dependencies [d2db108]
- Updated dependencies [c671f85]
- Updated dependencies [6849b00]
- Updated dependencies [59e32e0]
- Updated dependencies [5f0baf7]
- Updated dependencies [a6f8c1c]
- Updated dependencies [56d7614]
- Updated dependencies [9ce7cf4]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [dd34a5c]
- Updated dependencies [e69634e]
- Updated dependencies [539dfe3]
- Updated dependencies [ac18db8]
  - @memberjunction/core@6.2.0-edge.8
  - @memberjunction/core-entities@6.2.0-edge.8
  - @memberjunction/global@6.2.0-edge.8
  - @memberjunction/graphql-dataprovider@6.2.0-edge.8
  - @memberjunction/ai-core-plus@6.2.0-edge.8
  - @memberjunction/conversations-runtime@6.2.0-edge.8
  - @memberjunction/interactive-component-types@6.2.0-edge.8
  - @memberjunction/react-runtime@6.2.0-edge.8
  - @memberjunction/realtime-runtime@6.2.0-edge.8
  - @memberjunction/ai@6.2.0-edge.8
  - @memberjunction/ai-realtime-client@6.2.0-edge.8
  - @memberjunction/markdown-core@6.2.0-edge.8

## 6.2.0-edge.7

### Patch Changes

- Updated dependencies [1419ba7]
- Updated dependencies [c93c0f8]
- Updated dependencies [ecf36eb]
- Updated dependencies [91cba84]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [8f370b3]
- Updated dependencies [c8c48e1]
- Updated dependencies [3bace5a]
- Updated dependencies [953086f]
- Updated dependencies [f4cd5fb]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [f65fec7]
- Updated dependencies [08f8966]
- Updated dependencies [48c9cd2]
- Updated dependencies [0fb3649]
- Updated dependencies [4c0eaec]
- Updated dependencies [6779eed]
- Updated dependencies [c018cb9]
- Updated dependencies [397ae9a]
- Updated dependencies [89a5b59]
- Updated dependencies [efbe5f5]
- Updated dependencies [6b0de38]
- Updated dependencies [84a0c60]
- Updated dependencies [4ef13d6]
- Updated dependencies [8b90b41]
- Updated dependencies [509d2aa]
- Updated dependencies [9a2d7cc]
- Updated dependencies [36a3f9e]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [aca4317]
- Updated dependencies [b0b2cc9]
  - @memberjunction/ai-core-plus@6.2.0-edge.7
  - @memberjunction/global@6.2.0-edge.7
  - @memberjunction/ai@6.2.0-edge.7
  - @memberjunction/core-entities@6.2.0-edge.7
  - @memberjunction/conversations-runtime@6.2.0-edge.7
  - @memberjunction/core@6.2.0-edge.7
  - @memberjunction/graphql-dataprovider@6.2.0-edge.7
  - @memberjunction/interactive-component-types@6.2.0-edge.7
  - @memberjunction/react-runtime@6.2.0-edge.7
  - @memberjunction/realtime-runtime@6.2.0-edge.7
  - @memberjunction/ai-realtime-client@6.2.0-edge.7
  - @memberjunction/markdown-core@6.2.0-edge.7

## 6.2.0-edge.6

### Patch Changes

- 6b2a6ea: The library-registry test that imports every mobile library for real now has a 30-second limit instead of vitest's 5-second default. Importing the whole registry cold on a busy CI shard occasionally ran past 5 seconds and failed unrelated PRs. Test-only; no runtime change.
- 5931f0d: Only the server writes an agent's reply (A19, second half). In `MJ: Conversation Details`, a reply (`Role` `AI` or
  `Error`, compared trimmed and in any case) is created, and what it says changed (`Message`, `Status`, `Error`, the
  response form and commands, `AgentID`, attachments and the other authored fields), only on an entity instance server
  code has marked with `MJConversationDetailEntityExtended.MarkServerAuthoredReply()`. The marker is not a field, so no
  GraphQL input, `OldValues___` or transaction variable can set it; a person's save of a reply is refused, and so is an
  unmarked save as the system user. A marked write still needs its user to own the conversation or hold a grant on it.
  The owner's rating, pinning, hiding and other bookkeeping keep the conversation-level rules.

  **Breaking API changes:**
  - `RunAIAgentFromConversationDetail` takes `userMessageId` (the person's saved message) in place of
    `conversationDetailId` (a reply row the caller created). The server creates the reply row (`ParentID` the user's
    message) before the run and names it in the fire-and-forget acknowledgement, `result` =
    `{ accepted, fireAndForget, conversationDetailId, createdAt }`; every progress, streaming and partial-result message
    now carries `conversationDetailId` too. Three optional arguments say where the reply sits: `replyParentId` (a message
    of the same conversation the caller can read; checked by the server), `announcedByAgentId` (an active agent whose
    fixed line "Continuing with **{agent}** for refinement..." the server posts first; the ack then names it as
    `announcementDetailId`), and `replyBranchId` (a fork of the conversation whose path contains the user's message, used
    when Regenerate or a forked turn runs on a newly created branch while the user's message remains on its original
    branch). `GraphQLAIClient.RunAIAgentFromConversationDetail` takes `userMessageId`, `onAccepted`, and optional
    `replyParentId` / `announcedByAgentId` / `replyBranchId`; `AgentClientSession.RunAgentFromConversationDetail` takes
    `UserMessageId`, `OnAccepted`, and optional `ReplyParentId` / `AnnouncedByAgentId` / `ReplyBranchId`
    (`RunAgentParams.ConversationDetailId` is now `UserMessageId`); `ConversationAgentRunner.ProcessMessage` drops
    `conversationDetailId` for `onReplyAccepted` and optional `ReplyBranchID`. `AgentRunner.CreateAgentReplyDetail()`
    creates a reply row and `RunAgentInConversation` takes it as `agentResponseDetail`. `FireAndForgetHelper` gains an
    opt-in `deferMessagesUntilAck`.
  - `RunAIAgent` and `RunAIAgentSystemUser` with a caller-supplied `conversationDetailId` no longer write progress or
    results into that row: `AgentRunner` only marks reply rows it creates itself, so a write into a caller-named detail ID
    is refused by the gate with `"Only the server writes an agent's reply."` Callers that want a server-written
    conversation reply must use `RunAIAgentFromConversationDetail` with `userMessageId` (or, in server code, pass a
    server-created row via `AgentRunner.CreateAgentReplyDetail()` / `agentResponseDetail`).
  - `TaskContinuationParams.SubmittedByUserID` (`string | null`) in `@memberjunction/task-graph` is now a **required**
    member on `TaskContinuationParams`, carrying the user who submitted the task graph so continuation delivery writes as
    the submitter rather than the conversation's owner.

  MJ's chat no longer creates or saves reply rows: it shows an unsaved "Starting…" placeholder until the
  acknowledgement, keys the turn's task and completion by the acknowledged ID, starts the reply's timer at the row's
  server creation time, and reloads the reply the server wrote. A delegate's reply still threads under the manager's
  reply, and the manager's "Continuing with X for refinement..." line still shows, both now written by the server; a
  failed reply is shown with the chat's usual `❌ **{agent}** failed` header, formatted when it renders. A delegate's
  failed first attempt is hidden when its retry takes over. `TaskGraph.Submit` takes an optional `postStatusMessage`:
  the server then writes the workflow's status bubble under the given reply (only facts it knows: the task count and
  whether the submission was accepted, never the spec's name or reasoning), binds the graph to it, and returns its ID as
  `statusConversationDetailID`; MJ's chat uses it in place of its own status row. The realtime
  session's transcript, tool and anchor rows, the task-graph outcome (now written as the **submitter**, `SubmittedByUserID`,
  because `TaskGraph.Submit` accepts any conversation detail ID and writing as the conversation owner would let an Edit
  grantee or non-owner post as the owner; a graph with no resolvable submitter is refused by the conversation gate and
  logged), the orphaned-reply reconciler, bridge transcripts and realtime agent transcripts all write as marked server
  code. The web widget and the mobile app stop creating reply rows.

  ### Migration Guide
  1. **Client conversation turns (`RunAIAgentFromConversationDetail` / `RunAgentFromConversationDetail`):** Stop
     pre-creating `Role = 'AI'` / `'Error'` `MJ: Conversation Details` rows (which `Validate()` now refuses unless
     authored on the server with `MarkServerAuthoredReply()`) and pass the saved `Role = 'User'` message ID instead:

  ```ts
  // Before
  const aiReply = await md.GetEntityObject<MJConversationDetailEntity>(
    "MJ: Conversation Details",
  );
  aiReply.ConversationID = conversationId;
  aiReply.ParentID = userMessage.ID;
  aiReply.Role = "AI";
  aiReply.Status = "In-Progress";
  await aiReply.Save();

  const result = await session.RunAgentFromConversationDetail({
    ConversationDetailId: aiReply.ID,
    AgentId: agentId,
  });

  // After
  const result = await session.RunAgentFromConversationDetail({
    UserMessageId: userMessage.ID,
    AgentId: agentId,
    OnAccepted: ({ ConversationDetailId, CreatedAt }) => {
      // Key streaming progress and completion tracking by ConversationDetailId
    },
  });
  ```

  2. **`RunAIAgent` / `RunAIAgentSystemUser` callers passing `conversationDetailId`:** Passing a caller-supplied
     `conversationDetailId` to `RunAIAgent` or `RunAIAgentSystemUser` no longer writes progress or results into that row
     (refused with `"Only the server writes an agent's reply."`). Use `RunAIAgentFromConversationDetail` with
     `userMessageId` for client-initiated conversation replies, or in server-side code create the reply with
     `AgentRunner.CreateAgentReplyDetail()` and pass it as `agentResponseDetail` to `RunAgentInConversation`.
  3. **Custom `ITaskContinuationDeliverer` / `TaskContinuationParams` callers (`@memberjunction/task-graph`):** Include the
     required `SubmittedByUserID: string | null` field when constructing `TaskContinuationParams`:

  ```ts
  const continuationParams: TaskContinuationParams = {
    // ...existing fields
    SubmittedByUserID: currentUser.ID,
  };
  ```

- Updated dependencies [622f166]
- Updated dependencies [4c6a28b]
- Updated dependencies [cc36de5]
- Updated dependencies [709de1a]
- Updated dependencies [d43d86e]
- Updated dependencies [1090caa]
- Updated dependencies [f2248d5]
- Updated dependencies [0ff7523]
- Updated dependencies [b5c11d3]
- Updated dependencies [c4645bc]
- Updated dependencies [c4645bc]
- Updated dependencies [a65dfb8]
- Updated dependencies [cb205de]
- Updated dependencies [914e6ff]
- Updated dependencies [f26084f]
- Updated dependencies [1141164]
- Updated dependencies [dae1d31]
- Updated dependencies [a610c6e]
- Updated dependencies [4c97994]
- Updated dependencies [cb1e602]
- Updated dependencies [c4645bc]
- Updated dependencies [d296edd]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [68f5c01]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [c159f99]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [c4645bc]
- Updated dependencies [5b41d48]
- Updated dependencies [718b01c]
- Updated dependencies [374b1a4]
  - @memberjunction/ai-core-plus@6.2.0-edge.6
  - @memberjunction/ai@6.2.0-edge.6
  - @memberjunction/core-entities@6.2.0-edge.6
  - @memberjunction/core@6.2.0-edge.6
  - @memberjunction/graphql-dataprovider@6.2.0-edge.6
  - @memberjunction/global@6.2.0-edge.6
  - @memberjunction/ai-realtime-client@6.2.0-edge.6
  - @memberjunction/realtime-runtime@6.2.0-edge.6
  - @memberjunction/conversations-runtime@6.2.0-edge.6
  - @memberjunction/react-runtime@6.2.0-edge.6
  - @memberjunction/interactive-component-types@6.2.0-edge.6
  - @memberjunction/markdown-core@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- Updated dependencies [0d81c53]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [39b35f1]
- Updated dependencies [3080e83]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [db39145]
- Updated dependencies [b14c72f]
- Updated dependencies [5e4205c]
- Updated dependencies [0cc6b08]
- Updated dependencies [81aea34]
- Updated dependencies [ac9b00b]
- Updated dependencies [5465489]
- Updated dependencies [c6b4b85]
- Updated dependencies [d29b5c2]
- Updated dependencies [0c634ba]
- Updated dependencies [223669e]
- Updated dependencies [2274f42]
- Updated dependencies [35ed364]
- Updated dependencies [5fed75a]
- Updated dependencies [1cb1d52]
- Updated dependencies [db39145]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [230cdad]
- Updated dependencies [7e72c86]
- Updated dependencies [4e4c82d]
- Updated dependencies [5fed75a]
- Updated dependencies [ce758af]
- Updated dependencies [2a7a098]
- Updated dependencies [8420f36]
- Updated dependencies [72dd65c]
- Updated dependencies [7fb8598]
- Updated dependencies [1d29837]
- Updated dependencies [8c120db]
- Updated dependencies [3ab85f9]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [5f707d1]
- Updated dependencies [dc38250]
  - @memberjunction/core-entities@6.2.0-edge.5
  - @memberjunction/ai@6.2.0-edge.5
  - @memberjunction/ai-core-plus@6.2.0-edge.5
  - @memberjunction/conversations-runtime@6.2.0-edge.5
  - @memberjunction/core@6.2.0-edge.5
  - @memberjunction/graphql-dataprovider@6.2.0-edge.5
  - @memberjunction/global@6.2.0-edge.5
  - @memberjunction/realtime-runtime@6.2.0-edge.5
  - @memberjunction/ai-realtime-client@6.2.0-edge.5
  - @memberjunction/react-runtime@6.2.0-edge.5
  - @memberjunction/interactive-component-types@6.2.0-edge.5
  - @memberjunction/markdown-core@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- 51634e7: A picked voice's avatar now shows only when the voiced agent's own video setting is on, so a pick no longer turns on billed avatar video by itself. The runtime override can't turn `realtime.video.enabled` on in `ResolveEffectiveRealtimeConfig` (it can still turn it off), and both override builders (`BuildRealtimeOverridesJson`, `BuildRealtimeConfigOverridesJson`) send the pick as `realtime.video.avatarId` alone. A call that picked an avatar while the setting is off is audio only with the new reason `video-off` (`RealtimeAvatarUnavailableReason`, `ResolveRealtimeAvatar`'s `AvatarPicked`), which stands whatever the model renders; the call and mobile notices say "Audio only: this agent's avatar isn't turned on". An older client reads the reason as unknown and says "Audio only: the avatar can't be shown in this call".
- a4b23b7: A call whose mint gives an avatar reason this version doesn't know, such as a newer server's, now says it is audio only instead of showing no notice. `ParseRealtimeAvatarStatus` keeps such a status without the reason and marks it `ReasonUnknown` (`ParsedRealtimeAvatarStatus`); a reason that isn't text still reads as no status. The runtime's notice then has no `Reason` (`RealtimeAvatarNotice.Reason` is optional), and the call overlay and the mobile voice screen say "Audio only: the avatar can't be shown in this call" (`AVATAR_NOTICE_CALL_UNKNOWN_REASON_TEXT` in `ng-realtime-media`, with a copy in the mobile app). `AvatarNoticeText` gives a `null` reason that line without `NameAgent` and the meeting's `AVATAR_NOTICE_UNKNOWN_REASON_TEXT` with it, so the meeting room reads as before. A host words it with `unknown` in the call overlay's `AvatarNoticeLabels`, as in the meeting room.
- 676f0dc: The words a call shows now match across the web and the phone. The phone's red call button is named "End call" for screen readers, as the web names it, and its hint says "Tap to end the call · swipe right for keyboard" (it said "Stop" and "Tap to stop"). The words for what agents see are plural only in a room with more than one agent: the participant tile's chip says "Agents can see", the self-view's badge "Agents can see this" and the control "Let agents see me" / "Hide from agents" (named "Let agents in this room see your camera and screen") there, and "Agent can see", "Agent can see this" and "Let the agent see me" / "Hide from the agent" (named "Let the agent see your camera and screen") in a call with one agent. `mj-media-tile`, `mj-self-view`, `mj-media-controls` and `mj-livekit-control-bar` take an `AgentCount` input (1 by default); `mj-livekit-room` passes its number of agents (`AgentCount`, participants whose role is `agent`), and the words are exported as `AgentVisionText(agentCount)`.
- ae0a662: Markdown now renders math: TeX the way language models write it (`$…$` and `\(…\)` inline, `$$…$$` and `\[…\]` for display) and MathML markup, including the prefixed `<mml:math>` that JATS article XML uses.
  - **markdown-core:** a new `CreateMathExtension` recognizes the math and emits a `code.mj-math` placeholder holding the TeX (a `math` / `mathBlock` token on the AST path). It is tokenized first, so `_` and `*` inside a formula no longer become emphasis, and smartypants leaves its quotes and dashes alone. Single dollars follow Pandoc's rule, so prices stay prices ("$5 and $10", "$5-$10"), and `\[…\]`/`\(…\)` count only around something that reads as TeX, so escaped brackets like "\[1\]" stay brackets. MathML elements (`<math>` or `<mml:math>`) are matched whole, emitted with their prefixes removed, and kept away from markdown, so pretty-printed formulas don't turn into code blocks or emphasis. On by default; `enableMath: false` turns it off.
  - **ng-markdown:** `MarkdownService.RenderMath(container)` typesets the placeholders with KaTeX as MathML, which browsers lay out natively, so hosts need no KaTeX stylesheet or fonts. KaTeX is loaded on first use, like Mermaid, so documents without math never download it. `<mj-markdown>` calls it after render (new `EnableMath` input). TeX that KaTeX can't parse, or that defines macros, stays visible as source; user sizes are capped. The sanitizer now allows MathML (DOMPurify's MathML profile, plus `columnalign`/`columnspacing`, which its list misspells or lacks). Chrome ignores MathML's `mathvariant` and `columnalign`, so styled letters are spelled with Unicode math characters (\mathbf{E} as 𝐄, \mathbb{R} as ℝ) and the stylesheet aligns `aligned`/`cases` columns.
  - **ng-chat:** typesets math in its messages (`RenderMath` after `parse()`).
  - **mobile-app:** shows math as its source, without delimiters, until mobile has a typesetter.

- 08a4cfc: The meeting bot publishes an agent's avatar. Before an agent's meeting session opens, the room coordinator asks the native room module whether the bot can publish one (`describeAvatarVideo`: `@livekit/rtc-node` with video publishing, and ffmpeg 4.2 or later with the H.264 and AAC decoders, from `MJ_FFMPEG_PATH` or the `PATH`, probed once per thread); only then does the session ask for it (`RealtimeAvatarSettings.Delivery: 'room'`, threaded through the bridged session prep), and the Gemini driver grants it on an endpoint that renders avatars (VIDEO, the avatar at 2 Mbps), with the decision on `IRealtimeSession.AvatarStatus`. A granted bridged Gemini session sends the avatar's fragmented MP4 as typed frames through `IRealtimeSession.OnVideoFrame`, plays PCM only before a turn's first video, drops media from `interrupted` to that turn's `turnComplete`, and reports the avatar video it generated as `OutputTokenDetails.VideoSeconds` deltas through `OnUsage` (counted up to `generationComplete`). The engine sends the pieces on `video-out` with their MIME type; in a full-duplex multi-agent room each piece passes the floor gate by its audio's duration (`FullDuplexTurnGate.OnOutputDuration`). The LiveKit bridge routes `video/mp4` frames to the room client (`publishAvatarMedia`), which reads them with Core's fMP4 reader (`ReadFmp4Fragment`, `AvccToAnnexB`, `AdtsHeader`, and `Fmp4AudioSeconds` beside AV9's `Fmp4VideoSeconds`; `ReadFmp4Init` also reads a track's size, the trex sample size and flags, the H.264 parameter sets and the AAC config), decodes them in two long-lived ffmpeg child processes, queues the voice on the bot's audio track and shows each frame on a camera track (`agent-avatar`, LiveKit's default simulcast, published at the first frame) when the voice's playout reaches the frame's timestamp. A barge-in drops the queued frames and fences both decoders; the last frame stays on screen. A decoder that dies is restarted; three failures of one decoder within 60 s, or a refused camera track, take the avatar down: the track is unpublished, the bot sets `mj.agentAvatar` to `audio-only:<reason>` (agent bot tokens now carry `canUpdateOwnMetadata`), and the engine replaces the model session with an audio-only one (`StartBridgeSessionParams.RecoverRealtimeSessionWithoutAvatar`). The bot's join token carries `mj.agentAvatar` (`on`, or `audio-only:<reason>` with `decoder-missing` when the host has no usable ffmpeg); Core adds the attribute helpers and the reasons `decoder-missing`, `decoder-failed` and `publish-failed`, which `ParseRealtimeAvatarStatus` reads and `REALTIME_AVATAR_UNAVAILABLE_REASONS` lists (from the same table); the call and mobile notices word them "Audio only for {Agent}: the avatar couldn't be shown in this meeting". `GeminiEnterpriseRealtime` renders a bridged session's avatar the same way. With the media worker on, the pieces are transferred to the worker, a restarted worker gets the stream's init again, and one restarted after a take-down joins audio only. Integration check RD17 (the LiveKit provider allows video out, and the native module answers the avatar probe). The MJAPI image can install a pinned LGPL static ffmpeg (BtbN) checked against its sha256; it is off by default (`INSTALL_FFMPEG=false`, so meetings stay audio only): fill in the pin values and build with `--build-arg INSTALL_FFMPEG=true` to turn it on.
- c1f1efe: feat(mobile-app): the voice screen says once per call why the call has no avatar

  The mobile voice screen shows the realtime runtime's avatar notice under its top row, in the same words as the web call overlay, for example "Audio only: this app can't show the avatar" when an agent's avatar was granted (the app has no surface to play it) or "Audio only: this voice model can't show an avatar". It shows once per call, has a ✕ named "Dismiss", hides itself after 10 seconds, and goes when the session ends; a new call (switching agent) can show it again. TalkBack reads it through a polite live region and VoiceOver through a queued announcement. `AvatarNoticePresenter` holds those rules and `AvatarNoticeText` the sentences, one per reason, keyed by every reason `@memberjunction/ai` defines.

- e67ba34: The mobile app takes iOS out of the call audio category only when the last open voice call releases the microphone (#5421). The category is shared by the whole app, but each run of the voice screen makes its own realtime runtime and media host, and each releases the microphone on its own. A call abandoned while its microphone was opening releases once the opening returns, which could be after the user had started a newer call, and that release reset the category in the middle of the newer call. `ConfigureVoiceAudioSession` and `ResetVoiceAudioSession` now take the call they are for (the media host passes itself) and count the open calls: the category goes back to normal when the last one releases it, a call counts once however many times it configures or releases, and a release from a call that never set the category, such as one whose microphone permission was refused, does nothing.
- 78e9138: fix(mobile-app): the voice call's buttons have names a screen reader reads

  The voice call's three buttons had no accessibility role or label, so VoiceOver and TalkBack had no name to read for them (#5449). The red button is now a button named "End call", as the web call names it, and the screen's hint says "Tap to end the call". The two side buttons are the mobile plan's keyboard mode and menu, which nothing is wired to yet: they are buttons named "Keyboard" and "Menu", and disabled, so a screen reader says they can't be used rather than offering a button that does nothing. On screen only the hint's words change.

- 6e0a19e: fix(mobile-app): the voice call's transcript card stays above the controls on small phones

  The voice screen is now a column with the call controls and their hint in flow at the bottom, instead of pinned 80 and 36 pt above the screen's bottom edge on top of the rest, so nothing above them can run under them (#5344). The orb's stage and the transcript card share the space between the top row (and the avatar notice, while it shows) and the controls: the card always keeps room for its label and two caption lines at the phone's text size, and the stage takes the rest up to its full size, scaling the orb, its ripples and the waveform down evenly below that (`VoiceStageLayout`). A caption longer than the card's room scrolls inside the card, kept at its latest words. In a browser harness at 375 × 667, the card ran 64 pt under the controls, 120 pt with the notice shown and 250 pt with a long caption; it now ends above them in each case, with the orb at 162 pt, or 133 pt while the notice shows. Phones with room keep the full-size orb. The stage, the card and the controls move into `VoiceCallBody`, which holds no state, so the layout is tested without a renderer.

- 8704df6: A phone call never asks the model for an avatar. A caller hears the agent and sees no video, but a voiced agent whose persona has a face still asked for its avatar on a phone call: on a carrier call (Twilio, Vonage, RingCentral) the Gemini driver refused it as `bridged` and logged that on every call, and on a call that reached a LiveKit room through SIP the room coordinator asked for room delivery whenever its host could publish, so the model rendered avatar video, billed per minute, that the caller never saw. The session prep now decides before the driver: a session marked as a phone call (`PrepareClientSessionInput.PhoneCall`, set from `params.data.realtimePhoneCall`, which `CreateBridgeRealtimeSession` sets from `BridgeRealtimeSessionContext.PhoneCall`) carries no avatar request, keeps the avatar persona's voice so the agent sounds the same as in a call that shows its face, and the default model walk prefers no avatar model for it. The telephony call starter marks every carrier call as a phone call; the room call starter passes its channel to the coordinator (`AgentRoomHostOptions.Channel`), which on `'phone'` skips the native module's avatar probe, passes no room delivery, and marks the session (`RealtimeSessionStartContext.PhoneCall`). Core gains the reason `'phone'` (`RealtimeAvatarUnavailableReason`, read by `ParseRealtimeAvatarStatus` and the bot attribute reader); a phone call's bridged session reports `{ Requested: true, Granted: false, Reason: 'phone' }` as its `AvatarStatus`, so a SIP call's bot joins with `mj.agentAvatar` `audio-only:phone`, and the notice reads "Audio only for {Agent}: the avatar isn't shown on phone calls" (`ng-realtime-media` and the mobile app's copy). The `bridged` reason now covers only a server-side session whose host can't publish video into a room. Integration check RD13 also checks that a phone call in a room that could publish the avatar asks for none and keeps the persona's voice.
- afe9eb4: A relayed call (Gemini Enterprise) that reaches its 30-minute cap, or its shorter `MaxSessionSeconds`, now ends with its own message instead of a connection error. MJAPI's relay closes the browser leg with `REALTIME_RELAY_TIME_LIMIT_CLOSE_CODE` (4000, "Call time limit reached"; the upstream still gets 1000). `GeminiRealtimeClient` ends the call on that code with a fatal error whose `Code` is `REALTIME_CLIENT_TIME_LIMIT_ERROR_CODE` (`'time-limit'`), without trying to resume. `RealtimeSessionRuntime.LastSessionError` keeps the call's fatal client error until the next start, and `DescribeCallEnd` words a time-limit end (`REALTIME_CALL_TIME_LIMIT_END`): the call bar and the audio hero say "Time limit reached" (`RealtimeAgentBannerComponent.ErrorLabel`), and the widget (`mj-error` code `time-limit`) and the phone's error screen say "This call reached its time limit. Start a new call to keep talking." The avatar tile's state chip still says "Connection error".
- Updated dependencies [96d6ec2]
- Updated dependencies [a709bb6]
- Updated dependencies [d17de94]
- Updated dependencies [c8409ce]
- Updated dependencies [7ada797]
- Updated dependencies [432cb73]
- Updated dependencies [293c316]
- Updated dependencies [155aa45]
- Updated dependencies [e4c355e]
- Updated dependencies [4412e85]
- Updated dependencies [6dce70c]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1d6e3e8]
- Updated dependencies [de2dc2f]
- Updated dependencies [1da00cb]
- Updated dependencies [b699a37]
- Updated dependencies [dde482c]
- Updated dependencies [a4b23b7]
- Updated dependencies [49f26d9]
- Updated dependencies [961d529]
- Updated dependencies [10c2311]
- Updated dependencies [7384dd6]
- Updated dependencies [88e6902]
- Updated dependencies [bb3028a]
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [0a7c255]
- Updated dependencies [d86bcbc]
- Updated dependencies [4889fb2]
- Updated dependencies [b2441c3]
- Updated dependencies [69e19c5]
- Updated dependencies [7316ac3]
- Updated dependencies [91be34f]
- Updated dependencies [8ef5e86]
- Updated dependencies [596855c]
- Updated dependencies [fdf6669]
- Updated dependencies [4c682c1]
- Updated dependencies [f325baa]
- Updated dependencies [ae0a662]
- Updated dependencies [08a4cfc]
- Updated dependencies [b09fe34]
- Updated dependencies [318084b]
- Updated dependencies [69bf67c]
- Updated dependencies [97a85b9]
- Updated dependencies [efe4738]
- Updated dependencies [8bac4d6]
- Updated dependencies [08b3d7b]
- Updated dependencies [dbc3462]
- Updated dependencies [d9da1ad]
- Updated dependencies [1c9ac95]
- Updated dependencies [c5472d2]
- Updated dependencies [4fb501e]
- Updated dependencies [2de7fe0]
- Updated dependencies [5a3de97]
- Updated dependencies [0d0ba18]
- Updated dependencies [b6fcb30]
- Updated dependencies [f73e192]
- Updated dependencies [ae78a45]
- Updated dependencies [8704df6]
- Updated dependencies [b2f8b5b]
- Updated dependencies [5345e3d]
- Updated dependencies [dcfdda4]
- Updated dependencies [d714f25]
- Updated dependencies [a35b50f]
- Updated dependencies [3e7f8c8]
- Updated dependencies [4889ca0]
- Updated dependencies [ca2791b]
- Updated dependencies [1ea4085]
- Updated dependencies [975948b]
- Updated dependencies [22c9074]
- Updated dependencies [88b85fc]
- Updated dependencies [7f243eb]
- Updated dependencies [a3fcce8]
- Updated dependencies [a08ed58]
- Updated dependencies [2bc4677]
- Updated dependencies [42f8016]
- Updated dependencies [6b587b3]
- Updated dependencies [891dc77]
- Updated dependencies [98dbb78]
- Updated dependencies [0a952ee]
- Updated dependencies [72827e6]
- Updated dependencies [aee2d53]
- Updated dependencies [5dc3752]
- Updated dependencies [18c66ce]
- Updated dependencies [84fc9d4]
- Updated dependencies [6328ed3]
- Updated dependencies [b3db2aa]
- Updated dependencies [6c8798b]
- Updated dependencies [b6b3990]
- Updated dependencies [20d1f4a]
- Updated dependencies [f1fb411]
- Updated dependencies [f0c78c3]
- Updated dependencies [6a19f78]
- Updated dependencies [e402de5]
- Updated dependencies [74d9357]
- Updated dependencies [a5b4a72]
- Updated dependencies [25f7b82]
- Updated dependencies [35ed7b5]
- Updated dependencies [d0df5a1]
- Updated dependencies [d853bf8]
- Updated dependencies [e293b68]
- Updated dependencies [44428b5]
- Updated dependencies [1b8791e]
- Updated dependencies [02bb563]
- Updated dependencies [c26b355]
- Updated dependencies [afe9eb4]
- Updated dependencies [90829e3]
- Updated dependencies [c9e1891]
- Updated dependencies [aac148b]
- Updated dependencies [d2cb42e]
- Updated dependencies [0a3a56a]
- Updated dependencies [7a08dc1]
- Updated dependencies [cf50330]
- Updated dependencies [cbddadb]
- Updated dependencies [d52f9ba]
- Updated dependencies [0e5a4cd]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [57fea6a]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
- Updated dependencies [f00d5fc]
- Updated dependencies [6b487b8]
  - @memberjunction/ai-core-plus@6.2.0-edge.4
  - @memberjunction/core-entities@6.2.0-edge.4
  - @memberjunction/ai@6.2.0-edge.4
  - @memberjunction/graphql-dataprovider@6.2.0-edge.4
  - @memberjunction/ai-realtime-client@6.2.0-edge.4
  - @memberjunction/realtime-runtime@6.2.0-edge.4
  - @memberjunction/core@6.2.0-edge.4
  - @memberjunction/markdown-core@6.2.0-edge.4
  - @memberjunction/conversations-runtime@6.2.0-edge.4
  - @memberjunction/global@6.2.0-edge.4
  - @memberjunction/react-runtime@6.2.0-edge.4
  - @memberjunction/interactive-component-types@6.2.0-edge.4

## 6.2.0-edge.3

### Patch Changes

- 41c2c08: Stop serializing the whole metadata graph into a store nothing can read it back from

  `ProviderBase.SaveLocalMetadataToStorage()` ran `JSON.stringify` over the entire metadata graph on
  every metadata reload, then copied it into a `Blob`, gzipped it, and base64-encoded it one byte at a
  time. The snapshot exists so a cold process can start from a cached copy instead of querying — which
  only works if the store outlives the writer. On a server with no `REDIS_URL` the store is an
  in-process `Map`, so the only possible reader is the heap that already holds the live objects, and
  the whole round trip buys nothing.

  Measured on a 791-entity tenant: 131.5M characters per stringify, ~10s and ~1.2GB of transient heap
  per refresh against a 2.2GB steady state, and the final flatten of that string needs one contiguous
  ~500MB allocation. Saved queries are metadata members, so an agent writing them marks metadata stale
  and triggers a refresh roughly every 30 seconds; two overlapping refreshes exhausted the heap and
  MJAPI died with `Reached heap limit Allocation failed` inside `String::SlowFlatten`.

  `ILocalStorageProvider` gains an optional `SupportsCrossProcessPersistence`. `ProviderBase` skips
  both the save and the load when it is `false`, logging the reason once per process. A provider that
  does not declare it is treated as persistent, so Redis and browser behaviour is unchanged — the
  conservative direction, since a pointless save only wastes work while wrongly skipping a necessary
  one would leave a cache that never populates. Every in-repo provider now declares it, including the
  instrumented test wrapper, which delegates to the store it wraps.

  `arrayBufferToBase64` / `base64ToArrayBuffer` use Node's native codec when `Buffer` exists, falling
  back to the existing loops in the browser. The byte-at-a-time encoder built a rope the size of the
  payload and then forced a flatten, measured at 3702ms for an 8.6MB buffer under heap pressure
  against 191ms cold.

  `TelemetryManager.trimIfNeeded()` only ever trimmed `_events`. Three collections derived from it were
  never released for the life of the process: `_insights` grew by one entry per emitted warning,
  `_patterns` by one per distinct fingerprint (every new filter combination is a new fingerprint, so it
  grew with query variety), and `_insightDedupeWindow` by one per dedupe key. All three are now bound
  on the same schedule as the events they come from — `maxInsights` defaults to 1000, and the two map
  sweeps are O(n) so they run at most once a minute rather than on every recorded event.

  After the equivalent patch on a live tenant: the refresh cycle went from 10019/9372/8994 ms to
  330/214/298 ms, heap peak from 3597/3171/3171 MB to 1576/1575/1575 MB, the per-refresh transient
  spike from +1.0-1.2 GB to 0, and the retained baseline from 2204 MB to 1575 MB.

- Updated dependencies [25bb295]
- Updated dependencies [dfe40a4]
- Updated dependencies [131f3c4]
- Updated dependencies [0f04590]
- Updated dependencies [41c2c08]
- Updated dependencies [29b6ec3]
- Updated dependencies [279b93e]
- Updated dependencies [5acbec6]
- Updated dependencies [50a2cf6]
- Updated dependencies [66fd011]
- Updated dependencies [196160a]
- Updated dependencies [bea2386]
- Updated dependencies [d046715]
- Updated dependencies [60bd774]
- Updated dependencies [35da130]
- Updated dependencies [72e082b]
- Updated dependencies [28c92e0]
- Updated dependencies [d0a8dbf]
- Updated dependencies [ec97ad4]
- Updated dependencies [b1b6d3d]
- Updated dependencies [49e0bd8]
  - @memberjunction/ai@6.2.0-edge.3
  - @memberjunction/core-entities@6.2.0-edge.3
  - @memberjunction/global@6.2.0-edge.3
  - @memberjunction/core@6.2.0-edge.3
  - @memberjunction/graphql-dataprovider@6.2.0-edge.3
  - @memberjunction/ai-realtime-client@6.2.0-edge.3
  - @memberjunction/realtime-runtime@6.2.0-edge.3
  - @memberjunction/ai-core-plus@6.2.0-edge.3
  - @memberjunction/interactive-component-types@6.2.0-edge.3
  - @memberjunction/conversations-runtime@6.2.0-edge.3
  - @memberjunction/react-runtime@6.2.0-edge.3
  - @memberjunction/markdown-core@6.2.0-edge.3

## 6.2.0-edge.2

### Patch Changes

- a3d6182: fix: a date-only (SQL `date`) column reads as its stored day in the query viewer, the record change history and restore preview, and the timeline, and exports as `YYYY-MM-DD`

  These paths still formatted a calendar day, which arrives as UTC midnight, in the reader's local zone, so a stored 2026-10-01 read as Sep 30 west of Greenwich: as "Sep 30, 2026" in a query viewer cell and row detail, as "Sep 30, 2026, 7:00 PM" in the change history, and in a "September 30" timeline segment. The query viewer now branches on `IsDateOnlySQLType` and formats with `FormatDateOnly`, and the row detail no longer adds an "hours ago" suffix to a day. The change history and the restore preview share one formatter, so a date-only field shows its day with no time, and the restore preview's live value for a date field is no longer blank. The timeline carries a date-only event as local midnight of its stored day, so its segments and labels land on that day. The export engine gains a `dateonly` column type: CSV and JSON write ISO 8601 `YYYY-MM-DD`, and Excel writes a date cell on the stored day. The entity grid and the query viewer mark SQL `date` columns with it, and the query viewer's export columns now set `dataType` (they set an ignored `type` key before).

  The entity viewer's Timeline view now reads its date field the same way: its rows are plain objects with no entity metadata, so the renderer hands the timeline group the entity (`TimelineGroup.EntityInfo`, used when a record carries none) and drops the time from the card date for a date-only field. The restore preview decides whether a field changed by value, not by its display string, so a timestamp that moved by under a minute is no longer reported unchanged and a snapshot day matches the same live day. The fallback export for Cards, Map and Timeline (the view workspace and Explorer's view resource) types its columns as the grid does, through a shared `ExportColumnTypeForSQLType`, so a date-only field exports as its day there too. The export engine writes a `dateonly` value whose leading `YYYY-MM-DD` is not a real day (`2026-13-45`, `2026-02-30`) as its original text instead of "Invalid Date" or a rolled-over day. The mobile app's entity explorer shows a date-only field in card subtitles and the record detail as its stored day. Closes MJ#4966.

- Updated dependencies [f555162]
- Updated dependencies [043f418]
- Updated dependencies [e97d95c]
- Updated dependencies [ff3097d]
- Updated dependencies [79279f2]
- Updated dependencies [2552b1e]
- Updated dependencies [660ef45]
- Updated dependencies [21f9e15]
- Updated dependencies [28fdf22]
- Updated dependencies [4248fb3]
- Updated dependencies [f3c6161]
- Updated dependencies [5148534]
- Updated dependencies [0adaf76]
- Updated dependencies [5ee02db]
- Updated dependencies [ce1a5c3]
- Updated dependencies [ef43cf3]
- Updated dependencies [ea4080e]
- Updated dependencies [b44c7cf]
- Updated dependencies [26c0178]
- Updated dependencies [594f2e0]
- Updated dependencies [7e57b48]
- Updated dependencies [705ab4e]
- Updated dependencies [96daca8]
- Updated dependencies [aa912ca]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [5986939]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [369e229]
- Updated dependencies [d13cf6b]
- Updated dependencies [2854a2e]
  - @memberjunction/ai-core-plus@6.2.0-edge.2
  - @memberjunction/core@6.2.0-edge.2
  - @memberjunction/ai@6.2.0-edge.2
  - @memberjunction/core-entities@6.2.0-edge.2
  - @memberjunction/graphql-dataprovider@6.2.0-edge.2
  - @memberjunction/realtime-runtime@6.2.0-edge.2
  - @memberjunction/conversations-runtime@6.2.0-edge.2
  - @memberjunction/global@6.2.0-edge.2
  - @memberjunction/interactive-component-types@6.2.0-edge.2
  - @memberjunction/react-runtime@6.2.0-edge.2
  - @memberjunction/ai-realtime-client@6.2.0-edge.2
  - @memberjunction/markdown-core@6.2.0-edge.2

## 6.2.0-edge.1

### Patch Changes

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

- 9845c00: A realtime session in a conversation now reads as a voice call that belongs to the thread, not a banner laid across it.
  - `ng-conversations`: the session card is laid out like a chat message, with the call icon in the avatar column, a header with the title and start time, and a bubble with the status, how long the call ran, how many messages were exchanged, the last line said, and a **Review call** button (**View call** while live). It keeps the message list's margins at every breakpoint. The card takes the viewer's id (`CurrentUserID`, passed by the message list), so the quoted line says "You" on your own call, names the caller on someone else's, and says "Caller" when the session row doesn't say whose call it was.
  - `conversations-runtime`: the wording both surfaces share. The title is "Voice call with Sage" rather than "Realtime session · Sage", a server-shutdown close reads "Interrupted", and there are new helpers: `SessionCardStartedAt`, `SessionCardDurationLabel` ("Under a minute", "12 min", "1 hr 5 min"), `SessionCardMessageCountLabel` and `SessionCardSpeakerLabel`. The session lookup (`REALTIME_SESSION_META_FIELDS`) also reads `UserID`, `User` and `__mj_CreatedAt`, and the new `RealtimeSessionTimelineMeta` fields are optional, so existing callers still type-check.
  - `mobile-app`: the session card takes the same title and message count as the web, and names the agent on its lines. The chat screen passes the viewer's id (`CurrentUserID`), so the preview and the expanded transcript label the user's lines by the web's rule.

- Updated dependencies [a50948e]
- Updated dependencies [0eeb89d]
- Updated dependencies [15a4333]
- Updated dependencies [a3539d2]
- Updated dependencies [41274aa]
- Updated dependencies [5da3ad2]
- Updated dependencies [67f6c85]
- Updated dependencies [eb3a8d3]
- Updated dependencies [e1dd673]
- Updated dependencies [c261eb8]
- Updated dependencies [307da67]
- Updated dependencies [a7da50b]
- Updated dependencies [1d43161]
- Updated dependencies [7110019]
- Updated dependencies [17cc774]
- Updated dependencies [80905a1]
- Updated dependencies [6b08ebf]
- Updated dependencies [9845c00]
  - @memberjunction/ai@6.2.0-edge.1
  - @memberjunction/core-entities@6.2.0-edge.1
  - @memberjunction/ai-core-plus@6.2.0-edge.1
  - @memberjunction/core@6.2.0-edge.1
  - @memberjunction/conversations-runtime@6.2.0-edge.1
  - @memberjunction/graphql-dataprovider@6.2.0-edge.1
  - @memberjunction/ai-realtime-client@6.2.0-edge.1
  - @memberjunction/global@6.2.0-edge.1
  - @memberjunction/interactive-component-types@6.2.0-edge.1
  - @memberjunction/markdown-core@6.2.0-edge.1
  - @memberjunction/react-runtime@6.2.0-edge.1
  - @memberjunction/realtime-runtime@6.2.0-edge.1

## 6.2.0-edge.0

### Minor Changes

- 7658d68: Mobile app v6: make realtime voice actually resolve on a device, route hosted applications' generic nav items, and scope the new agent-session grants with row-level security.

  **Why `minor`.** The branch adds metadata — two `MJ: Row Level Security Filters` rows and the `UI` role's `MJ: AI Agent Sessions` / `MJ: AI Agent Session Channels` permissions — which becomes a consolidated metadata-sync migration at release.

  **Realtime voice could not have worked on a device.** The React Native WebRTC drivers registered against `OpenAILiveClient` / `OpenAIRealtimeClient`, but `ClassFactory` matches on the registered base class's _name_ and the session runtime resolves against `BaseRealtimeClient` — so the RN drivers were filed in a bucket lookup never reads, the browser driver won, and `new RTCPeerConnection()` threw under Hermes. They now register against `BaseRealtimeClient` under the same provider keys the browser drivers use, `registerGlobals()` from `react-native-webrtc` runs at module load, and a unit test asserts on the resolved _class_ rather than merely that something resolves.

  Two related corrections: the RN drivers now override `createAudioSink()` rather than `attachRemoteAudio()` — the latter is where the base driver installs `pc.ontrack`, so overriding it silently removed the remote stream, its subscribers and the output audio meter — and `'xai'` is no longer advertised as supported. Grok Voice speaks the OpenAI protocol but over a websocket with a client-owned PCM plane, so it would have hit the `AudioContext` crash the provider filter exists to prevent.

  **Session lifecycle.** `RealtimeSessionRuntime` gains three fixes that apply to every host, Explorer included: a start abandoned mid-flight (the user leaves while the mint is in progress) now releases the microphone, the provider connection and the server-side session instead of leaking all three; concurrent teardowns coalesce onto one run instead of racing into two `Disconnect()` calls and two `CloseAgentSession` mutations; and a host that declines the resolved provider now unwinds through the shared teardown, so channel plugins are disposed rather than left published with live tool handlers. `IRealtimeMediaHost` gains an optional `ReleaseMicrophone()` — iOS is put into a record-and-play audio category for a call, and nothing was putting it back. `LastStartError` lets a host tell a denied microphone apart from a provider failure.

  **Agent runs reported failure as success.** `ConversationAgentRunner.processMessage` returns `null` only when no agent resolves; every other failure — a quota rejection, an agent that threw, a transport error — comes back as a well-formed result carrying `success: false`. The mobile send path tested only for `null`, so those turns reported success and left a permanently spinning bubble with no error anywhere in the UI.

  **Attachments were uploaded after the agent had already answered.** Photograph an invoice, ask for the totals, and the agent replied "I don't see an attachment" while the file appeared a second later. `SendMessage` now takes an `onUserMessageSaved` hook that runs in the window between the user's row existing and the run starting.

  **Hosted applications.** Nav items are parsed into a shape derived from the generated `MJApplicationEntity_IDefaultNavItem` rather than a hand-copy, which restores `RecordID` — the field identifying which record a non-`Custom` item opens. Generic resource types now resolve through the same registry as `Custom` ones, keyed by the type name, and this build ships a `Dashboards` surface backed by the same `DashboardView` the Explorer route mounts. Retired applications and deactivated nav items are filtered the way MJ Explorer filters them, and the launcher's ordering now matches `compareUserApplications`.

  **Storage seam corrections.** `MJStorageBlobStore` restores the compensating `DeleteObject` when the `MJ: Files` row fails to save (otherwise a successful upload with a failed row leaves permanently orphaned bytes) and configures `FileStorageEngine` before reading its accounts, so a cold process does not silently fall back to environment-only credentials. `ConversationAttachmentService.DeleteAttachment` now honours the store's return value instead of deleting the row regardless — the anti-orphan guarantee three doc comments promised. The browser store implements `GetDownloadUrl` through `CreateMediaAccessToken`, which is what makes Explorer's new storage-backed attachments readable rather than write-only, and `saveAttachments` accepts the agent whose `InlineStorageThresholdBytes` the decision should honour.

  **Security.** The `UI` role's new read/update permissions on agent sessions and session channels are scoped by two new RLS filters (`UI: Own Agent Sessions`, `UI: Own Agent Session Channels`), matching the pattern the Widget Guest rows already use. Unscoped, any signed-in user could read and modify another user's sessions.

  The sample application no longer sets `DefaultForNewUser` — a worked example should not install itself into every deployment's new users — and its screen now handles transport failures rather than showing "Loading…" forever on a dead network.

### Patch Changes

- 83ec55c: Artifacts render **in** a dashboard panel, including interactive components.

  A dashboard's artifact part rendered as a link row reading "Open artifact". A dashboard whose
  panels are doors to things is not a dashboard — the point is seeing several things at once without
  opening any of them. The panel now renders the artifact through `ArtifactContentView`, the same
  dispatch the artifact detail screen uses, extracted from that route so a component drawn on a
  dashboard and the same component drawn from a chat thread cannot diverge. A footer link still opens
  it full screen, because a panel is a summary.

  The dashboard composer offers artifacts alongside saved queries, narrowed to the types that render
  as a panel rather than a document. An agent-authored interactive component IS an artifact, so
  putting one on a dashboard is how a chart with a drill-down stops being something you open from a
  chat thread and becomes something you check. `BuildDashboardConfig` stamps the Artifact part type
  and writes `artifactId`, so these dashboards open on the desktop like any other.

  Also drops two weak casts introduced in the previous change: `MJConversationArtifactEntity` has a
  typed `ArtifactType` getter, and `MJ: Conversation Artifact Versions` has no content-type column at
  all — the cast was inventing a field rather than reading one.

- 5a90d4b: Artifacts in the chat thread, a renderer registry, and the query builder's output.

  **In the thread.** An artifact now appears as a card under the turn that produced it.
  `MJ: Conversation Details` carries `ArtifactID` directly, so the association is a column read. The
  dock above the composer stays — "what did this conversation produce" and "what did _that_ turn
  produce" are different questions and neither answer replaces the other.

  **A registry instead of a heuristic.** Renderers resolve by artifact type name and content type
  through `MJGlobal.ClassFactory`, with the same priority ordering and tie-break `ng-conversations`
  uses for its viewer plugins — so an artifact type added to MJ metadata reaches a renderer by
  registration. The previous path sniffed the type name and then the content to invent a `kind` the
  web has no concept of; it survives as the fallback for types not yet moved over, which is honest
  about being a guess.

  **The Data artifact renders.** Query-builder output shows its interpretation, its rows and the SQL
  behind them. `NormalizeToTables` from `@memberjunction/core` already collapses both the multi-table
  snapshot and the legacy single-table shape, so mobile uses it directly and cannot disagree with the
  web about what a row is. Rows stack as label/value cards rather than a grid: a 9-column grid on a
  390pt screen is a horizontal scrollbar with a table hidden behind it.

  **Percentage styles no longer vanish.** The web→RN style normalizer grouped `%` with `vh`/`vw` as a
  unit React Native "cannot resolve" and dropped it. RN resolves percentages natively on dimensions,
  position and spacing — so an agent-authored bar chart rendered as six identical full-width bars,
  every one reading 100%. Percentages are now kept on the properties RN resolves them for and dropped
  only where RN would ignore them anyway. Found by rendering a real interactive component, which is
  the only way this class of defect shows up.

- a865218: Compose dashboards from Data Explorer, and make dashboard tables readable on a phone.

  **The gap.** All 15 dashboards in MJ are `Type = 'Code'` — their panels are an Angular component,
  which is exactly why none of them render anywhere but Explorer, and why the mobile `Dashboards`
  resource had nothing real to show. `Config` dashboards are data, and data renders wherever there is
  a renderer. There were none, so nothing could demonstrate the generic path.

  **Compose one.** `/explorer/dashboard/new` picks approved saved queries, orders them, and saves a
  `Config` dashboard. It writes the same Golden Layout tree MJ Explorer reads — a mobile-only shape
  with a converter would produce dashboards only one client could open, which defeats building them
  from metadata. It composes from saved queries rather than arbitrary SQL because a query is already
  named, permissioned and approved.

  **Two fixes the first composed dashboard exposed immediately:**
  - Tabular panels rendered as a horizontally-scrolling four-column grid, so a phone showed a row of
    GUIDs clipped mid-value with the meaningful columns off the right edge. Rows now stack as
    label/value cards — the same decision the Data artifact renderer makes, and the only layout where
    a wide row stays readable without panning.
  - The composer offered queries requiring a parameter with no default. A dashboard panel supplies no
    parameters, so one of those renders `Parameter validation failed` where a panel should be. They
    are excluded, with a count of how many and why.

  ***

  **Data Explorer is now the app's own surface when opened from Apps.** The nav items declare
  `DataExplorerResource`, `QueryBrowserResource` and `DashboardBrowserResource`, and nothing had
  claimed those driver classes — so opening the application showed "opens on desktop" while the same
  lists sat one tab away on Home. They are registered through `MJGlobal.ClassFactory` against the
  same driver strings the Angular shell resolves, so it is one navigation model with two hosts and no
  branch anywhere that recognises Data Explorer by name. A deployment can still override any of them
  by registering a higher-priority subclass, which a special case in the host would have prevented.

  The list bodies moved to `src/explorer/ExplorerLists.tsx` and are shared by the Home routes and the
  hosted surfaces — the host already draws a header and back button, so a screen with its own would
  stack two, and a second implementation is how "the list in Apps" and "the list on Home" start
  behaving differently.

  **The dashboard list shows `Type = 'Config'` only.** A `Code` dashboard's panels ARE an Angular
  component and a `Dynamic Code` dashboard's are generated for a browser; neither has anything a
  native surface can render, which is why every one of them used to be listed and then apologise. A
  list whose rows mostly cannot be opened stops being a menu of what you can do. The standing "built
  for desktop" notice went with them, since it is no longer true of anything in the list.

- c8c29b0: Return sends the message in the mobile composer, with the web's exact precedence: an open mention
  picker with results completes the mention first, Shift+Return inserts a newline wherever the
  platform reports modifiers, and the policy is configurable per host via `SubmitOnEnter`. Defaults to
  sending only when a hardware keyboard is attached — an on-screen keyboard has no Shift to fall back
  on, so sending there would leave no way to type a second line.

  Also fixes mention tokens leaking into conversation titles and list snippets. A conversation opened
  with `@Sage …` was named from the wire format and showed as `@{"type":"agent","id":"55…` in the
  thread header and in every row of the conversation list; the conversion now happens where the view
  model is built, which also repairs conversations already named that way.

- aee203e: Pin the dashboard layout parser against the format MJ Explorer actually writes.

  `Dashboard.UIConfigDetails` holds Golden Layout's native `ResolvedLayoutConfig`. The mobile parser
  had only ever been fed its own composer's simplified tree, so nothing proved it could read a
  dashboard authored on the desktop. Verified against fixtures shaped like the real thing —
  components nested in `stack` nodes, `size`/`sizeUnit`, `componentType`, GL's `resolved: true` — and
  against two dashboards seeded in that exact format and opened on a device.

  It works, and now it is pinned. Two properties matter and are easy to break:
  - **Components live inside `stack` nodes**, always, even a stack of one. A walk that only descends
    rows and columns finds nothing in a real Explorer dashboard. A mutation restricting the walk fails
    four of the six new tests.
  - **Panels sharing a stack are tabs on a desktop.** A phone has no tabs, so they flatten into the
    list in order and stack vertically — nothing hidden behind a tab the user cannot reach.

  `parsePanels` is exported for this.

- 9160fd9: Interactive components get their declared libraries **and their child components** on mobile, the same way the Angular react bridge supplies them.

  **The gap.** An agent-authored component declares its libraries in the spec, and the compiler turns
  each declaration into a binding — `const _ = libraries['_']`. The mobile runtime context carried no
  libraries at all, so every component that used one (which is most of them) was refused up front with
  "this component uses external libraries that only run on desktop". A component asking for `lodash`
  was being sent to the desktop over a dependency that could have been sitting in the bundle.

  **The seam is the one the web already uses.** `RuntimeContext.libraries`, keyed by
  `globalVariable` — the same field `AngularReactAdapterService` fills from `LibraryLoader`'s CDN
  loads, merged by the compiler as `{ ...context.libraries }`. Mobile fills it from ordinary npm
  dependencies, pinned to the exact versions `__mj.ComponentLibrary` declares. Imports are lazy, so a
  component that declares nothing evaluates nothing.

  **Filling the map is not sufficient, and the reason is a scoping detail.** The compiler emits the
  `const _ = …` bindings _inside_ `DestructureWrapperUserComponent` but splices the component's source
  one scope out, so a component body referencing `_` reads a free variable. On the web that resolves
  because the UMD `<script>` already defined `window._` — the component is reading the global, not the
  runtime's map. Mobile therefore also publishes each library onto `globalThis` under its declared
  global name, which is the same act a UMD bundle performs, in the module system Hermes has. Existing
  globals are never overwritten, mirroring `LibraryLoader`'s own guard.

  **react-runtime: the browser check now tests for a DOM.** `loadRequiredLibraries` gated CDN loading
  on `typeof window === 'undefined'`. React Native defines `window` but has no `document`, so Hermes
  went down the script-loading path and threw
  `Failed to resolve dependencies: Library 'lodash' not found` for every component that declared one.
  It now tests for `document.createElement`, which is the capability it actually needs; browsers are
  unaffected, and DOM-less hosts fall through to the runtime context as intended.

  **Thirteen libraries, and honesty about the rest.** Provided: lodash, dayjs, moment, luxon, mathjs,
  simple-statistics, chroma-js, uuid, axios, marked, d3, topojson-client, xlsx. Declined: everything
  DOM- or canvas-bound (Chart.js, ApexCharts, AG Grid, Ant Design, Leaflet, Mapbox GL, GSAP,
  SortableJS, Popper, Emotion, DOMPurify, html2canvas, jsPDF, geo-maps) — shimming those renders
  nothing and reports no error, which is worse than declining. The fallback card now names the library
  and why, instead of the blanket "uses external libraries", and a spec is refused only for the
  libraries it actually cannot get rather than for having any.

  ***

  ## Child components

  **Mobile called `loadComponent`; the Angular bridge calls `loadHierarchy`.** That one-word
  difference was the whole gap. `loadComponent` compiles a single spec, so a component built out of
  sub-components — the shape `metadata/components/CLAUDE.md` prescribes for anything non-trivial — had
  nothing to render its children with, and `AssessSpec` refused any spec declaring `dependencies`
  rather than producing a component with holes in it.

  Mobile now makes the same call `MJReactComponent.loadComponentWithManager()` makes, with the same
  options (`defaultNamespace: 'Global'`, `defaultVersion`, `returnType: 'both'`), and passes
  `result.components` — the flat, unwrapped map of every loaded descendant — as the `components` prop,
  which is where the compiler's generated child bindings read them from. The `libraries` map is passed
  as a prop alongside it, as the bridge does, for components that read `libraries.d3` rather than the
  bare global.

  **Libraries are resolved for the whole tree, not the root.** `loadHierarchy` compiles each component
  against _its own_ `spec.libraries`, so a parent using lodash whose child uses d3 needs both loaded
  before any of it compiles. `CollectHierarchyLibraries` walks the tree once up front.

  **`generateComponentHierarchyHash` moved into the runtime.** It derives the registry version key for
  a spec with no explicit `version`, and it lived as a private method on the Angular component — so a
  second host had to reimplement it, and two implementations of a registry key is how two surfaces
  silently compile two copies of the same component. `MJReactComponent` now delegates to the runtime's
  copy.

  **What mobile still declines, and why it is not "dependencies".** A child whose code the spec does
  not carry: `location: 'registry'` without inline `code` needs a component-registry fetch this app
  cannot perform, and a child with no code at all cannot compile. The fallback names the missing part.

  ***

  ## The rest of the prop contract

  `MJReactComponent` hands a component eight things. Mobile was supplying three. The remaining gaps
  closed here, each by moving the implementation rather than writing a second one:

  **`utilities` — was `{}`.** `RuntimeUtilities` (452 lines, zero `@angular/*` imports) moves from
  `@memberjunction/ng-react` to `@memberjunction/react-runtime`. It builds `md`, `rv`, `rq`, `ai`,
  `geoDataEngine` and `ml` over MJ core — the data surface the component contract promises, and not an
  Angular concept. A native host previously had to reimplement it or pass `{}`, which meant any
  component with data requirements could not read a row. The `@RegisterClass` registration moves with it
  unchanged and ng-react now imports the factory instead of owning it.

  **And the override now works where it never did.** `createRuntimeUtilities` consulted
  `ClassFactory` only when `typeof window === 'undefined'`, returning `new RuntimeUtilities()`
  directly otherwise — so the `@RegisterClass` registration was inert on every browser and React
  Native host. The base class still built working utilities, which is exactly why this went
  unnoticed: nothing broke, a documented extension point simply did nothing. The guard is removed.
  For an app that registers no subclass this changes nothing — with a null key `CreateInstance`
  matches the base's own registration and constructs the same class the fallback would have — and for
  one that does, substitution finally happens. A jsdom test pins it: it fails against the old guard.

  **`styles` — was `undefined`**, which `buildComponentProps` turns into the runtime's frozen default
  palette, and silently discarded the spec's `styleOverrides` (the mechanism that keeps "make the
  charts blue" out of generated code as a hardcoded literal). `BuildStylesFromTheme` now accepts a
  `ThemeTokenReader` as well as an element, so React Native — which holds the same `--mj-*` token
  values but has no stylesheet to read them from — feeds them through the _identical_ mapping instead
  of a copy. Mobile then applies `ApplyStyleOverrides` on top, as the bridge does.

  **`savedUserSettings` / `onSaveUserSettings` — were absent**, so every sort order, selected tab and
  collapsed panel reset on each open while the same component remembered them on the web. Mobile now
  uses the same four `react-runtime` helpers and the same `UserInfoEngine` (`MJ: User Settings`)
  storage, which means the same key: settings saved on a desktop open on a phone. A mobile-only key
  format would have quietly given each user two profiles.

  **`callbacks.OpenEntityRecord` — was `key.GetValueByIndex(0)`.** Components routinely identify a
  record by something that is _not_ its primary key, because that is what their query returned. The
  Angular component did the full resolution inline; `resolveEntityRecordKey` now lives in the runtime
  and does it for both — coercing the three shapes a component may pass, then running a view to
  translate a non-primary-key field. `NotifyEvent` was missing entirely and is now accepted.

  **`CreateSimpleNotification` — was `console.log`.** It now renders above the component that raised
  it, dismissed by tap rather than a timer so a failed-save message cannot vanish unread.

  **Error boundary** now matches the bridge's options (`logErrors`, `recovery: 'retry'`).

  ## Manifest scoping

  `@memberjunction/react-runtime` is excluded from all four class-registration manifests
  (`ng-bootstrap`, `ng-bootstrap-lite`, `server-bootstrap`, `server-bootstrap-lite`). Moving a
  `@RegisterClass` into it made the package eagerly reachable from every bootstrap's dependency walk,
  which would have pulled `@babel/standalone` (~3 MB) out of Explorer's lazy ng-react chunk and into
  its initial bundle, and into the server bundle besides. `RuntimeUtilities` stays where it was
  behaviourally: registered lazily through `ng-react` via the existing `lazy-feature-config` entry.

  ## Still not at parity

  `utilities` is not wrapped for data capture (the bridge's fallback-snapshot support), and component
  methods (`print` / `refresh` / `invokeMethod`) are not exposed to the host.

  ***

  ## Registry-backed child components, and Hermes's async limit

  Two things were still stopping real agent-authored components from rendering, both found by
  running the deployment's actual component registry rather than hand-written samples.

  **Children named instead of inlined.** A spec routinely references `DataGrid`, `OpenRecordButton`,
  `SingleRecordView` by name with no code — that is what `metadata/components/CLAUDE.md` prescribes
  for anything non-trivial. `loadHierarchy` fetches those itself, but it _compiles each child as it
  fetches it_, and a component's library bindings are emitted at the top of its factory — so a
  registry child's libraries are unknowable until it is too late to load them. `hierarchy-resolver.ts`
  walks the tree first through the same `ComponentMetadataEngine.FindComponent` the runtime will use,
  purely to learn the library set; the specs it reads come back from `ComponentManager`'s own fetch
  cache, so the second read is free. `AssessSpec` no longer refuses children — it cannot judge them
  synchronously, and refusing them declined the majority of real components over a lookup the app can
  perform.

  **`async` in runtime-compiled code.** Hermes compiles the app's own modules ahead of time, where
  async is fully supported. Components take the other path — compiled at runtime, executed through
  `new Function` — and Hermes's runtime compiler rejects async outright: `async functions are
unsupported`. A component doing `const rows = await utilities.rv.RunView(…)` therefore failed to
  compile, with an error naming neither cause nor remedy. Mobile now compiles with
  `transform-async-to-generator`. Hermes accepts the generators that produces; it is only `async`
  syntax it refuses.

  `transform-regenerator` was tried and rejected on evidence: it would also remove the generators, but
  in this Babel version it miscompiles real component code (`Property name expected type of string but
got undefined`) — measured across the registry, it broke 12 components that otherwise transpile
  cleanly. The narrower transform is both sufficient and safe. A test asserts it stays out.

  Measured against this deployment's 118 registered components: 73 have a fully resolvable hierarchy
  and declare only libraries the native runtime can provide. The other 45 declare Chart.js, ApexCharts
  or ECharts — which the DOM host below now serves.

  ***

  ## Canvas and DOM components: a second renderer rather than a refusal

  Chart.js and ApexCharts are the two most-declared libraries in the component registry, and both draw
  into an `HTMLCanvasElement`. AG Grid, antd and Leaflet mount DOM nodes. None of that fails natively
  for want of effort — React Native has no canvas and no DOM. Reimplementing each library's
  configuration surface against `react-native-svg` would mean being subtly wrong forever against a
  moving target.

  A WebView is a browser, so a component that needs one gets one. `dom-host/` renders the component in
  a real document using the **same** react-runtime UMD bundle the Playwright test harness loads, the
  **same** CDN URLs recorded in `MJ: Component Libraries`, and the same compile path. That is parity by
  construction rather than parity by imitation.

  `AssessSpec` is no longer a yes/no gate: it returns a `RenderMode`. Components that can run natively
  still do — faster, native scrolling, the app's typography — and only the ones that genuinely need a
  browser take the other path. Which renderer is used is not a difference in what a component
  _receives_: both get the same `utilities`, `styles`, `savedUserSettings` and callbacks.

  **The page holds no credential.** It cannot call `RunView` — it has no provider and no token, and
  giving it one would put the app's session inside a document that just executed third-party library
  code. `utilities` and callbacks are proxied over a closed, named-method bridge to the native side,
  which owns the one authenticated provider. A component can ask for what the signed-in user could
  already read, and nothing else.

  **The UMD bundle is now minified, and 55% smaller.** It was 11 MB with minification disabled — for
  a real reason, not indifference: `MJGlobal.ClassFactory` keys every registration on `class.name`,
  and terser's default mangling renames classes, so distinct classes collapse onto one identifier and
  their registrations collide. `keep_classnames` / `keep_fnames` remove the cause rather than the
  symptom; everything else still minifies, taking it to 5.1 MB. That size is now a first-render wait
  on a phone rather than a number on disk, which is why it was worth fixing properly.

  A test evaluates the built bundle in a `vm` sandbox and asserts both that it initialises and that
  its class names survived — verified to fail when plain mangling is restored, so re-enabling it
  cannot pass silently here and break wherever a component is actually rendered.

  The first DOM-hosted render still needs a connection; the WebView caches the bundle afterwards.

  **Routing happens after resolution, not before.** `AssessSpec` is synchronous, so it can only see
  the spec it is handed — and a dashboard whose parent uses lodash while a registry-backed child draws
  a Chart.js canvas looks native-renderable right up until the child fails. The component that most
  needs the DOM host is exactly the one whose canvas library is buried a level down. The hierarchy is
  therefore resolved first and the renderer chosen against the resolved tree.

  The resolver also returns the tree with every registry child's code **inlined**, because the DOM host
  page has no provider: a child it still had to fetch would throw inside the WebView. The native
  renderer gets the same inlined spec, which costs nothing and means both paths reason about one thing.

  ***

  ## A crash no longer costs the reader the data

  By the time most components throw, the fetching has succeeded — the failure is in the drawing.
  Replacing the whole thing with "this component ran into an error" discards rows the reader came for
  and could still read perfectly well.

  `utilities` is wrapped so every view and query result is recorded, and a component that fails after
  loading shows those rows instead of a dead card, under an explanation that does not pretend anything
  worked. `MJReactComponent` captures for the same reason and calls it a fallback snapshot; the
  difference here is that it is _shown_, because on a phone there is no second pane to offer it in.

  In the DOM host the capture is nearly free — every data call already funnels through the one bridge
  handler — and only a page that never mounted is treated as failed, so a component that reports an
  error after rendering is not replaced by a table it did not ask for.

  Rendering goes through the Data artifact view, so captured rows and query-builder output cannot
  drift into describing a row differently.

  **Verified on both platforms.** The DOM host, its bridge, the canvas chart, registry-resolved
  children and the drill-down all behave identically on Android and iOS. `react-native-webview` is a
  native module, so the app needs a rebuild rather than a Metro reload.

  **Deliberately not built:** the rest of the host-facing method API (`validate`, `isDirty`, `reset`,
  `scrollTo`, `focus`, `invokeMethod`). Those exist on the web so an Angular container can drive an
  embedded component; mobile has no such container, and adding the surface with no caller would be
  speculative. `getCurrentDataState`'s purpose — a fallback when the component cannot show its own
  data — is served above.

- 230119c: Keep the tab bar on screen when you drill in.

  The bar existed but every drill-down — a chat thread, Data Explorer, an app, a record — was pushed
  on the ROOT stack, which covers it. So one level into Data Explorer there was nothing but a back
  chevron, and three levels in you pressed back three times to reach anywhere else. The bar was only
  doing half its job.

  Each tab now owns a stack (`app/(tabs)/(home|chats|apps|you)/`), and every drill-down reachable
  from a tab lives inside that tab's group. Route paths are unchanged — Expo Router groups are
  invisible in the URL — so deep links and existing navigation calls are unaffected.

  Screens that SHOULD cover the bar stay at the root: the voice call, login, the full-screen
  previews. Those are modes, not places. A test asserts that distinction so a new "place" cannot
  quietly land at the root and lose the bar again.

- 9a1a0db: Give the app a home screen and a tab bar.

  Navigation previously lived in exactly one place: a hamburger inside a chat thread that opened a
  modal sheet. The screen the app launches into could therefore not reach Apps, Data Explorer or
  Profile at all — you had to open a conversation to find the way out of conversations. The landing
  screen also carried two controls with no `onPress` at all: a filter button and a search button that
  rendered, depressed, and did nothing.

  There is now a persistent four-tab bar (Home, Chats, Apps, You) and a real Home: a greeting, the two
  primary actions (type, or talk), the threads worth continuing, the agents you can address, and doors
  to Data Explorer and Apps. Home is the app's INITIAL route rather than somewhere it redirects to
  after booting, and the boot gate wraps the shell instead of sitting in it as a route.

  MJ Explorer uses a sidebar and this deliberately does not mirror it: a phone has no room for one,
  and both platforms' users read a bottom bar as "these are the places this app has". The screens
  inside still match Explorer element for element — only the chrome differs.

  Also pins `@babel/core` and `@types/react` as singletons in the workspace overrides. Their peer
  variation was producing **two copies of `react-native@0.81.5`**, and therefore two copies of
  `@react-navigation/native` — so `expo-router` populated one `LinkingContext` while the tab bar read
  another and threw `MISSING_CONTEXT_ERROR` on render. Same failure mode as the CodeMirror singleton
  collapse, and it would have bitten anything else relying on a React context from those packages.

- d61b425: Voice and text now share a conversation properly, in both directions and on both surfaces.

  **Context flows into a voice session.** `ConversationMessages` was a hardcoded `[]` with an MVP
  note, so a call started mid-thread opened knowing nothing about what had been typed — the symptom
  being the agent asking the user to repeat something they had just written. The consumer had been
  written all along; only the plumbing was missing. The conversation's turns are now hydrated at
  session mint under the same caps the session-resume path uses (newest 30 turns, 8,000 characters,
  oldest dropped first). Because voice turns are themselves conversation rows, a resumed session
  would otherwise receive its previous leg twice, so the prior-transcript loader returns its leg ids
  and those legs are excluded; earlier calls that are not being resumed stay in.

  **Voice sessions collapse in the mobile thread.** The realtime-session timeline grouping and the
  card's presentation logic move from `ng-conversations` to `@memberjunction/conversations-runtime`
  (`BuildConversationTimeline`, `SessionCardTitle`, `SessionCardStatusChip`,
  `SessionCardIsSameDayRange`, `CollectRealtimeSessionIDs`, `MapRealtimeSessionMeta`,
  `FindRealtimeSessionMeta`, `IsVisibleRealtimeTurn`). The module was always pure TypeScript — and
  its own header already said rendering session-stamped rows as chat bubbles was wrong — but living
  behind an Angular import meant the React Native thread did exactly that. Both surfaces now run the
  same pass. `ng-conversations` re-exports from `lib/utils/realtime-session-timeline`, so its call
  sites are unchanged, and the Angular card delegates to the promoted functions instead of keeping
  its own copies.

  Mobile renders the collapsed card natively, expandable in place to the turns it counted, with a new
  `realtimeSessionCard` slot so a host can replace it.

- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [b518dfa]
- Updated dependencies [37891d3]
- Updated dependencies [7be1684]
- Updated dependencies [e1fd4c1]
- Updated dependencies [d122a41]
- Updated dependencies [6e6e3f1]
- Updated dependencies [9b5b489]
- Updated dependencies [683f652]
- Updated dependencies [a8be410]
- Updated dependencies [b87e4ac]
- Updated dependencies [d665a6e]
- Updated dependencies [5df9486]
- Updated dependencies [c157749]
- Updated dependencies [f48dffc]
- Updated dependencies [630bb88]
- Updated dependencies [7658d68]
- Updated dependencies [9160fd9]
- Updated dependencies [44faf83]
- Updated dependencies [bfd67c6]
- Updated dependencies [575bfae]
- Updated dependencies [a17a228]
- Updated dependencies [ee1f0d9]
- Updated dependencies [3977917]
- Updated dependencies [d61b425]
- Updated dependencies [104125c]
- Updated dependencies [5513c2a]
- Updated dependencies [8d1a373]
- Updated dependencies [8a5d2c0]
- Updated dependencies [e962151]
- Updated dependencies [af57e8d]
- Updated dependencies [2c590b0]
- Updated dependencies [fc3da91]
  - @memberjunction/ai@6.2.0-edge.0
  - @memberjunction/core-entities@6.2.0-edge.0
  - @memberjunction/ai-core-plus@6.2.0-edge.0
  - @memberjunction/core@6.2.0-edge.0
  - @memberjunction/ai-realtime-client@6.2.0-edge.0
  - @memberjunction/graphql-dataprovider@6.2.0-edge.0
  - @memberjunction/conversations-runtime@6.2.0-edge.0
  - @memberjunction/realtime-runtime@6.2.0-edge.0
  - @memberjunction/react-runtime@6.2.0-edge.0
  - @memberjunction/interactive-component-types@6.2.0-edge.0
  - @memberjunction/global@6.2.0-edge.0
  - @memberjunction/markdown-core@6.2.0-edge.0

## 6.1.0

### Patch Changes

- 92f2ac9: Repo-wide sweep of code that assumed an entity's primary key is a single column named `ID`, plus a `PrimaryKeyCompliance` gate in `@memberjunction/core` so the pattern cannot come back.

  MJ supports primary keys with any column name(s) and type(s). Every MJ core entity happens to use `ID`, so hardcoding it works across the whole core product and silently breaks on customer entities mapped from external schemas — `Load()` rejects the invented field name, or a composite key is truncated to its first column. #4179 (search result click-through) was one instance; this sweep found the same shape in ~90 files and fixes all of it on top of the `CompositeKey.FromURLSegment` / `FromEntityRecord` / `ToCompactURLSegment` primitives introduced with that fix.

  **What changed, by kind**
  - **Literal `ID` key construction** (`{ FieldName: 'ID', Value: x }`, `LoadFromSingleKeyValuePair('ID', …)`, `FromKeyValuePair('ID', …)`) — ~135 sites. Where the entity is a literal MJ core entity the key is now `CompositeKey.FromID(x)`, the one sanctioned way to say "this entity's key is `ID`". Where the entity is a variable (an event's `EntityName`, an `entityInfo`, a configured entity) the key is `CompositeKey.FromURLSegment(entityInfo, recordId)`, which reads a bare value or a `F1|v1||F2|v2` segment against the entity's real primary key(s).
  - **`PrimaryKeys[0]` → `FirstPrimaryKey`** — 39 sites. Same semantics, a named accessor the gate can track. IS-A shared-key and keyset uses are annotated `// first-pk-ok`.
  - **Real defects fixed** (arbitrary entity keyed as `ID`): Mobile app record load/edit/offline sync; the generic form overlay; the ERD "open record" path; version-history label/diff/micro-view links (which stripped `ID|` off a stored key and re-wrapped the value as `ID`); `RestoreEngine` and `buildPrimaryKeyForLoad`; the Apollo enrichment connector (six `GetEntityObject(configuredEntity, FromID(record.ID))` calls); geocoding record reload; List Detail record-open (composite keys now open instead of showing a notice); `EmbeddedRecord`; `DatabaseReferenceScanner`; hardcoded `ID` filters on a variable entity in Data Explorer's record load, Predictive Studio's label lookup, the realtime-widget visitor identity lookup, `DuplicateRecordDetector.LoadRecordsByListID`, and MetadataSync's `@lookup` GUID conversion.
  - **REST API**: `EntityCRUDHandler` / `RESTEndpointHandler` built the key from the `:id` segment for single-column keys only and threw "Composite primary keys are not supported". Both now accept a bare value or a URL-encoded `Field1|Value1||Field2|Value2` segment. Single-column behavior is unchanged.
  - **One serializer instead of eight**: `ListOperations.serializeRecordId`, `list-set-operations.serializeRecordId`, RecordSetProcessor's `serializeRecordId`, `GetListRecordsAction`'s inline copy, `MJListDetailEntityExtended.BuildRecordID` / `GetCompositeKey`, `record.util.buildCompositeKey`, `VersionHistory.buildCompositeKeyFromRecord` and `ChangeDetector.buildDeleteItem` all delegate to `CompositeKey.FromEntityRecord(...).ToCompactURLSegment()` / `FromURLSegment(...)`. Output is byte-identical for single-column keys.

  **`FirstPrimaryKey` triage** — every one of the ~390 `FirstPrimaryKey` / `FromID` uses in the repo was read in context and either rewritten or annotated with a reason (154 annotations). Real defects found and fixed along the way, all of the shape "first key column used as the whole key" on an entity that can be composite-keyed:
  - **Data providers**: the deterministic `ORDER BY` fallback for row-limited queries ordered by the first key column only, leaving composite-key pages in undefined order; it now orders by every key column. Saved-view run logging / exclusion and the `{%UserView%}` template subquery, whose persisted `RecordID` cannot hold a composite key, now refuse loudly instead of excluding wrong rows. The dependency-link subquery now predicates on the full key. Single-column SQL is byte-identical.
  - **CodeGen**: generated cascade delete/update procs bound the child FK to `@<firstPK>` regardless of which parent key column the FK references; a composite key containing an identity column dropped the other key columns from the generated INSERT (both providers); the PostgreSQL JSON-arg `spCreate` inserted only the first key column; the generated join-grid/timeline filters and the GraphQL audit-log `RecordID` truncated composite keys. Single-key generator output verified byte-identical against `HEAD` (168 shapes).
  - **Smart cache** (`ProviderBase` differential merge): keyed rows on the first PK, so composite-key deletes never applied and rows sharing the first column collapsed.
  - **Integration push sync**: composed record identity from the first key column while the record map stores all columns joined, so every already-synced composite-key row was re-created externally as a duplicate on each full push; the changed-record path silently dropped rows.
  - **Scheduled geocoding orphan cleanup** (destructive): compared a cast of the first key column to a `RecordID` holding all columns, so every geocode row for a composite-key entity was deleted on each run.
  - **Lists**: list membership, export and add-record paths filtered on the first key column and wrote only its value into `ListDetail.RecordID`; Explorer "open record" paths on user-selected entities, duplicate detection, omnibar record search, Data Explorer deep links, the sharing center revoke, recent-access, tree dropdowns, the mobile app's record ids and offline queue.
  - **AI**: duplicate detection, vector sync record ids, Predictive Studio list scope and write-back; the Recommendations engine also wrote a record id into `SourceEntityID` (an FK to Entities) and never set `SourceEntityRecordID`.
  - **Apollo enrichment**: `Accounts` (a customer entity) loaded by literal `ID`; the contacts path read its key off an entity that had never been loaded.
  - Every `entityInfo.FirstPrimaryKey?.Name ?? 'ID'` fallback is gone; where the entity can be missing the code now fails loudly instead of inventing `ID`.

  **The gate** — `packages/MJCore/src/__tests__/PrimaryKeyCompliance.test.ts`, modelled on `MultiProviderCompliance` / `UUIDCompliance`:
  1. _Strict_: a key built with a literal `ID` field name. Marker `// pk-literal-ok: <reason>`.
  2. _Strict_: `PrimaryKeys[0]` / `PrimaryKeys.at(0)`.
  3. _Strict_: `FirstPrimaryKey` and `CompositeKey.FromID(`. These are legitimate only where MJ is single-column by design (foreign-key targets, keyset `ORDER BY` / `AfterKey`, IS-A shared keys, core entities), so every use must be self-evidently on a core entity or say why: `FromID` is exempt when a `'MJ: …'` entity literal is on the same line or within 8 lines above (the `GetEntityObject` / `OpenEntityRecord` naming the core entity); everything else carries `// first-pk-ok: <reason>` on the same line, reason mandatory.
  4. _Strict_: an `ID = …` / `ID IN (…)` `ExtraFilter` or `Fields: ['ID']` within eight lines of an `EntityName:` that is a variable rather than a string literal or ALL_CAPS constant. Marker `// pk-filter-ok: <reason>`.

  Generated code, tests, `dist/`, and the `TestingFramework` / `UnitTesting` packages are not scanned. The rule is written up in `.claude/rules/data-access.md` § "Primary keys: never assume a column named ID". There is no baseline file: all four gates are strict.

  No public signatures change; every edit is additive or a same-shape substitution, so this is `patch` throughout.

- Updated dependencies [834f8d7]
- Updated dependencies [a987913]
- Updated dependencies [e533ce5]
- Updated dependencies [b1b24d7]
- Updated dependencies [2c826f7]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [b7819d2]
- Updated dependencies [394d276]
- Updated dependencies [c42c0e8]
- Updated dependencies [4586215]
- Updated dependencies [197fdf8]
- Updated dependencies [67e4c9e]
- Updated dependencies [f5ec13b]
- Updated dependencies [1a2ce13]
- Updated dependencies [0d3094c]
- Updated dependencies [255d506]
- Updated dependencies [0ec1980]
- Updated dependencies [199eb2b]
- Updated dependencies [1940a4d]
- Updated dependencies [07cb22e]
- Updated dependencies [1d2ffd4]
- Updated dependencies [711c208]
- Updated dependencies [e2ad3c0]
- Updated dependencies [5ecfdb4]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [2412415]
- Updated dependencies [06ccfb2]
- Updated dependencies [9699d0e]
- Updated dependencies [394d276]
- Updated dependencies [43f9133]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [2cc08e1]
- Updated dependencies [a5f92d2]
- Updated dependencies [2d14c62]
- Updated dependencies [394d276]
- Updated dependencies [c996a56]
- Updated dependencies [de6eb14]
- Updated dependencies [38d4482]
- Updated dependencies [052b4c7]
- Updated dependencies [ada8784]
- Updated dependencies [8ec1515]
- Updated dependencies [9a905e8]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [c996a56]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [8d880cc]
- Updated dependencies [1fa6f6b]
- Updated dependencies [11de1a3]
- Updated dependencies [cefc302]
- Updated dependencies [841e6ea]
- Updated dependencies [394d276]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [080f4cd]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [d66a26a]
- Updated dependencies [c643ba3]
- Updated dependencies [e9e9873]
- Updated dependencies [1d88e00]
- Updated dependencies [647bd71]
- Updated dependencies [8288711]
- Updated dependencies [2197110]
- Updated dependencies [be0bdb2]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [48ff99f]
- Updated dependencies [076fa5d]
- Updated dependencies [9f73528]
- Updated dependencies [68b9cf0]
- Updated dependencies [27e4d09]
- Updated dependencies [d90a3ea]
- Updated dependencies [23c2521]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [8ad04e8]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [98841bb]
- Updated dependencies [53c341c]
- Updated dependencies [2e2879e]
- Updated dependencies [80fcb61]
- Updated dependencies [97cbf5f]
- Updated dependencies [b46330e]
- Updated dependencies [fccd0b2]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [0db4f4f]
- Updated dependencies [53d256f]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [cf2484c]
- Updated dependencies [7f3c60c]
- Updated dependencies [97aefcc]
- Updated dependencies [0967ba7]
- Updated dependencies [f5ec13b]
- Updated dependencies [de343b5]
- Updated dependencies [5fc861f]
- Updated dependencies [1748491]
- Updated dependencies [4cdfdcf]
- Updated dependencies [d7feeae]
- Updated dependencies [7fefca2]
- Updated dependencies [a1a8989]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [905820a]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [5c6e36c]
- Updated dependencies [d078c54]
- Updated dependencies [7fcdc2d]
- Updated dependencies [15319b4]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
- Updated dependencies [ca4feb4]
- Updated dependencies [6cd337d]
- Updated dependencies [1c0d586]
  - @memberjunction/global@6.1.0
  - @memberjunction/core@6.1.0
  - @memberjunction/core-entities@6.1.0
  - @memberjunction/ai@6.1.0
  - @memberjunction/graphql-dataprovider@6.1.0
  - @memberjunction/markdown-core@6.1.0
  - @memberjunction/react-runtime@6.1.0
  - @memberjunction/ai-realtime-client@6.1.0

## 6.1.0-edge.7

### Patch Changes

- Updated dependencies [a987913]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [c996a56]
- Updated dependencies [c996a56]
- Updated dependencies [076fa5d]
- Updated dependencies [cf2484c]
- Updated dependencies [97aefcc]
- Updated dependencies [4cdfdcf]
- Updated dependencies [7fcdc2d]
  - @memberjunction/core-entities@6.1.0-edge.7
  - @memberjunction/ai@6.1.0-edge.7
  - @memberjunction/core@6.1.0-edge.7
  - @memberjunction/graphql-dataprovider@6.1.0-edge.7
  - @memberjunction/global@6.1.0-edge.7
  - @memberjunction/react-runtime@6.1.0-edge.7
  - @memberjunction/ai-realtime-client@6.1.0-edge.7
  - @memberjunction/markdown-core@6.1.0-edge.7

## 6.1.0-edge.6

### Patch Changes

- 92f2ac9: Repo-wide sweep of code that assumed an entity's primary key is a single column named `ID`, plus a `PrimaryKeyCompliance` gate in `@memberjunction/core` so the pattern cannot come back.

  MJ supports primary keys with any column name(s) and type(s). Every MJ core entity happens to use `ID`, so hardcoding it works across the whole core product and silently breaks on customer entities mapped from external schemas — `Load()` rejects the invented field name, or a composite key is truncated to its first column. #4179 (search result click-through) was one instance; this sweep found the same shape in ~90 files and fixes all of it on top of the `CompositeKey.FromURLSegment` / `FromEntityRecord` / `ToCompactURLSegment` primitives introduced with that fix.

  **What changed, by kind**
  - **Literal `ID` key construction** (`{ FieldName: 'ID', Value: x }`, `LoadFromSingleKeyValuePair('ID', …)`, `FromKeyValuePair('ID', …)`) — ~135 sites. Where the entity is a literal MJ core entity the key is now `CompositeKey.FromID(x)`, the one sanctioned way to say "this entity's key is `ID`". Where the entity is a variable (an event's `EntityName`, an `entityInfo`, a configured entity) the key is `CompositeKey.FromURLSegment(entityInfo, recordId)`, which reads a bare value or a `F1|v1||F2|v2` segment against the entity's real primary key(s).
  - **`PrimaryKeys[0]` → `FirstPrimaryKey`** — 39 sites. Same semantics, a named accessor the gate can track. IS-A shared-key and keyset uses are annotated `// first-pk-ok`.
  - **Real defects fixed** (arbitrary entity keyed as `ID`): Mobile app record load/edit/offline sync; the generic form overlay; the ERD "open record" path; version-history label/diff/micro-view links (which stripped `ID|` off a stored key and re-wrapped the value as `ID`); `RestoreEngine` and `buildPrimaryKeyForLoad`; the Apollo enrichment connector (six `GetEntityObject(configuredEntity, FromID(record.ID))` calls); geocoding record reload; List Detail record-open (composite keys now open instead of showing a notice); `EmbeddedRecord`; `DatabaseReferenceScanner`; hardcoded `ID` filters on a variable entity in Data Explorer's record load, Predictive Studio's label lookup, the realtime-widget visitor identity lookup, `DuplicateRecordDetector.LoadRecordsByListID`, and MetadataSync's `@lookup` GUID conversion.
  - **REST API**: `EntityCRUDHandler` / `RESTEndpointHandler` built the key from the `:id` segment for single-column keys only and threw "Composite primary keys are not supported". Both now accept a bare value or a URL-encoded `Field1|Value1||Field2|Value2` segment. Single-column behavior is unchanged.
  - **One serializer instead of eight**: `ListOperations.serializeRecordId`, `list-set-operations.serializeRecordId`, RecordSetProcessor's `serializeRecordId`, `GetListRecordsAction`'s inline copy, `MJListDetailEntityExtended.BuildRecordID` / `GetCompositeKey`, `record.util.buildCompositeKey`, `VersionHistory.buildCompositeKeyFromRecord` and `ChangeDetector.buildDeleteItem` all delegate to `CompositeKey.FromEntityRecord(...).ToCompactURLSegment()` / `FromURLSegment(...)`. Output is byte-identical for single-column keys.

  **`FirstPrimaryKey` triage** — every one of the ~390 `FirstPrimaryKey` / `FromID` uses in the repo was read in context and either rewritten or annotated with a reason (154 annotations). Real defects found and fixed along the way, all of the shape "first key column used as the whole key" on an entity that can be composite-keyed:
  - **Data providers**: the deterministic `ORDER BY` fallback for row-limited queries ordered by the first key column only, leaving composite-key pages in undefined order; it now orders by every key column. Saved-view run logging / exclusion and the `{%UserView%}` template subquery, whose persisted `RecordID` cannot hold a composite key, now refuse loudly instead of excluding wrong rows. The dependency-link subquery now predicates on the full key. Single-column SQL is byte-identical.
  - **CodeGen**: generated cascade delete/update procs bound the child FK to `@<firstPK>` regardless of which parent key column the FK references; a composite key containing an identity column dropped the other key columns from the generated INSERT (both providers); the PostgreSQL JSON-arg `spCreate` inserted only the first key column; the generated join-grid/timeline filters and the GraphQL audit-log `RecordID` truncated composite keys. Single-key generator output verified byte-identical against `HEAD` (168 shapes).
  - **Smart cache** (`ProviderBase` differential merge): keyed rows on the first PK, so composite-key deletes never applied and rows sharing the first column collapsed.
  - **Integration push sync**: composed record identity from the first key column while the record map stores all columns joined, so every already-synced composite-key row was re-created externally as a duplicate on each full push; the changed-record path silently dropped rows.
  - **Scheduled geocoding orphan cleanup** (destructive): compared a cast of the first key column to a `RecordID` holding all columns, so every geocode row for a composite-key entity was deleted on each run.
  - **Lists**: list membership, export and add-record paths filtered on the first key column and wrote only its value into `ListDetail.RecordID`; Explorer "open record" paths on user-selected entities, duplicate detection, omnibar record search, Data Explorer deep links, the sharing center revoke, recent-access, tree dropdowns, the mobile app's record ids and offline queue.
  - **AI**: duplicate detection, vector sync record ids, Predictive Studio list scope and write-back; the Recommendations engine also wrote a record id into `SourceEntityID` (an FK to Entities) and never set `SourceEntityRecordID`.
  - **Apollo enrichment**: `Accounts` (a customer entity) loaded by literal `ID`; the contacts path read its key off an entity that had never been loaded.
  - Every `entityInfo.FirstPrimaryKey?.Name ?? 'ID'` fallback is gone; where the entity can be missing the code now fails loudly instead of inventing `ID`.

  **The gate** — `packages/MJCore/src/__tests__/PrimaryKeyCompliance.test.ts`, modelled on `MultiProviderCompliance` / `UUIDCompliance`:
  1. _Strict_: a key built with a literal `ID` field name. Marker `// pk-literal-ok: <reason>`.
  2. _Strict_: `PrimaryKeys[0]` / `PrimaryKeys.at(0)`.
  3. _Strict_: `FirstPrimaryKey` and `CompositeKey.FromID(`. These are legitimate only where MJ is single-column by design (foreign-key targets, keyset `ORDER BY` / `AfterKey`, IS-A shared keys, core entities), so every use must be self-evidently on a core entity or say why: `FromID` is exempt when a `'MJ: …'` entity literal is on the same line or within 8 lines above (the `GetEntityObject` / `OpenEntityRecord` naming the core entity); everything else carries `// first-pk-ok: <reason>` on the same line, reason mandatory.
  4. _Strict_: an `ID = …` / `ID IN (…)` `ExtraFilter` or `Fields: ['ID']` within eight lines of an `EntityName:` that is a variable rather than a string literal or ALL_CAPS constant. Marker `// pk-filter-ok: <reason>`.

  Generated code, tests, `dist/`, and the `TestingFramework` / `UnitTesting` packages are not scanned. The rule is written up in `.claude/rules/data-access.md` § "Primary keys: never assume a column named ID". There is no baseline file: all four gates are strict.

  No public signatures change; every edit is additive or a same-shape substitution, so this is `patch` throughout.

- Updated dependencies [2c826f7]
- Updated dependencies [b7819d2]
- Updated dependencies [197fdf8]
- Updated dependencies [67e4c9e]
- Updated dependencies [0d3094c]
- Updated dependencies [0ec1980]
- Updated dependencies [43f9133]
- Updated dependencies [2cc08e1]
- Updated dependencies [2d14c62]
- Updated dependencies [38d4482]
- Updated dependencies [8d880cc]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [e9e9873]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [9f73528]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [98841bb]
- Updated dependencies [80fcb61]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [7f3c60c]
- Updated dependencies [1748491]
- Updated dependencies [7fefca2]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
  - @memberjunction/ai@6.1.0-edge.6
  - @memberjunction/core-entities@6.1.0-edge.6
  - @memberjunction/core@6.1.0-edge.6
  - @memberjunction/global@6.1.0-edge.6
  - @memberjunction/graphql-dataprovider@6.1.0-edge.6
  - @memberjunction/react-runtime@6.1.0-edge.6
  - @memberjunction/ai-realtime-client@6.1.0-edge.6
  - @memberjunction/markdown-core@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- Updated dependencies [b1b24d7]
- Updated dependencies [c42c0e8]
- Updated dependencies [1a2ce13]
- Updated dependencies [1940a4d]
- Updated dependencies [1d2ffd4]
- Updated dependencies [ada8784]
- Updated dependencies [d66a26a]
- Updated dependencies [2197110]
- Updated dependencies [23c2521]
- Updated dependencies [5fc861f]
- Updated dependencies [d7feeae]
- Updated dependencies [905820a]
  - @memberjunction/ai@6.1.0-edge.5
  - @memberjunction/core-entities@6.1.0-edge.5
  - @memberjunction/core@6.1.0-edge.5
  - @memberjunction/global@6.1.0-edge.5
  - @memberjunction/markdown-core@6.1.0-edge.5
  - @memberjunction/graphql-dataprovider@6.1.0-edge.5
  - @memberjunction/ai-realtime-client@6.1.0-edge.5
  - @memberjunction/react-runtime@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- Updated dependencies [e533ce5]
- Updated dependencies [4586215]
- Updated dependencies [e2ad3c0]
- Updated dependencies [a5f92d2]
- Updated dependencies [de6eb14]
- Updated dependencies [1fa6f6b]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [647bd71]
- Updated dependencies [d90a3ea]
- Updated dependencies [8ad04e8]
- Updated dependencies [53c341c]
- Updated dependencies [0db4f4f]
- Updated dependencies [a1a8989]
- Updated dependencies [d078c54]
  - @memberjunction/ai@6.1.0-edge.4
  - @memberjunction/core-entities@6.1.0-edge.4
  - @memberjunction/global@6.1.0-edge.4
  - @memberjunction/core@6.1.0-edge.4
  - @memberjunction/ai-realtime-client@6.1.0-edge.4
  - @memberjunction/graphql-dataprovider@6.1.0-edge.4
  - @memberjunction/react-runtime@6.1.0-edge.4
  - @memberjunction/markdown-core@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- Updated dependencies [834f8d7]
- Updated dependencies [f5ec13b]
- Updated dependencies [199eb2b]
- Updated dependencies [07cb22e]
- Updated dependencies [711c208]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [06ccfb2]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [8ec1515]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [cefc302]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [c643ba3]
- Updated dependencies [be0bdb2]
- Updated dependencies [68b9cf0]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [2e2879e]
- Updated dependencies [b46330e]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [53d256f]
- Updated dependencies [f5ec13b]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
- Updated dependencies [6cd337d]
  - @memberjunction/global@6.1.0-edge.3
  - @memberjunction/core@6.1.0-edge.3
  - @memberjunction/core-entities@6.1.0-edge.3
  - @memberjunction/ai@6.1.0-edge.3
  - @memberjunction/graphql-dataprovider@6.1.0-edge.3
  - @memberjunction/ai-realtime-client@6.1.0-edge.3
  - @memberjunction/react-runtime@6.1.0-edge.3
  - @memberjunction/markdown-core@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- Updated dependencies [255d506]
- Updated dependencies [5ecfdb4]
- Updated dependencies [11de1a3]
- Updated dependencies [080f4cd]
- Updated dependencies [8288711]
- Updated dependencies [48ff99f]
- Updated dependencies [97cbf5f]
- Updated dependencies [fccd0b2]
- Updated dependencies [0967ba7]
- Updated dependencies [de343b5]
- Updated dependencies [15319b4]
- Updated dependencies [ca4feb4]
- Updated dependencies [1c0d586]
  - @memberjunction/core-entities@6.1.0-edge.2
  - @memberjunction/ai@6.1.0-edge.2
  - @memberjunction/global@6.1.0-edge.2
  - @memberjunction/core@6.1.0-edge.2
  - @memberjunction/graphql-dataprovider@6.1.0-edge.2
  - @memberjunction/ai-realtime-client@6.1.0-edge.2
  - @memberjunction/react-runtime@6.1.0-edge.2
  - @memberjunction/markdown-core@6.1.0-edge.2

## 6.1.0-edge.1

### Patch Changes

- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
  - @memberjunction/core@6.1.0-edge.1
  - @memberjunction/core-entities@6.1.0-edge.1
  - @memberjunction/graphql-dataprovider@6.1.0-edge.1
  - @memberjunction/react-runtime@6.1.0-edge.1
  - @memberjunction/ai@6.1.0-edge.1
  - @memberjunction/ai-realtime-client@6.1.0-edge.1
  - @memberjunction/global@6.1.0-edge.1
  - @memberjunction/markdown-core@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- Updated dependencies [2412415]
- Updated dependencies [9699d0e]
- Updated dependencies [052b4c7]
- Updated dependencies [9a905e8]
- Updated dependencies [841e6ea]
- Updated dependencies [1d88e00]
- Updated dependencies [27e4d09]
- Updated dependencies [5c6e36c]
  - @memberjunction/core-entities@6.1.0-edge.0
  - @memberjunction/core@6.1.0-edge.0
  - @memberjunction/react-runtime@6.1.0-edge.0
  - @memberjunction/graphql-dataprovider@6.1.0-edge.0
  - @memberjunction/ai@6.1.0-edge.0
  - @memberjunction/ai-realtime-client@6.1.0-edge.0
  - @memberjunction/global@6.1.0-edge.0
  - @memberjunction/markdown-core@6.1.0-edge.0

## 6.0.0

### Patch Changes

- Updated dependencies [a2670a9]
  - @memberjunction/core@6.0.0
  - @memberjunction/graphql-dataprovider@6.0.0
  - @memberjunction/core-entities@6.0.0
  - @memberjunction/react-runtime@6.0.0
  - @memberjunction/ai@6.0.0
  - @memberjunction/ai-realtime-client@6.0.0
  - @memberjunction/global@6.0.0
  - @memberjunction/markdown-core@6.0.0

## 5.51.0

### Patch Changes

- Updated dependencies [a8fc549]
  - @memberjunction/core@5.51.0
  - @memberjunction/react-runtime@5.51.0
  - @memberjunction/graphql-dataprovider@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/ai@5.51.0
  - @memberjunction/ai-realtime-client@5.51.0
  - @memberjunction/global@5.51.0
  - @memberjunction/markdown-core@5.51.0

## 5.50.0

### Patch Changes

- Updated dependencies [938ae80]
- Updated dependencies [623dfc5]
- Updated dependencies [8ce3356]
- Updated dependencies [12691e3]
- Updated dependencies [1afdc40]
- Updated dependencies [ce6374c]
- Updated dependencies [c221553]
- Updated dependencies [deb02b4]
- Updated dependencies [764d6f6]
- Updated dependencies [0ba33b3]
- Updated dependencies [dd04a24]
  - @memberjunction/core-entities@5.50.0
  - @memberjunction/core@5.50.0
  - @memberjunction/ai@5.50.0
  - @memberjunction/graphql-dataprovider@5.50.0
  - @memberjunction/react-runtime@5.50.0
  - @memberjunction/ai-realtime-client@5.50.0
  - @memberjunction/global@5.50.0
  - @memberjunction/markdown-core@5.50.0

## 5.49.0

### Patch Changes

- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [505c8b5]
- Updated dependencies [a9ec419]
- Updated dependencies [42a680a]
- Updated dependencies [88d707b]
- Updated dependencies [1a15bd2]
- Updated dependencies [b52ffa8]
- Updated dependencies [85575cf]
- Updated dependencies [9e2278c]
- Updated dependencies [bc388e3]
- Updated dependencies [42fc86b]
- Updated dependencies [9c07270]
- Updated dependencies [e945700]
- Updated dependencies [1475e6c]
- Updated dependencies [6d0ec83]
- Updated dependencies [15e3017]
- Updated dependencies [70c658c]
  - @memberjunction/core@5.49.0
  - @memberjunction/core-entities@5.49.0
  - @memberjunction/graphql-dataprovider@5.49.0
  - @memberjunction/global@5.49.0
  - @memberjunction/ai@5.49.0
  - @memberjunction/ai-realtime-client@5.49.0
  - @memberjunction/react-runtime@5.49.0
  - @memberjunction/markdown-core@5.49.0

## 5.48.0

### Patch Changes

- Updated dependencies [09e1b4b]
- Updated dependencies [a101255]
- Updated dependencies [c20723a]
- Updated dependencies [f613d0d]
  - @memberjunction/core@5.48.0
  - @memberjunction/markdown-core@5.48.0
  - @memberjunction/ai@5.48.0
  - @memberjunction/ai-realtime-client@5.48.0
  - @memberjunction/core-entities@5.48.0
  - @memberjunction/graphql-dataprovider@5.48.0
  - @memberjunction/react-runtime@5.48.0
  - @memberjunction/global@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [b216f2b]
  - @memberjunction/core@5.47.0
  - @memberjunction/graphql-dataprovider@5.47.0
  - @memberjunction/core-entities@5.47.0
  - @memberjunction/react-runtime@5.47.0
  - @memberjunction/ai@5.47.0
  - @memberjunction/ai-realtime-client@5.47.0
  - @memberjunction/global@5.47.0
  - @memberjunction/markdown-core@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
- Updated dependencies [33741fc]
- Updated dependencies [ef3e802]
  - @memberjunction/core@5.46.0
  - @memberjunction/core-entities@5.46.0
  - @memberjunction/graphql-dataprovider@5.46.0
  - @memberjunction/react-runtime@5.46.0
  - @memberjunction/ai@5.46.0
  - @memberjunction/ai-realtime-client@5.46.0
  - @memberjunction/global@5.46.0
  - @memberjunction/markdown-core@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/graphql-dataprovider@5.45.1
- @memberjunction/react-runtime@5.45.1
- @memberjunction/ai@5.45.1
- @memberjunction/ai-realtime-client@5.45.1
- @memberjunction/core@5.45.1
- @memberjunction/core-entities@5.45.1
- @memberjunction/global@5.45.1
- @memberjunction/markdown-core@5.45.1

## 5.45.0

### Patch Changes

- 1c4e0bb: Add repository.url to MobileApp package.json to satisfy the validate-package-repository CI gate, which was failing on every PR since the package landed without it
- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [fbee64c]
- Updated dependencies [b2927f1]
- Updated dependencies [6125dcd]
- Updated dependencies [c1f2d3d]
- Updated dependencies [0b1e009]
  - @memberjunction/core@5.45.0
  - @memberjunction/graphql-dataprovider@5.45.0
  - @memberjunction/core-entities@5.45.0
  - @memberjunction/global@5.45.0
  - @memberjunction/react-runtime@5.45.0
  - @memberjunction/ai@5.45.0
  - @memberjunction/ai-realtime-client@5.45.0
  - @memberjunction/markdown-core@5.45.0
