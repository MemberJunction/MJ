---
"@memberjunction/tours-runtime": patch
"@memberjunction/ng-explorer-core": patch
---

Fix Guided Tours opt-out and dismissal persistence bugs: await `UserInfoEngine` on cold boot and fail closed before proactive triggers fire, persist dismissed tour offers in `TourPreferences.DismissedTourKeys` with a reset option in the Tours popover, save tour preferences immediately via `UserInfoEngine.SetSetting` with an in-flight read cache, and clear active Beacon offers when `ShowBeacons` is toggled off.
