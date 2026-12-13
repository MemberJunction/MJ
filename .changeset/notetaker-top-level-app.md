---
"@memberjunction/core": minor
"@memberjunction/ng-conversations": minor
---

Promote Notetaker to its own top-level MJ Explorer application (`Studio` and `Templates` tabs, `DefaultForNewUser: true`) and remove it from `My Agents`. Fix browser tab sharing not stopping immediately on Finish/Cancel by releasing all `MediaStreamTrack`s synchronously before awaiting encoder flush or shard uploads, prevent `NotetakerStudioComponent` from staying stuck in `Finalizing…` when shard upload or post-stop reload fails, and add a collapsible/resizable Recent Sessions rail and resizable Scratchpad split persisted per user via `UserInfoEngine.Instance`.
