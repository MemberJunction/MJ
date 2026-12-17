---
"@memberjunction/realtime-runtime": patch
"@memberjunction/tours-runtime": patch
"@memberjunction/ng-tours": patch
"@memberjunction/ng-conversations": patch
---

Harden Guided Tours Sage Voice Guide startup narration, branching context, and channel event attribution:

- **`@memberjunction/realtime-runtime`**: Queue the latest channel `RequestSpokenResponse` fired before the realtime control channel reaches `listening`/`isSessionLive()` and flush it once live right after `flushChannelCatalogNote()`, fixing silently dropped Step 1 narrations on voice tour launch.
- **`@memberjunction/tours-runtime` & `@memberjunction/ng-tours`**: Add `TourSession.GetOutgoingSteps()` and surface `StepType`, `CanGoBack`, `IsLastStep`, authored `Choices` (`ChoiceKey`, `Label`, `Description`), and `OutgoingSteps` (`StepKey`, `Title`) on the `TourRealtimeBridge` `activeStep` snapshot.
- **`@memberjunction/ng-conversations` (`TourChannel`)**: Expose `Choices` and `OutgoingSteps` in `TOUR_CHANNEL_DESCRIPTOR` and spoken prompts, attribute agent-initiated navigation verbs with `Author: 'agent'`, prevent duplicate `step_entered` emissions on `goToStep`, and reset `lastNarratedStepKey` on `tour_started`.
