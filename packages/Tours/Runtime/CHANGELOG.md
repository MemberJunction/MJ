# @memberjunction/tours-runtime

## 6.3.0-edge.9

### Patch Changes

- Updated dependencies [7b03e2c]
- Updated dependencies [91c8f10]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [45830d2]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [ca5e5af]
- Updated dependencies [e4faf5f]
- Updated dependencies [5db905b]
- Updated dependencies [49c0e2c]
- Updated dependencies [bb702c3]
- Updated dependencies [5c4b582]
- Updated dependencies [f60591d]
- Updated dependencies [489bca4]
- Updated dependencies [89077b6]
- Updated dependencies [d2c28ec]
- Updated dependencies [8cb6ecf]
- Updated dependencies [ff750f8]
- Updated dependencies [b1ad22f]
- Updated dependencies [fdd066b]
- Updated dependencies [bf182b1]
- Updated dependencies [14c53f6]
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/graph@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- c80bb55: Fix Guided Tours opt-out and dismissal persistence bugs: await `UserInfoEngine` on cold boot and fail closed before proactive triggers fire, persist dismissed tour offers in `TourPreferences.DismissedTourKeys` with a reset option in the Tours popover, save tour preferences immediately via `UserInfoEngine.SetSetting` with an in-flight read cache, and clear active Beacon offers when `ShowBeacons` is toggled off.
- 7d98275: Migrate all 102 legacy `mjUILayer` declarations (`runtime`, `widgets`, `surface`, `shell`) to the canonical `L0`–`L5` framework-suffix taxonomy (`L0`, `L1`, `L1A`, `L1R`, `L1RN`, `L2`, `L2A`, `L3`, `L3A`, `L4A`, `L5A`, `L5R`) based on an explicit dependency and source-import audit (`scripts/audit-ui-layers.mjs` + `plans/archive/UI_LAYER_MIGRATION_TABLE.md`). Adds per-subpath `mjUILayerExports` to `@memberjunction/ui-primitives-core` and updates `UI_LAYERING_GUIDE.md`, `CLAUDE.md`, `AGENTS.md`, and Angular nested guides.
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
- Updated dependencies [077e75d]
- Updated dependencies [7ac5bb1]
- Updated dependencies [2ede1b6]
- Updated dependencies [40bc8ae]
- Updated dependencies [2d639a2]
- Updated dependencies [71c6988]
- Updated dependencies [7b4afd3]
- Updated dependencies [f32b2cd]
- Updated dependencies [a62e908]
- Updated dependencies [f185101]
- Updated dependencies [e46f23a]
- Updated dependencies [f6f497a]
- Updated dependencies [6588fbe]
- Updated dependencies [c83d105]
- Updated dependencies [bdff0b8]
- Updated dependencies [53de261]
- Updated dependencies [e8b98e6]
- Updated dependencies [2da739a]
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
- Updated dependencies [ce90e62]
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [27113b0]
- Updated dependencies [8d4c404]
- Updated dependencies [cd5a96a]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [fd45e9d]
- Updated dependencies [e0e6006]
- Updated dependencies [5460078]
- Updated dependencies [5695bf3]
- Updated dependencies [b801051]
- Updated dependencies [9400d64]
- Updated dependencies [c0e888f]
- Updated dependencies [05c4a9f]
- Updated dependencies [a9aeb09]
- Updated dependencies [e0b6b7c]
- Updated dependencies [86708c2]
- Updated dependencies [7d98275]
- Updated dependencies [e041051]
- Updated dependencies [22a2db3]
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/graph@6.3.0-edge.8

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

- 0d93e87: Harden Guided Tours Sage Voice Guide startup narration, branching context, prompt precedence, accessibility, and overlay UX:
  - **`@memberjunction/ai-agents`**: Pass `hasActiveTour` (`AppContext.ActiveTour`) through `RealtimeClientSessionService` → `BuildRealtimeAgentFraming` → `co-agent-identity-framing.template.md` with mid-session conditional framing on both branches so active Guided Tours defer to `Tour` channel verbs instead of triggering ScreenShare, and resume normal conversation once the tour ends.
  - **`@memberjunction/realtime-runtime`**: Queue the latest channel `RequestSpokenResponse` fired before the realtime control channel reaches `listening`/`isSessionLive()`, clear pre-live queued prompts on `CancelActiveResponse()`, propagate `Error` as a fallback alongside `ErrorMessage` on failed surface client tool results, add `BaseRealtimeChannelClient.OnControlChannelLive()`, `ResetPerceptionBaseline()`, and `SyncPerceptionBaseline()`, and invoke `OnControlChannelLive()` right after `flushChannelCatalogNote()` and before `flushPendingChannelSpokenResponse()`.
  - **`@memberjunction/tours-runtime` & `@memberjunction/ng-tours`**: Add `TourSession.GetOutgoingSteps()`, add host-delegated `TourAgentToolkitOptions.StartTour` (without inheriting stale prior director tokens), propagate `ErrorMessage` / `ConfirmationPrompt` + actionable tour/anchor hints on `TourAgentToolkit` failures, default omitted `TourHighlight` `AnchorKey` to the active step's anchor (with camelCase param tolerance), surface `AnchorKey`, `StepBody`, `StepType`, `CanGoBack`, `IsLastStep`, authored `Choices`, and `OutgoingSteps` on `TourRealtimeBridge`, add focus-preserving `VoiceGuideConnecting` (`aria-disabled`/`aria-busy`) state on `TourVoiceDockComponent`, use `role="group"` on `ModalStepRenderer`'s toggle-button mode selector (WCAG 4.1.2) and preserve pre-existing voice calls when continuing in Self-Paced mode, exclude `mj-chat-agents-overlay` from `SiblingInertManager`, and allow modal `Tab` focus inside expanded realtime/chat overlays (WCAG 2.1.2).
  - **`@memberjunction/ng-conversations` (`TourChannel`, `ClientContextChannel` & `ChatAgentsOverlayComponent`)**: Flush fresh `TourChannel` state snapshots on `OnControlChannelLive()` and before user-initiated step-narration / tour-end spoken prompts; wrap `demonstrateStep` alongside `advanceStep` / `goBack` / `goToStep` / `selectChoice` in agent-navigation tracking so step transitions attribute to `'agent'` without cancelling speech or firing duplicate turns; sync perception baseline and tag `TourChannel` verb results with `__mj_scheduling: 'WHEN_IDLE'` (hoisted cleanly by `ClientContextChannel`) so Gemini Live 1 finishes transition speech without mid-sentence interruption; align `TourChannel` instructions and choice hints to exact camelCase verb params (`choiceKey`, `stepKey`, `anchorKey`); make `highlight` `anchorKey` optional with active-step anchor fallback and `Visible anchors:` hints; allow `activeStep` schema type `['object', 'null']` so tour-end snapshots validate cleanly; cancel stale speech on manual step changes/dismiss; frame `VoiceScript` cleanly after completion acknowledgements; and add `SuppressLiveCallPill` + visibility-guarded `ExpandOverlayRequested$` handling on `ChatAgentsOverlayComponent`.
  - **`@memberjunction/ng-explorer-core` & `@memberjunction/ng-explorer-app`**: Route agent-invoked `StartTour` through `ExplorerTourHost.StartTour()` so voice-started tours mount visibly on `<mj-tour-host>` in `Voice` mode while a call is active, scope tour-replacement suppression by replaced `RunID`, preserve active tour-launched voice calls (and suppress spurious dismiss toasts) when switching tours while cleaning up non-agent failed switches, coalesce/deduplicate rapid duplicate `StartTour` calls, wire `VoiceGuideConnecting$`, surface clear mic/connection error copy (`NotAllowedError`, `NotFoundError`, `NotReadableError`), sync pre-mint `AppContextSnapshot.ActiveTour` (waiting for any in-flight step transition before launching voice), wire `ConversationBridgeService.RequestExpandOverlay()` on Expand, sync external realtime teardown back to `Visual` guide mode, handle mid-connect cancel & post-completion ownership handoff on tour-launched voice sessions, skip inactive/Realtime-type fallback agents, gate `Show me` on demonstrable steps, refresh `TourVoiceGuideAvailable`, and bind `SuppressLiveCallPill` from a single `ngOnInit` `VoiceGuideActive$` subscription.

- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [1670552]
- Updated dependencies [602d647]
- Updated dependencies [64cfd03]
- Updated dependencies [4d21f51]
- Updated dependencies [e6e8007]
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
- Updated dependencies [fd477ef]
- Updated dependencies [93c5def]
- Updated dependencies [cefd3c7]
- Updated dependencies [7a6fce5]
- Updated dependencies [7416ce8]
- Updated dependencies [66f3be5]
- Updated dependencies [19cfc3a]
- Updated dependencies [9289779]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [bdedecb]
- Updated dependencies [f1a0831]
- Updated dependencies [3c97651]
- Updated dependencies [a8a7f80]
- Updated dependencies [a6f9b2d]
- Updated dependencies [d25b154]
- Updated dependencies [e2c3f43]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/graph@6.3.0-edge.7
