# @memberjunction/ng-tours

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
- Updated dependencies [a9792ef]
- Updated dependencies [1670552]
- Updated dependencies [602d647]
- Updated dependencies [64cfd03]
- Updated dependencies [4d21f51]
- Updated dependencies [e6e8007]
- Updated dependencies [fa8f4e4]
- Updated dependencies [22fe5de]
- Updated dependencies [ab2d896]
- Updated dependencies [1e799b1]
- Updated dependencies [735d927]
- Updated dependencies [931edf2]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [186da38]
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
- Updated dependencies [cb4a668]
- Updated dependencies [19cfc3a]
- Updated dependencies [9289779]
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
- Updated dependencies [a8a7f80]
- Updated dependencies [a6f9b2d]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [f64e92d]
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
  - @memberjunction/interactive-component-types@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/ng-base-forms@6.3.0-edge.7
  - @memberjunction/graphql-dataprovider@6.3.0-edge.7
  - @memberjunction/tours-runtime@6.3.0-edge.7
  - @memberjunction/ng-shared-generic@6.3.0-edge.7
  - @memberjunction/ng-base-types@6.3.0-edge.7
  - @memberjunction/ng-react@6.3.0-edge.7
