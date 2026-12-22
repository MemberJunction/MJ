---
"@memberjunction/ai-agents": minor
"@memberjunction/realtime-runtime": patch
"@memberjunction/tours-runtime": patch
"@memberjunction/ng-tours": patch
"@memberjunction/ng-conversations": patch
"@memberjunction/ng-explorer-core": patch
"@memberjunction/ng-explorer-app": patch
---

Harden Guided Tours Sage Voice Guide startup narration, branching context, prompt precedence, accessibility, and overlay UX:

- **`@memberjunction/ai-agents`**: Pass `hasActiveTour` (`AppContext.ActiveTour`) through `RealtimeClientSessionService` → `BuildRealtimeAgentFraming` → `co-agent-identity-framing.template.md` with mid-session conditional framing on both branches so active Guided Tours defer to `Tour` channel verbs instead of triggering ScreenShare, and resume normal conversation once the tour ends.
- **`@memberjunction/realtime-runtime`**: Queue the latest channel `RequestSpokenResponse` fired before the realtime control channel reaches `listening`/`isSessionLive()`, clear pre-live queued prompts on `CancelActiveResponse()`, add `BaseRealtimeChannelClient.OnControlChannelLive()` + `ResetPerceptionBaseline()`, and invoke `OnControlChannelLive()` right after `flushChannelCatalogNote()` and before `flushPendingChannelSpokenResponse()`.
- **`@memberjunction/tours-runtime` & `@memberjunction/ng-tours`**: Add `TourSession.GetOutgoingSteps()`, surface `StepBody`, `StepType`, `CanGoBack`, `IsLastStep`, authored `Choices`, and `OutgoingSteps` on `TourRealtimeBridge`, add focus-preserving `VoiceGuideConnecting` (`aria-disabled`/`aria-busy`) state on `TourVoiceDockComponent`, use `role="group"` on `ModalStepRenderer`'s toggle-button mode selector (WCAG 4.1.2) and preserve pre-existing voice calls when continuing in Self-Paced mode, exclude `mj-chat-agents-overlay` from `SiblingInertManager`, and allow modal `Tab` focus inside expanded realtime/chat overlays (WCAG 2.1.2).
- **`@memberjunction/ng-conversations` (`TourChannel` & `ChatAgentsOverlayComponent`)**: Flush fresh `TourChannel` state snapshots on `OnControlChannelLive()`, before every step-narration / tour-end spoken prompt, and on agent navigation verbs (including `visibleAnchors`); allow `activeStep` schema type `['object', 'null']` so tour-end snapshots validate cleanly; cancel stale speech on manual step changes/dismiss; frame `VoiceScript` cleanly after completion acknowledgements; and add `SuppressLiveCallPill` + visibility-guarded `ExpandOverlayRequested$` handling on `ChatAgentsOverlayComponent`.
- **`@memberjunction/ng-explorer-core` & `@memberjunction/ng-explorer-app`**: Wire `VoiceGuideConnecting$`, error notifications on mic/connection failures, pre-mint `AppContextSnapshot.ActiveTour` sync (waiting for any in-flight step transition before launching voice), `ConversationBridgeService.RequestExpandOverlay()` on Expand, external realtime teardown sync back to `Visual` guide mode, mid-connect cancel & post-completion ownership handoff on tour-launched voice sessions, active non-realtime fallback agent selection, `Show me` gating on demonstrable steps, `TourVoiceGuideAvailable` refresh, and `SuppressLiveCallPill` binding while a tour voice bar is active.
