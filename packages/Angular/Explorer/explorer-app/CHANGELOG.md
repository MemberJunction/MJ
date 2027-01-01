# @memberjunction/ng-explorer-app

## 6.3.0-edge.9

### Minor Changes

- d2c28ec: Add two complementary Explorer and Chat navigation primitives:
  1. **Pluggable Entity → App Record Opener Registry (`BaseEntityRecordOpener`)**: `NavigationService.OpenEntityRecord` now resolves priority-ordered `BaseEntityRecordOpener` subclasses (registered via `@RegisterClassEx`, with lazy chunk discovery and `{ ForceEntityForm: true }` opt-out for raw-table surfaces like Data Explorer) before falling back to the generic Entity Form. Ships built-in `InboxThreadRecordOpener` (`MJ: Inbox Threads`) and `InboxMessageRecordOpener` (`MJ: Inbox Messages`, minimal `ResultType: 'simple'`, `Fields: ['ThreadID']` lookup) so clicking Inbox citations opens Unified Inbox zoomed directly to `?thread=<id>`.
  2. **Direct `OpenApp` Navigation Chips in Chat**: Extends `@memberjunction/ai-core-plus` and `@memberjunction/ng-conversations` to parse, sanitize (rejecting prototype-pollution keys, unsafe schemes, control characters, and XSS), and render both `@{type:"app",...}` and `[[app:...]]` inline app-navigation chips, bubbling a Router-free `(OpenApp)` event up to Explorer Chat hosts wired to `NavigationService.SwitchToAppByNameOrID`, with matching guidance in the Loop agent system prompt and Inbox Management skill.

### Patch Changes

- Updated dependencies [de4e013]
- Updated dependencies [7b03e2c]
- Updated dependencies [91c8f10]
- Updated dependencies [b50cb91]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [0f4c647]
- Updated dependencies [d131c0f]
- Updated dependencies [45830d2]
- Updated dependencies [2f3929d]
- Updated dependencies [9479376]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [ca5e5af]
- Updated dependencies [b744825]
- Updated dependencies [e4faf5f]
- Updated dependencies [5db905b]
- Updated dependencies [7966021]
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
- Updated dependencies [b70c735]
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
  - @memberjunction/core-entities@6.3.0-edge.9
  - @memberjunction/ai-core-plus@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/ng-bootstrap@6.3.0-edge.9
  - @memberjunction/ng-explorer-core@6.3.0-edge.9
  - @memberjunction/ng-conversations@6.3.0-edge.9
  - @memberjunction/ng-base-application@6.3.0-edge.9
  - @memberjunction/ng-shared@6.3.0-edge.9
  - @memberjunction/ng-ui-components@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/ng-auth-services@6.3.0-edge.9
  - @memberjunction/ng-shared-generic@6.3.0-edge.9
  - @memberjunction/ng-workspace-initializer@6.3.0-edge.9
  - @memberjunction/ng-base-types@6.3.0-edge.9
  - @memberjunction/ng-notifications@6.3.0-edge.9
  - @memberjunction/ai-agent-client@6.3.0-edge.9
  - @memberjunction/ng-realtime-channels@6.3.0-edge.9
  - @memberjunction/ng-feedback@6.3.0-edge.9
  - @memberjunction/tours-runtime@6.3.0-edge.9
  - @memberjunction/ng-public-host@6.3.0-edge.9
  - @memberjunction/ng-agent-client@6.3.0-edge.9
  - @memberjunction/ng-explorer-service-worker@6.3.0-edge.9
  - @memberjunction/theme-engine@6.3.0-edge.9
  - @memberjunction/ui-primitives-core@6.3.0-edge.9
  - @memberjunction/record-preview-core@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- 0aa0fa3: Replace `dhtmlx-gantt` (`GPL-2.0`) completely with a 100% MJ-owned pure L0/L1A `<mj-gantt-chart>` component powered by `@memberjunction/display-core`. Adds virtualized split-pane WBS treegrid, deterministic CPM critical path highlighting, summary brackets, diamond milestones, baselines with variance badges, `FS`/`SS`/`FF`/`SF` Bezier dependency arrows, Today marker, working calendar shading, resource load / over-allocation strip, cancelable `MJCancellableEventArgs` lifecycle events, full keyboard editing equivalents, ARIA treegrid + screen-reader schedule table alternative, SVG/PNG/CSV/JSON export, and semantic `--mj-*` design tokens. Migrates `@memberjunction/ng-tasks` to `<mj-gantt-chart>` and drops `dhtmlx-gantt` from `MJExplorer` and `ng-explorer-app`.
- a9aeb09: Share record preview rendering, positioning, hover intent and Quick Edit between Angular and React. Add a disconnected interactive preview to the React display showcase.
- 7d98275: Migrate all 102 legacy `mjUILayer` declarations (`runtime`, `widgets`, `surface`, `shell`) to the canonical `L0`–`L5` framework-suffix taxonomy (`L0`, `L1`, `L1A`, `L1R`, `L1RN`, `L2`, `L2A`, `L3`, `L3A`, `L4A`, `L5A`, `L5R`) based on an explicit dependency and source-import audit (`scripts/audit-ui-layers.mjs` + `plans/archive/UI_LAYER_MIGRATION_TABLE.md`). Adds per-subpath `mjUILayerExports` to `@memberjunction/ui-primitives-core` and updates `UI_LAYERING_GUIDE.md`, `CLAUDE.md`, `AGENTS.md`, and Angular nested guides.
- Updated dependencies [d0ba4d4]
- Updated dependencies [d7b364c]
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
- Updated dependencies [49c01cc]
- Updated dependencies [799945f]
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
- Updated dependencies [e1a822c]
- Updated dependencies [f185101]
- Updated dependencies [c80bb55]
- Updated dependencies [e46f23a]
- Updated dependencies [f6f497a]
- Updated dependencies [6588fbe]
- Updated dependencies [c83d105]
- Updated dependencies [bdff0b8]
- Updated dependencies [53de261]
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
- Updated dependencies [563ea6b]
- Updated dependencies [302ac42]
- Updated dependencies [45b5871]
- Updated dependencies [7f52fcb]
- Updated dependencies [09aa2ec]
- Updated dependencies [f226e57]
- Updated dependencies [75fc4f7]
- Updated dependencies [07f701b]
- Updated dependencies [e7e0848]
- Updated dependencies [ab6c3ca]
- Updated dependencies [b3db50e]
- Updated dependencies [ce90e62]
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [4a01865]
- Updated dependencies [27113b0]
- Updated dependencies [eb9c69d]
- Updated dependencies [8d4c404]
- Updated dependencies [326b44a]
- Updated dependencies [9be51bb]
- Updated dependencies [cd5a96a]
- Updated dependencies [cab949c]
- Updated dependencies [788fd55]
- Updated dependencies [cc3d62a]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [fd45e9d]
- Updated dependencies [64b76a9]
- Updated dependencies [247b8ba]
- Updated dependencies [77e8490]
- Updated dependencies [e0e6006]
- Updated dependencies [5460078]
- Updated dependencies [5695bf3]
- Updated dependencies [0f43caf]
- Updated dependencies [b801051]
- Updated dependencies [a7c4ce5]
- Updated dependencies [9400d64]
- Updated dependencies [c0e888f]
- Updated dependencies [8e603d2]
- Updated dependencies [02ec209]
- Updated dependencies [9b5b044]
- Updated dependencies [05c4a9f]
- Updated dependencies [a9aeb09]
- Updated dependencies [be9072d]
- Updated dependencies [e0b6b7c]
- Updated dependencies [926bf36]
- Updated dependencies [86708c2]
- Updated dependencies [d3afc3d]
- Updated dependencies [7d98275]
- Updated dependencies [617a495]
- Updated dependencies [e041051]
- Updated dependencies [311ef47]
- Updated dependencies [22a2db3]
- Updated dependencies [12b5ca7]
  - @memberjunction/ai-core-plus@6.3.0-edge.8
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/core-entities@6.3.0-edge.8
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/ng-bootstrap@6.3.0-edge.8
  - @memberjunction/ng-base-types@6.3.0-edge.8
  - @memberjunction/ng-conversations@6.3.0-edge.8
  - @memberjunction/ng-auth-services@6.3.0-edge.8
  - @memberjunction/ng-explorer-core@6.3.0-edge.8
  - @memberjunction/ng-base-application@6.3.0-edge.8
  - @memberjunction/ng-shared@6.3.0-edge.8
  - @memberjunction/ui-primitives-core@6.3.0-edge.8
  - @memberjunction/tours-runtime@6.3.0-edge.8
  - @memberjunction/record-preview-core@6.3.0-edge.8
  - @memberjunction/ng-ui-components@6.3.0-edge.8
  - @memberjunction/ng-shared-generic@6.3.0-edge.8
  - @memberjunction/ng-workspace-initializer@6.3.0-edge.8
  - @memberjunction/ng-agent-client@6.3.0-edge.8
  - @memberjunction/ng-explorer-service-worker@6.3.0-edge.8
  - @memberjunction/ng-feedback@6.3.0-edge.8
  - @memberjunction/ng-notifications@6.3.0-edge.8
  - @memberjunction/ng-public-host@6.3.0-edge.8
  - @memberjunction/ng-realtime-channels@6.3.0-edge.8
  - @memberjunction/ai-agent-client@6.3.0-edge.8
  - @memberjunction/theme-engine@6.3.0-edge.8

## 6.3.0-edge.7

### Minor Changes

- bdedecb: Add the Guided Tours framework primitive (Phases 0–3) and extract `@memberjunction/graph` as a standalone zero-dependency graph engine.
  - **`@memberjunction/graph`**: Extract generic DAG/state-machine traversal (`IGraphRepository`, `FindEligibleNodes`, `EvaluateOutgoingEdges`, `IsJoinSatisfied`, `DetectCycle`), topological/reachability/dominator algorithms, and pure Sugiyama layered layout (`LayoutGraphNodes`, `RankGraphNodes`, `GraphLayoutBounds`) from `@memberjunction/ai-core-plus` into a standalone L0 package shared by Flow agents, TaskGraph, and Guided Tours.
  - **Guided Tours schema, JSONTypes & Remote Operations**: Add the 14-table Guided Tours schema (`Tour`, `TourVersion`, `TourStep`, `TourStepPath`, `TourStepType`, `TourTrigger`, `TourPrerequisite`, `TourSurface`, `TourSurfaceTour`, `LearningPath`, `LearningPathTour`, `TourRun`, `TourRunStep`, `TourOverride`), strongly typed `Configuration` / `Anchor` / `Completion` / `Goal` / `Prepare` / `LaunchPolicy` / `Definition` `JSONType` interfaces, and 5 `Tours.*` Remote Operations (`RecordEvents`, `EvaluatePredicates`, `GetSurfaceTours`, `ClaimGuestRuns`, `PublishTour`).
  - **`@memberjunction/tours-runtime` & `TourEngine`**: Add the pure TypeScript `TourSession` runtime with pluggable step logic (`Spotlight`, `Action`, `Modal`, `Banner`, `Beacon`, `Choice`, `Media`, `AskAgent`, `EmbeddedComponent`), 13 anchor strategies, 10 completion checks, 7 smart triggers, eligibility & interruption-budget chain, `Visual` / `Verify` / `Recorder` directors, `TourAgentToolkit`, and `TourEngine` client metadata/progress cache with optimistic run overlays.
  - **`@memberjunction/ng-tours` & `<mj-tour-host>` web element**: Add Light DOM tour overlays isolated via `@layer mj-tours-defaults` + `mjt-` classes + `--mj-z-tour-*` tokens, SVG `evenodd` spotlight cutout, `SiblingInertManager` / `TourFocusManager` (including `ArrowLeft`/`ArrowRight` navigation), runtime `ComponentSpec` interactive steps (`<mj-react-component>`), and a two-stage standalone `<mj-tour-host>` custom element (`mj-tours.js` shell + lazy `mj-tours-session.js` + split step chunks).
  - **`@memberjunction/tours-server` & shared embed sessions**: Add `MJTourEntityServer` / `MJTourStepEntityServer` / `MJTourVersionEntityServer` immutability & canonical SHA-256 snapshotting, server predicates, Remote Operations (with automatic initial v1 snapshotting on first run and `UI`-role ownership enforcement), Actions, `TourSurface` (`ts_*`) guest session support in `WidgetSessionService` with RV4 guest-to-user claim and RV5 erasure, 36 core shipped tours (155 steps), 2 interactive `ComponentSpec` tour widgets, 11 learning paths, and deterministic server integration bundle `IT244` (`guided-tours`).
  - **MJ Explorer, Tour Studio, Embedded Sage (`Chrome="bar"`) & `tour-anchors` check**: Integrate `ExplorerTourHost`, shell User Menu Tours & Learning Paths launcher, Omnibar tour search & `"how do I"` signal, 4-tab `TourStudioDashboard`, compact `Chrome="bar"` mode on `<mj-realtime-session-overlay>` & `<mj-realtime-widget>` gated behind `Tours.SageVoiceGuide.Enabled` (default `false`), headless `TourChannel` driving verbs (`highlight`, `selectChoice`, `advanceStep`, `goBack`, `demonstrateStep`) with a 3-tier safety gate, `FormAnchorNavigator`, and the `tour-anchors` static standards check.

### Patch Changes

- 735d927: Polish MJExplorer responsive mobile/tablet UX and PWA support while preserving the full responsive Explorer shell (ADR-7):
  - Add PWA web app manifest, neutral MemberJunction 192px/512px PNG icons, `viewport-fit=cover`, `theme-color`, and `env(safe-area-inset-*)` spacing across shell header, mobile drawer, app launcher, filter sheet, login theme toggle, and chat overlay.
  - Raise mobile (`<= 768px`) header and login interactive touch targets to `>= 44×44px` with zero horizontal overflow.
  - Fix search input border overflow on narrow phone viewports (`<= 430px`), fix raw lowercase route slug display in Data Explorer headers, add safe-area FAB clearance to prevent corner-badge overlap, and unify inconsistent `700px` breakpoints to `768px`.
  - Default `ng-entity-viewer` to Card view on phone viewports (`<= 768px`) when no view mode was explicitly chosen while preserving explicit user switches back to Grid view, and add responsive `@media (max-width: 768px)` rules across remaining Explorer dashboards using MJ semantic design tokens.
  - Resolve the `<mj-card>` selector collision between `@memberjunction/ng-ui-components` and `@memberjunction/ui-primitives-core` by renaming the expandable grid card selector to `<mj-grid-card>`, delegating base surface/ARIA state to `ComputeCardProps`, and removing the `:has(> .mj-card)` CSS hack.
- 38d7d9e: Unify MemberJunction Desktop and MJ Explorer under Option C (Hybrid Dual-Mode):
  - **MJServer:** Expose optional, validated `ExplorerUrl` / `explorerUrl` from `MJ_EXPLORER_URL` in `GET /auth/login-screen` and `GET /client-version-policy`.
  - **DesktopApp:** Add `WorkspaceRegistry` with per-workspace isolated session partitions (`persist:ws-<hash>`), dynamic per-window origin allowlists, navigation lockdown (`setWindowOpenHandler`, `will-navigate`), `offline.html` fallback on load failures, `1500ms` handshake fallback titlebar for older Explorers, generalized `Shell.TearOffUrl` sharing the workspace `SharedWorker`, Explorer-native OS menu & context menu, macOS `TrafficLightPosition` + Windows/Linux `titleBarOverlay` theme sync, `mj://open/<webPath>` deep links, multi-display clamped window bounds, multi-workspace connect screen, and optional `MJ_DESKTOP_BUNDLED_EXPLORER_DIR` packaging hook. Retire the divergent custom workspace renderer (`desktop-workspace`, `desktop-titlebar`, `class-registrations.ts`) and 21 redundant workspace dependencies, reducing `dist/renderer` from 136 MB to 17 MB.
  - **ng-auth-services:** Extend the optional desktop bridge contract and add `DesktopKeychainAuthService` for OIDC/PKCE OS Keychain (`safeStorage`) vs. isolated session-partition auth strategy.
  - **ng-explorer-core & ng-explorer-app:** Wire `DesktopShellIntegrationService` and new `DesktopCompanionSyncService` into `ShellComponent` (draggable unified header with platform insets, native update-ready pill, deep links, menu actions, tear-off window mode, companion sync, and `BaseUserMenu` workspace items), and suppress web Service Worker update toasts when hosted inside Electron.

- 0d93e87: Harden Guided Tours Sage Voice Guide startup narration, branching context, prompt precedence, accessibility, and overlay UX:
  - **`@memberjunction/ai-agents`**: Pass `hasActiveTour` (`AppContext.ActiveTour`) through `RealtimeClientSessionService` → `BuildRealtimeAgentFraming` → `co-agent-identity-framing.template.md` with mid-session conditional framing on both branches so active Guided Tours defer to `Tour` channel verbs instead of triggering ScreenShare, and resume normal conversation once the tour ends.
  - **`@memberjunction/realtime-runtime`**: Queue the latest channel `RequestSpokenResponse` fired before the realtime control channel reaches `listening`/`isSessionLive()`, clear pre-live queued prompts on `CancelActiveResponse()`, propagate `Error` as a fallback alongside `ErrorMessage` on failed surface client tool results, add `BaseRealtimeChannelClient.OnControlChannelLive()`, `ResetPerceptionBaseline()`, and `SyncPerceptionBaseline()`, and invoke `OnControlChannelLive()` right after `flushChannelCatalogNote()` and before `flushPendingChannelSpokenResponse()`.
  - **`@memberjunction/tours-runtime` & `@memberjunction/ng-tours`**: Add `TourSession.GetOutgoingSteps()`, add host-delegated `TourAgentToolkitOptions.StartTour` (without inheriting stale prior director tokens), propagate `ErrorMessage` / `ConfirmationPrompt` + actionable tour/anchor hints on `TourAgentToolkit` failures, default omitted `TourHighlight` `AnchorKey` to the active step's anchor (with camelCase param tolerance), surface `AnchorKey`, `StepBody`, `StepType`, `CanGoBack`, `IsLastStep`, authored `Choices`, and `OutgoingSteps` on `TourRealtimeBridge`, add focus-preserving `VoiceGuideConnecting` (`aria-disabled`/`aria-busy`) state on `TourVoiceDockComponent`, use `role="group"` on `ModalStepRenderer`'s toggle-button mode selector (WCAG 4.1.2) and preserve pre-existing voice calls when continuing in Self-Paced mode, exclude `mj-chat-agents-overlay` from `SiblingInertManager`, and allow modal `Tab` focus inside expanded realtime/chat overlays (WCAG 2.1.2).
  - **`@memberjunction/ng-conversations` (`TourChannel`, `ClientContextChannel` & `ChatAgentsOverlayComponent`)**: Flush fresh `TourChannel` state snapshots on `OnControlChannelLive()` and before user-initiated step-narration / tour-end spoken prompts; wrap `demonstrateStep` alongside `advanceStep` / `goBack` / `goToStep` / `selectChoice` in agent-navigation tracking so step transitions attribute to `'agent'` without cancelling speech or firing duplicate turns; sync perception baseline and tag `TourChannel` verb results with `__mj_scheduling: 'WHEN_IDLE'` (hoisted cleanly by `ClientContextChannel`) so Gemini Live 1 finishes transition speech without mid-sentence interruption; align `TourChannel` instructions and choice hints to exact camelCase verb params (`choiceKey`, `stepKey`, `anchorKey`); make `highlight` `anchorKey` optional with active-step anchor fallback and `Visible anchors:` hints; allow `activeStep` schema type `['object', 'null']` so tour-end snapshots validate cleanly; cancel stale speech on manual step changes/dismiss; frame `VoiceScript` cleanly after completion acknowledgements; and add `SuppressLiveCallPill` + visibility-guarded `ExpandOverlayRequested$` handling on `ChatAgentsOverlayComponent`.
  - **`@memberjunction/ng-explorer-core` & `@memberjunction/ng-explorer-app`**: Route agent-invoked `StartTour` through `ExplorerTourHost.StartTour()` so voice-started tours mount visibly on `<mj-tour-host>` in `Voice` mode while a call is active, scope tour-replacement suppression by replaced `RunID`, preserve active tour-launched voice calls (and suppress spurious dismiss toasts) when switching tours while cleaning up non-agent failed switches, coalesce/deduplicate rapid duplicate `StartTour` calls, wire `VoiceGuideConnecting$`, surface clear mic/connection error copy (`NotAllowedError`, `NotFoundError`, `NotReadableError`), sync pre-mint `AppContextSnapshot.ActiveTour` (waiting for any in-flight step transition before launching voice), wire `ConversationBridgeService.RequestExpandOverlay()` on Expand, sync external realtime teardown back to `Visual` guide mode, handle mid-connect cancel & post-completion ownership handoff on tour-launched voice sessions, skip inactive/Realtime-type fallback agents, gate `Show me` on demonstrable steps, refresh `TourVoiceGuideAvailable`, and bind `SuppressLiveCallPill` from a single `ngOnInit` `VoiceGuideActive$` subscription.

- 3c97651: Restore PostgreSQL runtime role schema/view/table grants and Open App schema grants, preserve action approval status during metadata sync pushes and repair PostgreSQL runtime action seed code, replay offline Redis invalidations on reconnect with bounded tracking and surgical connected-error retries, forward `MJAPI_URI` in `StartExplorer()` and make `MJEnvironmentConfig.AUTH_TYPE` optional, forward full PostgreSQL SSL config in `PostgreSQLCodeGenProvider.SetupDataSource`, and emit `MJWorkLogger` info/warn output in production.
- 7724bcc: Support bare-root (`/`) hostname-to-public-page routing in `TryStartPublicPage` and `StartExplorer` via optional `HostnameRoutes` and `HasCachedSession` options. On a routed hostname, `PublicPageContext.StartSignIn()` opens `/?signin=1` so sign-in never loops back to `/p/<slug>`, OAuth callbacks are left at the root, and a route's optional `AppPath` sends a `?signin=1` or cached-session root visit to that Explorer path.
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
- Updated dependencies [d0bb415]
- Updated dependencies [ab2d896]
- Updated dependencies [1e799b1]
- Updated dependencies [80eec02]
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
- Updated dependencies [186da38]
- Updated dependencies [1056b62]
- Updated dependencies [6856ece]
- Updated dependencies [e75317f]
- Updated dependencies [44f9588]
- Updated dependencies [6365e92]
- Updated dependencies [c4d4cf1]
- Updated dependencies [2512dbb]
- Updated dependencies [fd477ef]
- Updated dependencies [93c5def]
- Updated dependencies [cefd3c7]
- Updated dependencies [7a6fce5]
- Updated dependencies [7416ce8]
- Updated dependencies [66f3be5]
- Updated dependencies [19cfc3a]
- Updated dependencies [add8582]
- Updated dependencies [c022714]
- Updated dependencies [9289779]
- Updated dependencies [c514159]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [bdedecb]
- Updated dependencies [0d93e87]
- Updated dependencies [f1a0831]
- Updated dependencies
- Updated dependencies [8b60706]
- Updated dependencies [3c97651]
- Updated dependencies [aaa781e]
- Updated dependencies [a8a7f80]
- Updated dependencies [a6f9b2d]
- Updated dependencies [7724bcc]
- Updated dependencies [0f27f10]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [f64e92d]
- Updated dependencies [5b7ece6]
- Updated dependencies [e2c3f43]
- Updated dependencies [93be090]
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
  - @memberjunction/ng-base-application@6.3.0-edge.7
  - @memberjunction/ng-ui-components@6.3.0-edge.7
  - @memberjunction/ng-bootstrap@6.3.0-edge.7
  - @memberjunction/ng-explorer-core@6.3.0-edge.7
  - @memberjunction/ng-shared@6.3.0-edge.7
  - @memberjunction/ai-core-plus@6.3.0-edge.7
  - @memberjunction/ng-conversations@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/ng-notifications@6.3.0-edge.7
  - @memberjunction/ng-explorer-service-worker@6.3.0-edge.7
  - @memberjunction/ng-auth-services@6.3.0-edge.7
  - @memberjunction/tours-runtime@6.3.0-edge.7
  - @memberjunction/ng-shared-generic@6.3.0-edge.7
  - @memberjunction/ui-primitives-core@6.3.0-edge.7
  - @memberjunction/ng-public-host@6.3.0-edge.7
  - @memberjunction/ng-workspace-initializer@6.3.0-edge.7
  - @memberjunction/ai-agent-client@6.3.0-edge.7
  - @memberjunction/ng-base-types@6.3.0-edge.7
  - @memberjunction/ng-feedback@6.3.0-edge.7
  - @memberjunction/ng-realtime-channels@6.3.0-edge.7
  - @memberjunction/ng-agent-client@6.3.0-edge.7
  - @memberjunction/theme-engine@6.3.0-edge.7

## 6.3.0-edge.6

### Minor Changes

- 23a7a6c: Prefer Gemini Live 1 for automatic realtime voice calls when a Google credential is available. Keep existing agent preferences and avatar routing, and offer Gemini Live Duplex 1 in the voice model picker. Live 1 supports typed and spoken turns. Duplex 1 lets both speakers talk at once and supports camera or screen input, overlapping captions and asynchronous tool calls.

  Share realtime transcript and usage handling in AI Core. Keep Gemini Duplex and GPT Live event processing in separate browser-safe provider packages used by the browser and server drivers.

  Keep an active voice call accessible outside Chat with a movable timer. Expand opens the floating controls. Minimize preserves the call, and ending it restores the usual chat button. Users can also minimize the screen share preview while continuing to share.

  During guided tours, check the current MJ view at each stop and offer screen sharing once when the call supports it. The user chooses what to share.

  Let agents find and open saved views directly from Data Explorer Home, including pinned views. Ask for a choice when multiple accessible views share a name.

  While sharing the current Explorer tab in a supported browser, users can separately allow agent navigation, typing in search and filter fields, and scrolling. Control ends when revoked, when the tab is hidden, or when the share changes or ends.

- 4763f00: MJ Meet 2.0 redesign. Meet's tabs are now `Meetings` and `Library` (the Conversation Console and Operations resources stay registered for Contact Center / Telephony Operations).
  - `@memberjunction/livekit-room-core`: one local-timezone meeting timestamp formatter (`FormatMeetingTimestamp`, `FormatMeetingRange`, `FormatMeetingElapsed`), honest artifact readiness (`Video + Recap` / `Notes only` / `No recording`; replay only with playable media), AI co-host behavior presets (`On Cue` / `Silent Scribe` / `Co-Host` mapped onto turn-taking), a single overlay/drawer coordinator reducer, and the whiteboard↔meeting association convention.
  - `@memberjunction/ng-whiteboard` / `@memberjunction/ng-livekit-room`: full-bleed stage with a floating top bar, one dock, one coordinated right drawer (AI Memory / People & AI / Chat), an AI presence tile, Studio whiteboard mode, and `lkDrawerMemory` / `lkDrawerPeopleAi` / `lkMoreMenu` projection slots.
  - `@memberjunction/ng-mj-livekit-room`: the room binding drives the one overlay coordinator (`DispatchOverlay`), renders the real Invite People dialog (`InviteSender`), projects the AI Memory drawer (linked records, proposed actions, live notes) and People & AI (add agent with behavior + collapsible model/voice tuning, pause, tune, remove), explains recording availability (`RecordingAvailability`), forwards `ShowExplorerBack` / `ExplorerBackRequested` and `BehaviorMode`, and saves whiteboards linked to their `MeetingID`. Adds the green room, unified schedule/edit form, notes-only aware recap, and pure Meet Home row builders (`BuildMeetAgendaRows`, `BuildMeetMemoryRows`, `LoadMeetRecordingFlags`).
  - `@memberjunction/ng-base-application`: `MeetActiveSessionService` enforces single-call ownership: `RegisterSession(info, ownerToken, callbacks)` refuses a second owner, and `UpdateSession` / `SetImmersive` / `UnregisterSession` are no-ops for anyone but the owner (`ForceClearSession` on sign-out; `CreateMeetSessionOwnerToken` mints tokens). Also `ImmersiveModeActive$`, `ReturnToCall` (`RestoreCall` callback), and `AiAgentStatus` / `StageMode` on the snapshot. `StartSession` / `ClearSession` / `SetImmersiveModeActive` are replaced by the owner-scoped methods.
  - `@memberjunction/ng-ui-components`: `MJMenuTriggerDirective` exposes `IsOpen` and `Close()` so hosts can coordinate a menu with other overlays.
  - `@memberjunction/ng-realtime-media`: `<mj-media-controls>` emits `ShareMenuOpened` / `ShareMenuClosed` and offers `CloseShareMenu()`.
  - `@memberjunction/server` / `@memberjunction/graphql-dataprovider`: `StartMeeting` accepts optional `StartMeetingInput` (`AgentTurnMode` / `AgentTurnAddressing`, default `Active` / `Auto`); `UpdateMeeting` fails before removing agents when any participant save fails; recording-segment lookup failures propagate instead of reading as "no recording"; `StartLiveKitAgentRoomSession` returns the started bot's `AgentIdentity`.
  - `@memberjunction/ng-explorer-core` / `@memberjunction/ng-explorer-app`: immersive mode collapses the shell header and tab strip and suppresses the floating chat FAB during an on-screen call; the floating PiP is a compact audio-first pill (or compact video card); Meet Home has one launch bar (Start meeting → Green Room, Schedule, meeting code → Green Room), Today's Agenda and Recent Meeting Memory, a filterable Library, a schedule confirmation that never forces the Green Room, `← Explorer` minimize-to-PiP, and the post-call recap on leave.

  Reliability and honesty fixes:
  - `@memberjunction/core`: the Meet app's `Library` nav item now uses its own `MeetLibraryResource` driver class (`metadata/applications/.meet-application.json`).
  - `@memberjunction/server` / `@memberjunction/graphql-dataprovider`: `UpdateMeetingInput.RemoveAgentIDs` removes a replaced or cleared scheduled AI co-host; `CreateMeetingGuestInviteResult.EmailSent` reports whether the guest invite email was actually delivered.
  - `@memberjunction/ng-shared`: `NavigationService.ObserveTabActive(tabId)` and `FindNavItemByLabel` (with `LEGACY_NAV_ITEM_LABEL_ALIASES`, so saved `Meet Home` references land on `Meetings`).
  - `@memberjunction/livekit-room-core`: one exclusive overlay surface (`ReturnDrawer` restores the displaced drawer), `MJ_WHITEBOARD_ARTIFACT_TYPE_ID` + `IsWhiteboardArtifactForMeeting`, `CheckWallClockInTimeZone` (DST gap/overlap), `ResolveMeetPublicBaseUrl`, a `recording` error kind, and the honest `Voice muted` presence status.
  - `@memberjunction/ng-livekit-room` / `@memberjunction/ng-whiteboard`: `ShortcutsActive` (background/minimized rooms ignore Space/M/V and release push-to-talk on minimize, tab switch, blur and destroy), a room-owned `WhiteboardState` that survives Stage ↔ Whiteboard, `WhiteboardDirty`, local agent voice muting (`Muted` on participant audio, Silent Scribe muted), a single People & AI roster (`ProjectedAgentKeys`), floating top bar/dock and a full-width drawer sheet under 768px, token-only colours and a contrast-safe AI badge.
  - `@memberjunction/ng-mj-livekit-room`: no fake success — approval requires an executor's acknowledgement, the recap's Ask box requires an `AskAgentHandler`; inline agent Tune with a real restart; recording stop/pause resolves the server's active egress and never disconnects on failure; debounced whiteboard auto-save into one artifact with a flush before leave/end; invite dialog stale-match guard and honest delivery states; playable-only recap media with lookup-error and `loadedmetadata` autoplay; `Transcript Highlights` labelling; Library rows open board/chat-only meetings; schedule form agent reconciliation, DST validation and timer cleanup.
  - `@memberjunction/ng-explorer-core` / `@memberjunction/ng-base-application`: an immutable connected-call snapshot (`ConnectedCall`) so browsing never retargets the live room, join-attempt cancellation, unused instant meetings ended on abandonment, foreground-gated shortcuts, `MeetLibraryResource`, exact-tab PiP Return (`SourceTabId`), Green Room invite, `phase=schedule&meetingId` edit deep links, absolute shared links, `.ics` kept after edits, a real proposed-action executor (`MJ: Tasks`) and recap Ask handler.

- 303c70b: Add instant Meet Now rooms, unauthenticated standalone `/meet/:code` and Magic Link external guest routes backed by `GuestMeetingResolver` with fail-closed pre-JWT Waiting Room admission, dual-key passcode rate limiting, Host/Co-Host moderation controls, blocking Recording Consent modal and chime, and native SQL Server + PostgreSQL Row-Level Security filters across Meeting, MeetingParticipant, and MeetingWaitingRoomEntry.

### Patch Changes

- 77c7987: Share Explorer's client tool dispatcher across chat and realtime. Standard widgets expose scoped navigation and inspection through ComponentUI. Realtime screen and camera indicators follow frame delivery, and shared input requires a live, verified grant. Fix realtime test loading in the xAI and ElevenLabs packages.
- Updated dependencies [12e668d]
- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [849fbd7]
- Updated dependencies [9bbe710]
- Updated dependencies [9455f9c]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [4763f00]
- Updated dependencies [59fd3ff]
- Updated dependencies [f0507b7]
- Updated dependencies [e3eb91a]
- Updated dependencies [303c70b]
- Updated dependencies [a049ffd]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [eaa1a53]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [bcdf4ca]
- Updated dependencies [77e695f]
- Updated dependencies [efc5416]
- Updated dependencies [7764e64]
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
- Updated dependencies [2799136]
  - @memberjunction/ng-conversations@6.3.0-edge.6
  - @memberjunction/core@6.3.0-edge.6
  - @memberjunction/core-entities@6.3.0-edge.6
  - @memberjunction/theme-engine@6.3.0-edge.6
  - @memberjunction/ai-core-plus@6.3.0-edge.6
  - @memberjunction/ng-explorer-core@6.3.0-edge.6
  - @memberjunction/ng-bootstrap@6.3.0-edge.6
  - @memberjunction/ng-shared@6.3.0-edge.6
  - @memberjunction/ng-base-application@6.3.0-edge.6
  - @memberjunction/ng-ui-components@6.3.0-edge.6
  - @memberjunction/ng-public-host@6.3.0-edge.6
  - @memberjunction/ng-notifications@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/ai-agent-client@6.3.0-edge.6
  - @memberjunction/ng-agent-client@6.3.0-edge.6
  - @memberjunction/ui-primitives-core@6.3.0-edge.6
  - @memberjunction/ng-workspace-initializer@6.3.0-edge.6
  - @memberjunction/ng-auth-services@6.3.0-edge.6
  - @memberjunction/ng-base-types@6.3.0-edge.6
  - @memberjunction/ng-feedback@6.3.0-edge.6
  - @memberjunction/ng-realtime-channels@6.3.0-edge.6
  - @memberjunction/ng-shared-generic@6.3.0-edge.6
  - @memberjunction/ng-explorer-service-worker@6.3.0-edge.6

## 6.3.0-edge.5

### Minor Changes

- 20fe755: Final UX polish, bug-fix, and platform integration pass for Data Explorer, User Views, Query SQL composition, and agent notifications:
  - Fixed field comments popover mounting in `RichRecordInspectorDrawerComponent` (read-only & Quick Edit), upgraded Summary fields to collapsible Form-Section grouping, and fixed URL `record` / `recordId` drawer restoration on browser refresh (`ViewWorkspaceComponent`, `DataExplorer`, `UserViewResource`).
  - Fixed `ViewTypeSwitcherComponent` dropdown overlay stacking (`position: fixed`, viewport-clamped z-index above grid toolbar) and unified AG Grid sort indicator restoration with header-click sort state.
  - Added `ResolveSmartViewDefaults` (with optional `EntityInfo.Configuration.viewing` JSON hints) in `@memberjunction/viewing-core`, upgraded all view property-sheet dropdowns to searchable `<mj-dropdown [Filterable]="true">`, and added interactive `<mj-entity-data-grid>` drill-down with "Open as Grid Filter" and persisted state to Chart and Pivot renderers.
  - Evolved `<mj-ai-filter-bar>` into the LLM-powered "Just Ask" View AI Bar routing every request through `AIPromptRunner` (`Smart Filter Generation` with `Gemini 3.5 Flash-Lite` & `GPT-OSS-120B (Cerebras)`) with context-aware current view state, additive/subtractive column mutations (`AddColumns`/`RemoveColumns`), `ClearFilter`, `OrderBy`, `ViewTypeName`, `GroupByField`, strict deterministic FLS & SQL injection validation (zero natural-language regex parsing), per-entity `UserInfoEngine` prompt history popover (last 20 prompts), and a translucent view-updating canvas overlay.
  - Wired `User Views` sharing into the unified `CreateShareNotification` pipeline (`MJ: User Notifications` + `/resource/view/:viewId`), extended `DataArtifactViewerComponent` to render `userViewId` Data artifacts inline live via `<mj-entity-viewer>`, and updated Query Builder prompts accordingly.
  - Added unified reusable `<mj-query-sql-viewer>` (`@memberjunction/ng-query-viewer`) with clickable parameterized `{{query:"..."}}` inline nested inspection and record navigation across Data/Query Artifact SQL tabs, Query Info Panel, Query Browser, and Query Form.
  - Fixed duplicate agent-completion toast notifications (UUID-normalized `dedupeKey`, case-insensitive `ShouldSuppressToast`) and wired toast click-through navigation back to the exact Chat conversation.
  - Fixed Query Builder live inline View artifacts by adding `userViewId`, `userViewEntityName`, `userViewExtraFilter`, and `userViewType` to `PayloadSelfWritePaths` and validation schema and updating the prompt example with required `plan` + `newElements`, decluttered `UserViewResource` toolbar (`Pin to Home` / `Add to Dashboard`), and fixed `ResourcePermissionsComponent` `OnPush` change detection (`markForCheck()` in `ngAfterViewInit`) when hosted inside `ViewSharingPanelComponent`.

### Patch Changes

- c6adc78: Fix the login picker needing two clicks to switch provider (MJ #7633). `AuthProviderCatalog.Resolve()` is now a pure read, so the preload and `AuthServicesModule.ForRoot()` get the same answer on one page load. The new `AuthProviderCatalog.SettleStoredState()` consumes the one-shot auto-login request once, in `ForRoot`.
- Updated dependencies [d1ee189]
- Updated dependencies [0d6674c]
- Updated dependencies [cdbe74b]
- Updated dependencies [7bb2acf]
- Updated dependencies [c3d8b49]
- Updated dependencies [8d98e72]
- Updated dependencies [583550d]
- Updated dependencies [8bd7a1d]
- Updated dependencies [0dff249]
- Updated dependencies [1084584]
- Updated dependencies [ae85973]
- Updated dependencies [4138979]
- Updated dependencies [8032d59]
- Updated dependencies [dfbd950]
- Updated dependencies [c6adc78]
- Updated dependencies [66f2ee0]
- Updated dependencies [26f4e93]
- Updated dependencies [b2d3c8e]
- Updated dependencies [f1a1e37]
- Updated dependencies [a49cb28]
- Updated dependencies [57852d7]
- Updated dependencies [deac234]
- Updated dependencies [1ec9030]
- Updated dependencies [ff4f26e]
- Updated dependencies [30e7f45]
- Updated dependencies [c61bb75]
- Updated dependencies [7ef1ce4]
- Updated dependencies [f683a69]
- Updated dependencies [e8ca954]
- Updated dependencies [e566359]
- Updated dependencies [f06203a]
- Updated dependencies [d445f8c]
- Updated dependencies [7ba0ca6]
- Updated dependencies [c72a3e3]
- Updated dependencies [8ac2001]
- Updated dependencies [3d22d7c]
- Updated dependencies [5623123]
- Updated dependencies [ed2e38b]
- Updated dependencies [529da2b]
- Updated dependencies [57852d7]
- Updated dependencies [20fe755]
- Updated dependencies [57852d7]
- Updated dependencies [8894a30]
  - @memberjunction/core@6.3.0-edge.5
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/core-entities@6.3.0-edge.5
  - @memberjunction/ng-explorer-core@6.3.0-edge.5
  - @memberjunction/ng-bootstrap@6.3.0-edge.5
  - @memberjunction/ui-primitives-core@6.3.0-edge.5
  - @memberjunction/ng-ui-components@6.3.0-edge.5
  - @memberjunction/ng-shared@6.3.0-edge.5
  - @memberjunction/ng-conversations@6.3.0-edge.5
  - @memberjunction/ng-auth-services@6.3.0-edge.5
  - @memberjunction/ai-core-plus@6.3.0-edge.5
  - @memberjunction/ng-notifications@6.3.0-edge.5
  - @memberjunction/ai-agent-client@6.3.0-edge.5
  - @memberjunction/ng-base-application@6.3.0-edge.5
  - @memberjunction/ng-workspace-initializer@6.3.0-edge.5
  - @memberjunction/ng-base-types@6.3.0-edge.5
  - @memberjunction/ng-feedback@6.3.0-edge.5
  - @memberjunction/ng-realtime-channels@6.3.0-edge.5
  - @memberjunction/ng-shared-generic@6.3.0-edge.5
  - @memberjunction/ng-agent-client@6.3.0-edge.5
  - @memberjunction/ng-explorer-service-worker@6.3.0-edge.5
  - @memberjunction/ng-public-host@6.3.0-edge.5
  - @memberjunction/theme-engine@6.3.0-edge.5

## 6.3.0-edge.4

### Patch Changes

- d0fb2e8: Filled `mjButton` labels, and solid status badges and chips, now pass WCAG AA (4.5:1) in both themes at rest, hover and press (MJ#3372). New tokens `--mj-status-on-success`, `--mj-status-on-error` and `--mj-status-on-info` are near-black in both themes, like the existing `--mj-status-on-warning`. They replace `--mj-text-inverse` and literal `white` labels on solid `--mj-status-*` fills; together with brand fills that had a literal white label, 140 rules now use their fill's own on-color. `--mj-brand-on-primary` is now near-black in dark mode, because the dark primary fill gets lighter on hover and press. New `--mj-status-{success,warning,error}-hover` fills make status buttons lighter on hover; 29 hover and press rules that darkened a fill under its label now use the paired hover fill. The stock press no longer composites through `opacity: .9`. ThemeEngine's contrast report checks every button label at 4.5:1 instead of 3:1. A new `check:on-color-pairing` gate rejects a label that is not paired with its solid status or brand fill, in CSS, SCSS, TS styles and `.html` inline styles, including `-hover` fills, gradients and `var()` fallbacks, and a hover that darkens a brand or status fill with `color-mix(..., black)`. Skill chips with a custom color (composer and saved messages) now pick a white or near-black label from the fill's luminance through the new ThemeEngine helper `ReadableLabelOnFill` and `ResolveSkillChipColors` in `ng-composer`. The `MJDialogService` danger button has a hover fill. `BuildContrastReport` skips the new pairs when a partial token map does not carry them, instead of throwing.
- 1ed73ce: Compare `@memberjunction/ui-primitives-core` dependency version against `package.json`'s own `version` in `explorer-app.test.ts` instead of a hardcoded `6.3.0-edge.2` string so version bumps on `next` do not break the unit test.
- 5e825ad: Shell: the header app buttons (apps placed by `TopNavLocation`) no longer follow the app switcher. A new `ShellChromeFlags.navBarApps` flag, and a matching `showNavBarApps` in the chrome policy service's role rules and user preferences, gate them on their own. Hiding the switcher through a host policy, a role rule, a user preference or `Shell.AppSwitcher.Enabled` keeps the buttons again, as before 6.3.0-edge.2. Restricted participants still get neither by default; a role rule that grants them the switcher must also set `showNavBarApps` to show them the buttons.
- bf49056: Make `packages/Angular/Generic/shared/src/lib/_tokens.scss` the single source of truth for design tokens by moving the 21 missing tokens (`--mj-control-height-xs`, `--mj-icon-size-{xs..xl}`, and `--mj-tone-{neutral,success,warning,error,info}-{bg,text,border}`) into `_tokens.scss` (leaving `--mj-font-family-display` intentionally unset at `:root` — dropping it from `MJ_TOKENS_LIGHT` and the `MJDesignTokenName` union — so container-scoped `--mj-font-family` overrides work), compiling `packages/UI/primitives-core/styles/tokens.css` deterministically from `_tokens.scss` inside `@layer foundation` with Gate G2 drift verification (light status borders now align with Explorer's 500 step and dark status backgrounds with 15% tints), switching `.mj-badge-solid` text to `--mj-text-inverse` and stepping light `--mj-status-{success,warning}-text` to the 800 step (in lockstep with `@memberjunction/theme-engine`) so solid badges and selected-surface status text clear WCAG AA in both light and dark themes, and adding `foundation` to the `@layer` declaration in `@memberjunction/ng-explorer-app` `styles.scss`.
- Updated dependencies [ec563e0]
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
- Updated dependencies [a49ca77]
- Updated dependencies [bed927d]
- Updated dependencies [de214d8]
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
- Updated dependencies [2226ab6]
- Updated dependencies [eb9ec88]
- Updated dependencies [480934f]
- Updated dependencies [f1087c9]
- Updated dependencies [c42ab64]
- Updated dependencies [1cab9bb]
- Updated dependencies [145b3d3]
- Updated dependencies [5dbb9bf]
- Updated dependencies [d0fb2e8]
- Updated dependencies [e384333]
- Updated dependencies [b122654]
- Updated dependencies [bdd16a9]
- Updated dependencies [d764d60]
- Updated dependencies [5553c61]
- Updated dependencies [87241a9]
- Updated dependencies [ca83408]
- Updated dependencies [c1d4bf0]
- Updated dependencies [6c35549]
- Updated dependencies [b770f6c]
- Updated dependencies [7394157]
- Updated dependencies [8a333a1]
- Updated dependencies [6f3880c]
- Updated dependencies [99e9bbe]
- Updated dependencies [503a1b6]
- Updated dependencies [01848f5]
- Updated dependencies [aeef8d7]
- Updated dependencies [6009d7d]
- Updated dependencies [41f9a49]
- Updated dependencies [1aa7a89]
- Updated dependencies [31b3b9c]
- Updated dependencies [a337cd9]
- Updated dependencies [ed086a0]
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
- Updated dependencies [395ee43]
- Updated dependencies [cb62cb6]
- Updated dependencies [68b4778]
- Updated dependencies [0107be8]
- Updated dependencies [f0cea80]
- Updated dependencies [8755efd]
- Updated dependencies [b063e05]
- Updated dependencies [10e23d3]
- Updated dependencies [e7dcc1d]
- Updated dependencies [611f4a4]
- Updated dependencies [8d1a878]
- Updated dependencies [c8d0121]
- Updated dependencies [9745fa2]
- Updated dependencies [25291eb]
- Updated dependencies [8713092]
- Updated dependencies [272c84c]
- Updated dependencies [4c95973]
- Updated dependencies [29f39b5]
- Updated dependencies [569a39a]
- Updated dependencies [eed908a]
- Updated dependencies [4ba07bc]
- Updated dependencies [7f8082b]
- Updated dependencies [9fa8076]
- Updated dependencies [286b142]
- Updated dependencies [35eb436]
- Updated dependencies [aec9c43]
- Updated dependencies [0cea10e]
- Updated dependencies [36cec8a]
- Updated dependencies [7bb3e24]
- Updated dependencies [d2c20d6]
- Updated dependencies [33cdef4]
- Updated dependencies [f58e880]
- Updated dependencies [87c7784]
- Updated dependencies [7ae044e]
- Updated dependencies [b9cb4a1]
- Updated dependencies [b3f7d63]
- Updated dependencies [f4d0a03]
- Updated dependencies [5e825ad]
- Updated dependencies [bf49056]
- Updated dependencies [51ad63a]
- Updated dependencies [3ffb4e4]
- Updated dependencies [93c92f6]
- Updated dependencies [4abeff5]
  - @memberjunction/ng-explorer-core@6.3.0-edge.4
  - @memberjunction/core@6.3.0-edge.4
  - @memberjunction/ng-conversations@6.3.0-edge.4
  - @memberjunction/core-entities@6.3.0-edge.4
  - @memberjunction/ai-core-plus@6.3.0-edge.4
  - @memberjunction/ng-bootstrap@6.3.0-edge.4
  - @memberjunction/ng-ui-components@6.3.0-edge.4
  - @memberjunction/ng-shared-generic@6.3.0-edge.4
  - @memberjunction/theme-engine@6.3.0-edge.4
  - @memberjunction/ng-base-application@6.3.0-edge.4
  - @memberjunction/ui-primitives-core@6.3.0-edge.4
  - @memberjunction/ng-workspace-initializer@6.3.0-edge.4
  - @memberjunction/ai-agent-client@6.3.0-edge.4
  - @memberjunction/ng-shared@6.3.0-edge.4
  - @memberjunction/ng-auth-services@6.3.0-edge.4
  - @memberjunction/ng-base-types@6.3.0-edge.4
  - @memberjunction/ng-feedback@6.3.0-edge.4
  - @memberjunction/ng-notifications@6.3.0-edge.4
  - @memberjunction/ng-realtime-channels@6.3.0-edge.4
  - @memberjunction/ng-public-host@6.3.0-edge.4
  - @memberjunction/ng-explorer-service-worker@6.3.0-edge.4
  - @memberjunction/ng-agent-client@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- 59ab658: Deliver MJ UI Primitives Wave 1 (`badge`, `metric`, `card`, `stat-tile`, `icon`) across pure TypeScript core and all four rendering surfaces (Angular 21, Web React, ComponentSpec `props.primitives`, and DOM-free React Native), export deterministic cross-platform design tokens (`catalog/tokens.json` and `src/core/tokens.ts`), expand Gates G1–G7 with 100% core coverage and Playwright/axe-core verification, and declare `@layer reset, tokens, primitives, components, utilities;` in `@memberjunction/ng-explorer-app`.
- 35d99bb: Wire @memberjunction/ui-primitives-core tokens.css and primitives.css into @memberjunction/ng-explorer-app styles.scss under the Explorer @layer cascade, and add deterministic Vitest verification for omitted codeLanguage->jsx defaulting, props.primitives isolation, utilities.ops allowlist enforcement, and TSX/JSX coexistence in @memberjunction/ng-react.
- 44fb6a6: Wire real-time server-to-client UI notification push for all newly created `MJ: User Notifications` records and fix `BaseEngine.GetProviderInstance` wiping existing singleton observable registries.
  - Fix `BaseEngine.GetProviderInstance` (`@memberjunction/core`) to reuse the existing `BaseSingleton` instance instead of calling `new subclassConstructor()`, which previously re-ran `BaseEngine` field initializers on the existing singleton and wiped `_propertySubjects` / `_dataChange$` (orphaning `MJNotificationService.Notifications$` and `UserInfoEngine.UserApplications$` so the shell notification bell badge never updated). Add optional `bypassCache` parameter to `BaseEngine.RefreshItem` so push-triggered notification refreshes never race `CACHE_INVALIDATION`.
  - Add `UserNotificationPushBridge` in `@memberjunction/server` (registered during `serve()`) so every server-side `MJ: User Notifications` creation — including `NotificationEngine`, `UserRoutineDispatcherDriver` (including raw fallback), `NotificationManager`, share notifications, and `RunAIAgentResolver` — publishes a `type: 'notification', action: 'create'` event onto `PUSH_STATUS_UPDATES` with `sessionId: '*'` and `ownerUserId: notification.UserID`, reaching all open browser tabs of the recipient user across replicas while `StatusUpdatesFilter` strictly enforces per-user isolation. Remove duplicate single-tab manual publishes in `RunAIAgentResolver`.
  - Update `MJNotificationService` (`@memberjunction/ng-notifications`) to deduplicate pushed notifications by `notificationId` (and suppress echo duplicates when the current tab creates a notification), render immediate rich toasts for background `UserRoutine` and other server notifications while preserving interactive `agent-completion` deferral/deduplication, and expose `OnPushNotificationClick`.
  - Add `HandlePushNotificationToastClick` in `@memberjunction/ng-explorer-core` and wire `OnPushNotificationClick` in `MJExplorerAppComponent` (`@memberjunction/ng-explorer-app`) so clicking any live notification toast marks it read and navigates directly to its target (routine conversation, agent conversation, agent request, meeting, or resource).

- Updated dependencies [574531f]
- Updated dependencies [6f48f8e]
- Updated dependencies [a7b17a7]
- Updated dependencies [acb958e]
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
- Updated dependencies [ca9418e]
- Updated dependencies [f65b93e]
- Updated dependencies [0c36252]
- Updated dependencies [290aa17]
- Updated dependencies [a944b44]
- Updated dependencies [bd20bab]
- Updated dependencies [77de7d0]
- Updated dependencies [be86b49]
- Updated dependencies [5e2a660]
- Updated dependencies [839ee11]
- Updated dependencies [ab313db]
- Updated dependencies [f386d68]
- Updated dependencies [59ab658]
- Updated dependencies [e466bea]
- Updated dependencies [5f12dcd]
- Updated dependencies [70f63ab]
- Updated dependencies [b628e28]
- Updated dependencies [44fb6a6]
- Updated dependencies [71817de]
- Updated dependencies [c9251cb]
- Updated dependencies [7f9fcb8]
- Updated dependencies [497b754]
- Updated dependencies [619fbbd]
- Updated dependencies [005b4e6]
- Updated dependencies [09041a8]
  - @memberjunction/core-entities@6.3.0-edge.3
  - @memberjunction/ai-core-plus@6.3.0-edge.3
  - @memberjunction/ng-bootstrap@6.3.0-edge.3
  - @memberjunction/core@6.3.0-edge.3
  - @memberjunction/ng-shared@6.3.0-edge.3
  - @memberjunction/ng-explorer-core@6.3.0-edge.3
  - @memberjunction/ng-conversations@6.3.0-edge.3
  - @memberjunction/ng-notifications@6.3.0-edge.3
  - @memberjunction/ui-primitives-core@6.3.0-edge.3
  - @memberjunction/ng-explorer-service-worker@6.3.0-edge.3
  - @memberjunction/ng-base-application@6.3.0-edge.3
  - @memberjunction/ng-workspace-initializer@6.3.0-edge.3
  - @memberjunction/ng-base-types@6.3.0-edge.3
  - @memberjunction/ai-agent-client@6.3.0-edge.3
  - @memberjunction/ng-realtime-channels@6.3.0-edge.3
  - @memberjunction/ng-auth-services@6.3.0-edge.3
  - @memberjunction/ng-feedback@6.3.0-edge.3
  - @memberjunction/ng-agent-client@6.3.0-edge.3
  - @memberjunction/ng-public-host@6.3.0-edge.3
  - @memberjunction/theme-engine@6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- a87fe90: The artifact viewer header now has one Export menu in place of the PDF-only button. A viewer lists its formats with `GetExportOptions()` and runs the chosen one with `RunExport(key)`. By default these give the portrait and landscape PDF entries when `SupportsPDFExport` is true, so the Docs and Component viewers export as before. An option with a `DisabledReason` shows greyed out, with the reason in place of its description, and does not run. The menu is an `mj-menu`: the arrow keys move between options, and an unavailable option can still take focus, so a screen reader reads its reason.

  Query (data) artifacts now export their results as Excel, CSV or JSON, and their query as a `.sql` file. A results export runs the query again without paging, up to 100,000 rows, through the grid's own export. A warning shows when that limit is hit or the query fails and only the rows on screen were exported. The same menu saves the query (save, update, or save as new), saves the records as a list, opens the saved query as a live Excel workbook when the server has the Excel add-in, and creates a Live Sheet (a Sheets artifact with a live table on the saved query). Excel (live) and Live Sheet need a saved query that matches the version on screen. The data toolbar no longer has the Save Query, Update Query and Save as List buttons; when the SQL has changed it shows an Open Query button next to its badge.

  More viewers now list their exports in the same menu, through the export code they already had. Docs offer Word, Markdown and PDF. Sheets offer the workbook as Excel and the active sheet as CSV. Slides offer PowerPoint and a printable PDF. PDF, Word, Excel file, image, audio and video artifacts offer their original file. SVG, HTML, JSON and code artifacts save their source with the matching extension. The base viewer has `FILE_EXPORT_KEY` and protected `FileExportOption`, `OriginalFileName`, `ExportFileName` and `DownloadTextFile` helpers for this. The code viewer now detects JavaScript content as JavaScript; before, it showed it as Java. The Word (.docx) export of a Docs artifact now works in the browser; before, it failed with "nodebuffer is not supported by this platform".

  `NavigationRequest` has optional `ArtifactID` and `ArtifactName`. The Conversations resource, the artifact tab, the dashboard chat pane and the chat overlay open that artifact in its own tab.

  **Import change:** `LiveSheetClientToolHelper` and its helpers (`CreateLiveSheetHelperForProvider` and the other exports of `live-sheet-client-tool.helper`) moved from `@memberjunction/ng-dashboards` to `@memberjunction/ng-artifacts`. `@memberjunction/ng-dashboards` no longer exports them, so code outside this repository that imports them from `@memberjunction/ng-dashboards` must import them from `@memberjunction/ng-artifacts`. `@memberjunction/ng-query-viewer` now exports its Open in Excel parameter helpers (`HasRequiredParameterValues`, `ToExcelParameterValues`, `CanOpenQueryInExcel`).

- 798fe51: Relocate `@memberjunction/ng-auth-services` from `packages/Angular/Explorer/auth-services` to `packages/Angular/Generic/auth-services` and set `mjUILayer` to `widgets` so non-Explorer Angular applications can reuse authentication services and login UI without Explorer coupling.
- 81a62ec: Adds `@memberjunction/ng-public-host`, which serves public pages from Open Apps at `/p/<slug>` before sign-in, and `StartExplorer()` in the new `@memberjunction/ng-explorer-app/bootstrap` entry. A host's `main.ts` now only calls `StartExplorer()`: a path under `/p/` starts the public host, which loads only the page, and every other path starts Explorer as before. Start-up changes now reach a host with a package update. For a wrong address the public host shows the nearest error page an installed app ships, or its own. Public pages extend `BasePublicPage` and use `PublicPageContext` for the brand, MJAPI URLs, the sign-in link and `ShowNotFound()`. Explorer's service worker no longer answers `/p/` addresses, so the web host always receives them and can serve each page's own HTML file.
- 66258b1: Implement UI Phase 0 Workstream 4 contract fixes: retoken the default MJ font family to Montserrat with a `--mj-font-family-display` seed/token (and Theme Studio heading-font control + seamless normalization for saved themes), bundle Font Awesome Free 6.7.2 from npm in `explorer-app`, remove hardcoded `Ubuntu`/`Inter` font stacks from Angular component stylesheets, and strip hardcoded hex fallbacks and the duplicated TS stylesheet from `card-grid`.

  Note for standalone hosts (outside `explorer-app`) that render `<mj-card-grid>`: add `@import '@memberjunction/ng-ui-components/dist/lib/card-grid/card-grid';` to your global stylesheet alongside the other `@memberjunction/ng-ui-components` global styles.

- Updated dependencies [4d51997]
- Updated dependencies [c6b3913]
- Updated dependencies [f41ea95]
- Updated dependencies [0360f3f]
- Updated dependencies [a87fe90]
- Updated dependencies [3c70bf7]
- Updated dependencies [2f41586]
- Updated dependencies [03e803d]
- Updated dependencies [30460b0]
- Updated dependencies [4fe5106]
- Updated dependencies [cd98580]
- Updated dependencies [346cdf3]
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
- Updated dependencies [d7a630c]
- Updated dependencies [59afb5f]
- Updated dependencies [7690d8d]
- Updated dependencies [9499d4b]
- Updated dependencies [8369c1c]
- Updated dependencies [d635ec5]
- Updated dependencies [5f514f2]
- Updated dependencies [798fe51]
- Updated dependencies [3d5adab]
- Updated dependencies [81a62ec]
- Updated dependencies [9471265]
- Updated dependencies [d529e66]
- Updated dependencies [942e220]
- Updated dependencies [df69cd5]
- Updated dependencies [62f6560]
- Updated dependencies [346795c]
- Updated dependencies [6d26f4f]
- Updated dependencies [a5dbc84]
- Updated dependencies [c63e493]
- Updated dependencies [96bf010]
- Updated dependencies [b7ee801]
- Updated dependencies [93dbc99]
- Updated dependencies [193d979]
- Updated dependencies [ef8c489]
- Updated dependencies [49a5866]
- Updated dependencies [66258b1]
- Updated dependencies [375f9f1]
- Updated dependencies [6cd3f38]
- Updated dependencies [ab9f8e8]
  - @memberjunction/ai-core-plus@6.3.0-edge.2
  - @memberjunction/core-entities@6.3.0-edge.2
  - @memberjunction/ng-conversations@6.3.0-edge.2
  - @memberjunction/ng-explorer-core@6.3.0-edge.2
  - @memberjunction/core@6.3.0-edge.2
  - @memberjunction/ng-bootstrap@6.3.0-edge.2
  - @memberjunction/ng-shared@6.3.0-edge.2
  - @memberjunction/ng-auth-services@6.3.0-edge.2
  - @memberjunction/ng-workspace-initializer@6.3.0-edge.2
  - @memberjunction/ng-public-host@6.3.0-edge.2
  - @memberjunction/ng-explorer-service-worker@6.3.0-edge.2
  - @memberjunction/theme-engine@6.3.0-edge.2
  - @memberjunction/ng-base-application@6.3.0-edge.2
  - @memberjunction/ai-agent-client@6.3.0-edge.2
  - @memberjunction/ng-realtime-channels@6.3.0-edge.2
  - @memberjunction/ng-base-types@6.3.0-edge.2
  - @memberjunction/ng-notifications@6.3.0-edge.2
  - @memberjunction/ng-feedback@6.3.0-edge.2
  - @memberjunction/ng-agent-client@6.3.0-edge.2

## 6.3.0-edge.1

### Minor Changes

- 44b885a: Harden governed artifacts, live collaboration, public guest sharing, and agent artifact tools (`NW-1` through `NW-6` plus adversarial security & correctness fixes):
  - **Server & Database Read/Write Security**: Register `PostRunView`-protected artifact, collection, and anchored conversation entities at module load (`MJCoreEntitiesServer`, `MJServer`) and in `agent-data-policy-guard`; fail closed on non-system SQL `Aggregates` and smart-cache/differential/fast-path bypasses in `MJCore` (`ProviderBase`) & `GenericDatabaseProvider`; harden `MJCollectionEntityServer` reparenting (`CanDelete` + `oldParentId`/`newParentId` `CanEdit`), collection ancestry cascading, grantee self-delete ("Leave shared item"), owner-scoped `ListArtifactGuestShareLinks` query (with `artifact:read` API key scope enforcement), and `RealtimeClientSessionResolver` `AuthorizeSessionAccess` magic-link IDOR enforcement.
  - **Public Guest Sharing & Viewer Sandboxing (`NW-1`)**: Add `MJArtifactGuestShareLink` migration (`V202611161958`) binding Frozen `ArtifactVersion` records to native anonymous `resource-share` `MagicLinkInvite` records (`MagicLinkService`, `POST /magic-link/redeem`, RS256 JWKS `#token=` + `ResolveGuestArtifactSnapshot`, with dormant `PublicLink` marked `@deprecated` via metadata), fail-closed HMAC frozen snapshot verification (`SnapshotVerified === true` required for `.pptx` export), `ComponentArtifactViewerPlugin` server + client fail-closed gates in `GuestSnapshotMode`, dual-field `EmbeddedArtifacts` inspection/scrubbing, nonce-scoped `PrintHtmlInSandboxedIframe` (`allow-modals allow-scripts` without `allow-same-origin`), raster image/whiteboard sandboxed print, URL scheme validation in `LibraryRemoteDrivePane`, and `[GuestSnapshotMode]` offline viewer isolation across Docs, Slides, and Sheets.
  - **Agent Artifact Tools (`create_artifact` `InitialOperations` & `NW-3`–`NW-6`)**: Forward and atomically execute `initialOperations` / `InitialOperations` in `ArtifactToolManager.handleCreateArtifactTool` (both persisted and in-memory modes); enforce `ValidateEmbeddedArtifactAccess` when accepting document suggestions; wire production `RegisterServerArtifactFileBytesLoader` / `RegisterClientArtifactFileBytesLoader` and preserve `File`-mode `.xlsx` configuration metadata across suggestion/comment edits; enforce most-restrictive `ProtectedRanges` evaluation; and fix `NW-3` suggestion anchors/tabs and `NW-6` viewer initialization races (`ViewMode`, `NavigationAnchor`, Whiteboard selection/navigation).
  - **CI, Standards, Documentation & Test Coverage**: Resolve all `check:guards`, `check:standards`, `check:dynamic-replace`, `check:codegen-tail`, `check:esm`, and `mj sync validate` checks; sync Docs/Slides/Sheets tool counts (`26 / 29 / 47`); and expand unit, HappyDOM, and live integration (`IT170`, `IT171`) coverage.

### Patch Changes

- e912249: Explorer boots on catalog-only authentication: when the server's provider catalog resolved a provider, the compiled `AUTH_TYPE` and provider-specific fields are no longer required, and MSAL no longer requires the unused `TENANT_ID`. `UserInfoEngine.CreateDefaultApplications` re-reads the user's applications after a failed save and keeps rows the server created in the same window instead of logging an error.
- fff3a52: Waves 5.4, 5.5, and 5.6 performance & bundle-splitting improvements:
  - **Wave 5.4**: Lazy `EntityInfo.Fields` / `EntityFieldInfo` instantiation on first field access, native structured-clone IndexedDB metadata caching in `ProviderBase` / `BrowserIndexedDBStorageProvider`, and `IT128 PB20` hydration benchmarks.
  - **Wave 5.5**: Added `@memberjunction/ng-bootstrap/types` secondary entry point to decouple `ng-explorer-app` from eager dashboard registrations, switched `MarkdownArtifactViewerComponent` to `ChangeDetectionStrategy.OnPush`, and extended `check-browser-manifest-leakage.mjs` with bundle-splitting regression guards.
  - **Wave 5.6**: Added `@memberjunction/ng-auth-services/preload` lightweight entry point for `MJExplorer/src/main.ts` and decoupled `@memberjunction/core-entities/schemas` Zod schemas from entity classes (with CodeGen support).
- e781aec: Add Wave 6C client-side Edge AI agent pre-discovery and client-only semantic Cmd+K Omnibox:
  - **Shared Lazy WASM Edge AI Worker (`@memberjunction/ng-conversations`, `@memberjunction/ng-explorer-app`)**: Pre-bundles quantized `Xenova/bge-small-en-v1.5` (`q8`) and `Xenova/ms-marco-MiniLM-L-6-v2` (`q8`) into `assets/edge-ai.worker.js` (`device: 'wasm'`, `dtype: 'q8'`) with zero initial bundle overhead, per-user/session `SimpleVectorService` `'float32'` catalog caching, strict query deadlines, and a circuit-breaker fallback — shipped directly in `@memberjunction/ng-conversations` / `@memberjunction/ng-explorer-app` assets with zero host-app boilerplate.
  - **Stage 6C.1 Edge Agent Pre-Discovery (`@memberjunction/ai-core-plus`, `@memberjunction/conversations-runtime`, `@memberjunction/ai-agents`, `@memberjunction/server`)**: Computes an untrusted advisory `EdgePreDiscoveryHint` (top-5 candidates + `logit >= -2.0` confidence gate). Server remains guard of truth, verifying `AIAgentPermissionHelper.HasPermission`, `AllowedAgentIDs`, and `IsRunnable` / `IsDirectlyDiscoverable` at both GraphQL ingress (`RunAIAgentResolver`) and `BaseAgent.InjectDecisionDiscovery`, discarding unauthorized/unknown IDs silently and falling back cleanly to `SearchEntity` / server `Jev` / `Sage`.
  - **Stage 6C.2 Client-Only Semantic Omnibox (`@memberjunction/ng-explorer-core`)**: Adds `OmnibarSemanticIndexService` backed by `'float32'` `SimpleVectorService` and the shared `bge-small-en-v1.5` worker over browser-resident metadata (Entities, Saved Views, Dashboards, Apps/Navigation, Agents) for sub-15ms offline semantic matching with zero `PreviewSearch` GraphQL calls when offline and graceful fallback when cold/unavailable.

- Updated dependencies [13a71da]
- Updated dependencies [d4350c0]
- Updated dependencies [ae69eec]
- Updated dependencies [a1d83dc]
- Updated dependencies [49731ee]
- Updated dependencies [b5c4a3c]
- Updated dependencies [2f64a46]
- Updated dependencies [e5a392f]
- Updated dependencies [5c0fba9]
- Updated dependencies [2006748]
- Updated dependencies [7a3333e]
- Updated dependencies [0f4d357]
- Updated dependencies [1351528]
- Updated dependencies [3abebb3]
- Updated dependencies [4ba5642]
- Updated dependencies [44b885a]
- Updated dependencies [e768fd4]
- Updated dependencies [e912249]
- Updated dependencies [eaba2bc]
- Updated dependencies [acd082e]
- Updated dependencies [e73f729]
- Updated dependencies [7b84db6]
- Updated dependencies [8c2b0d0]
- Updated dependencies [c5a5197]
- Updated dependencies [8c2b0d0]
- Updated dependencies [0fdcb51]
- Updated dependencies [92a4d65]
- Updated dependencies [880a114]
- Updated dependencies [fa811cc]
- Updated dependencies [bc39181]
- Updated dependencies [09cdf29]
- Updated dependencies [c67470e]
- Updated dependencies [dfa6a4a]
- Updated dependencies [1f24d8a]
- Updated dependencies [c51c6f3]
- Updated dependencies [35bffba]
- Updated dependencies [86326f2]
- Updated dependencies [a9e640a]
- Updated dependencies [46173bd]
- Updated dependencies [7a6d72d]
- Updated dependencies [27184ba]
- Updated dependencies [4262206]
- Updated dependencies [f53f828]
- Updated dependencies [de2bf2e]
- Updated dependencies [346a8d6]
- Updated dependencies [dc30912]
- Updated dependencies [116cb9a]
- Updated dependencies [1864853]
- Updated dependencies [0bad3a4]
- Updated dependencies [d1bf1c9]
- Updated dependencies [0af123e]
- Updated dependencies [cdcbfd1]
- Updated dependencies [05100bd]
- Updated dependencies [fff3a52]
- Updated dependencies [f5ccd44]
- Updated dependencies [38ca94f]
- Updated dependencies [6ea73e6]
- Updated dependencies [4f15ace]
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
  - @memberjunction/ng-auth-services@6.3.0-edge.1
  - @memberjunction/ng-bootstrap@6.3.0-edge.1
  - @memberjunction/ng-conversations@6.3.0-edge.1
  - @memberjunction/ng-explorer-core@6.3.0-edge.1
  - @memberjunction/ng-shared@6.3.0-edge.1
  - @memberjunction/ng-base-application@6.3.0-edge.1
  - @memberjunction/ng-explorer-service-worker@6.3.0-edge.1
  - @memberjunction/ng-workspace-initializer@6.3.0-edge.1
  - @memberjunction/ai-agent-client@6.3.0-edge.1
  - @memberjunction/ng-realtime-channels@6.3.0-edge.1
  - @memberjunction/ng-base-types@6.3.0-edge.1
  - @memberjunction/ng-feedback@6.3.0-edge.1
  - @memberjunction/ng-notifications@6.3.0-edge.1
  - @memberjunction/ng-agent-client@6.3.0-edge.1
  - @memberjunction/theme-engine@6.3.0-edge.1

## 6.3.0-edge.0

### Patch Changes

- 4884a47: Finish the Kendo removal: no Kendo references remain in shipped code, templates, package metadata, or live docs. One stylesheet is deliberately left alone: `explorer-app/src/lib/styles/_common.scss` keeps 12 dead `.k-*` rules because it also defines the legacy `.mj-btn` block, which `check:ui-buttons` grades the moment the file is touched; that block's removal is a separate migration.

  Kendo was already gone from the dependency graph — zero `@progress/kendo*` entries in any `package.json`, zero TypeScript imports. What was left was residue, and some of it was not inert:

  **Dead code and styles removed**
  - 82 `.k-*` CSS rules across 21 files. Nothing has defined those classes since the removal, so every one of them was a no-op.
  - `li.k-drawer-item.k-level-0` was still being queried in `MJExplorerAppComponent` and `InitializationService` to auto-select the first nav item when landing on `/`. The Kendo Drawer is long gone, so `querySelector` returned null and the branch did nothing — removing it is a runtime no-op. **If landing on `/` should select the first nav item, that behaviour needs reimplementing against the current shell nav; it has been silently absent since the removal.**
  - `dialog.service.ts.bak` (dead backup importing `@progress/kendo-angular-dialog`) deleted.
  - `kendo-ui-license.txt` dropped from `DistributionAssembler`'s Angular ignore list, and its now-meaningless assertion retargeted in the test.

  **Broken templates fixed** — three components still applied Kendo utility classes that no longer resolve:
  - `add-item.component` — `k-actions k-actions-end` was supplying the footer's flex row, so `.customBtn button { flex: 1 }` had no flex container. `.popup-actions` now provides it.
  - `delete-item.component` — `k-m-7.5 k-text-center` were Kendo spacing/alignment utilities (30px margin, centered) whose theme CSS left with the removal, so the confirmation copy had been rendering unstyled. Replaced with a real `.confirm-message` class.
  - `add-item` and `ng-data-context-dialog` each carried a `<div class="k-overlay">` backdrop. `mj-window` deliberately has no backdrop, so these are now unstyled empty divs — **deleted, which means both dialogs currently render with no backdrop.** Restoring one is a UX call, not a cleanup.

  **Filter payload is MJ's own type**
  `FilterOperator` / `FilterLogic` / `FilterDescriptor` / `CompositeFilterDescriptor` and their guards were already defined in `@memberjunction/core` (`generic/filters/filter.types.ts`) — `ng-filter-builder` carried a byte-equivalent duplicate set and re-exported it. The duplicate is gone; the builder and `ng-entity-viewer` import the shapes from core, and the builder exports only its own UI types.

  **API surface change (`@memberjunction/ng-filter-builder`)**: `FilterOperator`, `FilterLogic`, `FilterDescriptor`, `CompositeFilterDescriptor`, `IsCompositeFilter` and `IsSimpleFilter` are no longer re-exported. Import them from `@memberjunction/core` instead. This aligns with the repo's no-cross-package-re-exports rule.

  **Docs and comments** — 33 package READMEs listed `@progress/kendo-angular-*` packages as live dependencies (they aren't) and drew Kendo components in their mermaid diagrams; `packages/Angular/CLAUDE.md`, four guides, and ~55 source comments referenced Kendo as though it were still present. All rewritten to describe what the code actually uses.

  Historical records are deliberately untouched: `plans/`, CHANGELOGs, and dated retrospectives (`FINAL_REPORT.md`, `PIXEL_PERFECT_COMPLETE.md`, `USER_MENU_PROPOSAL.md`, timeline `PRD.md` version history) still mention Kendo, because they are records of when it was there.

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
- Updated dependencies [1b282a0]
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
- Updated dependencies [eb5905c]
- Updated dependencies [2641e47]
- Updated dependencies [b332459]
- Updated dependencies [100b9c2]
- Updated dependencies [6bd8271]
- Updated dependencies [6fd9fb7]
- Updated dependencies [70b5e38]
- Updated dependencies [b5df80e]
- Updated dependencies [28cec7d]
- Updated dependencies [b9fda3f]
- Updated dependencies [b68d388]
- Updated dependencies [8230d04]
- Updated dependencies [8c3c8a4]
- Updated dependencies [fbbc06a]
- Updated dependencies [2b349b9]
- Updated dependencies [d87bb40]
- Updated dependencies [c889b72]
- Updated dependencies [36ddd08]
  - @memberjunction/core@6.3.0-edge.0
  - @memberjunction/core-entities@6.3.0-edge.0
  - @memberjunction/ng-conversations@6.3.0-edge.0
  - @memberjunction/ng-explorer-core@6.3.0-edge.0
  - @memberjunction/ng-bootstrap@6.3.0-edge.0
  - @memberjunction/ai-core-plus@6.3.0-edge.0
  - @memberjunction/ng-feedback@6.3.0-edge.0
  - @memberjunction/ng-notifications@6.3.0-edge.0
  - @memberjunction/ng-shared@6.3.0-edge.0
  - @memberjunction/ai-agent-client@6.3.0-edge.0
  - @memberjunction/ng-auth-services@6.3.0-edge.0
  - @memberjunction/ng-base-application@6.3.0-edge.0
  - @memberjunction/ng-workspace-initializer@6.3.0-edge.0
  - @memberjunction/ng-base-types@6.3.0-edge.0
  - @memberjunction/ng-realtime-channels@6.3.0-edge.0
  - @memberjunction/ng-agent-client@6.3.0-edge.0
  - @memberjunction/ng-explorer-service-worker@6.3.0-edge.0
  - @memberjunction/theme-engine@6.3.0-edge.0

## 6.2.0

### Minor Changes

- 9cb815b: Add Anchored Conversations and Record Commenting across the database schema (`AnchorType`, `AnchorKey`, `AnchorMetadata` with `IConversationAnchorMetadata`, `IsResolved`, `ResolvedByUserID`, `ResolvedAt`), `ConversationEngine`, server-side RLS + FLS read enforcement (`AnchoredConversationPostRunViewHook` on `MJ: Conversations` and `MJ: Conversation Details`), two-stage write-time FLS restricted-field classification via `AIPromptRunner` (`Anchored Comment Restricted Field Classifier`) without value-matching refusal oracles or restricted `quotedValue` snapshots, FLS/RLS-aware `@mention` notifications, entity-level commenting configuration (`MJ: Entities.Configuration.Comments.Enabled` and `RequiredPermission` — enabled by default and configurable per entity via `Configuration.Comments.Enabled: false`), record-bound "Ask AI" overlay conversations (`LinkedEntityID` + `LinkedRecordID`), and `@memberjunction/ng-base-forms` (`<mj-record-comments>` with `MJ_CommentsPanel_Width` user preference persistence, field/section/group comment badges, `FormSectionIndicators` rollup, and click-to-navigate anchor scrolling).
- 1cb1d52: Login Studio: design the Explorer sign-in page on the default theme.
  - **Schema:** `MJ: Themes` gains `LoginScreen` (published) and `LoginScreenDraft`. `MJThemeEntityExtended`
    refuses a design the login screen cannot draw safely (`StoredLoginDesignProblems` in
    `@memberjunction/theme-engine`, the same contract the editor checks).
  - **App:** Login Studio (`LoginStudioResource`) edits blocks, layout, background and colors, saves a draft
    and publishes it.
  - **Public route:** `GET /auth/login-screen` serves the default Active theme's published design, logos and
    seeds, sanitized (`SanitizePublicLoginScreen`) on the server and again in the browser. Drafts are never
    served to anonymous visitors; signed-in users who can read themes can read them.
  - **Login screen:** `<mj-explorer-app>` draws a published design through `<mj-login-region>` and wears the
    default theme's brand colors before sign-in. A host's `mjLoginSlot` templates still win;
    `UsePublishedLoginScreen = false` keeps the screen as the host's own inputs and CSS draw it.

- 975948b: Realtime Channels v2, third phase: verb-level exposure policy, an Angular adapter that wraps an existing component as a channel, an opt-in DOM rasterizer, a sample game channel, and the channels guide. Existing channels, tool names and hosts are unchanged.

  `minor` because this branch edits `metadata/` earlier (see the first two phases) and adds two new packages. There is no migration and no new entity column.
  - **Verb results obey exposure** (`@memberjunction/ai-core-plus`, `@memberjunction/realtime-runtime`, `@memberjunction/ng-conversations`). A verb whose result carries what the channel holds declares `ReturnsChannelData: 'state' | 'pixels'` on its descriptor entry. When the channel's effective exposure is below that level the dispatcher, and the native-tool route for a channel mounted at start, refuse the whole call with `exposure_restricted` (policy, not redaction: the verb is refused whole and its result is never filtered); the check comes after `InvokableBy` and before parameter validation, so a malformed call cannot probe a withheld verb. The catalog note and the `exposure_changed` note list the verbs that are unavailable and why. New pure helpers `IsVerbWithheld`, `WithheldVerbs` and `DescribeWithheldVerb`; `BuildToolBackedVerbs` accepts a per-verb flag map. Remote Browser flags `GetPageText` and `AchieveGoal` (`'state'`) and `DescribePage` and `LocateElement` (`'pixels'`); the Interactive Component channel flags `GetDataState`, `Validate`, `IsDirty` and custom methods with a non-void return type (merged verb offers are withheld only when every offer is flagged). This replaces the earlier statement that exposure is not a redaction layer over verb results.
  - **`AngularComponentChannel<TComponent>`** (new package `@memberjunction/ng-realtime-channels`). Wraps an existing Angular component as a channel surface without rewriting it: a descriptor plus `ReadSurfaceState`, `ApplySurfaceVerb` and `SurfaceEvents`, and optional `OnSurfaceOpen`, `SurfaceCompletion`, `OnSurfaceBound` and `SurfaceElement`. It owns binding and unbinding, change-driven perception (an event emitted while the agent's verb runs is attributed to the agent), verb resolution, validation and serialization, completion, state of record, and pictures. A verb that arrives before the surface exists waits, bounded (5 s), for the real component and otherwise fails with `surface_unavailable`; it neither runs against a hidden instance nor is acknowledged and applied later.
  - **Opt-in DOM rasterizer** (`@memberjunction/ng-realtime-channels`). `EnableChannelFrameCapture()` registers a bounded `html-to-image` based capturer (3000 nodes, 4 s, one capture at a time, 1024 px longest edge, no web fonts) that fails soft and turns itself off after repeated or unrecoverable failures, logging one reason. Core ships none by default; Explorer opts in (`@memberjunction/ng-explorer-app`), and the Interactive Component channel sources pictures only while the user allows pixels and a video track is up. `InteractiveComponentFrameCapture` is now `ChannelFrameCapture` in the new package, and `html-to-image` moved with it.
  - **Sample channel** (new package `@memberjunction/ng-realtime-channel-examples`). A tic-tac-toe channel built only through the adapter, not a dependency of anything and loaded only when a host imports it, with tests that play whole games (user win, agent win, draw) against the real component with interleaved user clicks and agent verbs, plus collapse and re-expand, resume, exposure and pictures.
  - **Guide.** `guides/REALTIME_CHANNELS_GUIDE.md` (indexed in `guides/README.md`): the contract, writing a channel from scratch, wrapping a component, scoping, opening on demand, visual perception, the Interactive Component channel, publishing from an Open App, and testing.
  - **Per-verb timeout in the adapter** (`@memberjunction/ng-realtime-channels`). `AngularComponentChannel.VerbTimeoutMs` (15 s, overridable) bounds `ApplySurfaceVerb`. On timeout the call fails with `verb_timeout` and a message the agent can act on, the serialized queue is released and the timeout is logged once with the channel and verb. A late result is never delivered, a late failure is logged, and a late success is recorded as a change so the next perception note shows the real state; nothing is rolled back.
  - **Generic `ClientOnlyChannelServer`** (`@memberjunction/ai-agents`, loaded by `@memberjunction/server`). `MJ: AI Agent Channels.ServerPluginClass` is required, so a channel that runs entirely in the browser sets it to `ClientOnlyChannelServer` instead of writing an empty plugin. It takes its channel name from the registry row, contributes no server tools and does not rewrite saves. `InteractiveComponentChannelServer` and `IdentityVerificationChannelServer` are now thin subclasses of it that keep their existing registry keys and behavior.

- 88b85fc: Realtime Channels v2, first phase: a self-describing channel contract, per-agent/app/host channel scoping, a validated `ContextTool` proxy, and a lifted visual-perception pump. Existing channels, tool names and hosts are unchanged.

  `minor` because the branch edits `metadata/entities/JSONType-interfaces/IAgentSettings.ts` (the new `Realtime.Channels` block); there is no migration, and no new entity column.
  - **Channel descriptors** (`@memberjunction/ai-core-plus`, `@memberjunction/realtime-runtime`). `RealtimeChannelDescriptor` (nouns, verbs with parameter schemas and `InvokableBy`, events, inputs/output, display policy, default availability, exposure ceiling) and the new `BaseRealtimeChannelClient` members `GetDescriptor`, `GetState`, `ApplyVerb`, `Events$`, `Output$`, `Open`, `Complete`, `InstanceId`. A channel that implements only the original members is synthesized a descriptor, so nothing changes for it. The Whiteboard, Remote Browser, Media and Client Context channels ship authored descriptors; their native tool names are unchanged. Perception notes are structured and debounced (`[channel:<Key>#<instance>] state_changed {…}`, a snapshot first and then deltas).
  - **Channel scoping.** Code default, then agent (`realtime.channels` in the configuration cascade), then app (`Application.AgentSettings.Realtime.Channels`), then host-declared channels (`StartRealtimeSession(…, { HostChannels })`, which work on connect-only providers with no registry rows). `IsActive = false` on a registry row remains a master kill switch. At mint the browser reports its candidates (`channelCandidatesJson`) and the server returns the resolved policy (`ClientPolicyJson`), narrows the declared tools to match, persists the in-scope channel keys on the session, and drops the excluded channels' server plugins. A client with no server policy resolves the same scope locally, and a client against an older server falls back to the original mint mutation.
  - **`ContextTool` proxy.** Accepts `target: { channel, instance? }`; a targeted call is validated against the addressed verb's parameter schema and returns a structured, model-recoverable error on failure. `on-demand` channels are opened mid-session with `action: "open"`. A catalog note rendered from the descriptors tells the model which channels exist.
  - **App client tools.** `Application.AgentSettings.ClientTools` is now read by the realtime path and resolved through `ResolveClientTools`. `RegisterAppClientTools(tools, owner?)` is owner-keyed (new `UnregisterAppClientTools` / `ClearAppClientTools`); Explorer registers its globals and the active surface under separate owners and clears the previous app's surface tools on an app switch (previously they lingered). `FormatClientToolsForPrompt` is removed: it never had a caller.
  - **Visual perception.** The Whiteboard's change-driven frame pump now lives in the base channel (`EnableVisualPerception`); frames are tagged with the change id of the state they describe. The Whiteboard's behavior is unchanged.
  - **Session config rewrites no longer drop fields.** `RealtimeClientSessionResolver` rebuilt the persisted session config field by field on the run-id and pending-feedback rewrites, dropping `mediaCollectionID` and `directActions`; it now carries the existing config forward.

- 0e5a4cd: Template users: an account set up to be copied, with its pinned apps, views, settings, dashboards and Skip conversations, so a new user starts with all of it.
  - **`User.IsTemplate`** (migration). The User form shows it under Account Settings. A copy is never a template itself.
  - **The `template` preset on `MJ: Users`** copies a template user whole: views, settings, dashboards with their categories and links, conversations with their messages, and the artifacts and versions in them. Dashboard layouts, pinned items and artifact references point at the copies. The planner refuses the preset for any user not flagged `IsTemplate` (`TEMPLATE_SOURCE_REQUIRED`), so one person's private work is never copied to another. Only a template-mode preset may open a Locked edge or copy an entity marked `CloneableFromTemplate` (conversations and their messages); request overrides still cannot.
  - **First sign-in.** `userHandling.newUserTemplate: { email, preset }` in `mj.config.cjs` makes MJAPI create each new user as a copy of that template. Any problem falls back to a plain user, so sign-in never breaks.
  - **`mj user clone`** creates a user as a copy of another: `--from`, `--email`, `--first`, `--last`, `--preset` (default `template`), `--inactive`, `--dry-run`.
  - **Open Apps can ship a template user.** `templateUser: { email, description?, preset?, newUsers?: offer | always | never }` in `mj-app.json`. After install, the installer gets their own copy, from `MJ_INSTALL_USER_EMAIL` / `_FIRST_NAME` / `_LAST_NAME` or prompts. The template can also be set for later sign-ins (`MJ_INSTALL_TEMPLATE_FOR_NEW_USERS`). The step only warns on failure; it never fails the install.
  - **Explorer** shows a red banner while a template user is signed in, because everything changed there reaches every later copy.

  Fixes found on the way:
  - **CurrentUser** now returns `IsTemplate`, `FirstLast` and the `Employee*` fields. It returned null for every `UserInfo` field missing from its hand-written list. The list is now `SessionUserFields`, with a test that it covers every field the client requests.
  - **Artifact version saves inside a transaction.** `MJArtifactVersionEntityServer` read attributes through the global provider. On a server's per-request provider, inside a clone's transaction, each read waited about 30 s on the transaction's own locks. A 23-version copy took 11 minutes instead of seconds. It now reads through the entity's provider.
  - **Copies keep their rows' order.** The dependency walker reads children oldest first (`__mj_CreatedAt`). A row whose remapped column points only at its own ancestors, such as a copied user's messages naming the new user, now saves within the graph save instead of after it. Copied conversations kept their messages, but showed each answer above its question.
  - **User copies keep dashboard and view names.** The entities' `(copy)` rename applies only where a name could collide. A user copy owns its rows, so the rename only mislabelled them.
  - Record cloning: `Child.JoinField` preset keys, case-insensitive key lookup in JSON remap, Golden Layout and top-level-array JSON remap paths, and a descendant's `JsonRemap` merged with the entity's own.
  - A conversation message can be created during a clone save (`CloneContext`) by a user who doesn't own the conversation yet. Updates and deletes are still checked.

- b0b2cc9: Add Video Studio (`@memberjunction/video-studio-core`, `@memberjunction/video-studio`, `@memberjunction/video-studio-render-worker`), including the Video Studio orchestrator agent and its Pre-Production, Render, Critic, and Repair stages, deterministic G1–G6 quality gates and rubric scoring, optional spoken voiceover narration (`VideoNarrationSpec.Enabled`) with automatic `<audio>` track injection in `BuildRenderBundle`, the isolated HyperFrames render worker and `LocalWorker`, `Remote`, and `Docker` render drivers, the Video Studio application (`Productions`, `Brand Kits`, `Archetypes`) with a built-in `ng-conversations` right-side slide-in copilot pinned to the Video Studio agent, the `Video Production` artifact type and viewer plugin, the `Produce Video` action, and the `VideoStudio.SetupHealth` remote operation and setup health card. Add general `MJ: Brand Kits` (`@memberjunction/ng-brand-kits`) for shared palette, typography, logo, voice, and generation policy management. The Video Studio pages share one right-side slide-in (chat from the first open, the brief above the composer, Iterate on the same conversation), pages can hide the floating chat bubble with `SuppressChatOverlay` in their agent context, and `@memberjunction/ng-brand-kits` adds a brand kit creator with a live preview. Add video generation (`BaseVideoGenerator`, `AIVideoRunner`, the Black Forest Labs FLUX 3 video driver, the `Generate Video` action, and `Per Second` pricing unit support), pre-call generation spend-cap enforcement, and FLUX.2 Pro endpoint, polling, and reported-cost recording fixes. Generated assets are always disclosed in the viewer, inline preview, review notes, and manifest provenance, never stand in for data or `NeverInvent` items, and any integrity criterion failure or synthetic person violation blocks delivery even when repair rounds are exhausted.

  Add the `Consult` sub-agent chat-handling channel (`AIAgent.ChatHandlingOption`, `AIAgent.MaxSubAgentConsultRounds`, `AIAgentRelationship.ChatHandlingOption`), caller-chosen sub-agent configuration presets (`AIAgentRelationship.ConfigurationPresetID`), sub-agent consultation and `resumeRunId` resumption across child, related, parallel, and native sub-agent paths, and root escalation to `MJ: AI Agent Requests` when consult rounds are exhausted. Add peer-to-peer Sage transfers (`Handoff` step type, inline `mj-agent-handoff-card`, conversation ownership chrome, and `FollowHandoffs` messaging-adapter support). `SaveAgentRunMedia` now persists `FileID` on `MJ: AI Agent Run Medias` rows, the artifact viewer registers dedicated Video and Audio plugins, and `AgentScheduledJobDriver` forwards `ConfigurationID` when starting scheduled agent runs.

  Task graphs opted in through agent metadata (`enableTaskGraphs`) now run through `LoopAgentType` with merged prompt parameters and parent hierarchy cycle guards. Explicit `@Sage` mentions or clicking Return to Sage ends specialist agent continuity in every conversation. Follow-up messages to a continued specialist agent resolve that agent's own configuration preset rather than forwarding the conversation manager's preset. Typing a reply in the conversation thread resumes an open sub-agent consult escalated to the user, matching the requests dashboard flow. `ChatHandlingOption = 'Retry'` re-prompts the loop and returns a sub-agent's question to the parent as a result rather than ending the run, capped by the unproductive-retry limit. Claude Opus 5.5, Claude Fable 5.1, Claude Sonnet 5.5, and Gemini 3.8 Flash now declare Image and File (and Gemini also Audio and Video) input modalities; Computer Use auto-select now picks Claude Opus 5.5 or Claude Fable 5.1 instead of the text-only fallback, which can change that feature's cost, and chat file attachments turn on for agents using these models. Also harden regex parsing in `@memberjunction/ai-form-builder` and `@memberjunction/database-designer-core` against polynomial backtracking (ReDoS).

  The Video Studio render worker requires Node >= 22 and system `ffmpeg` on `PATH`; the `Docker` render driver is recommended for production deployments.

### Patch Changes

- c159e2f: MJAPI can now live under a path prefix without per-route CDN patches (#5674). A new setting, `MJAPI_BASE_PATH` (default `/`), is the prefix MJAPI mounts every route under. `GRAPHQL_ROOT_PATH` stays only where Apollo listens, and `MJAPI_PUBLIC_URL` stays where the world reaches MJAPI.
  - **`ApiRoute(subpath, { absolute? })`** (new, `@memberjunction/server`): the mount path under `MJAPI_BASE_PATH`, or with `absolute` the public URL (`MJAPI_PUBLIC_URL` + subpath). Also exports `ApiRootPath()`, `ConfiguredPublicUrl()`, `JoinApiRoute()` and `NormalizeApiRootPath()`.
  - **Core mounts** (`/healthcheck`, `/oauth`, `/esignature`, `/media`, `/realtime/sdp-exchange`, `/magic-link`, `/widget`, `/realtime/verify`, `/health/extensions`, `/auth`) are composed under the base path, as are the magic-link and realtime-verify form actions, `CreateMediaAccessToken`'s URL and `CreateUploadStageToken`'s `Url`.
  - **Server extensions:** every `RootPath` is relative to the base path. `PrepareServerExtensionConfigs({ apiRootPath })` composes the mount path (new `ComposeServerExtensionMountPath`), and `ServerExtensionInitContext.apiRootPath` carries it. `graphqlRootPath` is no longer a reserved root, and `CoreReservedServerExtensionRoots()` no longer takes it.
  - **Explorer is told where MJAPI is.** New optional `MJAPI_URI` environment value (`MJEnvironmentConfig`, `WorkspaceEnvironment`, `GraphQLProviderConfigData.MJAPIURL`) and `ResolveMJAPIURL(mjapiUrl)` in `@memberjunction/core`. When set, the auth-provider catalog, the Login Studio sign-in page, the healthcheck poll, the OAuth code exchange and the upload-stage POST use it as given. When unset, each keeps exactly its previous behaviour.
  - Default config changes nothing: with `MJAPI_BASE_PATH` and `MJAPI_URI` unset, every mount path, emitted URL and Explorer request is unchanged, whatever `GRAPHQL_ROOT_PATH` is. REST stays at the origin-absolute `/api/v1`.

  **Opting in (`MJAPI_BASE_PATH=/api`, e.g. behind MJ Central's CloudFront, which forwards `/api/*` unstripped).** Every route moves under the prefix, and nothing on the MJ side reports a caller still using the old address. In the same change:
  - Set `MJAPI_PUBLIC_URL` to the prefixed address (`https://host/api`) so links MJAPI hands out carry it, and set Explorer's `MJAPI_URI` to the same. Server and Explorer switch together: either one alone leaves the login-provider catalog and the healthcheck pointing at the wrong place.
  - Re-register every URL an outside party holds, or keep a temporary edge redirect from the old path: provider webhooks (Open App extensions such as Orders' `/webhooks/payments` and `/webhooks/billcom`, telephony `/telephony/*` and `/meetings/teams`, Slack/Teams messaging, core `/esignature/webhook/:driverKey`), OAuth redirect URIs (`/oauth/callback`), and links already emailed (magic-link invites, realtime-verify links). Carrier URLs MJ registers itself (`BuildCallbackUrl`) follow automatically.
  - Remove CDN behaviors added per route for the old root paths once nothing calls them.
  - **Update your own MJExplorer app.** `packages/MJExplorer` is a starter template, not a published package, so this release does not change your copy. Its `src/main.ts` preloads the sign-in data before Angular starts and must pass `MJAPI_URI` through itself. Add `MJAPI_URI` to your `environment.ts` files, then change the two preload calls:

    ```ts
    AuthProviderCatalog.Preload(environment.GRAPHQL_URI, undefined, environment.MJAPI_URI),
    LoginScreenLoader.Load(environment.GRAPHQL_URI, undefined, environment.MJAPI_URI),
    ```

    If your `environment.ts` is a plain object literal without `MJAPI_URI`, type it as `MJEnvironmentConfig` from `@memberjunction/ng-bootstrap` so the property exists. Everything after bootstrap (healthcheck, OAuth exchange, uploads, the login screen) reads `MJAPI_URI` from the environment you already pass to `MJExplorerAppModule.forRoot()`; no other change is needed. Skipping this step does not break sign-in. The provider list and the Login Studio design just fall back to the compiled defaults.

  Telephony media WebSocket URLs (`/telephony/*/media`) and `/realtime-proxy` do not move.

- b5955fb: The org brand overlay now survives a cold load. `ApplyBrandOverlay()` persisted only the overlay id, and the overlay stylesheet is a session Blob, so after a reload the pre-paint script restored the `data-theme-overlay` attribute with no CSS behind it: the shell's loading screen and the sign-in page rendered MJ's default tokens until workspace bootstrap re-emitted the overlay at the end of its metadata refresh.
  - `ApplyBrandOverlay()` persists the emitted overlay CSS beside the id (`mj-theme-overlay-css`, JSON `{ id, css }`). A session-only overlay (`persist: false`, the Theme Studio preview) persists neither.
  - New `ThemeService.RestorePersistedBrandOverlay()` re-injects that CSS as a `<style>` and sets the attribute from localStorage alone, and records the overlay id so `Initialize()` keeps the attribute until bootstrap registers the brand. Bootstrap's real `<link>` replaces the preloaded `<style>`; a CSS entry whose id no longer matches the persisted overlay is dropped as stale; `ClearBrandOverlay()` removes both. localStorage failures are swallowed as before.
  - `MJExplorerAppComponent` calls the restore in its constructor, before the sign-in page or the shell's loading screen renders.
  - `ng-workspace-initializer`: when bootstrap's brand query succeeds and finds no active brand, it calls `ClearBrandOverlay()`, so a brand restored from localStorage cannot outlive its retirement; a failed query leaves the cached brand alone. The service tracks a restored overlay as pending until bootstrap confirms or clears it (not inferred from the preload `<style>`'s presence), the preload lookup is an attribute walk so an id with selector metacharacters cannot throw from the constructor, and a re-apply of the same brand skips the CSS write.
  - `ng-auth-services`: the logout cache clearing now preserves `mj-theme-overlay-css` alongside `mj-theme` and `mj-theme-overlay`, so a sign-out followed by a sign-in still has the CSS to restore. Without it the sign-in cold load had the attribute and no stylesheet behind it.

  Verified live: on a cold reload the loading screen is branded at the first instant it exists (~400 ms, before any real stylesheet link), and the real overlay link takes over once bootstrap completes.

- 95c7682: The chat overlay's top boundary no longer throws NG0100 when the connectivity banner appears

  `MJExplorerAppComponent.ChatOverlayTopBoundaryPx` read the banner height from the
  `--mj-connectivity-banner-height` custom property with `getComputedStyle`. The banner publishes that
  height from its `@slideDown.done` listener, which runs inside the animation flush while views are
  still refreshing. Explorer is zoneless, so that listener only marks the shell view dirty, and a
  targeted pass never re-reads the shell's binding — but dev-mode check-no-changes does, so every
  later change-detection pass reported:

      NG0100: ExpressionChangedAfterItHasBeenCheckedError ... Previous value: '60'. Current value: '95'.

  The banner now also exposes its height as a `HeightPx` signal (CSS consumers keep using the
  property), and the shell reads it through a `viewChild` query of the banner. The write marks the shell
  view as a stale consumer, so Angular re-refreshes it in the same pass. Dev-mode only — the overlay was
  positioned correctly either way.

- bb3028a: A Config dashboard's tab has an AI assistant: a resizable side pane that chats, in text or in a Gemini 3.8 Live voice session, with the new **Dashboards Expert** agent, which the Dashboards application pins through its `AgentSettings`.
  - **Client tools.** The tab gives the agent client tools: `GetDashboardState`, `GetDashboardScreenshot` and `SearchSources` read the dashboard and find views, queries, entities and artifacts; `AddPanel`, `RemovePanel`, `MovePanel`, `ResizePanel` and `UpdatePanelSettings` make in-memory edits, one at a time, that put the tab in edit mode and that Cancel discards; and `RequestSaveDashboard` and `RequestPinToHome` ask the user in a confirm dialog, so a save or a Home pin happens only when the user confirms it. The edit and request tools take the `dashboardId` that `GetDashboardState` returns and refuse a call for a dashboard that is no longer open.
  - **`DashboardResource`** (`@memberjunction/ng-explorer-core`, the dashboard tab) adds the AI pane's members: the pane state `ChatOpen`, `CopilotExpanded`, `MainSizePct`, `CopilotSizePct`, `CopilotMinPct`, `CopilotMaxPct` and `ShowCloseChatConfirm`; the chat state `ChatAgentId`, `ChatAgentName`, `ChatAgentError`, `ChatConversation`, `ChatConversationId`, `ChatIsNewConversation`, `ChatPendingMessage`, `ChatPendingAttachments`, `ChatAppContext`, `ChatApplicationId` and `ChatEnvironmentId`; the open save or pin confirm, `AgentConfirm`, with `OnAgentConfirm()`; and the methods `ToggleChat()`, `CloseChat()`, `OnCloseChatConfirmed()`, `OnCloseChatCancelled()`, `ToggleCopilotExpanded()`, `OnCopilotSplitDragEnd()`, `OnChatConversationCreated()`, `OnChatRealtimeConversationReady()`, `OnChatPendingMessageConsumed()`, `OnChatNavigationRequest()` and `OnChatOpenEntityRecord()`.
  - **Layout editor** (`@memberjunction/ng-dashboard-viewer`). The package exports the pure layout editor behind the tab's edit tools (`InsertPanel`, `MovePanel`, `ResizePanel`, `RemovePanelFromLayout`, `SimplifyLayout`, `FindPanelPath`, `DescribePath`, `LayoutEditError`, `PANEL_PLACEMENTS`) and its types `PanelPlacement`, `PanelPosition`, `LayoutPathStep` and `SimplifiedLayoutNode`. `DashboardViewerComponent` adds `ApplyLayout()`, which shows a layout that these functions built, and `GetPanelPath()`, which gives a panel's address in the layout. The viewer's `AddPanel` returns the new panel's ID and honours its position: its optional `location` argument is now a `PanelPosition`, not a `LayoutLocation`, so a caller that passes a `LayoutLocation` must change, and a position that is not valid throws `LayoutEditError`. `UpdatePanelConfig()` now returns a `Promise` that settles when the layout is rebuilt (it rejects when the rebuild fails). A subclass that overrides `AddPanel()` or `addPanel()` must take a `PanelPosition` and return `Promise<string | null>`, and one that overrides `UpdatePanelConfig()` or `updatePanelConfig()` must return `Promise<void>`. Each panel's content element has a `data-panel-id` attribute.
  - **Screenshots** (`@memberjunction/ng-shared`). The package adds `CaptureElementJpeg`, with the types `ElementCaptureOptions` and `ElementCapture`, the defaults `ELEMENT_CAPTURE_DEFAULTS`, and the helpers `ComputePixelRatio()` and `StripDataUrlPrefix()`.
  - **Client tool results.** A client tool result now reaches the model in full: the results of one `ClientTools` step go into one message that expires after 3 turns, and the optional Loop prompt parameter `clientToolResultMaxChars` truncates them with a visible note. In `@memberjunction/ai-agents` it is `LoopAgentTypePromptParams.clientToolResultMaxChars`, and `DEFAULT_LOOP_AGENT_PROMPT_PARAMS` sets it to `-1` (no cap); code that builds its own `Required<LoopAgentTypePromptParams>` must add it.
  - **Images in tool results.** A result can also carry images (`Media`: JPEG, PNG or WebP, at most 4 items of at most 2,000,000 decoded bytes each), which `ParseClientToolMedia` (`@memberjunction/ai-core-plus`) checks in `RespondToClientToolRequest`, a bad item giving a failed tool result; the agent client sends them, and the agent and prompt runner pass them to the model as image blocks that expire after 2 turns, while the step output keeps only their metadata. `@memberjunction/ai-core-plus` adds `ClientToolMediaItem` (`MimeType`, `Base64`, optional `Width` and `Height`), `ClientToolMediaParse` and `CLIENT_TOOL_MEDIA_LIMITS`, and an optional `Media` on `ClientToolResponse` and `ClientToolResultSummary`; `@memberjunction/ai-agent-client` adds an optional `Media` on `ClientToolResult`.
  - **`RespondToClientToolRequest`** (`@memberjunction/server`) takes a new optional GraphQL argument, `media`: a string that holds the images as a JSON array. In TypeScript, `ClientToolRequestResolver.RespondToClientToolRequest()` has the new parameter before the context, so a direct caller that passes the context by position, or a subclass that overrides the method, must change. The agent client's mutation always names the `media` argument, so it needs a server from this release: an older server rejects every client tool response (`Unknown argument "media"`), and each client tool call then fails when it times out. A `result` that is not valid JSON now also gives a failed tool result, so the agent no longer waits for the request to time out.
  - **Media in the agent and prompt runner.** `BaseAgent`'s protected `contentToString()` now turns an image, audio, video or file block into a short stub (for example `[image omitted]`), not its base64 text, and its protected `estimateTokens()` counts each such block as 1,600 tokens. The prompt runner keeps the content blocks that a user message already has when it adds file blocks, and it no longer changes the caller's message objects when it replaces media that the model cannot read.
  - **Voice.** Voice tool results stay text, since the Explorer shell strips `Media` before a realtime session sees them (`WithoutMedia()`, `@memberjunction/ng-explorer-app`). A voice session's delegated run (`invoke-target-agent`) receives the browser session ID and the app context from the session start (`ExecuteRelayedToolInput.BrowserSessionID` and `AppContext`, `@memberjunction/ai-agents`), so the delegated agent can call the page's client tools; a scoped anonymous caller's run, which executes as the system user, gets no app context. The server does not store an app context whose JSON is longer than 256,000 characters, and the delegated runs then get none. A voice session also keeps its direct actions when a delegated run pauses for the user's answer. In `@memberjunction/realtime-runtime`, a surface client tool whose handler returns `Success: false` gives the voice model a failed result, and `RealtimeSessionRuntime.SendVideoFrame` returns whether the frame was sent; a subclass that overrides it must return a `boolean`.
  - **Agent context.** The sub-agent catalog lists only Active relationship targets. The Explorer shell keeps the page's additional context when it rebuilds the app-context snapshot while the page's tab is attached, clears it when the tab is detached, and restores it when the tab is reattached. The client tools a page registered now follow the same rule: only the detach of that page's own tab clears them, so the detach of another tab no longer takes the open dashboard's tools away from the agent. In `@memberjunction/ng-shared`, `AgentContextUpdate` gains `Lifecycle` (`'Detached'` or `'Reattached'`), which `NavigationService.NotifyResourceDetached()` and `NotifyResourceReattached()` set; the detach of another tab now sends an update with only `Caller` and `Lifecycle`, not an empty `AgentClientTools` list.
  - **Chat area** (`@memberjunction/ng-conversations`). The chat area's empty-state composer now receives the host's default agent, application and app context, so a voice call can start before the first message, and the dashboard tab adopts the conversation that call created when it ends.

- 555a3f3: Add the Excel add-in's first release: a unified **Export ▾** toolbar menu across entity grids (both `(Default)` entity views and saved views) and query results grids offers **Open in Excel** alongside snapshot export, downloading a connected workbook that holds no rows and fills, in Excel, with what the person who opens it can see. Inside Excel, the MemberJunction task pane supports connecting to any MemberJunction server (via Office Dialog sign-in or external-browser encrypted connection-code handoff), browsing Applications, Entities, Saved Views, and Query Categories/Saved Queries with parameters directly from any workbook, and managing/refreshing all connected worksheets. New packages `@memberjunction/excel-addin` (workbook contract, typed `ExcelAddin.*` Remote Operations, encrypted sign-in handoff, the add-in pane) and `@memberjunction/excel-addin-server` (a Server Extension that serves the add-in and a per-host manifest, plus the operations' server bodies). Excel signs in through Explorer's new `office/connect` page, which Explorer renders on its own like the OAuth callback, and holds a per-user API key scoped to `view:run` and `query:run`. Off until a host configures the `ExcelAddinServerExtension`; see `guides/EXCEL_ADDIN_GUIDE.md`.
- e225ece: Login screen: a composable Explorer surface — theme it, rearrange it, extend it.

  The sign-in page was the one Explorer surface a deployment could not adapt without forking the
  component or writing CSS against its internal class names. It is now customized the same three
  ways the rest of MJ is, each additive and each defaulting to today's rendering:
  - **Tokens** — a `--mj-login-*` group covers the whole surface: `--mj-login-banner-bg` (the story
    panel's background; the stock gradient is its default, so a theme can retarget just the
    `--mj-login-grad-*` stops or replace the value outright), banner text and logo, the
    editorial split, the panel surface, the picker width, and both card surfaces. Only the gradient
    stops carry dark-mode values — everything else either references a semantic token that swaps on
    its own or is theme-constant by design. Documented in THEMING.md.
  - **Layout** — `LoginLayout`: `'split'` (stock), `'split-reverse'` (mirrored; DOM order unchanged,
    so the story stays first for a screen reader), `'centered'` (one column: story on a full-bleed
    banner background, sign-in options in a card on top). A layout moves regions; it never drops one.
  - **Content** — `LoginHeading`, `LoginShowPoweredBy`, `LoginBannerAlignment`, `LoginBannerTitle`,
    `LoginBannerSubtitle`, `LoginBannerLogoLabel`, and `LoginCards`: a `MJLoginCard[]` of tiles
    (icon, title, text, optional sanitized link) each naming its region, so content a deployment
    wants to add is configuration rather than markup.
  - **Slots** — the `mjLoginSlot` directive (the shape of `mjChatSlot` in `ng-conversations`) projects
    templates into `bannerContent` (replaces the brand block), `bannerFooter`, `panelHeader` and
    `panelFooter`. Replace-vs-augment is stated per slot; a footer slot takes over from that region's
    cards. `<mj-login-picker>` is deliberately not replaceable — a host surrounds sign-in, not owns it.

  Also fixes a latent clipping bug this made easy to hit: the app shell sets
  `html, body { overflow: hidden }`, so login content taller than the viewport was unreachable — which
  already affected a tenant with many identity providers on a short screen. Both columns now scroll
  their own content and centre with auto margins rather than `justify-content: center`, which would
  strand the overflow above the scroll origin.

  Review follow-ups: the card's focus ring took `border-radius: inherit`, which resolves to `0` on a
  pseudo-element (the property is not inherited, and `inherit` takes from the originating anchor
  rather than the positioned card), so it drew square around a rounded tile; the login screen gains
  the repo's first `@media (forced-colors: active)` block, since Windows High Contrast substitutes
  the card fill, border token and hover tint away and this is the one surface a user meets before
  any other; and landscape phones are handled, where the width-only breakpoints left the sign-in
  controls off the bottom of the screen.

  The stacked layout's banner is now sized by its height rule rather than by a flex grow ratio. It
  carried `flex: var(--mj-login-banner-flex, 1.05)`, whose shorthand sets flex-basis to `0%`, so
  every `height` in the stacked breakpoints was dead — invisible until the sign-in column gained
  `overflow-y: auto`, which dropped its automatic minimum size to zero and handed the layout to the
  ratio. So THIS DOES CHANGE the stacked banner for an app that binds nothing: 183px to 92px at
  844x390 and 277px to 196px at 820x560, in both cases returning the sign-in options to the screen.
  Portrait is deliberately unchanged at 422px.

  Two tokens are added alongside `--mj-login-panel-text` — `--mj-login-panel-text-secondary` and
  `--mj-login-panel-text-muted` — so a themed panel carries the picker's whole text ramp instead of
  only its body colour. Both default to the semantic tokens.

  Apart from the stacked banner above, no behaviour or visual change for an app that binds nothing,
  projects nothing and themes nothing.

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

- db4e210: - `@memberjunction/ng-base-forms`:
  - Extract declarative `[mjRecordLink]` directive (`MjRecordLinkDirective`), `<mj-record-link>` component (`MjRecordLinkComponent`), and body-mounted singleton `MjRecordPreviewPopoverService` so any custom form header, `BaseFormPanel`, or dashboard widget can attach hover-intent record previews, inline Quick Edit with live propagation to virtual display fields, standard/polymorphic FK resolution, and `FormNavigationEvent` navigation. Refactor `<mj-form-field>` and `<mj-record-links>` to share the same DRY infrastructure.
  - Upgrade `<mj-record-preview-popover>` (`MjRecordPreviewPopoverComponent`) with an Option A header micro-cluster (Copy ID pill, `[✎]` Quick Edit, `[↗]` New Tab), clickable record title (`Record →`), auto-spanning wide fields (`grid-column: 1 / -1`), contextual `Cancel`/`Save` footer only in edit mode, cancellable `BeforeQuickEditSave` / `AfterQuickEditSaved` events, and 3-tier `@RegisterClass(MjRecordPreviewPopoverComponent, ...)` / `ClassFactory` runtime specialization (`ResolveRecordPreviewPopoverType`).
  - Add one-click Quick Unlink for nullable outgoing foreign keys inside `<mj-record-links>`.
  - `@memberjunction/ng-ui-components`:
    - Add general-purpose, zero-domain-knowledge `<mj-burst-cluster-strip>` (`MJBurstClusterStripComponent`) for irregular time-series event streams with generic `[Items]` or raw `[Data]` + `[FieldMap]` binding, configurable grouping & resolution (`Resolution`: `'auto' | 'session' | 'day' | 'week' | 'month' | 'quarter' | 'year'`, `CoalesceStrategy`: `'adaptive-era' | 'merge-closest'`, `SessionGapHours`, `GroupSameCalendarDay`, `MaxClusters`, `EraZoomThreshold`), semantic Click-to-Zoom on multi-year era cards, rich imperative methods, and cancellable `Before*` / `After*` events.
  - `@memberjunction/ng-record-changes`:
    - Consume `<mj-burst-cluster-strip>` from `@memberjunction/ng-ui-components` to replace the linear 12-bucket spark-bar chart with a **Burst-Aware Cluster Strip (Time-Gap Compression)** with multi-year adaptive era zoom and click-to-filter session cards.
    - Add a Cross-Version Diff Comparison workbench (`vA ↔ vB`) to `<mj-record-changes>`, allowing users to compare any two historical snapshots or compare a historical snapshot against the live record state.
  - `@memberjunction/codegen-lib`: Prevent foreign keys, polymorphic `RecordID` columns (`EntityIDFieldName` set or `*RecordID`/`*RecordPrimaryKey` naming), and columns on tables with an `MJ: Entities` FK from being auto-selected as `IsNameField`.
  - `@memberjunction/ng-explorer-core` & `@memberjunction/ng-explorer-app`: Fix infinite loading screen hang when navigating to an invalid or unmatched URL by handling `NavigationError` / `NavigationCancel` in `ShellComponent.ngOnInit` and falling back to the active workspace tab or landing app when a deep link fails to resolve.
- b1e628e: Removes the legacy pre-`mjButton` button system from the Explorer global stylesheet (`_common.scss`): `.mj-btn-primary`, `.mj-btn-secondary`, `.mj-btn-ghost`, `.mj-btn-icon-only`, `.mj-btn-sm`, `.mj-btn-lg`, and the `.mj-btn-icon` child rule, plus two viewport overrides of `.mj-btn`. Buttons use `mjButton` with `variant`/`size` inputs, or the BEM classes `mj-btn mj-btn--<variant> mj-btn--<size>` where a directive cannot be applied. Class-for-class: `mj-btn-primary` → `mj-btn--primary`; `mj-btn-secondary` (transparent, brand border) → `mj-btn--outline`; `mj-btn-ghost` → `mj-btn--flat`; `mj-btn-icon-only` → `mj-btn--icon`; `mj-btn-sm` → `mj-btn--sm`; `mj-btn-lg` → `mj-btn--lg`. Also removes the dead Kendo-era icon-card and skip-icon rule sets (`.mj-icon-card*`, `.mj-card-icon*`, `.mj-card-actions`, `.skip-icon*`, every `.k-*` selector) and tokenizes the stylesheet's remaining hardcoded colors; the modal backdrop now uses `--mj-bg-overlay`. The Files grid's row action buttons now use `mj-btn--flat mj-btn--sm` instead of the undefined `mj-btn-flat mj-btn-sm`. Apps that consume `@memberjunction/ng-explorer-app/dist/styles.scss` and still write any removed class in a template should migrate to `mjButton`. Follow-ups landed in the same change: the parallel single-dash `.mj-btn-*` selectors in `_shared-patterns.scss` and explorer-settings are gone (explorer-settings' unused `_md3-shared.css` is deleted outright); the consumer-less `.mj-modal-overlay` / `.mj-modal` / `.mj-modal-sm..xl` / `.mj-modal-close` / `.mj-modal-confirm*` / `.mj-modal-loading*` rules are removed while `.mj-modal-header/-body/-footer` stay; the Files grid drops its unreachable `.grid-action-btn` / `.action-buttons` component CSS; and the two leftover Kendo drawer `querySelector` calls in the Explorer shell and `MJInitializationService.NavigateToInitialRoute` are removed (a bare `/` initial path is left to the router's default route, which is what already happened).
- bfa2621: The floating chat overlay now follows the shell's chrome policy. `Shell.ChatOverlay.Enabled` already switched the bubble platform-wide, but a host's `BaseShellChromePolicy` could narrow search, notifications and the app switcher per user and not the overlay, so a host that owns its own AI surface for one audience (a learner portal) had to hide the bubble with route-scoped CSS.
  - `ShellChromeFlags` gains `chatOverlay`, baselined from `Shell.ChatOverlay.Enabled` and narrow-only like the other booleans: a policy can turn it off, never back on past Instance Config.
  - `ShellComponent.ChromeFlags` exposes the resolved set. `MJExplorerAppComponent.ShowChatOverlay` reads `chatOverlay` from the shell through a view query, falling back to its own Instance Config read until the shell renders. One policy instance, one `Changed`.
  - Tests: the narrowing and widen-ceiling cases in the chrome policy spec, the shell getter, and an explorer-app spec for shell-driven vs fallback.

- 19119a8: Replace CSS keyword colours (`white`, `darkblue`) with design tokens: text on brand-primary backgrounds uses `--mj-brand-on-primary`, text on status and muted backgrounds uses `--mj-text-inverse`, and link text uses `--mj-text-link`.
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
- Updated dependencies [e97d95c]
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
- Updated dependencies [0eeb89d]
- Updated dependencies [ecf36eb]
- Updated dependencies [cc36de5]
- Updated dependencies [9cb815b]
- Updated dependencies [709de1a]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [5114c10]
- Updated dependencies [37891d3]
- Updated dependencies [6ad6434]
- Updated dependencies [e4c355e]
- Updated dependencies [6dce70c]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1d6e3e8]
- Updated dependencies [d2db108]
- Updated dependencies [dfe40a4]
- Updated dependencies [d43d86e]
- Updated dependencies [b5955fb]
- Updated dependencies [a3539d2]
- Updated dependencies [db39145]
- Updated dependencies [41274aa]
- Updated dependencies [a4b23b7]
- Updated dependencies [91cba84]
- Updated dependencies [1ea684f]
- Updated dependencies [95c7682]
- Updated dependencies [b14c72f]
- Updated dependencies [281724a]
- Updated dependencies [a6a4656]
- Updated dependencies [c671f85]
- Updated dependencies [49f26d9]
- Updated dependencies [5e4205c]
- Updated dependencies [7be1684]
- Updated dependencies [21f9e15]
- Updated dependencies [1090caa]
- Updated dependencies [c8c48e1]
- Updated dependencies [f2248d5]
- Updated dependencies [81aea34]
- Updated dependencies [7384dd6]
- Updated dependencies [75d4e8c]
- Updated dependencies [6849b00]
- Updated dependencies [67f6c85]
- Updated dependencies [ac9b00b]
- Updated dependencies [9d6f675]
- Updated dependencies [b4e2ceb]
- Updated dependencies [9898079]
- Updated dependencies [eb3a8d3]
- Updated dependencies [0b509c0]
- Updated dependencies [189b702]
- Updated dependencies [5037000]
- Updated dependencies [5465489]
- Updated dependencies [3bace5a]
- Updated dependencies [88e6902]
- Updated dependencies [709f269]
- Updated dependencies [953086f]
- Updated dependencies [83486cf]
- Updated dependencies [bb3028a]
- Updated dependencies [6dc3aa9]
- Updated dependencies [24fce37]
- Updated dependencies [c87f87a]
- Updated dependencies [f4cd5fb]
- Updated dependencies [e1fd4c1]
- Updated dependencies [a3d6182]
- Updated dependencies [28fdf22]
- Updated dependencies [4248fb3]
- Updated dependencies [e1dd673]
- Updated dependencies [f3c6161]
- Updated dependencies [d29b5c2]
- Updated dependencies [59e32e0]
- Updated dependencies [d122a41]
- Updated dependencies [0a7c255]
- Updated dependencies [0adaf76]
- Updated dependencies [0ff7523]
- Updated dependencies [f7d5ab5]
- Updated dependencies [b5c11d3]
- Updated dependencies [d86bcbc]
- Updated dependencies [555a3f3]
- Updated dependencies [307da67]
- Updated dependencies [c7418dc]
- Updated dependencies [5d83ba4]
- Updated dependencies [42df19d]
- Updated dependencies [cc0814d]
- Updated dependencies [4283a82]
- Updated dependencies [a65dfb8]
- Updated dependencies [d6b39c4]
- Updated dependencies [5f0baf7]
- Updated dependencies [f65fec7]
- Updated dependencies [513e608]
- Updated dependencies [ef43cf3]
- Updated dependencies [6e6e3f1]
- Updated dependencies [ea4080e]
- Updated dependencies [9b5b489]
- Updated dependencies [cb205de]
- Updated dependencies [b44c7cf]
- Updated dependencies [0c634ba]
- Updated dependencies [a6f8c1c]
- Updated dependencies [f78fd63]
- Updated dependencies [56d7614]
- Updated dependencies [223669e]
- Updated dependencies [1ce4217]
- Updated dependencies [6aa41c7]
- Updated dependencies [683f652]
- Updated dependencies [26c0178]
- Updated dependencies [594f2e0]
- Updated dependencies [914e6ff]
- Updated dependencies [67f6c85]
- Updated dependencies [a8be410]
- Updated dependencies [b87e4ac]
- Updated dependencies [d665a6e]
- Updated dependencies [7316ac3]
- Updated dependencies [91be34f]
- Updated dependencies [f325baa]
- Updated dependencies [9ce7cf4]
- Updated dependencies [0fb3649]
- Updated dependencies [131f3c4]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [705ab4e]
- Updated dependencies [a7da50b]
- Updated dependencies [0f04590]
- Updated dependencies [90eea38]
- Updated dependencies [5fed75a]
- Updated dependencies [4c0eaec]
- Updated dependencies [e225ece]
- Updated dependencies [3b7c949]
- Updated dependencies [1cb1d52]
- Updated dependencies [96daca8]
- Updated dependencies [aa912ca]
- Updated dependencies [1d43161]
- Updated dependencies [09c7d57]
- Updated dependencies [f26084f]
- Updated dependencies [45ba6be]
- Updated dependencies [542795b]
- Updated dependencies [b081ac9]
- Updated dependencies [c157749]
- Updated dependencies [db39145]
- Updated dependencies [f48dffc]
- Updated dependencies [41c2c08]
- Updated dependencies [630bb88]
- Updated dependencies [e69634e]
- Updated dependencies [7658d68]
- Updated dependencies [7110019]
- Updated dependencies [eedb293]
- Updated dependencies [6779eed]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [fcc3f03]
- Updated dependencies [1214eca]
- Updated dependencies [29b6ec3]
- Updated dependencies [1141164]
- Updated dependencies [44faf83]
- Updated dependencies [17cc774]
- Updated dependencies [dae1d31]
- Updated dependencies [bfd67c6]
- Updated dependencies [575bfae]
- Updated dependencies [80905a1]
- Updated dependencies [4c97994]
- Updated dependencies [397ae9a]
- Updated dependencies [08b3d7b]
- Updated dependencies [20650af]
- Updated dependencies [7e72c86]
- Updated dependencies [dbc3462]
- Updated dependencies [130cc7e]
- Updated dependencies [a17a228]
- Updated dependencies [8a26af6]
- Updated dependencies [6b08ebf]
- Updated dependencies [5fed75a]
- Updated dependencies [ee1f0d9]
- Updated dependencies [ce758af]
- Updated dependencies [89a5b59]
- Updated dependencies [2a7a098]
- Updated dependencies [4fb501e]
- Updated dependencies [c388714]
- Updated dependencies [5a5f8d5]
- Updated dependencies [666d078]
- Updated dependencies [ae78a45]
- Updated dependencies [b2f8b5b]
- Updated dependencies [4cff918]
- Updated dependencies [9845c00]
- Updated dependencies [dcfdda4]
- Updated dependencies [d714f25]
- Updated dependencies [989b3d0]
- Updated dependencies [4889ca0]
- Updated dependencies [1ea4085]
- Updated dependencies [975948b]
- Updated dependencies [22c9074]
- Updated dependencies [88b85fc]
- Updated dependencies [891dc77]
- Updated dependencies [0a952ee]
- Updated dependencies [ee81865]
- Updated dependencies [efbe5f5]
- Updated dependencies [cb1e602]
- Updated dependencies [a70af2d]
- Updated dependencies [aee2d53]
- Updated dependencies [279b93e]
- Updated dependencies [84fc9d4]
- Updated dependencies [5984aea]
- Updated dependencies [038f7dc]
- Updated dependencies [87babe6]
- Updated dependencies [54cd610]
- Updated dependencies [1bed7f7]
- Updated dependencies [8420f36]
- Updated dependencies [6328ed3]
- Updated dependencies [b6b3990]
- Updated dependencies [3977917]
- Updated dependencies [20d1f4a]
- Updated dependencies [f0c78c3]
- Updated dependencies [d61b425]
- Updated dependencies [4ef13d6]
- Updated dependencies [6a19f78]
- Updated dependencies [e402de5]
- Updated dependencies [74d9357]
- Updated dependencies [a5b4a72]
- Updated dependencies [8b90b41]
- Updated dependencies [eee025e]
- Updated dependencies [02bb563]
- Updated dependencies [104125c]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [7d9b179]
- Updated dependencies [db4e210]
- Updated dependencies [d296edd]
- Updated dependencies [66fd011]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [509d2aa]
- Updated dependencies [68f5c01]
- Updated dependencies [093e0dd]
- Updated dependencies [f41442f]
- Updated dependencies [196160a]
- Updated dependencies [663ff80]
- Updated dependencies [afe9eb4]
- Updated dependencies [5513c2a]
- Updated dependencies [90829e3]
- Updated dependencies [b1e628e]
- Updated dependencies [1d29837]
- Updated dependencies [36cdad5]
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
- Updated dependencies [f2f6f4b]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [c7d1170]
- Updated dependencies [36a3f9e]
- Updated dependencies [382b9aa]
- Updated dependencies [539dfe3]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [0a3a56a]
- Updated dependencies [7a08dc1]
- Updated dependencies [005612e]
- Updated dependencies [bfa2621]
- Updated dependencies [60bd774]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [ac18db8]
- Updated dependencies [35da130]
- Updated dependencies [5b41d48]
- Updated dependencies [4b9542c]
- Updated dependencies [28c92e0]
- Updated dependencies [5f707d1]
- Updated dependencies [f0db019]
- Updated dependencies [369e229]
- Updated dependencies [ba00ac7]
- Updated dependencies [8a5d2c0]
- Updated dependencies [d13cf6b]
- Updated dependencies [aca4317]
- Updated dependencies [d52f9ba]
- Updated dependencies [d0a8dbf]
- Updated dependencies [fbad999]
- Updated dependencies [ec97ad4]
- Updated dependencies [b1b6d3d]
- Updated dependencies [0e5a4cd]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [718b01c]
- Updated dependencies [19119a8]
- Updated dependencies [57fea6a]
- Updated dependencies [374b1a4]
- Updated dependencies [2c590b0]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e2fa695]
- Updated dependencies [e8258a1]
- Updated dependencies [2854a2e]
- Updated dependencies [b0b2cc9]
- Updated dependencies [8766e99]
- Updated dependencies [dc38250]
- Updated dependencies [f8ddfdc]
- Updated dependencies [fc3da91]
- Updated dependencies [49e0bd8]
  - @memberjunction/core-entities@6.2.0
  - @memberjunction/ai-core-plus@6.2.0
  - @memberjunction/ng-conversations@6.2.0
  - @memberjunction/ng-explorer-core@6.2.0
  - @memberjunction/core@6.2.0
  - @memberjunction/ng-shared@6.2.0
  - @memberjunction/ng-auth-services@6.2.0
  - @memberjunction/ng-bootstrap@6.2.0
  - @memberjunction/ng-workspace-initializer@6.2.0
  - @memberjunction/ai-agent-client@6.2.0
  - @memberjunction/ng-base-application@6.2.0
  - @memberjunction/theme-engine@6.2.0
  - @memberjunction/ng-notifications@6.2.0
  - @memberjunction/ng-explorer-service-worker@6.2.0
  - @memberjunction/ng-feedback@6.2.0
  - @memberjunction/ng-realtime-channels@6.2.0
  - @memberjunction/ng-base-types@6.2.0
  - @memberjunction/ng-agent-client@6.2.0

## 6.2.0-edge.8

### Minor Changes

- 9cb815b: Add Anchored Conversations and Record Commenting across the database schema (`AnchorType`, `AnchorKey`, `AnchorMetadata` with `IConversationAnchorMetadata`, `IsResolved`, `ResolvedByUserID`, `ResolvedAt`), `ConversationEngine`, server-side RLS + FLS read enforcement (`AnchoredConversationPostRunViewHook` on `MJ: Conversations` and `MJ: Conversation Details`), two-stage write-time FLS restricted-field classification via `AIPromptRunner` (`Anchored Comment Restricted Field Classifier`) without value-matching refusal oracles or restricted `quotedValue` snapshots, FLS/RLS-aware `@mention` notifications, entity-level commenting configuration (`MJ: Entities.Configuration.Comments.Enabled` and `RequiredPermission` — enabled by default and configurable per entity via `Configuration.Comments.Enabled: false`), record-bound "Ask AI" overlay conversations (`LinkedEntityID` + `LinkedRecordID`), and `@memberjunction/ng-base-forms` (`<mj-record-comments>` with `MJ_CommentsPanel_Width` user preference persistence, field/section/group comment badges, `FormSectionIndicators` rollup, and click-to-navigate anchor scrolling).

### Patch Changes

- Updated dependencies [6c36fb6]
- Updated dependencies [9cb815b]
- Updated dependencies [d2db108]
- Updated dependencies [c671f85]
- Updated dependencies [6849b00]
- Updated dependencies [0b509c0]
- Updated dependencies [59e32e0]
- Updated dependencies [5f0baf7]
- Updated dependencies [a6f8c1c]
- Updated dependencies [56d7614]
- Updated dependencies [9ce7cf4]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [e69634e]
- Updated dependencies [539dfe3]
- Updated dependencies [ac18db8]
  - @memberjunction/core@6.2.0-edge.8
  - @memberjunction/core-entities@6.2.0-edge.8
  - @memberjunction/ng-conversations@6.2.0-edge.8
  - @memberjunction/ng-auth-services@6.2.0-edge.8
  - @memberjunction/ng-bootstrap@6.2.0-edge.8
  - @memberjunction/ng-explorer-core@6.2.0-edge.8
  - @memberjunction/ai-core-plus@6.2.0-edge.8
  - @memberjunction/ai-agent-client@6.2.0-edge.8
  - @memberjunction/ng-base-application@6.2.0-edge.8
  - @memberjunction/ng-shared@6.2.0-edge.8
  - @memberjunction/ng-workspace-initializer@6.2.0-edge.8
  - @memberjunction/ng-base-types@6.2.0-edge.8
  - @memberjunction/ng-feedback@6.2.0-edge.8
  - @memberjunction/ng-notifications@6.2.0-edge.8
  - @memberjunction/ng-realtime-channels@6.2.0-edge.8
  - @memberjunction/ng-agent-client@6.2.0-edge.8
  - @memberjunction/ng-explorer-service-worker@6.2.0-edge.8
  - @memberjunction/theme-engine@6.2.0-edge.8

## 6.2.0-edge.7

### Minor Changes

- b0b2cc9: Add Video Studio (`@memberjunction/video-studio-core`, `@memberjunction/video-studio`, `@memberjunction/video-studio-render-worker`), including the Video Studio orchestrator agent and its Pre-Production, Render, Critic, and Repair stages, deterministic G1–G6 quality gates and rubric scoring, optional spoken voiceover narration (`VideoNarrationSpec.Enabled`) with automatic `<audio>` track injection in `BuildRenderBundle`, the isolated HyperFrames render worker and `LocalWorker`, `Remote`, and `Docker` render drivers, the Video Studio application (`Productions`, `Brand Kits`, `Archetypes`) with a built-in `ng-conversations` right-side slide-in copilot pinned to the Video Studio agent, the `Video Production` artifact type and viewer plugin, the `Produce Video` action, and the `VideoStudio.SetupHealth` remote operation and setup health card. Add general `MJ: Brand Kits` (`@memberjunction/ng-brand-kits`) for shared palette, typography, logo, voice, and generation policy management. The Video Studio pages share one right-side slide-in (chat from the first open, the brief above the composer, Iterate on the same conversation), pages can hide the floating chat bubble with `SuppressChatOverlay` in their agent context, and `@memberjunction/ng-brand-kits` adds a brand kit creator with a live preview. Add video generation (`BaseVideoGenerator`, `AIVideoRunner`, the Black Forest Labs FLUX 3 video driver, the `Generate Video` action, and `Per Second` pricing unit support), pre-call generation spend-cap enforcement, and FLUX.2 Pro endpoint, polling, and reported-cost recording fixes. Generated assets are always disclosed in the viewer, inline preview, review notes, and manifest provenance, never stand in for data or `NeverInvent` items, and any integrity criterion failure or synthetic person violation blocks delivery even when repair rounds are exhausted.

  Add the `Consult` sub-agent chat-handling channel (`AIAgent.ChatHandlingOption`, `AIAgent.MaxSubAgentConsultRounds`, `AIAgentRelationship.ChatHandlingOption`), caller-chosen sub-agent configuration presets (`AIAgentRelationship.ConfigurationPresetID`), sub-agent consultation and `resumeRunId` resumption across child, related, parallel, and native sub-agent paths, and root escalation to `MJ: AI Agent Requests` when consult rounds are exhausted. Add peer-to-peer Sage transfers (`Handoff` step type, inline `mj-agent-handoff-card`, conversation ownership chrome, and `FollowHandoffs` messaging-adapter support). `SaveAgentRunMedia` now persists `FileID` on `MJ: AI Agent Run Medias` rows, the artifact viewer registers dedicated Video and Audio plugins, and `AgentScheduledJobDriver` forwards `ConfigurationID` when starting scheduled agent runs.

  Task graphs opted in through agent metadata (`enableTaskGraphs`) now run through `LoopAgentType` with merged prompt parameters and parent hierarchy cycle guards. Explicit `@Sage` mentions or clicking Return to Sage ends specialist agent continuity in every conversation. Follow-up messages to a continued specialist agent resolve that agent's own configuration preset rather than forwarding the conversation manager's preset. Typing a reply in the conversation thread resumes an open sub-agent consult escalated to the user, matching the requests dashboard flow. `ChatHandlingOption = 'Retry'` re-prompts the loop and returns a sub-agent's question to the parent as a result rather than ending the run, capped by the unproductive-retry limit. Claude Opus 5.5, Claude Fable 5.1, Claude Sonnet 5.5, and Gemini 3.8 Flash now declare Image and File (and Gemini also Audio and Video) input modalities; Computer Use auto-select now picks Claude Opus 5.5 or Claude Fable 5.1 instead of the text-only fallback, which can change that feature's cost, and chat file attachments turn on for agents using these models. Also harden regex parsing in `@memberjunction/ai-form-builder` and `@memberjunction/database-designer-core` against polynomial backtracking (ReDoS).

  The Video Studio render worker requires Node >= 22 and system `ffmpeg` on `PATH`; the `Docker` render driver is recommended for production deployments.

### Patch Changes

- 555a3f3: Add the Excel add-in's first release: a unified **Export ▾** toolbar menu across entity grids (both `(Default)` entity views and saved views) and query results grids offers **Open in Excel** alongside snapshot export, downloading a connected workbook that holds no rows and fills, in Excel, with what the person who opens it can see. Inside Excel, the MemberJunction task pane supports connecting to any MemberJunction server (via Office Dialog sign-in or external-browser encrypted connection-code handoff), browsing Applications, Entities, Saved Views, and Query Categories/Saved Queries with parameters directly from any workbook, and managing/refreshing all connected worksheets. New packages `@memberjunction/excel-addin` (workbook contract, typed `ExcelAddin.*` Remote Operations, encrypted sign-in handoff, the add-in pane) and `@memberjunction/excel-addin-server` (a Server Extension that serves the add-in and a per-host manifest, plus the operations' server bodies). Excel signs in through Explorer's new `office/connect` page, which Explorer renders on its own like the OAuth callback, and holds a per-user API key scoped to `view:run` and `query:run`. Off until a host configures the `ExcelAddinServerExtension`; see `guides/EXCEL_ADDIN_GUIDE.md`.
- 19119a8: Replace CSS keyword colours (`white`, `darkblue`) with design tokens: text on brand-primary backgrounds uses `--mj-brand-on-primary`, text on status and muted backgrounds uses `--mj-text-inverse`, and link text uses `--mj-text-link`.
- Updated dependencies [1419ba7]
- Updated dependencies [c93c0f8]
- Updated dependencies [ecf36eb]
- Updated dependencies [91cba84]
- Updated dependencies [1ea684f]
- Updated dependencies [a6a4656]
- Updated dependencies [c8c48e1]
- Updated dependencies [9d6f675]
- Updated dependencies [3bace5a]
- Updated dependencies [709f269]
- Updated dependencies [953086f]
- Updated dependencies [f4cd5fb]
- Updated dependencies [555a3f3]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [f65fec7]
- Updated dependencies [0fb3649]
- Updated dependencies [4c0eaec]
- Updated dependencies [b081ac9]
- Updated dependencies [eedb293]
- Updated dependencies [6779eed]
- Updated dependencies [397ae9a]
- Updated dependencies [89a5b59]
- Updated dependencies [efbe5f5]
- Updated dependencies [5984aea]
- Updated dependencies [4ef13d6]
- Updated dependencies [8b90b41]
- Updated dependencies [509d2aa]
- Updated dependencies [9a2d7cc]
- Updated dependencies [36a3f9e]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [aca4317]
- Updated dependencies [19119a8]
- Updated dependencies [b0b2cc9]
- Updated dependencies [f8ddfdc]
  - @memberjunction/ai-core-plus@6.2.0-edge.7
  - @memberjunction/core-entities@6.2.0-edge.7
  - @memberjunction/ng-conversations@6.2.0-edge.7
  - @memberjunction/core@6.2.0-edge.7
  - @memberjunction/ng-base-application@6.2.0-edge.7
  - @memberjunction/ng-explorer-core@6.2.0-edge.7
  - @memberjunction/ng-workspace-initializer@6.2.0-edge.7
  - @memberjunction/ng-auth-services@6.2.0-edge.7
  - @memberjunction/ng-bootstrap@6.2.0-edge.7
  - @memberjunction/ai-agent-client@6.2.0-edge.7
  - @memberjunction/ng-shared@6.2.0-edge.7
  - @memberjunction/ng-realtime-channels@6.2.0-edge.7
  - @memberjunction/ng-agent-client@6.2.0-edge.7
  - @memberjunction/ng-base-types@6.2.0-edge.7
  - @memberjunction/ng-notifications@6.2.0-edge.7
  - @memberjunction/ng-feedback@6.2.0-edge.7
  - @memberjunction/ng-explorer-service-worker@6.2.0-edge.7
  - @memberjunction/theme-engine@6.2.0-edge.7

## 6.2.0-edge.6

### Patch Changes

- b5955fb: The org brand overlay now survives a cold load. `ApplyBrandOverlay()` persisted only the overlay id, and the overlay stylesheet is a session Blob, so after a reload the pre-paint script restored the `data-theme-overlay` attribute with no CSS behind it: the shell's loading screen and the sign-in page rendered MJ's default tokens until workspace bootstrap re-emitted the overlay at the end of its metadata refresh.
  - `ApplyBrandOverlay()` persists the emitted overlay CSS beside the id (`mj-theme-overlay-css`, JSON `{ id, css }`). A session-only overlay (`persist: false`, the Theme Studio preview) persists neither.
  - New `ThemeService.RestorePersistedBrandOverlay()` re-injects that CSS as a `<style>` and sets the attribute from localStorage alone, and records the overlay id so `Initialize()` keeps the attribute until bootstrap registers the brand. Bootstrap's real `<link>` replaces the preloaded `<style>`; a CSS entry whose id no longer matches the persisted overlay is dropped as stale; `ClearBrandOverlay()` removes both. localStorage failures are swallowed as before.
  - `MJExplorerAppComponent` calls the restore in its constructor, before the sign-in page or the shell's loading screen renders.
  - `ng-workspace-initializer`: when bootstrap's brand query succeeds and finds no active brand, it calls `ClearBrandOverlay()`, so a brand restored from localStorage cannot outlive its retirement; a failed query leaves the cached brand alone. The service tracks a restored overlay as pending until bootstrap confirms or clears it (not inferred from the preload `<style>`'s presence), the preload lookup is an attribute walk so an id with selector metacharacters cannot throw from the constructor, and a re-apply of the same brand skips the CSS write.
  - `ng-auth-services`: the logout cache clearing now preserves `mj-theme-overlay-css` alongside `mj-theme` and `mj-theme-overlay`, so a sign-out followed by a sign-in still has the CSS to restore. Without it the sign-in cold load had the attribute and no stylesheet behind it.

  Verified live: on a cold reload the loading screen is branded at the first instant it exists (~400 ms, before any real stylesheet link), and the real overlay link takes over once bootstrap completes.

- db4e210: - `@memberjunction/ng-base-forms`:
  - Extract declarative `[mjRecordLink]` directive (`MjRecordLinkDirective`), `<mj-record-link>` component (`MjRecordLinkComponent`), and body-mounted singleton `MjRecordPreviewPopoverService` so any custom form header, `BaseFormPanel`, or dashboard widget can attach hover-intent record previews, inline Quick Edit with live propagation to virtual display fields, standard/polymorphic FK resolution, and `FormNavigationEvent` navigation. Refactor `<mj-form-field>` and `<mj-record-links>` to share the same DRY infrastructure.
  - Upgrade `<mj-record-preview-popover>` (`MjRecordPreviewPopoverComponent`) with an Option A header micro-cluster (Copy ID pill, `[✎]` Quick Edit, `[↗]` New Tab), clickable record title (`Record →`), auto-spanning wide fields (`grid-column: 1 / -1`), contextual `Cancel`/`Save` footer only in edit mode, cancellable `BeforeQuickEditSave` / `AfterQuickEditSaved` events, and 3-tier `@RegisterClass(MjRecordPreviewPopoverComponent, ...)` / `ClassFactory` runtime specialization (`ResolveRecordPreviewPopoverType`).
  - Add one-click Quick Unlink for nullable outgoing foreign keys inside `<mj-record-links>`.
  - `@memberjunction/ng-ui-components`:
    - Add general-purpose, zero-domain-knowledge `<mj-burst-cluster-strip>` (`MJBurstClusterStripComponent`) for irregular time-series event streams with generic `[Items]` or raw `[Data]` + `[FieldMap]` binding, configurable grouping & resolution (`Resolution`: `'auto' | 'session' | 'day' | 'week' | 'month' | 'quarter' | 'year'`, `CoalesceStrategy`: `'adaptive-era' | 'merge-closest'`, `SessionGapHours`, `GroupSameCalendarDay`, `MaxClusters`, `EraZoomThreshold`), semantic Click-to-Zoom on multi-year era cards, rich imperative methods, and cancellable `Before*` / `After*` events.
  - `@memberjunction/ng-record-changes`:
    - Consume `<mj-burst-cluster-strip>` from `@memberjunction/ng-ui-components` to replace the linear 12-bucket spark-bar chart with a **Burst-Aware Cluster Strip (Time-Gap Compression)** with multi-year adaptive era zoom and click-to-filter session cards.
    - Add a Cross-Version Diff Comparison workbench (`vA ↔ vB`) to `<mj-record-changes>`, allowing users to compare any two historical snapshots or compare a historical snapshot against the live record state.
  - `@memberjunction/codegen-lib`: Prevent foreign keys, polymorphic `RecordID` columns (`EntityIDFieldName` set or `*RecordID`/`*RecordPrimaryKey` naming), and columns on tables with an `MJ: Entities` FK from being auto-selected as `IsNameField`.
  - `@memberjunction/ng-explorer-core` & `@memberjunction/ng-explorer-app`: Fix infinite loading screen hang when navigating to an invalid or unmatched URL by handling `NavigationError` / `NavigationCancel` in `ShellComponent.ngOnInit` and falling back to the active workspace tab or landing app when a deep link fails to resolve.
- bfa2621: The floating chat overlay now follows the shell's chrome policy. `Shell.ChatOverlay.Enabled` already switched the bubble platform-wide, but a host's `BaseShellChromePolicy` could narrow search, notifications and the app switcher per user and not the overlay, so a host that owns its own AI surface for one audience (a learner portal) had to hide the bubble with route-scoped CSS.
  - `ShellChromeFlags` gains `chatOverlay`, baselined from `Shell.ChatOverlay.Enabled` and narrow-only like the other booleans: a policy can turn it off, never back on past Instance Config.
  - `ShellComponent.ChromeFlags` exposes the resolved set. `MJExplorerAppComponent.ShowChatOverlay` reads `chatOverlay` from the shell through a view query, falling back to its own Instance Config read until the shell renders. One policy instance, one `Changed`.
  - Tests: the narrowing and widen-ceiling cases in the chrome policy spec, the shell getter, and an explorer-app spec for shell-driven vs fallback.

- Updated dependencies [622f166]
- Updated dependencies [4c6a28b]
- Updated dependencies [cc36de5]
- Updated dependencies [709de1a]
- Updated dependencies [d43d86e]
- Updated dependencies [b5955fb]
- Updated dependencies [281724a]
- Updated dependencies [1090caa]
- Updated dependencies [f2248d5]
- Updated dependencies [0ff7523]
- Updated dependencies [f7d5ab5]
- Updated dependencies [b5c11d3]
- Updated dependencies [5d83ba4]
- Updated dependencies [a65dfb8]
- Updated dependencies [cb205de]
- Updated dependencies [914e6ff]
- Updated dependencies [3b7c949]
- Updated dependencies [09c7d57]
- Updated dependencies [f26084f]
- Updated dependencies [1141164]
- Updated dependencies [dae1d31]
- Updated dependencies [4c97994]
- Updated dependencies [cb1e602]
- Updated dependencies [7d9b179]
- Updated dependencies [db4e210]
- Updated dependencies [d296edd]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [68f5c01]
- Updated dependencies [663ff80]
- Updated dependencies [36cdad5]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [bfa2621]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [5b41d48]
- Updated dependencies [718b01c]
- Updated dependencies [374b1a4]
  - @memberjunction/ai-core-plus@6.2.0-edge.6
  - @memberjunction/core-entities@6.2.0-edge.6
  - @memberjunction/core@6.2.0-edge.6
  - @memberjunction/ng-shared@6.2.0-edge.6
  - @memberjunction/ng-explorer-core@6.2.0-edge.6
  - @memberjunction/ng-bootstrap@6.2.0-edge.6
  - @memberjunction/ng-auth-services@6.2.0-edge.6
  - @memberjunction/ng-workspace-initializer@6.2.0-edge.6
  - @memberjunction/ng-conversations@6.2.0-edge.6
  - @memberjunction/theme-engine@6.2.0-edge.6
  - @memberjunction/ng-notifications@6.2.0-edge.6
  - @memberjunction/ai-agent-client@6.2.0-edge.6
  - @memberjunction/ng-realtime-channels@6.2.0-edge.6
  - @memberjunction/ng-base-application@6.2.0-edge.6
  - @memberjunction/ng-base-types@6.2.0-edge.6
  - @memberjunction/ng-feedback@6.2.0-edge.6
  - @memberjunction/ng-agent-client@6.2.0-edge.6
  - @memberjunction/ng-explorer-service-worker@6.2.0-edge.6

## 6.2.0-edge.5

### Minor Changes

- 1cb1d52: Login Studio: design the Explorer sign-in page on the default theme.
  - **Schema:** `MJ: Themes` gains `LoginScreen` (published) and `LoginScreenDraft`. `MJThemeEntityExtended`
    refuses a design the login screen cannot draw safely (`StoredLoginDesignProblems` in
    `@memberjunction/theme-engine`, the same contract the editor checks).
  - **App:** Login Studio (`LoginStudioResource`) edits blocks, layout, background and colors, saves a draft
    and publishes it.
  - **Public route:** `GET /auth/login-screen` serves the default Active theme's published design, logos and
    seeds, sanitized (`SanitizePublicLoginScreen`) on the server and again in the browser. Drafts are never
    served to anonymous visitors; signed-in users who can read themes can read them.
  - **Login screen:** `<mj-explorer-app>` draws a published design through `<mj-login-region>` and wears the
    default theme's brand colors before sign-in. A host's `mjLoginSlot` templates still win;
    `UsePublishedLoginScreen = false` keeps the screen as the host's own inputs and CSS draw it.

### Patch Changes

- c159e2f: MJAPI can now live under a path prefix without per-route CDN patches (#5674). A new setting, `MJAPI_BASE_PATH` (default `/`), is the prefix MJAPI mounts every route under. `GRAPHQL_ROOT_PATH` stays only where Apollo listens, and `MJAPI_PUBLIC_URL` stays where the world reaches MJAPI.
  - **`ApiRoute(subpath, { absolute? })`** (new, `@memberjunction/server`): the mount path under `MJAPI_BASE_PATH`, or with `absolute` the public URL (`MJAPI_PUBLIC_URL` + subpath). Also exports `ApiRootPath()`, `ConfiguredPublicUrl()`, `JoinApiRoute()` and `NormalizeApiRootPath()`.
  - **Core mounts** (`/healthcheck`, `/oauth`, `/esignature`, `/media`, `/realtime/sdp-exchange`, `/magic-link`, `/widget`, `/realtime/verify`, `/health/extensions`, `/auth`) are composed under the base path, as are the magic-link and realtime-verify form actions, `CreateMediaAccessToken`'s URL and `CreateUploadStageToken`'s `Url`.
  - **Server extensions:** every `RootPath` is relative to the base path. `PrepareServerExtensionConfigs({ apiRootPath })` composes the mount path (new `ComposeServerExtensionMountPath`), and `ServerExtensionInitContext.apiRootPath` carries it. `graphqlRootPath` is no longer a reserved root, and `CoreReservedServerExtensionRoots()` no longer takes it.
  - **Explorer is told where MJAPI is.** New optional `MJAPI_URI` environment value (`MJEnvironmentConfig`, `WorkspaceEnvironment`, `GraphQLProviderConfigData.MJAPIURL`) and `ResolveMJAPIURL(mjapiUrl)` in `@memberjunction/core`. When set, the auth-provider catalog, the Login Studio sign-in page, the healthcheck poll, the OAuth code exchange and the upload-stage POST use it as given. When unset, each keeps exactly its previous behaviour.
  - Default config changes nothing: with `MJAPI_BASE_PATH` and `MJAPI_URI` unset, every mount path, emitted URL and Explorer request is unchanged, whatever `GRAPHQL_ROOT_PATH` is. REST stays at the origin-absolute `/api/v1`.

  **Opting in (`MJAPI_BASE_PATH=/api`, e.g. behind MJ Central's CloudFront, which forwards `/api/*` unstripped).** Every route moves under the prefix, and nothing on the MJ side reports a caller still using the old address. In the same change:
  - Set `MJAPI_PUBLIC_URL` to the prefixed address (`https://host/api`) so links MJAPI hands out carry it, and set Explorer's `MJAPI_URI` to the same. Server and Explorer switch together: either one alone leaves the login-provider catalog and the healthcheck pointing at the wrong place.
  - Re-register every URL an outside party holds, or keep a temporary edge redirect from the old path: provider webhooks (Open App extensions such as Orders' `/webhooks/payments` and `/webhooks/billcom`, telephony `/telephony/*` and `/meetings/teams`, Slack/Teams messaging, core `/esignature/webhook/:driverKey`), OAuth redirect URIs (`/oauth/callback`), and links already emailed (magic-link invites, realtime-verify links). Carrier URLs MJ registers itself (`BuildCallbackUrl`) follow automatically.
  - Remove CDN behaviors added per route for the old root paths once nothing calls them.
  - **Update your own MJExplorer app.** `packages/MJExplorer` is a starter template, not a published package, so this release does not change your copy. Its `src/main.ts` preloads the sign-in data before Angular starts and must pass `MJAPI_URI` through itself. Add `MJAPI_URI` to your `environment.ts` files, then change the two preload calls:

    ```ts
    AuthProviderCatalog.Preload(environment.GRAPHQL_URI, undefined, environment.MJAPI_URI),
    LoginScreenLoader.Load(environment.GRAPHQL_URI, undefined, environment.MJAPI_URI),
    ```

    If your `environment.ts` is a plain object literal without `MJAPI_URI`, type it as `MJEnvironmentConfig` from `@memberjunction/ng-bootstrap` so the property exists. Everything after bootstrap (healthcheck, OAuth exchange, uploads, the login screen) reads `MJAPI_URI` from the environment you already pass to `MJExplorerAppModule.forRoot()`; no other change is needed. Skipping this step does not break sign-in. The provider list and the Login Studio design just fall back to the compiled defaults.

  Telephony media WebSocket URLs (`/telephony/*/media`) and `/realtime-proxy` do not move.

- 95c7682: The chat overlay's top boundary no longer throws NG0100 when the connectivity banner appears

  `MJExplorerAppComponent.ChatOverlayTopBoundaryPx` read the banner height from the
  `--mj-connectivity-banner-height` custom property with `getComputedStyle`. The banner publishes that
  height from its `@slideDown.done` listener, which runs inside the animation flush while views are
  still refreshing. Explorer is zoneless, so that listener only marks the shell view dirty, and a
  targeted pass never re-reads the shell's binding — but dev-mode check-no-changes does, so every
  later change-detection pass reported:

      NG0100: ExpressionChangedAfterItHasBeenCheckedError ... Previous value: '60'. Current value: '95'.

  The banner now also exposes its height as a `HeightPx` signal (CSS consumers keep using the
  property), and the shell reads it through a `viewChild` query of the banner. The write marks the shell
  view as a stale consumer, so Angular re-refreshes it in the same pass. Dev-mode only — the overlay was
  positioned correctly either way.

- b1e628e: Removes the legacy pre-`mjButton` button system from the Explorer global stylesheet (`_common.scss`): `.mj-btn-primary`, `.mj-btn-secondary`, `.mj-btn-ghost`, `.mj-btn-icon-only`, `.mj-btn-sm`, `.mj-btn-lg`, and the `.mj-btn-icon` child rule, plus two viewport overrides of `.mj-btn`. Buttons use `mjButton` with `variant`/`size` inputs, or the BEM classes `mj-btn mj-btn--<variant> mj-btn--<size>` where a directive cannot be applied. Class-for-class: `mj-btn-primary` → `mj-btn--primary`; `mj-btn-secondary` (transparent, brand border) → `mj-btn--outline`; `mj-btn-ghost` → `mj-btn--flat`; `mj-btn-icon-only` → `mj-btn--icon`; `mj-btn-sm` → `mj-btn--sm`; `mj-btn-lg` → `mj-btn--lg`. Also removes the dead Kendo-era icon-card and skip-icon rule sets (`.mj-icon-card*`, `.mj-card-icon*`, `.mj-card-actions`, `.skip-icon*`, every `.k-*` selector) and tokenizes the stylesheet's remaining hardcoded colors; the modal backdrop now uses `--mj-bg-overlay`. The Files grid's row action buttons now use `mj-btn--flat mj-btn--sm` instead of the undefined `mj-btn-flat mj-btn-sm`. Apps that consume `@memberjunction/ng-explorer-app/dist/styles.scss` and still write any removed class in a template should migrate to `mjButton`. Follow-ups landed in the same change: the parallel single-dash `.mj-btn-*` selectors in `_shared-patterns.scss` and explorer-settings are gone (explorer-settings' unused `_md3-shared.css` is deleted outright); the consumer-less `.mj-modal-overlay` / `.mj-modal` / `.mj-modal-sm..xl` / `.mj-modal-close` / `.mj-modal-confirm*` / `.mj-modal-loading*` rules are removed while `.mj-modal-header/-body/-footer` stay; the Files grid drops its unreachable `.grid-action-btn` / `.action-buttons` component CSS; and the two leftover Kendo drawer `querySelector` calls in the Explorer shell and `MJInitializationService.NavigateToInitialRoute` are removed (a bare `/` initial path is left to the router's default route, which is what already happened).
- Updated dependencies [0d81c53]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [39b35f1]
- Updated dependencies [3080e83]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [db39145]
- Updated dependencies [95c7682]
- Updated dependencies [b14c72f]
- Updated dependencies [5e4205c]
- Updated dependencies [81aea34]
- Updated dependencies [ac9b00b]
- Updated dependencies [b4e2ceb]
- Updated dependencies [9898079]
- Updated dependencies [189b702]
- Updated dependencies [5465489]
- Updated dependencies [83486cf]
- Updated dependencies [d29b5c2]
- Updated dependencies [c7418dc]
- Updated dependencies [0c634ba]
- Updated dependencies [223669e]
- Updated dependencies [5fed75a]
- Updated dependencies [1cb1d52]
- Updated dependencies [542795b]
- Updated dependencies [db39145]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [fcc3f03]
- Updated dependencies [1214eca]
- Updated dependencies [7e72c86]
- Updated dependencies [130cc7e]
- Updated dependencies [5fed75a]
- Updated dependencies [ce758af]
- Updated dependencies [2a7a098]
- Updated dependencies [8420f36]
- Updated dependencies [b1e628e]
- Updated dependencies [1d29837]
- Updated dependencies [8c120db]
- Updated dependencies [3ab85f9]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [c7d1170]
- Updated dependencies [5f707d1]
- Updated dependencies [dc38250]
  - @memberjunction/core-entities@6.2.0-edge.5
  - @memberjunction/ai-core-plus@6.2.0-edge.5
  - @memberjunction/ng-conversations@6.2.0-edge.5
  - @memberjunction/ng-explorer-core@6.2.0-edge.5
  - @memberjunction/core@6.2.0-edge.5
  - @memberjunction/ng-bootstrap@6.2.0-edge.5
  - @memberjunction/ng-auth-services@6.2.0-edge.5
  - @memberjunction/ng-workspace-initializer@6.2.0-edge.5
  - @memberjunction/theme-engine@6.2.0-edge.5
  - @memberjunction/ng-shared@6.2.0-edge.5
  - @memberjunction/ng-base-application@6.2.0-edge.5
  - @memberjunction/ng-notifications@6.2.0-edge.5
  - @memberjunction/ng-base-types@6.2.0-edge.5
  - @memberjunction/ng-realtime-channels@6.2.0-edge.5
  - @memberjunction/ai-agent-client@6.2.0-edge.5
  - @memberjunction/ng-feedback@6.2.0-edge.5
  - @memberjunction/ng-agent-client@6.2.0-edge.5
  - @memberjunction/ng-explorer-service-worker@6.2.0-edge.5

## 6.2.0-edge.4

### Minor Changes

- 975948b: Realtime Channels v2, third phase: verb-level exposure policy, an Angular adapter that wraps an existing component as a channel, an opt-in DOM rasterizer, a sample game channel, and the channels guide. Existing channels, tool names and hosts are unchanged.

  `minor` because this branch edits `metadata/` earlier (see the first two phases) and adds two new packages. There is no migration and no new entity column.
  - **Verb results obey exposure** (`@memberjunction/ai-core-plus`, `@memberjunction/realtime-runtime`, `@memberjunction/ng-conversations`). A verb whose result carries what the channel holds declares `ReturnsChannelData: 'state' | 'pixels'` on its descriptor entry. When the channel's effective exposure is below that level the dispatcher, and the native-tool route for a channel mounted at start, refuse the whole call with `exposure_restricted` (policy, not redaction: the verb is refused whole and its result is never filtered); the check comes after `InvokableBy` and before parameter validation, so a malformed call cannot probe a withheld verb. The catalog note and the `exposure_changed` note list the verbs that are unavailable and why. New pure helpers `IsVerbWithheld`, `WithheldVerbs` and `DescribeWithheldVerb`; `BuildToolBackedVerbs` accepts a per-verb flag map. Remote Browser flags `GetPageText` and `AchieveGoal` (`'state'`) and `DescribePage` and `LocateElement` (`'pixels'`); the Interactive Component channel flags `GetDataState`, `Validate`, `IsDirty` and custom methods with a non-void return type (merged verb offers are withheld only when every offer is flagged). This replaces the earlier statement that exposure is not a redaction layer over verb results.
  - **`AngularComponentChannel<TComponent>`** (new package `@memberjunction/ng-realtime-channels`). Wraps an existing Angular component as a channel surface without rewriting it: a descriptor plus `ReadSurfaceState`, `ApplySurfaceVerb` and `SurfaceEvents`, and optional `OnSurfaceOpen`, `SurfaceCompletion`, `OnSurfaceBound` and `SurfaceElement`. It owns binding and unbinding, change-driven perception (an event emitted while the agent's verb runs is attributed to the agent), verb resolution, validation and serialization, completion, state of record, and pictures. A verb that arrives before the surface exists waits, bounded (5 s), for the real component and otherwise fails with `surface_unavailable`; it neither runs against a hidden instance nor is acknowledged and applied later.
  - **Opt-in DOM rasterizer** (`@memberjunction/ng-realtime-channels`). `EnableChannelFrameCapture()` registers a bounded `html-to-image` based capturer (3000 nodes, 4 s, one capture at a time, 1024 px longest edge, no web fonts) that fails soft and turns itself off after repeated or unrecoverable failures, logging one reason. Core ships none by default; Explorer opts in (`@memberjunction/ng-explorer-app`), and the Interactive Component channel sources pictures only while the user allows pixels and a video track is up. `InteractiveComponentFrameCapture` is now `ChannelFrameCapture` in the new package, and `html-to-image` moved with it.
  - **Sample channel** (new package `@memberjunction/ng-realtime-channel-examples`). A tic-tac-toe channel built only through the adapter, not a dependency of anything and loaded only when a host imports it, with tests that play whole games (user win, agent win, draw) against the real component with interleaved user clicks and agent verbs, plus collapse and re-expand, resume, exposure and pictures.
  - **Guide.** `guides/REALTIME_CHANNELS_GUIDE.md` (indexed in `guides/README.md`): the contract, writing a channel from scratch, wrapping a component, scoping, opening on demand, visual perception, the Interactive Component channel, publishing from an Open App, and testing.
  - **Per-verb timeout in the adapter** (`@memberjunction/ng-realtime-channels`). `AngularComponentChannel.VerbTimeoutMs` (15 s, overridable) bounds `ApplySurfaceVerb`. On timeout the call fails with `verb_timeout` and a message the agent can act on, the serialized queue is released and the timeout is logged once with the channel and verb. A late result is never delivered, a late failure is logged, and a late success is recorded as a change so the next perception note shows the real state; nothing is rolled back.
  - **Generic `ClientOnlyChannelServer`** (`@memberjunction/ai-agents`, loaded by `@memberjunction/server`). `MJ: AI Agent Channels.ServerPluginClass` is required, so a channel that runs entirely in the browser sets it to `ClientOnlyChannelServer` instead of writing an empty plugin. It takes its channel name from the registry row, contributes no server tools and does not rewrite saves. `InteractiveComponentChannelServer` and `IdentityVerificationChannelServer` are now thin subclasses of it that keep their existing registry keys and behavior.

- 88b85fc: Realtime Channels v2, first phase: a self-describing channel contract, per-agent/app/host channel scoping, a validated `ContextTool` proxy, and a lifted visual-perception pump. Existing channels, tool names and hosts are unchanged.

  `minor` because the branch edits `metadata/entities/JSONType-interfaces/IAgentSettings.ts` (the new `Realtime.Channels` block); there is no migration, and no new entity column.
  - **Channel descriptors** (`@memberjunction/ai-core-plus`, `@memberjunction/realtime-runtime`). `RealtimeChannelDescriptor` (nouns, verbs with parameter schemas and `InvokableBy`, events, inputs/output, display policy, default availability, exposure ceiling) and the new `BaseRealtimeChannelClient` members `GetDescriptor`, `GetState`, `ApplyVerb`, `Events$`, `Output$`, `Open`, `Complete`, `InstanceId`. A channel that implements only the original members is synthesized a descriptor, so nothing changes for it. The Whiteboard, Remote Browser, Media and Client Context channels ship authored descriptors; their native tool names are unchanged. Perception notes are structured and debounced (`[channel:<Key>#<instance>] state_changed {…}`, a snapshot first and then deltas).
  - **Channel scoping.** Code default, then agent (`realtime.channels` in the configuration cascade), then app (`Application.AgentSettings.Realtime.Channels`), then host-declared channels (`StartRealtimeSession(…, { HostChannels })`, which work on connect-only providers with no registry rows). `IsActive = false` on a registry row remains a master kill switch. At mint the browser reports its candidates (`channelCandidatesJson`) and the server returns the resolved policy (`ClientPolicyJson`), narrows the declared tools to match, persists the in-scope channel keys on the session, and drops the excluded channels' server plugins. A client with no server policy resolves the same scope locally, and a client against an older server falls back to the original mint mutation.
  - **`ContextTool` proxy.** Accepts `target: { channel, instance? }`; a targeted call is validated against the addressed verb's parameter schema and returns a structured, model-recoverable error on failure. `on-demand` channels are opened mid-session with `action: "open"`. A catalog note rendered from the descriptors tells the model which channels exist.
  - **App client tools.** `Application.AgentSettings.ClientTools` is now read by the realtime path and resolved through `ResolveClientTools`. `RegisterAppClientTools(tools, owner?)` is owner-keyed (new `UnregisterAppClientTools` / `ClearAppClientTools`); Explorer registers its globals and the active surface under separate owners and clears the previous app's surface tools on an app switch (previously they lingered). `FormatClientToolsForPrompt` is removed: it never had a caller.
  - **Visual perception.** The Whiteboard's change-driven frame pump now lives in the base channel (`EnableVisualPerception`); frames are tagged with the change id of the state they describe. The Whiteboard's behavior is unchanged.
  - **Session config rewrites no longer drop fields.** `RealtimeClientSessionResolver` rebuilt the persisted session config field by field on the run-id and pending-feedback rewrites, dropping `mediaCollectionID` and `directActions`; it now carries the existing config forward.

- 0e5a4cd: Template users: an account set up to be copied, with its pinned apps, views, settings, dashboards and Skip conversations, so a new user starts with all of it.
  - **`User.IsTemplate`** (migration). The User form shows it under Account Settings. A copy is never a template itself.
  - **The `template` preset on `MJ: Users`** copies a template user whole: views, settings, dashboards with their categories and links, conversations with their messages, and the artifacts and versions in them. Dashboard layouts, pinned items and artifact references point at the copies. The planner refuses the preset for any user not flagged `IsTemplate` (`TEMPLATE_SOURCE_REQUIRED`), so one person's private work is never copied to another. Only a template-mode preset may open a Locked edge or copy an entity marked `CloneableFromTemplate` (conversations and their messages); request overrides still cannot.
  - **First sign-in.** `userHandling.newUserTemplate: { email, preset }` in `mj.config.cjs` makes MJAPI create each new user as a copy of that template. Any problem falls back to a plain user, so sign-in never breaks.
  - **`mj user clone`** creates a user as a copy of another: `--from`, `--email`, `--first`, `--last`, `--preset` (default `template`), `--inactive`, `--dry-run`.
  - **Open Apps can ship a template user.** `templateUser: { email, description?, preset?, newUsers?: offer | always | never }` in `mj-app.json`. After install, the installer gets their own copy, from `MJ_INSTALL_USER_EMAIL` / `_FIRST_NAME` / `_LAST_NAME` or prompts. The template can also be set for later sign-ins (`MJ_INSTALL_TEMPLATE_FOR_NEW_USERS`). The step only warns on failure; it never fails the install.
  - **Explorer** shows a red banner while a template user is signed in, because everything changed there reaches every later copy.

  Fixes found on the way:
  - **CurrentUser** now returns `IsTemplate`, `FirstLast` and the `Employee*` fields. It returned null for every `UserInfo` field missing from its hand-written list. The list is now `SessionUserFields`, with a test that it covers every field the client requests.
  - **Artifact version saves inside a transaction.** `MJArtifactVersionEntityServer` read attributes through the global provider. On a server's per-request provider, inside a clone's transaction, each read waited about 30 s on the transaction's own locks. A 23-version copy took 11 minutes instead of seconds. It now reads through the entity's provider.
  - **Copies keep their rows' order.** The dependency walker reads children oldest first (`__mj_CreatedAt`). A row whose remapped column points only at its own ancestors, such as a copied user's messages naming the new user, now saves within the graph save instead of after it. Copied conversations kept their messages, but showed each answer above its question.
  - **User copies keep dashboard and view names.** The entities' `(copy)` rename applies only where a name could collide. A user copy owns its rows, so the rename only mislabelled them.
  - Record cloning: `Child.JoinField` preset keys, case-insensitive key lookup in JSON remap, Golden Layout and top-level-array JSON remap paths, and a descendant's `JsonRemap` merged with the entity's own.
  - A conversation message can be created during a clone save (`CloneContext`) by a user who doesn't own the conversation yet. Updates and deletes are still checked.

### Patch Changes

- bb3028a: A Config dashboard's tab has an AI assistant: a resizable side pane that chats, in text or in a Gemini 3.8 Live voice session, with the new **Dashboards Expert** agent, which the Dashboards application pins through its `AgentSettings`.
  - **Client tools.** The tab gives the agent client tools: `GetDashboardState`, `GetDashboardScreenshot` and `SearchSources` read the dashboard and find views, queries, entities and artifacts; `AddPanel`, `RemovePanel`, `MovePanel`, `ResizePanel` and `UpdatePanelSettings` make in-memory edits, one at a time, that put the tab in edit mode and that Cancel discards; and `RequestSaveDashboard` and `RequestPinToHome` ask the user in a confirm dialog, so a save or a Home pin happens only when the user confirms it. The edit and request tools take the `dashboardId` that `GetDashboardState` returns and refuse a call for a dashboard that is no longer open.
  - **`DashboardResource`** (`@memberjunction/ng-explorer-core`, the dashboard tab) adds the AI pane's members: the pane state `ChatOpen`, `CopilotExpanded`, `MainSizePct`, `CopilotSizePct`, `CopilotMinPct`, `CopilotMaxPct` and `ShowCloseChatConfirm`; the chat state `ChatAgentId`, `ChatAgentName`, `ChatAgentError`, `ChatConversation`, `ChatConversationId`, `ChatIsNewConversation`, `ChatPendingMessage`, `ChatPendingAttachments`, `ChatAppContext`, `ChatApplicationId` and `ChatEnvironmentId`; the open save or pin confirm, `AgentConfirm`, with `OnAgentConfirm()`; and the methods `ToggleChat()`, `CloseChat()`, `OnCloseChatConfirmed()`, `OnCloseChatCancelled()`, `ToggleCopilotExpanded()`, `OnCopilotSplitDragEnd()`, `OnChatConversationCreated()`, `OnChatRealtimeConversationReady()`, `OnChatPendingMessageConsumed()`, `OnChatNavigationRequest()` and `OnChatOpenEntityRecord()`.
  - **Layout editor** (`@memberjunction/ng-dashboard-viewer`). The package exports the pure layout editor behind the tab's edit tools (`InsertPanel`, `MovePanel`, `ResizePanel`, `RemovePanelFromLayout`, `SimplifyLayout`, `FindPanelPath`, `DescribePath`, `LayoutEditError`, `PANEL_PLACEMENTS`) and its types `PanelPlacement`, `PanelPosition`, `LayoutPathStep` and `SimplifiedLayoutNode`. `DashboardViewerComponent` adds `ApplyLayout()`, which shows a layout that these functions built, and `GetPanelPath()`, which gives a panel's address in the layout. The viewer's `AddPanel` returns the new panel's ID and honours its position: its optional `location` argument is now a `PanelPosition`, not a `LayoutLocation`, so a caller that passes a `LayoutLocation` must change, and a position that is not valid throws `LayoutEditError`. `UpdatePanelConfig()` now returns a `Promise` that settles when the layout is rebuilt (it rejects when the rebuild fails). A subclass that overrides `AddPanel()` or `addPanel()` must take a `PanelPosition` and return `Promise<string | null>`, and one that overrides `UpdatePanelConfig()` or `updatePanelConfig()` must return `Promise<void>`. Each panel's content element has a `data-panel-id` attribute.
  - **Screenshots** (`@memberjunction/ng-shared`). The package adds `CaptureElementJpeg`, with the types `ElementCaptureOptions` and `ElementCapture`, the defaults `ELEMENT_CAPTURE_DEFAULTS`, and the helpers `ComputePixelRatio()` and `StripDataUrlPrefix()`.
  - **Client tool results.** A client tool result now reaches the model in full: the results of one `ClientTools` step go into one message that expires after 3 turns, and the optional Loop prompt parameter `clientToolResultMaxChars` truncates them with a visible note. In `@memberjunction/ai-agents` it is `LoopAgentTypePromptParams.clientToolResultMaxChars`, and `DEFAULT_LOOP_AGENT_PROMPT_PARAMS` sets it to `-1` (no cap); code that builds its own `Required<LoopAgentTypePromptParams>` must add it.
  - **Images in tool results.** A result can also carry images (`Media`: JPEG, PNG or WebP, at most 4 items of at most 2,000,000 decoded bytes each), which `ParseClientToolMedia` (`@memberjunction/ai-core-plus`) checks in `RespondToClientToolRequest`, a bad item giving a failed tool result; the agent client sends them, and the agent and prompt runner pass them to the model as image blocks that expire after 2 turns, while the step output keeps only their metadata. `@memberjunction/ai-core-plus` adds `ClientToolMediaItem` (`MimeType`, `Base64`, optional `Width` and `Height`), `ClientToolMediaParse` and `CLIENT_TOOL_MEDIA_LIMITS`, and an optional `Media` on `ClientToolResponse` and `ClientToolResultSummary`; `@memberjunction/ai-agent-client` adds an optional `Media` on `ClientToolResult`.
  - **`RespondToClientToolRequest`** (`@memberjunction/server`) takes a new optional GraphQL argument, `media`: a string that holds the images as a JSON array. In TypeScript, `ClientToolRequestResolver.RespondToClientToolRequest()` has the new parameter before the context, so a direct caller that passes the context by position, or a subclass that overrides the method, must change. The agent client's mutation always names the `media` argument, so it needs a server from this release: an older server rejects every client tool response (`Unknown argument "media"`), and each client tool call then fails when it times out. A `result` that is not valid JSON now also gives a failed tool result, so the agent no longer waits for the request to time out.
  - **Media in the agent and prompt runner.** `BaseAgent`'s protected `contentToString()` now turns an image, audio, video or file block into a short stub (for example `[image omitted]`), not its base64 text, and its protected `estimateTokens()` counts each such block as 1,600 tokens. The prompt runner keeps the content blocks that a user message already has when it adds file blocks, and it no longer changes the caller's message objects when it replaces media that the model cannot read.
  - **Voice.** Voice tool results stay text, since the Explorer shell strips `Media` before a realtime session sees them (`WithoutMedia()`, `@memberjunction/ng-explorer-app`). A voice session's delegated run (`invoke-target-agent`) receives the browser session ID and the app context from the session start (`ExecuteRelayedToolInput.BrowserSessionID` and `AppContext`, `@memberjunction/ai-agents`), so the delegated agent can call the page's client tools; a scoped anonymous caller's run, which executes as the system user, gets no app context. The server does not store an app context whose JSON is longer than 256,000 characters, and the delegated runs then get none. A voice session also keeps its direct actions when a delegated run pauses for the user's answer. In `@memberjunction/realtime-runtime`, a surface client tool whose handler returns `Success: false` gives the voice model a failed result, and `RealtimeSessionRuntime.SendVideoFrame` returns whether the frame was sent; a subclass that overrides it must return a `boolean`.
  - **Agent context.** The sub-agent catalog lists only Active relationship targets. The Explorer shell keeps the page's additional context when it rebuilds the app-context snapshot while the page's tab is attached, clears it when the tab is detached, and restores it when the tab is reattached. The client tools a page registered now follow the same rule: only the detach of that page's own tab clears them, so the detach of another tab no longer takes the open dashboard's tools away from the agent. In `@memberjunction/ng-shared`, `AgentContextUpdate` gains `Lifecycle` (`'Detached'` or `'Reattached'`), which `NavigationService.NotifyResourceDetached()` and `NotifyResourceReattached()` set; the detach of another tab now sends an update with only `Caller` and `Lifecycle`, not an empty `AgentClientTools` list.
  - **Chat area** (`@memberjunction/ng-conversations`). The chat area's empty-state composer now receives the host's default agent, application and app context, so a voice call can start before the first message, and the dashboard tab adopts the conversation that call created when it ends.

- Updated dependencies [96d6ec2]
- Updated dependencies [a709bb6]
- Updated dependencies [432cb73]
- Updated dependencies [e4c355e]
- Updated dependencies [6dce70c]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1d6e3e8]
- Updated dependencies [a4b23b7]
- Updated dependencies [49f26d9]
- Updated dependencies [7384dd6]
- Updated dependencies [88e6902]
- Updated dependencies [bb3028a]
- Updated dependencies [6dc3aa9]
- Updated dependencies [24fce37]
- Updated dependencies [c87f87a]
- Updated dependencies [0a7c255]
- Updated dependencies [d86bcbc]
- Updated dependencies [cc0814d]
- Updated dependencies [1ce4217]
- Updated dependencies [7316ac3]
- Updated dependencies [91be34f]
- Updated dependencies [f325baa]
- Updated dependencies [45ba6be]
- Updated dependencies [08b3d7b]
- Updated dependencies [20650af]
- Updated dependencies [dbc3462]
- Updated dependencies [4fb501e]
- Updated dependencies [c388714]
- Updated dependencies [5a5f8d5]
- Updated dependencies [666d078]
- Updated dependencies [ae78a45]
- Updated dependencies [b2f8b5b]
- Updated dependencies [4cff918]
- Updated dependencies [dcfdda4]
- Updated dependencies [d714f25]
- Updated dependencies [989b3d0]
- Updated dependencies [4889ca0]
- Updated dependencies [1ea4085]
- Updated dependencies [975948b]
- Updated dependencies [22c9074]
- Updated dependencies [88b85fc]
- Updated dependencies [891dc77]
- Updated dependencies [0a952ee]
- Updated dependencies [ee81865]
- Updated dependencies [a70af2d]
- Updated dependencies [aee2d53]
- Updated dependencies [84fc9d4]
- Updated dependencies [038f7dc]
- Updated dependencies [87babe6]
- Updated dependencies [54cd610]
- Updated dependencies [1bed7f7]
- Updated dependencies [6328ed3]
- Updated dependencies [b6b3990]
- Updated dependencies [20d1f4a]
- Updated dependencies [f0c78c3]
- Updated dependencies [6a19f78]
- Updated dependencies [e402de5]
- Updated dependencies [74d9357]
- Updated dependencies [a5b4a72]
- Updated dependencies [eee025e]
- Updated dependencies [02bb563]
- Updated dependencies [afe9eb4]
- Updated dependencies [90829e3]
- Updated dependencies [aac148b]
- Updated dependencies [f2f6f4b]
- Updated dependencies [382b9aa]
- Updated dependencies [0a3a56a]
- Updated dependencies [7a08dc1]
- Updated dependencies [005612e]
- Updated dependencies [d52f9ba]
- Updated dependencies [0e5a4cd]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [57fea6a]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
  - @memberjunction/ai-core-plus@6.2.0-edge.4
  - @memberjunction/ng-conversations@6.2.0-edge.4
  - @memberjunction/core-entities@6.2.0-edge.4
  - @memberjunction/core@6.2.0-edge.4
  - @memberjunction/ng-explorer-core@6.2.0-edge.4
  - @memberjunction/ng-bootstrap@6.2.0-edge.4
  - @memberjunction/ai-agent-client@6.2.0-edge.4
  - @memberjunction/ng-shared@6.2.0-edge.4
  - @memberjunction/ng-realtime-channels@6.2.0-edge.4
  - @memberjunction/ng-base-application@6.2.0-edge.4
  - @memberjunction/ng-workspace-initializer@6.2.0-edge.4
  - @memberjunction/ng-base-types@6.2.0-edge.4
  - @memberjunction/ng-notifications@6.2.0-edge.4
  - @memberjunction/ng-feedback@6.2.0-edge.4
  - @memberjunction/ng-auth-services@6.2.0-edge.4
  - @memberjunction/ng-agent-client@6.2.0-edge.4
  - @memberjunction/ng-explorer-service-worker@6.2.0-edge.4

## 6.2.0-edge.3

### Patch Changes

- Updated dependencies [25bb295]
- Updated dependencies [dfe40a4]
- Updated dependencies [5037000]
- Updated dependencies [131f3c4]
- Updated dependencies [0f04590]
- Updated dependencies [41c2c08]
- Updated dependencies [29b6ec3]
- Updated dependencies [279b93e]
- Updated dependencies [66fd011]
- Updated dependencies [093e0dd]
- Updated dependencies [f41442f]
- Updated dependencies [196160a]
- Updated dependencies [bea2386]
- Updated dependencies [60bd774]
- Updated dependencies [35da130]
- Updated dependencies [28c92e0]
- Updated dependencies [d0a8dbf]
- Updated dependencies [fbad999]
- Updated dependencies [ec97ad4]
- Updated dependencies [b1b6d3d]
- Updated dependencies [49e0bd8]
  - @memberjunction/core-entities@6.2.0-edge.3
  - @memberjunction/core@6.2.0-edge.3
  - @memberjunction/ng-conversations@6.2.0-edge.3
  - @memberjunction/ng-explorer-core@6.2.0-edge.3
  - @memberjunction/ng-shared@6.2.0-edge.3
  - @memberjunction/ng-base-application@6.2.0-edge.3
  - @memberjunction/ai-core-plus@6.2.0-edge.3
  - @memberjunction/ng-bootstrap@6.2.0-edge.3
  - @memberjunction/ng-workspace-initializer@6.2.0-edge.3
  - @memberjunction/ng-base-types@6.2.0-edge.3
  - @memberjunction/ng-notifications@6.2.0-edge.3
  - @memberjunction/ai-agent-client@6.2.0-edge.3
  - @memberjunction/ng-auth-services@6.2.0-edge.3
  - @memberjunction/ng-agent-client@6.2.0-edge.3
  - @memberjunction/ng-feedback@6.2.0-edge.3
  - @memberjunction/ng-explorer-service-worker@6.2.0-edge.3

## 6.2.0-edge.2

### Patch Changes

- Updated dependencies [f555162]
- Updated dependencies [043f418]
- Updated dependencies [e97d95c]
- Updated dependencies [2552b1e]
- Updated dependencies [5114c10]
- Updated dependencies [21f9e15]
- Updated dependencies [75d4e8c]
- Updated dependencies [a3d6182]
- Updated dependencies [28fdf22]
- Updated dependencies [4248fb3]
- Updated dependencies [f3c6161]
- Updated dependencies [0adaf76]
- Updated dependencies [513e608]
- Updated dependencies [ef43cf3]
- Updated dependencies [ea4080e]
- Updated dependencies [b44c7cf]
- Updated dependencies [26c0178]
- Updated dependencies [594f2e0]
- Updated dependencies [705ab4e]
- Updated dependencies [96daca8]
- Updated dependencies [aa912ca]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [5986939]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [369e229]
- Updated dependencies [d13cf6b]
- Updated dependencies [2854a2e]
- Updated dependencies [8766e99]
  - @memberjunction/ai-core-plus@6.2.0-edge.2
  - @memberjunction/ng-conversations@6.2.0-edge.2
  - @memberjunction/ng-explorer-core@6.2.0-edge.2
  - @memberjunction/core@6.2.0-edge.2
  - @memberjunction/core-entities@6.2.0-edge.2
  - @memberjunction/ng-bootstrap@6.2.0-edge.2
  - @memberjunction/ng-workspace-initializer@6.2.0-edge.2
  - @memberjunction/ng-shared@6.2.0-edge.2
  - @memberjunction/ai-agent-client@6.2.0-edge.2
  - @memberjunction/ng-auth-services@6.2.0-edge.2
  - @memberjunction/ng-base-application@6.2.0-edge.2
  - @memberjunction/ng-base-types@6.2.0-edge.2
  - @memberjunction/ng-feedback@6.2.0-edge.2
  - @memberjunction/ng-notifications@6.2.0-edge.2
  - @memberjunction/ng-agent-client@6.2.0-edge.2
  - @memberjunction/ng-explorer-service-worker@6.2.0-edge.2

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

- Updated dependencies [a50948e]
- Updated dependencies [0eeb89d]
- Updated dependencies [a3539d2]
- Updated dependencies [41274aa]
- Updated dependencies [67f6c85]
- Updated dependencies [eb3a8d3]
- Updated dependencies [e1dd673]
- Updated dependencies [307da67]
- Updated dependencies [f78fd63]
- Updated dependencies [6aa41c7]
- Updated dependencies [67f6c85]
- Updated dependencies [a7da50b]
- Updated dependencies [1d43161]
- Updated dependencies [7110019]
- Updated dependencies [17cc774]
- Updated dependencies [80905a1]
- Updated dependencies [8a26af6]
- Updated dependencies [6b08ebf]
- Updated dependencies [9845c00]
- Updated dependencies [e2fa695]
  - @memberjunction/core-entities@6.2.0-edge.1
  - @memberjunction/ai-core-plus@6.2.0-edge.1
  - @memberjunction/core@6.2.0-edge.1
  - @memberjunction/ng-conversations@6.2.0-edge.1
  - @memberjunction/ai-agent-client@6.2.0-edge.1
  - @memberjunction/ng-explorer-core@6.2.0-edge.1
  - @memberjunction/ng-auth-services@6.2.0-edge.1
  - @memberjunction/ng-base-application@6.2.0-edge.1
  - @memberjunction/ng-bootstrap@6.2.0-edge.1
  - @memberjunction/ng-explorer-service-worker@6.2.0-edge.1
  - @memberjunction/ng-feedback@6.2.0-edge.1
  - @memberjunction/ng-notifications@6.2.0-edge.1
  - @memberjunction/ng-shared@6.2.0-edge.1
  - @memberjunction/ng-workspace-initializer@6.2.0-edge.1
  - @memberjunction/ng-base-types@6.2.0-edge.1
  - @memberjunction/ng-agent-client@6.2.0-edge.1

## 6.2.0-edge.0

### Patch Changes

- e225ece: Login screen: a composable Explorer surface — theme it, rearrange it, extend it.

  The sign-in page was the one Explorer surface a deployment could not adapt without forking the
  component or writing CSS against its internal class names. It is now customized the same three
  ways the rest of MJ is, each additive and each defaulting to today's rendering:
  - **Tokens** — a `--mj-login-*` group covers the whole surface: `--mj-login-banner-bg` (the story
    panel's background; the stock gradient is its default, so a theme can retarget just the
    `--mj-login-grad-*` stops or replace the value outright), banner text and logo, the
    editorial split, the panel surface, the picker width, and both card surfaces. Only the gradient
    stops carry dark-mode values — everything else either references a semantic token that swaps on
    its own or is theme-constant by design. Documented in THEMING.md.
  - **Layout** — `LoginLayout`: `'split'` (stock), `'split-reverse'` (mirrored; DOM order unchanged,
    so the story stays first for a screen reader), `'centered'` (one column: story on a full-bleed
    banner background, sign-in options in a card on top). A layout moves regions; it never drops one.
  - **Content** — `LoginHeading`, `LoginShowPoweredBy`, `LoginBannerAlignment`, `LoginBannerTitle`,
    `LoginBannerSubtitle`, `LoginBannerLogoLabel`, and `LoginCards`: a `MJLoginCard[]` of tiles
    (icon, title, text, optional sanitized link) each naming its region, so content a deployment
    wants to add is configuration rather than markup.
  - **Slots** — the `mjLoginSlot` directive (the shape of `mjChatSlot` in `ng-conversations`) projects
    templates into `bannerContent` (replaces the brand block), `bannerFooter`, `panelHeader` and
    `panelFooter`. Replace-vs-augment is stated per slot; a footer slot takes over from that region's
    cards. `<mj-login-picker>` is deliberately not replaceable — a host surrounds sign-in, not owns it.

  Also fixes a latent clipping bug this made easy to hit: the app shell sets
  `html, body { overflow: hidden }`, so login content taller than the viewport was unreachable — which
  already affected a tenant with many identity providers on a short screen. Both columns now scroll
  their own content and centre with auto margins rather than `justify-content: center`, which would
  strand the overflow above the scroll origin.

  Review follow-ups: the card's focus ring took `border-radius: inherit`, which resolves to `0` on a
  pseudo-element (the property is not inherited, and `inherit` takes from the originating anchor
  rather than the positioned card), so it drew square around a rounded tile; the login screen gains
  the repo's first `@media (forced-colors: active)` block, since Windows High Contrast substitutes
  the card fill, border token and hover tint away and this is the one surface a user meets before
  any other; and landscape phones are handled, where the width-only breakpoints left the sign-in
  controls off the bottom of the screen.

  The stacked layout's banner is now sized by its height rule rather than by a flex grow ratio. It
  carried `flex: var(--mj-login-banner-flex, 1.05)`, whose shorthand sets flex-basis to `0%`, so
  every `height` in the stacked breakpoints was dead — invisible until the sign-in column gained
  `overflow-y: auto`, which dropped its automatic minimum size to zero and handed the layout to the
  ratio. So THIS DOES CHANGE the stacked banner for an app that binds nothing: 183px to 92px at
  844x390 and 277px to 196px at 820x560, in both cases returning the sign-in options to the screen.
  Portrait is deliberately unchanged at 422px.

  Two tokens are added alongside `--mj-login-panel-text` — `--mj-login-panel-text-secondary` and
  `--mj-login-panel-text-muted` — so a themed panel carries the picker's whole text ramp instead of
  only its body colour. Both default to the semantic tokens.

  Apart from the stacked banner above, no behaviour or visual change for an app that binds nothing,
  projects nothing and themes nothing.

- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [37891d3]
- Updated dependencies [6ad6434]
- Updated dependencies [7be1684]
- Updated dependencies [e1fd4c1]
- Updated dependencies [d122a41]
- Updated dependencies [6e6e3f1]
- Updated dependencies [9b5b489]
- Updated dependencies [683f652]
- Updated dependencies [a8be410]
- Updated dependencies [b87e4ac]
- Updated dependencies [d665a6e]
- Updated dependencies [90eea38]
- Updated dependencies [e225ece]
- Updated dependencies [c157749]
- Updated dependencies [f48dffc]
- Updated dependencies [630bb88]
- Updated dependencies [7658d68]
- Updated dependencies [44faf83]
- Updated dependencies [bfd67c6]
- Updated dependencies [575bfae]
- Updated dependencies [a17a228]
- Updated dependencies [ee1f0d9]
- Updated dependencies [3977917]
- Updated dependencies [d61b425]
- Updated dependencies [104125c]
- Updated dependencies [5513c2a]
- Updated dependencies [f0db019]
- Updated dependencies [8a5d2c0]
- Updated dependencies [2c590b0]
- Updated dependencies [fc3da91]
  - @memberjunction/core-entities@6.2.0-edge.0
  - @memberjunction/ai-core-plus@6.2.0-edge.0
  - @memberjunction/ng-conversations@6.2.0-edge.0
  - @memberjunction/core@6.2.0-edge.0
  - @memberjunction/ng-explorer-core@6.2.0-edge.0
  - @memberjunction/ng-auth-services@6.2.0-edge.0
  - @memberjunction/ng-shared@6.2.0-edge.0
  - @memberjunction/ng-bootstrap@6.2.0-edge.0
  - @memberjunction/ng-base-application@6.2.0-edge.0
  - @memberjunction/ng-workspace-initializer@6.2.0-edge.0
  - @memberjunction/ng-base-types@6.2.0-edge.0
  - @memberjunction/ng-notifications@6.2.0-edge.0
  - @memberjunction/ai-agent-client@6.2.0-edge.0
  - @memberjunction/ng-feedback@6.2.0-edge.0
  - @memberjunction/ng-agent-client@6.2.0-edge.0
  - @memberjunction/ng-explorer-service-worker@6.2.0-edge.0

## 6.1.0

### Minor Changes

- 048c5ce: feat(auth): metadata-driven pluggable authentication providers

  Authentication providers are now discovered the MJ way — a `@RegisterClass(BaseAuthProvider, 'x')`
  subclass plus a row in the new `MJ: Authentication Providers` entity, resolved at runtime through
  `ClassFactory` by `DriverClass`. Adding a provider requires no core edits.
  - **New entity** `__mj.AuthenticationProvider`, with the OIDC connection fields as columns, an
    optional `CredentialID` for the rare provider needing server-side secrets, and login-picker
    presentation fields. Driver configuration is split by trust boundary: `AdditionalConfiguration`
    is server-only, `ClientConfiguration` is published to the browser.
  - **`AuthProviderEngine`** loads the catalog at startup and registers it with `AuthProviderFactory`.
  - **Layered resolution** — `mj.config.cjs` `authProviders[]` remains fully supported as the baseline
    and fallback, so existing deployments are unaffected and need no changes.
  - **`GET /auth/providers`** publishes the non-secret catalog to the pre-auth browser (rate-limited,
    mounted ahead of the auth middleware, allow-list projection).
  - **`<mj-login-picker>`** — a reusable, app-agnostic multi-IdP picker built on `mjButton`, rendered
    only when 2+ client-visible providers exist. Single-provider deployments look exactly as before.
  - `AuthProviderFactory` no longer carries a hard-wired list of built-in provider imports; the
    package entry point and the class-registration manifests already covered registration.
  - **Environment-variable configuration is now pluggable too.** The hard-coded block in MJServer's
    config that enumerated Entra / Auth0 / Cognito inline is replaced by an optional
    `configFromEnvironment` static on each provider class (`IEnvironmentConfigurableProvider`),
    collected through the ClassFactory registry by `AuthProviderFactory.discoverFromEnvironment()`.
    A third-party provider can now offer the same "set two variables and you're done" experience
    with no change to MJ core. The three existing mappings are preserved byte-for-byte; **Okta**
    (`OKTA_DOMAIN` + `OKTA_CLIENT_ID`) and **WorkOS** (`WORKOS_CLIENT_ID`) gain env-var support they
    did not previously have.

### Patch Changes

- b915983: Align the Angular toolchain on the current 21.x patch line: framework packages 21.1.3 → 21.2.22,
  CLI/builders 21.1.3 → 21.2.23, CDK 21.1.3 → 21.2.14, ng-packagr → 21.2.7, PrimeNG 21.1.1 → 21.1.9.

  This is a patch-level move inside the supported Angular 21 LTS line, not a framework migration.
  It closes every open Angular security advisory on the repository — fifteen distinct GHSAs
  (i18n and template-sanitizer XSS bypasses, service-worker header leakage and credential
  stripping, HttpTransferCache cross-request leakage, and formatDate/number-format DoS), all fixed
  in 21.2.19 or earlier — which together accounted for 438 of the 749 open Dependabot alerts.

  Every published `@memberjunction/ng-*` package's `@angular/*` peer range moves from `^21.1.3`
  (or `^21.0.0`) to `^21.2.22`, so consumers must be on at least that patch. The era-6 platform
  manifest in `release-lines.json` records the new pin; era 5 (the certified 5.51 line) is
  unchanged.

  Also moves the exact `@angular/*` runtime pins that 23 libraries carried in `dependencies`
  into caret `peerDependencies` (adding the missing peers on `ng-react`), so a consumer on any
  in-range Angular 21.2.x build gets a single Angular copy instead of a nested second runtime, and
  drops the unused `primeng` peer from `ng-base-forms` (nothing in the repo imports PrimeNG).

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

- Updated dependencies [4273317]
- Updated dependencies [634aa8c]
- Updated dependencies [834f8d7]
- Updated dependencies [a987913]
- Updated dependencies [e533ce5]
- Updated dependencies [b1b24d7]
- Updated dependencies [2c826f7]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [b915983]
- Updated dependencies [b895f92]
- Updated dependencies [b895f92]
- Updated dependencies [1bced7c]
- Updated dependencies [b7819d2]
- Updated dependencies [394d276]
- Updated dependencies [c42c0e8]
- Updated dependencies [3b893b4]
- Updated dependencies [c1fea88]
- Updated dependencies [22ec804]
- Updated dependencies [197fdf8]
- Updated dependencies [67e4c9e]
- Updated dependencies [2792d97]
- Updated dependencies [3fa1fb8]
- Updated dependencies [1a2ce13]
- Updated dependencies [0d3094c]
- Updated dependencies [241c2c1]
- Updated dependencies [255d506]
- Updated dependencies [0ec1980]
- Updated dependencies [199eb2b]
- Updated dependencies [1940a4d]
- Updated dependencies [e7f1f88]
- Updated dependencies [07cb22e]
- Updated dependencies [deea1a3]
- Updated dependencies [1d2ffd4]
- Updated dependencies [711c208]
- Updated dependencies [e2ad3c0]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [59def38]
- Updated dependencies [2412415]
- Updated dependencies [06ccfb2]
- Updated dependencies [9699d0e]
- Updated dependencies [394d276]
- Updated dependencies [43f9133]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [2cc08e1]
- Updated dependencies [2d14c62]
- Updated dependencies [394d276]
- Updated dependencies [c996a56]
- Updated dependencies [de6eb14]
- Updated dependencies [b9de989]
- Updated dependencies [38d4482]
- Updated dependencies [ea003fc]
- Updated dependencies [052b4c7]
- Updated dependencies [8ec1515]
- Updated dependencies [9a905e8]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [c996a56]
- Updated dependencies [d907a1b]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [8d880cc]
- Updated dependencies [1fa6f6b]
- Updated dependencies [cefc302]
- Updated dependencies [841e6ea]
- Updated dependencies [394d276]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [919f0c7]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [d66a26a]
- Updated dependencies [c643ba3]
- Updated dependencies [e9e9873]
- Updated dependencies [1d88e00]
- Updated dependencies [647bd71]
- Updated dependencies [34d9501]
- Updated dependencies [8288711]
- Updated dependencies [5f33ca8]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [d26e202]
- Updated dependencies [48ff99f]
- Updated dependencies [076fa5d]
- Updated dependencies [9f73528]
- Updated dependencies [68b9cf0]
- Updated dependencies [27e4d09]
- Updated dependencies [d90a3ea]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [8d0d45a]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [8ad04e8]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [98841bb]
- Updated dependencies [53c341c]
- Updated dependencies [394d276]
- Updated dependencies [dd6d1f0]
- Updated dependencies [9fc0e2d]
- Updated dependencies [71ccf29]
- Updated dependencies [a8710bf]
- Updated dependencies [ceb8e46]
- Updated dependencies [b46330e]
- Updated dependencies [8b78695]
- Updated dependencies [cdd25c0]
- Updated dependencies [fccd0b2]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [e1ebab9]
- Updated dependencies [0db4f4f]
- Updated dependencies [53d256f]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [9a29da4]
- Updated dependencies [cf2484c]
- Updated dependencies [7f3c60c]
- Updated dependencies [97aefcc]
- Updated dependencies [0967ba7]
- Updated dependencies [f5ec13b]
- Updated dependencies [7a630ba]
- Updated dependencies [5fc861f]
- Updated dependencies [1748491]
- Updated dependencies [ea2d1da]
- Updated dependencies [4cdfdcf]
- Updated dependencies [0db6105]
- Updated dependencies [938cd9e]
- Updated dependencies [dbaa967]
- Updated dependencies [d7feeae]
- Updated dependencies [7fefca2]
- Updated dependencies [a1a8989]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [905820a]
- Updated dependencies [34d19a9]
- Updated dependencies [ca3657d]
- Updated dependencies [394d276]
- Updated dependencies [1bd9674]
- Updated dependencies [9f6a53b]
- Updated dependencies [6d7d3da]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [ac96bb6]
- Updated dependencies [d078c54]
- Updated dependencies [7fcdc2d]
- Updated dependencies [15319b4]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
- Updated dependencies [ca4feb4]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [768980d]
- Updated dependencies [1c0d586]
  - @memberjunction/ng-explorer-core@6.1.0
  - @memberjunction/ai-core-plus@6.1.0
  - @memberjunction/ng-conversations@6.1.0
  - @memberjunction/core@6.1.0
  - @memberjunction/core-entities@6.1.0
  - @memberjunction/ng-bootstrap@6.1.0
  - @memberjunction/ng-agent-client@6.1.0
  - @memberjunction/ng-auth-services@6.1.0
  - @memberjunction/ng-base-application@6.1.0
  - @memberjunction/ng-base-types@6.1.0
  - @memberjunction/ng-explorer-service-worker@6.1.0
  - @memberjunction/ng-feedback@6.1.0
  - @memberjunction/ng-notifications@6.1.0
  - @memberjunction/ng-shared@6.1.0
  - @memberjunction/ng-workspace-initializer@6.1.0
  - @memberjunction/ai-agent-client@6.1.0

## 6.1.0-edge.7

### Patch Changes

- Updated dependencies [a987913]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [c996a56]
- Updated dependencies [c996a56]
- Updated dependencies [919f0c7]
- Updated dependencies [076fa5d]
- Updated dependencies [cf2484c]
- Updated dependencies [97aefcc]
- Updated dependencies [4cdfdcf]
- Updated dependencies [7fcdc2d]
  - @memberjunction/core-entities@6.1.0-edge.7
  - @memberjunction/ng-bootstrap@6.1.0-edge.7
  - @memberjunction/core@6.1.0-edge.7
  - @memberjunction/ng-conversations@6.1.0-edge.7
  - @memberjunction/ai-core-plus@6.1.0-edge.7
  - @memberjunction/ng-base-application@6.1.0-edge.7
  - @memberjunction/ng-explorer-core@6.1.0-edge.7
  - @memberjunction/ng-shared@6.1.0-edge.7
  - @memberjunction/ng-workspace-initializer@6.1.0-edge.7
  - @memberjunction/ng-base-types@6.1.0-edge.7
  - @memberjunction/ng-notifications@6.1.0-edge.7
  - @memberjunction/ai-agent-client@6.1.0-edge.7
  - @memberjunction/ng-auth-services@6.1.0-edge.7
  - @memberjunction/ng-feedback@6.1.0-edge.7
  - @memberjunction/ng-agent-client@6.1.0-edge.7
  - @memberjunction/ng-explorer-service-worker@6.1.0-edge.7

## 6.1.0-edge.6

### Patch Changes

- b915983: Align the Angular toolchain on the current 21.x patch line: framework packages 21.1.3 → 21.2.22,
  CLI/builders 21.1.3 → 21.2.23, CDK 21.1.3 → 21.2.14, ng-packagr → 21.2.7, PrimeNG 21.1.1 → 21.1.9.

  This is a patch-level move inside the supported Angular 21 LTS line, not a framework migration.
  It closes every open Angular security advisory on the repository — fifteen distinct GHSAs
  (i18n and template-sanitizer XSS bypasses, service-worker header leakage and credential
  stripping, HttpTransferCache cross-request leakage, and formatDate/number-format DoS), all fixed
  in 21.2.19 or earlier — which together accounted for 438 of the 749 open Dependabot alerts.

  Every published `@memberjunction/ng-*` package's `@angular/*` peer range moves from `^21.1.3`
  (or `^21.0.0`) to `^21.2.22`, so consumers must be on at least that patch. The era-6 platform
  manifest in `release-lines.json` records the new pin; era 5 (the certified 5.51 line) is
  unchanged.

  Also moves the exact `@angular/*` runtime pins that 23 libraries carried in `dependencies`
  into caret `peerDependencies` (adding the missing peers on `ng-react`), so a consumer on any
  in-range Angular 21.2.x build gets a single Angular copy instead of a nested second runtime, and
  drops the unused `primeng` peer from `ng-base-forms` (nothing in the repo imports PrimeNG).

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

- Updated dependencies [634aa8c]
- Updated dependencies [2c826f7]
- Updated dependencies [b915983]
- Updated dependencies [1bced7c]
- Updated dependencies [b7819d2]
- Updated dependencies [c1fea88]
- Updated dependencies [197fdf8]
- Updated dependencies [67e4c9e]
- Updated dependencies [0d3094c]
- Updated dependencies [241c2c1]
- Updated dependencies [0ec1980]
- Updated dependencies [43f9133]
- Updated dependencies [2cc08e1]
- Updated dependencies [2d14c62]
- Updated dependencies [b9de989]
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
- Updated dependencies [ceb8e46]
- Updated dependencies [cdd25c0]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [7f3c60c]
- Updated dependencies [1748491]
- Updated dependencies [ea2d1da]
- Updated dependencies [0db6105]
- Updated dependencies [938cd9e]
- Updated dependencies [dbaa967]
- Updated dependencies [7fefca2]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [ac96bb6]
  - @memberjunction/ai-core-plus@6.1.0-edge.6
  - @memberjunction/ng-conversations@6.1.0-edge.6
  - @memberjunction/core-entities@6.1.0-edge.6
  - @memberjunction/ng-agent-client@6.1.0-edge.6
  - @memberjunction/ng-auth-services@6.1.0-edge.6
  - @memberjunction/ng-base-application@6.1.0-edge.6
  - @memberjunction/ng-base-types@6.1.0-edge.6
  - @memberjunction/ng-bootstrap@6.1.0-edge.6
  - @memberjunction/ng-explorer-core@6.1.0-edge.6
  - @memberjunction/ng-explorer-service-worker@6.1.0-edge.6
  - @memberjunction/ng-feedback@6.1.0-edge.6
  - @memberjunction/ng-notifications@6.1.0-edge.6
  - @memberjunction/ng-shared@6.1.0-edge.6
  - @memberjunction/ng-workspace-initializer@6.1.0-edge.6
  - @memberjunction/core@6.1.0-edge.6
  - @memberjunction/ai-agent-client@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- Updated dependencies [4273317]
- Updated dependencies [b1b24d7]
- Updated dependencies [c42c0e8]
- Updated dependencies [22ec804]
- Updated dependencies [3fa1fb8]
- Updated dependencies [1a2ce13]
- Updated dependencies [1940a4d]
- Updated dependencies [1d2ffd4]
- Updated dependencies [d66a26a]
- Updated dependencies [34d9501]
- Updated dependencies [5f33ca8]
- Updated dependencies [dd6d1f0]
- Updated dependencies [71ccf29]
- Updated dependencies [a8710bf]
- Updated dependencies [8b78695]
- Updated dependencies [e1ebab9]
- Updated dependencies [5fc861f]
- Updated dependencies [d7feeae]
- Updated dependencies [905820a]
- Updated dependencies [34d19a9]
  - @memberjunction/ng-explorer-core@6.1.0-edge.5
  - @memberjunction/core-entities@6.1.0-edge.5
  - @memberjunction/core@6.1.0-edge.5
  - @memberjunction/ai-core-plus@6.1.0-edge.5
  - @memberjunction/ng-conversations@6.1.0-edge.5
  - @memberjunction/ng-bootstrap@6.1.0-edge.5
  - @memberjunction/ng-shared@6.1.0-edge.5
  - @memberjunction/ng-workspace-initializer@6.1.0-edge.5
  - @memberjunction/ng-feedback@6.1.0-edge.5
  - @memberjunction/ng-base-application@6.1.0-edge.5
  - @memberjunction/ng-base-types@6.1.0-edge.5
  - @memberjunction/ng-notifications@6.1.0-edge.5
  - @memberjunction/ai-agent-client@6.1.0-edge.5
  - @memberjunction/ng-auth-services@6.1.0-edge.5
  - @memberjunction/ng-agent-client@6.1.0-edge.5
  - @memberjunction/ng-explorer-service-worker@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- Updated dependencies [e533ce5]
- Updated dependencies [e2ad3c0]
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
  - @memberjunction/core-entities@6.1.0-edge.4
  - @memberjunction/core@6.1.0-edge.4
  - @memberjunction/ng-bootstrap@6.1.0-edge.4
  - @memberjunction/ng-explorer-core@6.1.0-edge.4
  - @memberjunction/ai-core-plus@6.1.0-edge.4
  - @memberjunction/ng-conversations@6.1.0-edge.4
  - @memberjunction/ng-base-application@6.1.0-edge.4
  - @memberjunction/ng-shared@6.1.0-edge.4
  - @memberjunction/ng-workspace-initializer@6.1.0-edge.4
  - @memberjunction/ng-base-types@6.1.0-edge.4
  - @memberjunction/ng-notifications@6.1.0-edge.4
  - @memberjunction/ai-agent-client@6.1.0-edge.4
  - @memberjunction/ng-auth-services@6.1.0-edge.4
  - @memberjunction/ng-agent-client@6.1.0-edge.4
  - @memberjunction/ng-feedback@6.1.0-edge.4
  - @memberjunction/ng-explorer-service-worker@6.1.0-edge.4

## 6.1.0-edge.3

### Minor Changes

- 048c5ce: feat(auth): metadata-driven pluggable authentication providers

  Authentication providers are now discovered the MJ way — a `@RegisterClass(BaseAuthProvider, 'x')`
  subclass plus a row in the new `MJ: Authentication Providers` entity, resolved at runtime through
  `ClassFactory` by `DriverClass`. Adding a provider requires no core edits.
  - **New entity** `__mj.AuthenticationProvider`, with the OIDC connection fields as columns, an
    optional `CredentialID` for the rare provider needing server-side secrets, and login-picker
    presentation fields. Driver configuration is split by trust boundary: `AdditionalConfiguration`
    is server-only, `ClientConfiguration` is published to the browser.
  - **`AuthProviderEngine`** loads the catalog at startup and registers it with `AuthProviderFactory`.
  - **Layered resolution** — `mj.config.cjs` `authProviders[]` remains fully supported as the baseline
    and fallback, so existing deployments are unaffected and need no changes.
  - **`GET /auth/providers`** publishes the non-secret catalog to the pre-auth browser (rate-limited,
    mounted ahead of the auth middleware, allow-list projection).
  - **`<mj-login-picker>`** — a reusable, app-agnostic multi-IdP picker built on `mjButton`, rendered
    only when 2+ client-visible providers exist. Single-provider deployments look exactly as before.
  - `AuthProviderFactory` no longer carries a hard-wired list of built-in provider imports; the
    package entry point and the class-registration manifests already covered registration.
  - **Environment-variable configuration is now pluggable too.** The hard-coded block in MJServer's
    config that enumerated Entra / Auth0 / Cognito inline is replaced by an optional
    `configFromEnvironment` static on each provider class (`IEnvironmentConfigurableProvider`),
    collected through the ClassFactory registry by `AuthProviderFactory.discoverFromEnvironment()`.
    A third-party provider can now offer the same "set two variables and you're done" experience
    with no change to MJ core. The three existing mappings are preserved byte-for-byte; **Okta**
    (`OKTA_DOMAIN` + `OKTA_CLIENT_ID`) and **WorkOS** (`WORKOS_CLIENT_ID`) gain env-var support they
    did not previously have.

### Patch Changes

- Updated dependencies [834f8d7]
- Updated dependencies [3b893b4]
- Updated dependencies [199eb2b]
- Updated dependencies [e7f1f88]
- Updated dependencies [07cb22e]
- Updated dependencies [deea1a3]
- Updated dependencies [711c208]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [06ccfb2]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [8ec1515]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [d907a1b]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [cefc302]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [c643ba3]
- Updated dependencies [68b9cf0]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [b46330e]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [53d256f]
- Updated dependencies [f5ec13b]
- Updated dependencies [7a630ba]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
- Updated dependencies [9f6a53b]
- Updated dependencies [6d7d3da]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
  - @memberjunction/core@6.1.0-edge.3
  - @memberjunction/core-entities@6.1.0-edge.3
  - @memberjunction/ng-bootstrap@6.1.0-edge.3
  - @memberjunction/ai-core-plus@6.1.0-edge.3
  - @memberjunction/ng-base-types@6.1.0-edge.3
  - @memberjunction/ng-shared@6.1.0-edge.3
  - @memberjunction/ng-notifications@6.1.0-edge.3
  - @memberjunction/ng-explorer-core@6.1.0-edge.3
  - @memberjunction/ng-auth-services@6.1.0-edge.3
  - @memberjunction/ng-conversations@6.1.0-edge.3
  - @memberjunction/ai-agent-client@6.1.0-edge.3
  - @memberjunction/ng-base-application@6.1.0-edge.3
  - @memberjunction/ng-workspace-initializer@6.1.0-edge.3
  - @memberjunction/ng-agent-client@6.1.0-edge.3
  - @memberjunction/ng-feedback@6.1.0-edge.3
  - @memberjunction/ng-explorer-service-worker@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- Updated dependencies [2792d97]
- Updated dependencies [255d506]
- Updated dependencies [59def38]
- Updated dependencies [8288711]
- Updated dependencies [48ff99f]
- Updated dependencies [9fc0e2d]
- Updated dependencies [fccd0b2]
- Updated dependencies [9a29da4]
- Updated dependencies [0967ba7]
- Updated dependencies [15319b4]
- Updated dependencies [ca4feb4]
- Updated dependencies [768980d]
- Updated dependencies [1c0d586]
  - @memberjunction/ng-conversations@6.1.0-edge.2
  - @memberjunction/core-entities@6.1.0-edge.2
  - @memberjunction/ai-core-plus@6.1.0-edge.2
  - @memberjunction/core@6.1.0-edge.2
  - @memberjunction/ng-explorer-core@6.1.0-edge.2
  - @memberjunction/ng-bootstrap@6.1.0-edge.2
  - @memberjunction/ng-base-application@6.1.0-edge.2
  - @memberjunction/ng-shared@6.1.0-edge.2
  - @memberjunction/ng-workspace-initializer@6.1.0-edge.2
  - @memberjunction/ng-base-types@6.1.0-edge.2
  - @memberjunction/ng-notifications@6.1.0-edge.2
  - @memberjunction/ai-agent-client@6.1.0-edge.2
  - @memberjunction/ng-auth-services@6.1.0-edge.2
  - @memberjunction/ng-agent-client@6.1.0-edge.2
  - @memberjunction/ng-feedback@6.1.0-edge.2
  - @memberjunction/ng-explorer-service-worker@6.1.0-edge.2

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
- Updated dependencies [394d276]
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
  - @memberjunction/ng-agent-client@6.1.0-edge.1
  - @memberjunction/ng-auth-services@6.1.0-edge.1
  - @memberjunction/ng-base-application@6.1.0-edge.1
  - @memberjunction/ng-base-types@6.1.0-edge.1
  - @memberjunction/ng-conversations@6.1.0-edge.1
  - @memberjunction/ng-explorer-core@6.1.0-edge.1
  - @memberjunction/ng-explorer-service-worker@6.1.0-edge.1
  - @memberjunction/ng-feedback@6.1.0-edge.1
  - @memberjunction/ng-notifications@6.1.0-edge.1
  - @memberjunction/ng-shared@6.1.0-edge.1
  - @memberjunction/ng-workspace-initializer@6.1.0-edge.1
  - @memberjunction/ai-core-plus@6.1.0-edge.1
  - @memberjunction/ng-bootstrap@6.1.0-edge.1
  - @memberjunction/ai-agent-client@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- Updated dependencies [b895f92]
- Updated dependencies [b895f92]
- Updated dependencies [2412415]
- Updated dependencies [9699d0e]
- Updated dependencies [ea003fc]
- Updated dependencies [052b4c7]
- Updated dependencies [9a905e8]
- Updated dependencies [841e6ea]
- Updated dependencies [1d88e00]
- Updated dependencies [d26e202]
- Updated dependencies [27e4d09]
- Updated dependencies [8d0d45a]
  - @memberjunction/ng-conversations@6.1.0-edge.0
  - @memberjunction/ng-bootstrap@6.1.0-edge.0
  - @memberjunction/ng-explorer-core@6.1.0-edge.0
  - @memberjunction/core-entities@6.1.0-edge.0
  - @memberjunction/core@6.1.0-edge.0
  - @memberjunction/ng-shared@6.1.0-edge.0
  - @memberjunction/ng-base-application@6.1.0-edge.0
  - @memberjunction/ng-auth-services@6.1.0-edge.0
  - @memberjunction/ng-feedback@6.1.0-edge.0
  - @memberjunction/ng-workspace-initializer@6.1.0-edge.0
  - @memberjunction/ai-core-plus@6.1.0-edge.0
  - @memberjunction/ng-base-types@6.1.0-edge.0
  - @memberjunction/ng-notifications@6.1.0-edge.0
  - @memberjunction/ai-agent-client@6.1.0-edge.0
  - @memberjunction/ng-agent-client@6.1.0-edge.0
  - @memberjunction/ng-explorer-service-worker@6.1.0-edge.0

## 6.0.0

### Patch Changes

- Updated dependencies [a2670a9]
  - @memberjunction/core@6.0.0
  - @memberjunction/ai-agent-client@6.0.0
  - @memberjunction/ai-core-plus@6.0.0
  - @memberjunction/ng-bootstrap@6.0.0
  - @memberjunction/ng-auth-services@6.0.0
  - @memberjunction/ng-base-application@6.0.0
  - @memberjunction/ng-explorer-core@6.0.0
  - @memberjunction/ng-shared@6.0.0
  - @memberjunction/ng-workspace-initializer@6.0.0
  - @memberjunction/ng-base-types@6.0.0
  - @memberjunction/ng-conversations@6.0.0
  - @memberjunction/ng-feedback@6.0.0
  - @memberjunction/ng-notifications@6.0.0
  - @memberjunction/core-entities@6.0.0
  - @memberjunction/ng-agent-client@6.0.0
  - @memberjunction/ng-explorer-service-worker@6.0.0

## 5.51.0

### Patch Changes

- Updated dependencies [1e048ef]
- Updated dependencies [a8fc549]
  - @memberjunction/ng-bootstrap@5.51.0
  - @memberjunction/ng-explorer-core@5.51.0
  - @memberjunction/core@5.51.0
  - @memberjunction/ng-shared@5.51.0
  - @memberjunction/ng-workspace-initializer@5.51.0
  - @memberjunction/ai-agent-client@5.51.0
  - @memberjunction/ai-core-plus@5.51.0
  - @memberjunction/ng-auth-services@5.51.0
  - @memberjunction/ng-base-application@5.51.0
  - @memberjunction/ng-base-types@5.51.0
  - @memberjunction/ng-conversations@5.51.0
  - @memberjunction/ng-feedback@5.51.0
  - @memberjunction/ng-notifications@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/ng-agent-client@5.51.0
  - @memberjunction/ng-explorer-service-worker@5.51.0

## 5.50.0

### Patch Changes

- Updated dependencies [1c991f7]
- Updated dependencies [938ae80]
- Updated dependencies [623dfc5]
- Updated dependencies [8ce3356]
- Updated dependencies [12691e3]
- Updated dependencies [1afdc40]
- Updated dependencies [28c1dcd]
- Updated dependencies [d36131a]
- Updated dependencies [8580aef]
- Updated dependencies [35fb5e3]
- Updated dependencies [abab5dc]
- Updated dependencies [ce6374c]
- Updated dependencies [deb02b4]
- Updated dependencies [764d6f6]
- Updated dependencies [0ba33b3]
- Updated dependencies [fe1b8e7]
- Updated dependencies [dd04a24]
  - @memberjunction/ng-explorer-core@5.50.0
  - @memberjunction/core-entities@5.50.0
  - @memberjunction/ng-conversations@5.50.0
  - @memberjunction/core@5.50.0
  - @memberjunction/ai-core-plus@5.50.0
  - @memberjunction/ng-bootstrap@5.50.0
  - @memberjunction/ng-workspace-initializer@5.50.0
  - @memberjunction/ng-base-application@5.50.0
  - @memberjunction/ng-shared@5.50.0
  - @memberjunction/ng-base-types@5.50.0
  - @memberjunction/ng-notifications@5.50.0
  - @memberjunction/ai-agent-client@5.50.0
  - @memberjunction/ng-auth-services@5.50.0
  - @memberjunction/ng-feedback@5.50.0
  - @memberjunction/ng-agent-client@5.50.0
  - @memberjunction/ng-explorer-service-worker@5.50.0

## 5.49.0

### Minor Changes

- c220620: Extend Instance Config coverage to the remaining Explorer shell chrome so white-labeled deployments can hide developer chrome through metadata instead of CSS. New `Shell.Notifications.Enabled`, `Shell.AppSwitcher.Enabled`, `Shell.AppNav.Enabled`, and `Shell.UpdateToasts.Enabled` keys (all default `true`, gating both desktop and mobile), following the existing `Shell.SearchBar.Enabled` pattern; the floating chat-overlay bubble is wired to the pre-existing-but-unread `Shell.ChatOverlay.Enabled` key rather than a new one. Home quick-launch is deliberately excluded (already controllable via Applications metadata/roles).

### Patch Changes

- Updated dependencies [d3f9d77]
- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [02c8a15]
- Updated dependencies [505c8b5]
- Updated dependencies [1a15bd2]
- Updated dependencies [b52ffa8]
- Updated dependencies [85575cf]
- Updated dependencies [14e2117]
- Updated dependencies [3993034]
- Updated dependencies [9c07270]
- Updated dependencies [e945700]
- Updated dependencies [1475e6c]
- Updated dependencies [6d0ec83]
- Updated dependencies [c220620]
- Updated dependencies [70c658c]
  - @memberjunction/ng-explorer-core@5.49.0
  - @memberjunction/core@5.49.0
  - @memberjunction/ai-core-plus@5.49.0
  - @memberjunction/core-entities@5.49.0
  - @memberjunction/ng-conversations@5.49.0
  - @memberjunction/ng-bootstrap@5.49.0
  - @memberjunction/ng-workspace-initializer@5.49.0
  - @memberjunction/ng-feedback@5.49.0
  - @memberjunction/ai-agent-client@5.49.0
  - @memberjunction/ng-auth-services@5.49.0
  - @memberjunction/ng-base-application@5.49.0
  - @memberjunction/ng-shared@5.49.0
  - @memberjunction/ng-base-types@5.49.0
  - @memberjunction/ng-notifications@5.49.0
  - @memberjunction/ng-agent-client@5.49.0
  - @memberjunction/ng-explorer-service-worker@5.49.0

## 5.48.0

### Patch Changes

- Updated dependencies [09e1b4b]
- Updated dependencies [c20723a]
- Updated dependencies [bda123a]
- Updated dependencies [f613d0d]
- Updated dependencies [d1e1a15]
  - @memberjunction/ng-conversations@5.48.0
  - @memberjunction/ng-explorer-core@5.48.0
  - @memberjunction/core@5.48.0
  - @memberjunction/ng-shared@5.48.0
  - @memberjunction/ng-bootstrap@5.48.0
  - @memberjunction/ng-workspace-initializer@5.48.0
  - @memberjunction/ai-agent-client@5.48.0
  - @memberjunction/ai-core-plus@5.48.0
  - @memberjunction/ng-auth-services@5.48.0
  - @memberjunction/ng-base-application@5.48.0
  - @memberjunction/ng-base-types@5.48.0
  - @memberjunction/ng-feedback@5.48.0
  - @memberjunction/ng-notifications@5.48.0
  - @memberjunction/ng-agent-client@5.48.0
  - @memberjunction/ng-explorer-service-worker@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [b216f2b]
  - @memberjunction/core@5.47.0
  - @memberjunction/ai-agent-client@5.47.0
  - @memberjunction/ai-core-plus@5.47.0
  - @memberjunction/ng-bootstrap@5.47.0
  - @memberjunction/ng-auth-services@5.47.0
  - @memberjunction/ng-base-application@5.47.0
  - @memberjunction/ng-explorer-core@5.47.0
  - @memberjunction/ng-shared@5.47.0
  - @memberjunction/ng-workspace-initializer@5.47.0
  - @memberjunction/ng-base-types@5.47.0
  - @memberjunction/ng-conversations@5.47.0
  - @memberjunction/ng-feedback@5.47.0
  - @memberjunction/ng-notifications@5.47.0
  - @memberjunction/ng-agent-client@5.47.0
  - @memberjunction/ng-explorer-service-worker@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
  - @memberjunction/core@5.46.0
  - @memberjunction/ai-agent-client@5.46.0
  - @memberjunction/ai-core-plus@5.46.0
  - @memberjunction/ng-bootstrap@5.46.0
  - @memberjunction/ng-auth-services@5.46.0
  - @memberjunction/ng-base-application@5.46.0
  - @memberjunction/ng-explorer-core@5.46.0
  - @memberjunction/ng-shared@5.46.0
  - @memberjunction/ng-workspace-initializer@5.46.0
  - @memberjunction/ng-base-types@5.46.0
  - @memberjunction/ng-conversations@5.46.0
  - @memberjunction/ng-feedback@5.46.0
  - @memberjunction/ng-notifications@5.46.0
  - @memberjunction/ng-agent-client@5.46.0
  - @memberjunction/ng-explorer-service-worker@5.46.0

## 5.45.1

### Patch Changes

- Updated dependencies [572d219]
  - @memberjunction/ai-core-plus@5.45.1
  - @memberjunction/ng-conversations@5.45.1
  - @memberjunction/ng-bootstrap@5.45.1
  - @memberjunction/ng-explorer-core@5.45.1
  - @memberjunction/ng-shared@5.45.1
  - @memberjunction/ng-workspace-initializer@5.45.1
  - @memberjunction/ai-agent-client@5.45.1
  - @memberjunction/ng-feedback@5.45.1
  - @memberjunction/ng-notifications@5.45.1
  - @memberjunction/ng-agent-client@5.45.1
  - @memberjunction/ng-auth-services@5.45.1
  - @memberjunction/ng-base-application@5.45.1
  - @memberjunction/ng-explorer-service-worker@5.45.1
  - @memberjunction/ng-base-types@5.45.1
  - @memberjunction/core@5.45.1

## 5.45.0

### Patch Changes

- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [13716e4]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [fbee64c]
- Updated dependencies [6e10f66]
- Updated dependencies [b2927f1]
- Updated dependencies [6125dcd]
- Updated dependencies [ad9f4a3]
- Updated dependencies [c1f2d3d]
- Updated dependencies [0b1e009]
  - @memberjunction/core@5.45.0
  - @memberjunction/ng-bootstrap@5.45.0
  - @memberjunction/ng-conversations@5.45.0
  - @memberjunction/ng-explorer-core@5.45.0
  - @memberjunction/ai-core-plus@5.45.0
  - @memberjunction/ai-agent-client@5.45.0
  - @memberjunction/ng-auth-services@5.45.0
  - @memberjunction/ng-base-application@5.45.0
  - @memberjunction/ng-shared@5.45.0
  - @memberjunction/ng-workspace-initializer@5.45.0
  - @memberjunction/ng-base-types@5.45.0
  - @memberjunction/ng-feedback@5.45.0
  - @memberjunction/ng-notifications@5.45.0
  - @memberjunction/ng-agent-client@5.45.0
  - @memberjunction/ng-explorer-service-worker@5.45.0

## 5.44.0

### Patch Changes

- Updated dependencies [3633fbb]
- Updated dependencies [1367fbb]
- Updated dependencies [5396d90]
- Updated dependencies [f8be8a0]
- Updated dependencies [7279819]
- Updated dependencies [d44e430]
- Updated dependencies [6f74b17]
- Updated dependencies [914acd4]
- Updated dependencies [18b5bf0]
- Updated dependencies [be5ab50]
- Updated dependencies [45df197]
- Updated dependencies [aa9102d]
- Updated dependencies [0476455]
- Updated dependencies [2f9b863]
  - @memberjunction/ai-agent-client@5.44.0
  - @memberjunction/ai-core-plus@5.44.0
  - @memberjunction/ng-conversations@5.44.0
  - @memberjunction/core@5.44.0
  - @memberjunction/ng-explorer-core@5.44.0
  - @memberjunction/ng-shared@5.44.0
  - @memberjunction/ng-auth-services@5.44.0
  - @memberjunction/ng-bootstrap@5.44.0
  - @memberjunction/ng-agent-client@5.44.0
  - @memberjunction/ng-workspace-initializer@5.44.0
  - @memberjunction/ng-feedback@5.44.0
  - @memberjunction/ng-notifications@5.44.0
  - @memberjunction/ng-base-application@5.44.0
  - @memberjunction/ng-base-types@5.44.0
  - @memberjunction/ng-explorer-service-worker@5.44.0

## 5.43.0

### Patch Changes

- a95ef89: fix(open-app): `mj app` runtime-load + lifecycle correctness, plus installer/Explorer fixes

  The next-applicable subset of the OpenApp lifecycle audit — runtime-load and install/upgrade/remove correctness — across four packages:
  - **`@memberjunction/open-app-engine`.** Makes an installed Open App actually take effect and the lifecycle reversible/repeatable: installed server packages load at boot from `dynamicPackages.server[]` (and their generated GraphQL resolvers enter the live schema), and installed client packages are recorded in `dynamicPackages.client[]`; install status + reinstall correctness (npm-install failure leaves the app `Disabled` not falsely `Active`; an `Error`-state app is reinstallable; rollback drops only a schema we created; migrations baseline so a `V1` migration is never skipped); atomic upgrade dependency rewrite; and remove data-safety (DB-first ordering, co-tenant shared-schema guard, and metadata cleanup committed in one transaction on PostgreSQL). Also removes an app's **own `Application` row on uninstall** — an app's metadata-sync migration registers an `Application` (fixed UUID) grouping its entities; removal previously left it orphaned, so a reinstall's migration re-`INSERT`ed the same UUID and failed on `PK_Application_ID`. Removal now deletes an Application **wholly owned** by the removed schema (best-effort, after the atomic metadata commit; an Application that also groups other apps' entities, or one with user-added dependents, is left intact and reused). +unit tests.
  - **`@memberjunction/cli`.** The Open App client load mechanism now lives in distributed packages instead of bespoke MJExplorer files. `mj codegen manifest` gains `--open-app-client-bootstrap`: after generating the class-registrations manifest, it appends a managed, idempotent block of side-effect imports — one per installed Open App client package recorded in `dynamicPackages.client[]` — so the apps' `@RegisterClass` decorators run when the client bundle loads. The block is rebuilt on every run, so it tracks install/remove/enable/disable (each of which edits `dynamicPackages.client`). This lets MJExplorer drop its hand-written `ensure-open-app-bootstrap.mjs` script, the separate generated bootstrap file, and the extra `app.module.ts` import — keeping the app paper-thin (changes there don't auto-distribute like npm packages). +unit tests for the pure block transform.
  - **`@memberjunction/installer`.** The configure phase wrote a real `.env` (DB credentials, API keys) but emitted no `.gitignore`, so a freshly scaffolded project could commit secrets via `git init && git add .`. It now guarantees a `.gitignore` ignoring `.env`/`.env.*` (keeping `.env.example`); idempotent — appends only missing entries, never rewriting user lines.
  - **`@memberjunction/ng-explorer-app`.** Fixes an MJExplorer login crash where `MJNotificationService.Instance` was read before DI constructed the singleton (surfaced by magic-link's instant, no-redirect login) — the service is now injected into `MJExplorerAppComponent` so it's constructed before `handleLogin` runs.

- Updated dependencies [40eb4e0]
- Updated dependencies [9f6aa87]
- Updated dependencies [ad8d8f1]
- Updated dependencies [a4cdfb0]
- Updated dependencies [3eaa05a]
  - @memberjunction/core@5.43.0
  - @memberjunction/ai-core-plus@5.43.0
  - @memberjunction/ng-conversations@5.43.0
  - @memberjunction/ai-agent-client@5.43.0
  - @memberjunction/ng-bootstrap@5.43.0
  - @memberjunction/ng-auth-services@5.43.0
  - @memberjunction/ng-base-application@5.43.0
  - @memberjunction/ng-explorer-core@5.43.0
  - @memberjunction/ng-shared@5.43.0
  - @memberjunction/ng-workspace-initializer@5.43.0
  - @memberjunction/ng-base-types@5.43.0
  - @memberjunction/ng-feedback@5.43.0
  - @memberjunction/ng-notifications@5.43.0
  - @memberjunction/ng-agent-client@5.43.0
  - @memberjunction/ng-explorer-service-worker@5.43.0

## 5.42.0

### Patch Changes

- Updated dependencies [313c1c5]
- Updated dependencies [256ab06]
- Updated dependencies [9b9b484]
- Updated dependencies [e7c2437]
- Updated dependencies [08c016c]
- Updated dependencies [5fde509]
- Updated dependencies [4ec1732]
- Updated dependencies [2f225e4]
- Updated dependencies [0fa3cbc]
- Updated dependencies [e4235fd]
- Updated dependencies [3ee0f22]
- Updated dependencies [a5d4a15]
- Updated dependencies [da5a3dd]
  - @memberjunction/ng-explorer-core@5.42.0
  - @memberjunction/ai-core-plus@5.42.0
  - @memberjunction/core@5.42.0
  - @memberjunction/ng-conversations@5.42.0
  - @memberjunction/ng-bootstrap@5.42.0
  - @memberjunction/ng-feedback@5.42.0
  - @memberjunction/ng-workspace-initializer@5.42.0
  - @memberjunction/ng-shared@5.42.0
  - @memberjunction/ai-agent-client@5.42.0
  - @memberjunction/ng-auth-services@5.42.0
  - @memberjunction/ng-base-application@5.42.0
  - @memberjunction/ng-base-types@5.42.0
  - @memberjunction/ng-notifications@5.42.0
  - @memberjunction/ng-agent-client@5.42.0
  - @memberjunction/ng-explorer-service-worker@5.42.0

## 5.41.0

### Minor Changes

- cd6c5f0: Realtime AI Agents wave 3: consolidated v5.41 migration (sessions, channels, co-agent schema) with the AIAgentCoAgent affinity registry replacing AIAgentPairedAgent — typed relationship vocabulary (CoAgent implemented; Peer/Delegate/Fallback/Reviewer/Observer reserved), type-level co-agent defaults as junction rows (removing the only FK cycle in core MJ), and the full code sweep (engine cache, resolver resolution chain, server-side invariants, client pairing reads, regenerated manifests). Realtime UX: progressive-disclosure voice console with persisted captions preference, user-owned composer and tabs toggles, audio-reactive visuals; whiteboard pages/multi-select and review-persistence fixes. Gemini Live triggering turns ride realtime text so widget clicks/typed input/narration speak immediately on native-audio models. CodeGen: single-winner IsNameField enforcement with eligibility guardrail fixes, SCC-based cycle diagnostics, and clean-database bootstrap robustness (conditional engine registry datasets).

### Patch Changes

- Updated dependencies [8fd6f59]
- Updated dependencies [6f227ab]
- Updated dependencies [cd6c5f0]
- Updated dependencies [8c8b658]
- Updated dependencies [659ee5b]
- Updated dependencies [cc604aa]
- Updated dependencies [4b30726]
- Updated dependencies [ef5a5d7]
- Updated dependencies [15b743b]
- Updated dependencies [a5f5472]
- Updated dependencies [ddaa30e]
- Updated dependencies [1568bae]
- Updated dependencies [4b3fb9d]
- Updated dependencies [fb2a22f]
- Updated dependencies [c5d93a0]
  - @memberjunction/core@5.41.0
  - @memberjunction/ng-conversations@5.41.0
  - @memberjunction/ng-bootstrap@5.41.0
  - @memberjunction/ai-core-plus@5.41.0
  - @memberjunction/ng-notifications@5.41.0
  - @memberjunction/ai-agent-client@5.41.0
  - @memberjunction/ng-auth-services@5.41.0
  - @memberjunction/ng-base-application@5.41.0
  - @memberjunction/ng-explorer-core@5.41.0
  - @memberjunction/ng-shared@5.41.0
  - @memberjunction/ng-workspace-initializer@5.41.0
  - @memberjunction/ng-base-types@5.41.0
  - @memberjunction/ng-feedback@5.41.0
  - @memberjunction/ng-agent-client@5.41.0
  - @memberjunction/ng-explorer-service-worker@5.41.0

## 5.40.2

### Patch Changes

- @memberjunction/ng-bootstrap@5.40.2
- @memberjunction/ng-explorer-core@5.40.2
- @memberjunction/ng-conversations@5.40.2
- @memberjunction/ng-workspace-initializer@5.40.2
- @memberjunction/ai-agent-client@5.40.2
- @memberjunction/ai-core-plus@5.40.2
- @memberjunction/ng-auth-services@5.40.2
- @memberjunction/ng-base-application@5.40.2
- @memberjunction/ng-explorer-service-worker@5.40.2
- @memberjunction/ng-shared@5.40.2
- @memberjunction/ng-agent-client@5.40.2
- @memberjunction/ng-base-types@5.40.2
- @memberjunction/ng-feedback@5.40.2
- @memberjunction/ng-notifications@5.40.2
- @memberjunction/core@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/ai-agent-client@5.40.1
  - @memberjunction/ai-core-plus@5.40.1
  - @memberjunction/ng-bootstrap@5.40.1
  - @memberjunction/ng-auth-services@5.40.1
  - @memberjunction/ng-base-application@5.40.1
  - @memberjunction/ng-explorer-core@5.40.1
  - @memberjunction/ng-shared@5.40.1
  - @memberjunction/ng-workspace-initializer@5.40.1
  - @memberjunction/ng-base-types@5.40.1
  - @memberjunction/ng-conversations@5.40.1
  - @memberjunction/ng-feedback@5.40.1
  - @memberjunction/ng-notifications@5.40.1
  - @memberjunction/ng-agent-client@5.40.1
  - @memberjunction/ng-explorer-service-worker@5.40.1

## 5.40.0

### Minor Changes

- 253a188: Knowledge Hub Classify redesign
  - **Clustering**: new `@memberjunction/clustering-engine` (framework-agnostic fetch → cluster → reduce → LLM-name pipeline), a "Run Cluster Analysis" action, a `RunClusterAnalysis` GraphQL resolver, a `GraphQLClusterClient` transport, and the Angular `ClusteringService` thinned to delegate to the server.
  - **View-type plug-in architecture (entity viewer)**: `ViewType` registry + `ViewTypeEngine` + `IViewTypeDescriptor`/`IViewRenderer`/`IViewPropSheet` contracts in `ng-entity-viewer`, with Grid/Cards/Timeline/Map descriptors. The host now **dynamic-mounts** any registered plug-in view type (via `ViewContainerRef`) with zero host changes, and the switcher shows the active type's icon + label, collapsing from an icon strip to a dropdown as the list grows. **Cluster view type** added in `@memberjunction/ng-clustering` (descriptor + `IViewRenderer` wrapper over the scatter + `IViewPropSheet` + an Entity-Document availability engine) — available on any entity with vectors, reusing the same `ClusteringService`. The active view type persists to `UserView.ViewTypeID` (new source of truth; backfilled from the legacy `DisplayState.defaultMode`) and per-view-type config to `UserView.DisplayState.viewTypeConfigs` (new typed `IViewTypeConfigEntry`). `ViewType.Icon` is now `ExtendedType='Icon'` for the admin icon picker. See `packages/Angular/Generic/entity-viewer/VIEW_TYPE_PLUGINS.md`.
  - **Classify UX**: per-tab scroll fix, Refresh buttons, meaningful content-item display names, loading states, `BaseEntityEvent` reactivity, and load-more pagination.
  - **Audit & analytics**: direct tag→prompt-run lineage (`AIPromptRunID` + `Reasoning` on Content Item Tags), `ClassifyAnalyticsEngine`, reusable item grid + drilldown, and an Overview analytics section.
  - **Setup & onboarding**: contextual prompt injection (org/content-type/source aggregation), `generateSeedTaxonomy` (clustering-backed) + resolver, source-form domain-context UI, org-context editor, inline Entity Document creation, seed-taxonomy review, and a guided setup wizard.
  - **Visualize surface**: Knowledge Hub "Clusters" tab generalized to a "Visualize" host with Clusters / Tag Cloud modes, a `TagCloudEngine`, and a shared record drilldown.
  - **Foundations**: `ApplicationSettingEngine` (global + app-scoped settings), and the `tag-engine` → `tag-engine-base` split so browser code no longer pulls server-only AI dependencies.
  - **Fix**: stop server-only packages (`templates` → `aiengine`/`ai-provider-bundle`, storage, vector-DB and LLM provider SDKs) from leaking into the browser class-registration manifest, which previously broke the MJExplorer cold build. Added CLAUDE.md guardrails to the Bootstrap and BootstrapLite packages.

### Patch Changes

- 7bbfd62: Add PreShellGuard for request-scoped TenantContext and auth fixes in MJServer CurrentUserContextResolver
- Updated dependencies [804f9f6]
- Updated dependencies [73bb233]
- Updated dependencies [7bbfd62]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
- Updated dependencies [40e90fa]
- Updated dependencies [6957711]
  - @memberjunction/core@5.40.0
  - @memberjunction/ng-bootstrap@5.40.0
  - @memberjunction/ng-auth-services@5.40.0
  - @memberjunction/ng-explorer-core@5.40.0
  - @memberjunction/ng-shared@5.40.0
  - @memberjunction/ng-conversations@5.40.0
  - @memberjunction/ai-agent-client@5.40.0
  - @memberjunction/ai-core-plus@5.40.0
  - @memberjunction/ng-base-application@5.40.0
  - @memberjunction/ng-workspace-initializer@5.40.0
  - @memberjunction/ng-base-types@5.40.0
  - @memberjunction/ng-feedback@5.40.0
  - @memberjunction/ng-notifications@5.40.0
  - @memberjunction/ng-agent-client@5.40.0
  - @memberjunction/ng-explorer-service-worker@5.40.0

## 5.39.0

### Patch Changes

- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [bd95e83]
- Updated dependencies [3c53858]
- Updated dependencies [3b29882]
- Updated dependencies [d1cc0ad]
- Updated dependencies [0f9acba]
- Updated dependencies [ae74fd5]
- Updated dependencies [9bc2916]
- Updated dependencies [a101a34]
  - @memberjunction/core@5.39.0
  - @memberjunction/ng-explorer-core@5.39.0
  - @memberjunction/ai-core-plus@5.39.0
  - @memberjunction/ng-bootstrap@5.39.0
  - @memberjunction/ai-agent-client@5.39.0
  - @memberjunction/ng-auth-services@5.39.0
  - @memberjunction/ng-base-application@5.39.0
  - @memberjunction/ng-shared@5.39.0
  - @memberjunction/ng-workspace-initializer@5.39.0
  - @memberjunction/ng-base-types@5.39.0
  - @memberjunction/ng-conversations@5.39.0
  - @memberjunction/ng-feedback@5.39.0
  - @memberjunction/ng-notifications@5.39.0
  - @memberjunction/ng-agent-client@5.39.0
  - @memberjunction/ng-explorer-service-worker@5.39.0

## 5.38.0

### Patch Changes

- Updated dependencies [6b6c321]
- Updated dependencies [67d6562]
- Updated dependencies [4ee0b06]
- Updated dependencies [748b2e7]
- Updated dependencies [ce7d2f5]
- Updated dependencies [6a571d3]
- Updated dependencies [275afda]
- Updated dependencies [d285996]
- Updated dependencies [8bd97f3]
- Updated dependencies [6a3ac36]
- Updated dependencies [918d663]
- Updated dependencies [c0b40c0]
- Updated dependencies [b2e6782]
- Updated dependencies [d5a51b3]
- Updated dependencies [a529993]
- Updated dependencies [60947be]
- Updated dependencies [2ee14f1]
- Updated dependencies [ebb0e3d]
  - @memberjunction/ai-core-plus@5.38.0
  - @memberjunction/ng-base-application@5.38.0
  - @memberjunction/core@5.38.0
  - @memberjunction/ng-shared@5.38.0
  - @memberjunction/ng-explorer-core@5.38.0
  - @memberjunction/ng-conversations@5.38.0
  - @memberjunction/ng-workspace-initializer@5.38.0
  - @memberjunction/ng-bootstrap@5.38.0
  - @memberjunction/ai-agent-client@5.38.0
  - @memberjunction/ng-auth-services@5.38.0
  - @memberjunction/ng-base-types@5.38.0
  - @memberjunction/ng-feedback@5.38.0
  - @memberjunction/ng-notifications@5.38.0
  - @memberjunction/ng-agent-client@5.38.0
  - @memberjunction/ng-explorer-service-worker@5.38.0

## 5.37.0

### Patch Changes

- 86a9d0e: Make the floating chat-agents overlay bubble user-draggable (mouse, touch, or pen) so it can be moved out of the way of underlying app buttons it would otherwise occlude. Position persists per-user; the expanded panel anchors to the bubble's location and clamps so the chat interface always stays visible. MJExplorer passes its shell-header height as a top boundary so the bubble cannot be dragged into the header.
- Updated dependencies [86a9d0e]
- Updated dependencies [22b775f]
- Updated dependencies [4f15f31]
  - @memberjunction/ng-conversations@5.37.0
  - @memberjunction/ai-core-plus@5.37.0
  - @memberjunction/core@5.37.0
  - @memberjunction/ai-agent-client@5.37.0
  - @memberjunction/ng-bootstrap@5.37.0
  - @memberjunction/ng-explorer-core@5.37.0
  - @memberjunction/ng-shared@5.37.0
  - @memberjunction/ng-workspace-initializer@5.37.0
  - @memberjunction/ng-feedback@5.37.0
  - @memberjunction/ng-notifications@5.37.0
  - @memberjunction/ng-auth-services@5.37.0
  - @memberjunction/ng-base-application@5.37.0
  - @memberjunction/ng-base-types@5.37.0
  - @memberjunction/ng-agent-client@5.37.0
  - @memberjunction/ng-explorer-service-worker@5.37.0

## 5.36.0

### Patch Changes

- Updated dependencies [91036ee]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/ng-explorer-core@5.36.0
  - @memberjunction/ng-bootstrap@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/ai-agent-client@5.36.0
  - @memberjunction/ng-shared@5.36.0
  - @memberjunction/ng-workspace-initializer@5.36.0
  - @memberjunction/ng-conversations@5.36.0
  - @memberjunction/ng-feedback@5.36.0
  - @memberjunction/ng-notifications@5.36.0
  - @memberjunction/ai-core-plus@5.36.0
  - @memberjunction/ng-base-application@5.36.0
  - @memberjunction/ng-base-types@5.36.0
  - @memberjunction/ng-auth-services@5.36.0
  - @memberjunction/ng-agent-client@5.36.0
  - @memberjunction/ng-explorer-service-worker@5.36.0

## 5.35.0

### Patch Changes

- Updated dependencies [6fa8e13]
- Updated dependencies [2c905e3]
- Updated dependencies [c1f1cad]
- Updated dependencies [32c4a02]
- Updated dependencies [9580189]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
- Updated dependencies [383784c]
- Updated dependencies [ac4b9a5]
  - @memberjunction/core@5.35.0
  - @memberjunction/ng-conversations@5.35.0
  - @memberjunction/ai-agent-client@5.35.0
  - @memberjunction/ai-core-plus@5.35.0
  - @memberjunction/ng-shared@5.35.0
  - @memberjunction/ng-explorer-core@5.35.0
  - @memberjunction/ng-bootstrap@5.35.0
  - @memberjunction/ng-auth-services@5.35.0
  - @memberjunction/ng-base-application@5.35.0
  - @memberjunction/ng-workspace-initializer@5.35.0
  - @memberjunction/ng-base-types@5.35.0
  - @memberjunction/ng-feedback@5.35.0
  - @memberjunction/ng-notifications@5.35.0
  - @memberjunction/ng-agent-client@5.35.0
  - @memberjunction/ng-explorer-service-worker@5.35.0

## 5.34.1

### Patch Changes

- Updated dependencies [3a35358]
- Updated dependencies [5abf790]
  - @memberjunction/core@5.34.1
  - @memberjunction/ng-base-application@5.34.1
  - @memberjunction/ai-core-plus@5.34.1
  - @memberjunction/ai-agent-client@5.34.1
  - @memberjunction/ng-bootstrap@5.34.1
  - @memberjunction/ng-auth-services@5.34.1
  - @memberjunction/ng-explorer-core@5.34.1
  - @memberjunction/ng-shared@5.34.1
  - @memberjunction/ng-workspace-initializer@5.34.1
  - @memberjunction/ng-base-types@5.34.1
  - @memberjunction/ng-conversations@5.34.1
  - @memberjunction/ng-feedback@5.34.1
  - @memberjunction/ng-notifications@5.34.1
  - @memberjunction/ng-agent-client@5.34.1
  - @memberjunction/ng-explorer-service-worker@5.34.1

## 5.34.0

### Patch Changes

- b03bfb4: Replace hardcoded colors with semantic design tokens across Angular components and shared styles, restoring correct dark-mode behavior and enabling white-labeling. Also maps the System Diagnostics PerfMon chrome (background, borders, text, controls) to MJ semantic tokens so the panel adapts to the active theme; series colors stay categorical.
- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [b03bfb4]
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [cfffb6d]
- Updated dependencies [e999e0d]
- Updated dependencies [a6a16fa]
- Updated dependencies [389d356]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [ad61267]
- Updated dependencies [72cb92e]
  - @memberjunction/ng-bootstrap@5.34.0
  - @memberjunction/ng-explorer-core@5.34.0
  - @memberjunction/ai-agent-client@5.34.0
  - @memberjunction/ai-core-plus@5.34.0
  - @memberjunction/ng-auth-services@5.34.0
  - @memberjunction/ng-base-application@5.34.0
  - @memberjunction/ng-explorer-service-worker@5.34.0
  - @memberjunction/ng-shared@5.34.0
  - @memberjunction/ng-workspace-initializer@5.34.0
  - @memberjunction/ng-agent-client@5.34.0
  - @memberjunction/ng-base-types@5.34.0
  - @memberjunction/ng-conversations@5.34.0
  - @memberjunction/ng-feedback@5.34.0
  - @memberjunction/ng-notifications@5.34.0
  - @memberjunction/core@5.34.0

## 5.33.0

### Patch Changes

- Updated dependencies [97ed790]
- Updated dependencies [95eb27e]
- Updated dependencies [74b0be0]
- Updated dependencies [5cc5326]
- Updated dependencies [7e4957d]
  - @memberjunction/ng-explorer-core@5.33.0
  - @memberjunction/core@5.33.0
  - @memberjunction/ng-bootstrap@5.33.0
  - @memberjunction/ng-workspace-initializer@5.33.0
  - @memberjunction/ai-agent-client@5.33.0
  - @memberjunction/ng-shared@5.33.0
  - @memberjunction/ng-conversations@5.33.0
  - @memberjunction/ng-feedback@5.33.0
  - @memberjunction/ng-notifications@5.33.0
  - @memberjunction/ai-core-plus@5.33.0
  - @memberjunction/ng-auth-services@5.33.0
  - @memberjunction/ng-base-application@5.33.0
  - @memberjunction/ng-base-types@5.33.0
  - @memberjunction/ng-agent-client@5.33.0
  - @memberjunction/ng-explorer-service-worker@5.33.0

## 5.32.0

### Patch Changes

- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
  - @memberjunction/core@5.32.0
  - @memberjunction/ai-agent-client@5.32.0
  - @memberjunction/ai-core-plus@5.32.0
  - @memberjunction/ng-bootstrap@5.32.0
  - @memberjunction/ng-auth-services@5.32.0
  - @memberjunction/ng-base-application@5.32.0
  - @memberjunction/ng-explorer-core@5.32.0
  - @memberjunction/ng-shared@5.32.0
  - @memberjunction/ng-workspace-initializer@5.32.0
  - @memberjunction/ng-base-types@5.32.0
  - @memberjunction/ng-conversations@5.32.0
  - @memberjunction/ng-feedback@5.32.0
  - @memberjunction/ng-notifications@5.32.0
  - @memberjunction/ng-agent-client@5.32.0
  - @memberjunction/ng-explorer-service-worker@5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- cc2dea9: Add service worker app-shell pre-cache for MJExplorer-style apps via new shipped package `@memberjunction/ng-explorer-service-worker`. Targets ~700ms perceived warm-load improvement by serving the JS/CSS/HTML shell from a local cache on subsequent visits.

  **New package** `@memberjunction/ng-explorer-service-worker`:
  - `MJServiceWorkerModule.forRoot({ enabled, pollIntervalMs })` wraps `ServiceWorkerModule.register` with `registerWhenStable:30000`.
  - `UpdateNotificationService` — RxJS wrapper around `SwUpdate.versionUpdates`. Auto-polls every 15 minutes (default) while the tab is visible; suspends polling when hidden; fires an immediate check when the tab regains visibility. Exposes `window.__mjUpdateNotificationService__` debug hook for ops/QA console use.
  - `<mj-update-notification>` standalone toast — slide-up entrance, pulsing brand-tinted icon, two-line title/subtitle, "Reload now" + "Later" + × close. All MJ design tokens, `prefers-reduced-motion` aware.
  - `ngsw-config.json` shipped at the package root — pre-tuned (app-shell prefetch, lazy assets, GraphQL/auth/MSAL exclusions). Cache strategy updates flow to consumers via `npm update`.

  **Wired into `@memberjunction/ng-explorer-app`**: `MJExplorerAppModule.forRoot(environment)` now internally calls `MJServiceWorkerModule.forRoot({ enabled: production && enableServiceWorker })` and renders `<mj-update-notification />` in the shell. Consumers get SW + UI transparently — no `app.module.ts` / `app.component.ts` edits required. Adds `@memberjunction/ng-explorer-service-worker` as a regular dep (transitively pulls in `@angular/service-worker`).

  **Typed kill switch**: `enableServiceWorker?: boolean` added to `MJEnvironmentConfig` in `@memberjunction/ng-bootstrap` with JSDoc. When false (default) or `production: false`, no SW is registered — app behaves exactly as today. Combined gate is `production && enableServiceWorker`.

  **Consumer enablement (two opt-in edits, both required)**:
  1. `angular.json` production config: `"serviceWorker": "../../node_modules/@memberjunction/ng-explorer-service-worker/ngsw-config.json"`
  2. `environment.ts`: `enableServiceWorker: true`

  Either omitted = no SW. No code changes required in MJExplorer or any downstream consumer.

  **Safety**: Single-line kill switch in `environment.ts` plus removal of the `serviceWorker` line from `angular.json` fully disables the system. Worst-case incident response is one config flip + redeploy. Failure mode is bounded — users see the previous working version until reload.

  **Verified end-to-end locally** across multiple successive prod-build cycles: SW registration, asset caching, manifest detection on tab refocus, manual `checkForUpdate()` from console, downloaded-version waiting state, reload-to-activate, wipe-and-reinstall recovery. 11 unit tests cover the service. See plan doc `plans/service-worker-app-shell.md` for design rationale, mermaid diagrams, and honest pros/cons review.

  Remaining work (post-merge, tracked in plan doc): ops runbook, cross-browser smoke (Safari iOS, Firefox, Edge), staged production rollout, copy cleanup of `(test build #N)` markers left in toast text from verification cycles.

- 0e3365f: Unify the theme storage system to a single localStorage key (`mj-theme`) and eliminate the brief light-mode flash dark-mode users saw on every page load.

  **Root cause of the original flash:** the inline pre-paint script in `index.html` correctly set `data-theme` on first paint based on the user's preference, but `MJExplorerAppComponent.applyLoginTheme()` then ran during Angular bootstrap and re-read a _different_ localStorage key (`'mj-login-theme'`), overriding the script's correct decision before `ThemeService` eventually overrode it back. Result: visible flash on every reload.

  **Fix:** all three theme-aware paths now read/write the same `mj-theme` key.

  `@memberjunction/ng-shared-generic`:
  - `ThemeService.applyBaseThemeAttribute()` mirrors the resolved base theme (`light` or `dark`) to `localStorage['mj-theme']` on every theme application — including initial load from server preference, manual `SetTheme()` calls, and OS-change responses for `'system'` preference. The mirrored value is the _resolved_ base, so the inline pre-paint script can apply the right theme synchronously without needing to read server preference or evaluate `'system'`.
  - `ThemeService.Reset()` deliberately preserves the key (commented why) so the login screen retains the correct theme through logout.

  `@memberjunction/ng-auth-services`:
  - `MJExplorerAuthBase.preservedLocalStorageKeys` now contains `'mj-theme'` (was `'mj-login-theme'`) so the unified key survives logout.

  `@memberjunction/ng-explorer-app`:
  - `MJExplorerAppComponent.THEME_STORAGE_KEY` changed from `'mj-login-theme'` to `'mj-theme'`. The login-screen toggle (`ToggleTheme()`) now writes the unified key. `applyLoginTheme()` reads the unified key with the same lookup the inline script uses, so Angular bootstrap doesn't override the script's decision.

  `@memberjunction/ng-explorer-service-worker`:
  - README backport snippet updated to read only `mj-theme`.

  **Migration impact:** Users with `mj-theme` already populated (most logged-in users after the previous Option B work) see zero impact and instant correct theme on every reload. Users with only the legacy `mj-login-theme` from older versions see one flash on their first visit after this lands; `ThemeService` then writes `mj-theme` on next theme application and they're flash-free forever after. The legacy fallback read was deliberately dropped for code simplicity — the one-time migration flash is an acceptable cost.

  Verified end-to-end via Playwright in a logged-in browser session against a production build: `data-theme` is correctly set at `DOMContentLoaded` and stays consistent through Angular bootstrap. No flash observed. Logout/preserve unit tests in `@memberjunction/ng-auth-services` updated and all 5 pass.

- Updated dependencies [7ed7a4b]
- Updated dependencies [60e7541]
- Updated dependencies [18be074]
- Updated dependencies [17b8087]
- Updated dependencies [6779c1e]
- Updated dependencies [cc2dea9]
- Updated dependencies [de34786]
- Updated dependencies [5db36d9]
- Updated dependencies [0e3365f]
  - @memberjunction/ai-agent-client@5.31.0
  - @memberjunction/ai-core-plus@5.31.0
  - @memberjunction/ng-bootstrap@5.31.0
  - @memberjunction/ng-auth-services@5.31.0
  - @memberjunction/ng-base-application@5.31.0
  - @memberjunction/ng-explorer-core@5.31.0
  - @memberjunction/ng-shared@5.31.0
  - @memberjunction/ng-workspace-initializer@5.31.0
  - @memberjunction/ng-agent-client@5.31.0
  - @memberjunction/ng-base-types@5.31.0
  - @memberjunction/ng-conversations@5.31.0
  - @memberjunction/ng-feedback@5.31.0
  - @memberjunction/ng-notifications@5.31.0
  - @memberjunction/core@5.31.0
  - @memberjunction/ng-explorer-service-worker@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ai-agent-client@5.30.1
- @memberjunction/ai-core-plus@5.30.1
- @memberjunction/ng-bootstrap@5.30.1
- @memberjunction/ng-auth-services@5.30.1
- @memberjunction/ng-base-application@5.30.1
- @memberjunction/ng-explorer-core@5.30.1
- @memberjunction/ng-shared@5.30.1
- @memberjunction/ng-workspace-initializer@5.30.1
- @memberjunction/ng-agent-client@5.30.1
- @memberjunction/ng-conversations@5.30.1
- @memberjunction/ng-feedback@5.30.1
- @memberjunction/ng-notifications@5.30.1
- @memberjunction/core@5.30.1

## 5.30.0

### Patch Changes

- Updated dependencies [68bf87f]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
- Updated dependencies [216ddc3]
  - @memberjunction/core@5.30.0
  - @memberjunction/ai-core-plus@5.30.0
  - @memberjunction/ng-bootstrap@5.30.0
  - @memberjunction/ng-explorer-core@5.30.0
  - @memberjunction/ng-conversations@5.30.0
  - @memberjunction/ng-base-application@5.30.0
  - @memberjunction/ng-shared@5.30.0
  - @memberjunction/ng-notifications@5.30.0
  - @memberjunction/ai-agent-client@5.30.0
  - @memberjunction/ng-auth-services@5.30.0
  - @memberjunction/ng-workspace-initializer@5.30.0
  - @memberjunction/ng-feedback@5.30.0
  - @memberjunction/ng-agent-client@5.30.0

## 5.29.0

### Patch Changes

- 5c7a57f: Add in-app feedback system with mj-dialog UI, GitHub App authentication for issue creation, and shell header integration. Feedback submissions create formatted GitHub issues with labels, severity, environment info, and browser details.
- Updated dependencies [5c7a57f]
- Updated dependencies [e02e24e]
- Updated dependencies [98bad3a]
  - @memberjunction/ng-feedback@5.29.0
  - @memberjunction/ng-explorer-core@5.29.0
  - @memberjunction/ng-bootstrap@5.29.0
  - @memberjunction/core@5.29.0
  - @memberjunction/ng-conversations@5.29.0
  - @memberjunction/ng-workspace-initializer@5.29.0
  - @memberjunction/ai-agent-client@5.29.0
  - @memberjunction/ai-core-plus@5.29.0
  - @memberjunction/ng-auth-services@5.29.0
  - @memberjunction/ng-base-application@5.29.0
  - @memberjunction/ng-shared@5.29.0
  - @memberjunction/ng-notifications@5.29.0
  - @memberjunction/ng-agent-client@5.29.0

## 5.28.0

### Patch Changes

- Updated dependencies [2542615]
- Updated dependencies [115e4da]
  - @memberjunction/ng-shared@5.28.0
  - @memberjunction/core@5.28.0
  - @memberjunction/ng-bootstrap@5.28.0
  - @memberjunction/ng-explorer-core@5.28.0
  - @memberjunction/ng-workspace-initializer@5.28.0
  - @memberjunction/ai-agent-client@5.28.0
  - @memberjunction/ai-core-plus@5.28.0
  - @memberjunction/ng-auth-services@5.28.0
  - @memberjunction/ng-base-application@5.28.0
  - @memberjunction/ng-conversations@5.28.0
  - @memberjunction/ng-notifications@5.28.0
  - @memberjunction/ng-agent-client@5.28.0

## 5.27.1

### Patch Changes

- 6c39ff0: Replace 30s polling heartbeat with socket-primary server connectivity, using /healthcheck only as a fallback when the GraphQL socket is disconnected. Fix CORS on the /healthcheck route and derive the health URL via `new URL('/healthcheck', base)` so it resolves correctly regardless of the GRAPHQL_URI suffix.
- Updated dependencies [6c39ff0]
  - @memberjunction/ng-explorer-core@5.27.1
  - @memberjunction/ai-agent-client@5.27.1
  - @memberjunction/ai-core-plus@5.27.1
  - @memberjunction/ng-auth-services@5.27.1
  - @memberjunction/ng-base-application@5.27.1
  - @memberjunction/ng-shared@5.27.1
  - @memberjunction/ng-workspace-initializer@5.27.1
  - @memberjunction/ng-agent-client@5.27.1
  - @memberjunction/ng-conversations@5.27.1
  - @memberjunction/ng-notifications@5.27.1
  - @memberjunction/core@5.27.1
  - @memberjunction/ng-bootstrap@5.27.1

## 5.27.0

### Patch Changes

- 6fd2886: Add server connectivity heartbeat service with warning banner that alerts users when the API connection is lost.
- Updated dependencies [4357090]
- Updated dependencies [6fd2886]
  - @memberjunction/ng-conversations@5.27.0
  - @memberjunction/ng-explorer-core@5.27.0
  - @memberjunction/ng-bootstrap@5.27.0
  - @memberjunction/ng-workspace-initializer@5.27.0
  - @memberjunction/ai-agent-client@5.27.0
  - @memberjunction/ai-core-plus@5.27.0
  - @memberjunction/ng-auth-services@5.27.0
  - @memberjunction/ng-base-application@5.27.0
  - @memberjunction/ng-shared@5.27.0
  - @memberjunction/ng-agent-client@5.27.0
  - @memberjunction/ng-notifications@5.27.0
  - @memberjunction/core@5.27.0

## 5.26.0

### Patch Changes

- 55de456: Fix missing dependencies across 17 packages that accumulated while knip dependency checking was silently broken. Repair knip infrastructure: disable crashing vitest plugin, harden CI workflow to fail-fast on tool crashes instead of silently passing, and fix hardcoded Angular version in auto-fix script.
- Updated dependencies [a1002f4]
  - @memberjunction/core@5.26.0
  - @memberjunction/ai-core-plus@5.26.0
  - @memberjunction/ng-bootstrap@5.26.0
  - @memberjunction/ng-base-application@5.26.0
  - @memberjunction/ng-explorer-core@5.26.0
  - @memberjunction/ng-shared@5.26.0
  - @memberjunction/ng-conversations@5.26.0
  - @memberjunction/ng-notifications@5.26.0
  - @memberjunction/ng-workspace-initializer@5.26.0
  - @memberjunction/ai-agent-client@5.26.0
  - @memberjunction/ng-auth-services@5.26.0
  - @memberjunction/ng-agent-client@5.26.0

## 5.25.0

### Patch Changes

- Updated dependencies [fc8cd52]
- Updated dependencies [a24ff53]
- Updated dependencies [008a62d]
- Updated dependencies [5e2a64f]
- Updated dependencies [1eb9f6e]
  - @memberjunction/core@5.25.0
  - @memberjunction/ng-conversations@5.25.0
  - @memberjunction/ng-explorer-core@5.25.0
  - @memberjunction/ng-bootstrap@5.25.0
  - @memberjunction/ng-auth-services@5.25.0
  - @memberjunction/ng-workspace-initializer@5.25.0

## 5.24.0

### Patch Changes

- Updated dependencies [c318a0c]
- Updated dependencies [3a35955]
- Updated dependencies [1912726]
  - @memberjunction/ng-bootstrap@5.24.0
  - @memberjunction/ng-explorer-core@5.24.0
  - @memberjunction/core@5.24.0
  - @memberjunction/ng-auth-services@5.24.0
  - @memberjunction/ng-conversations@5.24.0
  - @memberjunction/ng-workspace-initializer@5.24.0

## 5.23.0

### Patch Changes

- Updated dependencies [247df16]
- Updated dependencies [9250070]
- Updated dependencies [513b20c]
- Updated dependencies [44bc22b]
  - @memberjunction/core@5.23.0
  - @memberjunction/ng-explorer-core@5.23.0
  - @memberjunction/ng-bootstrap@5.23.0
  - @memberjunction/ng-auth-services@5.23.0
  - @memberjunction/ng-workspace-initializer@5.23.0
  - @memberjunction/ng-conversations@5.23.0

## 5.22.0

### Patch Changes

- Updated dependencies [6a5093b]
- Updated dependencies [e123e4b]
- Updated dependencies [a42aba6]
- Updated dependencies [e5993ff]
- Updated dependencies [f2a6bec]
  - @memberjunction/core@5.22.0
  - @memberjunction/ng-bootstrap@5.22.0
  - @memberjunction/ng-chat-overlay@5.22.0
  - @memberjunction/ng-explorer-core@5.22.0
  - @memberjunction/ng-auth-services@5.22.0
  - @memberjunction/ng-workspace-initializer@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
  - @memberjunction/core@5.21.0
  - @memberjunction/ng-bootstrap@5.21.0
  - @memberjunction/ng-auth-services@5.21.0
  - @memberjunction/ng-explorer-core@5.21.0
  - @memberjunction/ng-workspace-initializer@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [2298f8a]
  - @memberjunction/core@5.20.0
  - @memberjunction/ng-bootstrap@5.20.0
  - @memberjunction/ng-auth-services@5.20.0
  - @memberjunction/ng-explorer-core@5.20.0
  - @memberjunction/ng-workspace-initializer@5.20.0

## 5.19.0

### Patch Changes

- @memberjunction/ng-bootstrap@5.19.0
- @memberjunction/ng-auth-services@5.19.0
- @memberjunction/ng-explorer-core@5.19.0
- @memberjunction/ng-workspace-initializer@5.19.0
- @memberjunction/core@5.19.0

## 5.18.0

### Patch Changes

- Updated dependencies [931740a]
  - @memberjunction/ng-bootstrap@5.18.0
  - @memberjunction/ng-explorer-core@5.18.0
  - @memberjunction/ng-workspace-initializer@5.18.0
  - @memberjunction/ng-auth-services@5.18.0
  - @memberjunction/core@5.18.0

## 5.17.0

### Patch Changes

- Updated dependencies [9881045]
  - @memberjunction/core@5.17.0
  - @memberjunction/ng-bootstrap@5.17.0
  - @memberjunction/ng-explorer-core@5.17.0
  - @memberjunction/ng-workspace-initializer@5.17.0
  - @memberjunction/ng-auth-services@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [2387400]
- Updated dependencies [179a4ce]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/ng-workspace-initializer@5.16.0
  - @memberjunction/ng-bootstrap@5.16.0
  - @memberjunction/ng-auth-services@5.16.0
  - @memberjunction/ng-explorer-core@5.16.0

## 5.15.0

### Patch Changes

- Updated dependencies [662d56b]
- Updated dependencies [d01f697]
  - @memberjunction/core@5.15.0
  - @memberjunction/ng-bootstrap@5.15.0
  - @memberjunction/ng-auth-services@5.15.0
  - @memberjunction/ng-explorer-core@5.15.0
  - @memberjunction/ng-workspace-initializer@5.15.0

## 5.14.0

### Patch Changes

- Updated dependencies [8fe1124]
- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
  - @memberjunction/ng-auth-services@5.14.0
  - @memberjunction/core@5.14.0
  - @memberjunction/ng-bootstrap@5.14.0
  - @memberjunction/ng-explorer-core@5.14.0
  - @memberjunction/ng-workspace-initializer@5.14.0

## 5.13.0

### Patch Changes

- Updated dependencies [f72b538]
- Updated dependencies [1bb9b86]
- Updated dependencies [d0d9eba]
  - @memberjunction/core@5.13.0
  - @memberjunction/ng-explorer-core@5.13.0
  - @memberjunction/ng-bootstrap@5.13.0
  - @memberjunction/ng-auth-services@5.13.0
  - @memberjunction/ng-workspace-initializer@5.13.0

## 5.12.0

### Patch Changes

- a57b8d5: Migrate all hardcoded CSS colors to design tokens for dark mode and white-label support. Introduces `--mj-*` semantic CSS custom properties in `_tokens.scss` with full `[data-theme="dark"]` overrides. Migrates 1,544 of 1,659 hardcoded hex values (93%) across 72+ CSS files to semantic tokens. Adds logo token system (`--mj-logo-mark`, `--mj-logo-color`) for themeable branding. Fixes dark mode theming for CodeMirror, AG Grid v35, and Kendo popups. No API or behavioral changes — CSS only.
- e87d153: design tokens phase 1
- 108673e: MSAL Token refresh improvements
- Updated dependencies [05f19ff]
- Updated dependencies [a57b8d5]
- Updated dependencies [e87d153]
- Updated dependencies [7def002]
- Updated dependencies [d92502e]
- Updated dependencies [1e5d181]
  - @memberjunction/core@5.12.0
  - @memberjunction/ng-bootstrap@5.12.0
  - @memberjunction/ng-explorer-core@5.12.0
  - @memberjunction/ng-auth-services@5.12.0
  - @memberjunction/ng-workspace-initializer@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [a4c3c81]
- Updated dependencies [fc2bd47]
  - @memberjunction/core@5.11.0
  - @memberjunction/ng-explorer-core@5.11.0
  - @memberjunction/ng-bootstrap@5.11.0
  - @memberjunction/ng-workspace-initializer@5.11.0
  - @memberjunction/ng-auth-services@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/ng-bootstrap@5.10.1
- @memberjunction/ng-auth-services@5.10.1
- @memberjunction/ng-explorer-core@5.10.1
- @memberjunction/ng-workspace-initializer@5.10.1
- @memberjunction/core@5.10.1

## 5.10.0

### Patch Changes

- Updated dependencies [f2df653]
- Updated dependencies [75dd36b]
  - @memberjunction/core@5.10.0
  - @memberjunction/ng-bootstrap@5.10.0
  - @memberjunction/ng-auth-services@5.10.0
  - @memberjunction/ng-explorer-core@5.10.0
  - @memberjunction/ng-workspace-initializer@5.10.0

## 5.9.0

### Patch Changes

- Updated dependencies [194ddf2]
  - @memberjunction/core@5.9.0
  - @memberjunction/ng-bootstrap@5.9.0
  - @memberjunction/ng-explorer-core@5.9.0
  - @memberjunction/ng-auth-services@5.9.0
  - @memberjunction/ng-workspace-initializer@5.9.0

## 5.8.0

### Patch Changes

- Updated dependencies [0753249]
  - @memberjunction/core@5.8.0
  - @memberjunction/ng-bootstrap@5.8.0
  - @memberjunction/ng-explorer-core@5.8.0
  - @memberjunction/ng-workspace-initializer@5.8.0
  - @memberjunction/ng-auth-services@5.8.0

## 5.7.0

### Patch Changes

- Updated dependencies [642c4df]
  - @memberjunction/core@5.7.0
  - @memberjunction/ng-bootstrap@5.7.0
  - @memberjunction/ng-explorer-core@5.7.0
  - @memberjunction/ng-auth-services@5.7.0
  - @memberjunction/ng-workspace-initializer@5.7.0

## 5.6.0

### Patch Changes

- Updated dependencies [4547d05]
- Updated dependencies [d24a7ff]
- Updated dependencies [76eaabc]
  - @memberjunction/core@5.6.0
  - @memberjunction/ng-explorer-core@5.6.0
  - @memberjunction/ng-bootstrap@5.6.0
  - @memberjunction/ng-auth-services@5.6.0
  - @memberjunction/ng-workspace-initializer@5.6.0

## 5.5.0

### Patch Changes

- 7ca2459: Viewing System fixes, CodeGen cleanup, startup performance
- df2457c: no migration, just small code changes
- Updated dependencies [2b1d842]
- Updated dependencies [a1648c5]
- Updated dependencies [7ca2459]
- Updated dependencies [ee9f788]
- Updated dependencies [df2457c]
  - @memberjunction/core@5.5.0
  - @memberjunction/ng-explorer-core@5.5.0
  - @memberjunction/ng-bootstrap@5.5.0
  - @memberjunction/ng-auth-services@5.5.0
  - @memberjunction/ng-workspace-initializer@5.5.0

## 5.4.1

### Patch Changes

- 8789e86: moved design tokens + added doc
  - @memberjunction/ng-explorer-core@5.4.1
  - @memberjunction/ng-bootstrap@5.4.1
  - @memberjunction/ng-workspace-initializer@5.4.1
  - @memberjunction/ng-auth-services@5.4.1
  - @memberjunction/core@5.4.1

## 5.4.0

### Patch Changes

- 081d657: regression fixes
- 6bcfa1c: unified design tokens
- Updated dependencies [c9a760c]
- Updated dependencies [6bcfa1c]
  - @memberjunction/ng-bootstrap@5.4.0
  - @memberjunction/ng-explorer-core@5.4.0
  - @memberjunction/ng-workspace-initializer@5.4.0
  - @memberjunction/ng-auth-services@5.4.0
  - @memberjunction/core@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/ng-bootstrap@5.3.1
- @memberjunction/ng-auth-services@5.3.1
- @memberjunction/ng-explorer-core@5.3.1
- @memberjunction/ng-workspace-initializer@5.3.1
- @memberjunction/core@5.3.1

## 5.3.0

### Patch Changes

- @memberjunction/ng-explorer-core@5.3.0
- @memberjunction/ng-bootstrap@5.3.0
- @memberjunction/ng-workspace-initializer@5.3.0
- @memberjunction/ng-auth-services@5.3.0
- @memberjunction/core@5.3.0

## 5.2.0

### Patch Changes

- Updated dependencies [5e5fab6]
- Updated dependencies [06d889c]
- Updated dependencies [3542cb6]
- Updated dependencies [4618227]
  - @memberjunction/core@5.2.0
  - @memberjunction/ng-bootstrap@5.2.0
  - @memberjunction/ng-explorer-core@5.2.0
  - @memberjunction/ng-auth-services@5.2.0
  - @memberjunction/ng-workspace-initializer@5.2.0

## 5.1.0

### Patch Changes

- Updated dependencies [f426d43]
  - @memberjunction/ng-bootstrap@5.1.0
  - @memberjunction/ng-auth-services@5.1.0
  - @memberjunction/ng-explorer-core@5.1.0
  - @memberjunction/ng-workspace-initializer@5.1.0
  - @memberjunction/core@5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

### Patch Changes

- Updated dependencies [786a390]
- Updated dependencies [a3e7cb6]
- Updated dependencies [4aa1b54]
  - @memberjunction/ng-bootstrap@5.0.0
  - @memberjunction/core@5.0.0
  - @memberjunction/ng-auth-services@5.0.0
  - @memberjunction/ng-explorer-core@5.0.0
  - @memberjunction/ng-workspace-initializer@5.0.0

## 4.4.0

### Patch Changes

- Updated dependencies [61079e9]
- Updated dependencies [bef7f69]
  - @memberjunction/core@4.4.0
  - @memberjunction/ng-bootstrap@4.4.0
  - @memberjunction/ng-auth-services@4.4.0
  - @memberjunction/ng-explorer-core@4.4.0
  - @memberjunction/ng-workspace-initializer@4.4.0

## 4.3.1

### Patch Changes

- f1b4a98: Restore singleton packages as regular dependencies in Angular Bootstrap and Explorer packages, and fix false positive error detection in CLI migrate command.
- Updated dependencies [f1b4a98]
  - @memberjunction/ng-bootstrap@4.3.1
  - @memberjunction/ng-auth-services@4.3.1
  - @memberjunction/ng-explorer-core@4.3.1
  - @memberjunction/ng-workspace-initializer@4.3.1
  - @memberjunction/core@4.3.1

## 4.3.0

### Patch Changes

- @memberjunction/ng-bootstrap@4.3.0
- @memberjunction/ng-explorer-core@4.3.0
- @memberjunction/ng-workspace-initializer@4.3.0

## 4.2.0

### Patch Changes

- Updated dependencies [d2938db]
  - @memberjunction/ng-auth-services@4.2.0
  - @memberjunction/ng-bootstrap@4.2.0
  - @memberjunction/ng-explorer-core@4.2.0
  - @memberjunction/ng-workspace-initializer@4.2.0
  - @memberjunction/core@4.2.0

## 4.1.0

### Minor Changes

- 2ea241f: metadata

### Patch Changes

- Updated dependencies [77839a9]
- Updated dependencies [2ea241f]
- Updated dependencies [5af036f]
  - @memberjunction/core@4.1.0
  - @memberjunction/ng-explorer-core@4.1.0
  - @memberjunction/ng-bootstrap@4.1.0
  - @memberjunction/ng-auth-services@4.1.0
  - @memberjunction/ng-workspace-initializer@4.1.0

## 4.0.0

### Major Changes

- 8366d44: we goin' to 4.0!
- fe73344: Angular 21/Node 24/ESM everywhere, and more
- 5f6306c: 4.0

### Minor Changes

- e06f81c: changed SO much!

### Patch Changes

- Updated dependencies [8366d44]
- Updated dependencies [f159146]
- Updated dependencies [718b0ee]
- Updated dependencies [5c7f6ab]
- Updated dependencies [fe73344]
- Updated dependencies [7aa23e7]
- Updated dependencies [5f6306c]
- Updated dependencies [e06f81c]
  - @memberjunction/ng-bootstrap@4.0.0
  - @memberjunction/ng-auth-services@4.0.0
  - @memberjunction/ng-explorer-core@4.0.0
  - @memberjunction/ng-workspace-initializer@4.0.0
  - @memberjunction/core@4.0.0

## 3.4.0

### Patch Changes

- 3a71e4e: Fix large text field corruptions, cross-platform improvements, more robust environment variable parsing for boolean values
- Updated dependencies [a7db1cc]
- Updated dependencies [3a71e4e]
- Updated dependencies [a3961d5]
  - @memberjunction/ng-explorer-core@3.4.0
  - @memberjunction/ng-bootstrap@3.4.0
  - @memberjunction/core@3.4.0
  - @memberjunction/ng-workspace-initializer@3.4.0
  - @memberjunction/ng-auth-services@3.4.0

## 3.3.0

### Patch Changes

- @memberjunction/ng-explorer-core@3.3.0
- @memberjunction/ng-workspace-initializer@3.3.0
- @memberjunction/ng-bootstrap@3.3.0
- @memberjunction/ng-auth-services@3.3.0
- @memberjunction/core@3.3.0

## 3.2.0

### Patch Changes

- Updated dependencies [293d656]
- Updated dependencies [582ca0c]
- Updated dependencies [470bc9d]
  - @memberjunction/ng-explorer-core@3.2.0
  - @memberjunction/ng-bootstrap@3.2.0
  - @memberjunction/ng-workspace-initializer@3.2.0
  - @memberjunction/ng-auth-services@3.2.0
  - @memberjunction/core@3.2.0

## 3.1.1

### Patch Changes

- @memberjunction/ng-bootstrap@3.1.1
- @memberjunction/ng-workspace-initializer@3.1.1
- @memberjunction/ng-explorer-core@3.1.1
- @memberjunction/ng-auth-services@3.1.1
- @memberjunction/core@3.1.1

## 3.0.0

### Major Changes

- f25f757: The foundation for MemberJunction v3.0's improved architecture, making it easier for developers to adopt and customize MJ for their needs.

### Patch Changes

- Updated dependencies [906a21b]
- Updated dependencies [f25f757]
  - @memberjunction/ng-explorer-core@3.0.0
  - @memberjunction/ng-workspace-initializer@3.0.0
  - @memberjunction/ng-bootstrap@3.0.0
  - @memberjunction/ng-auth-services@3.0.0
  - @memberjunction/core@3.0.0
