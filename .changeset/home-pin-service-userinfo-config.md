---
"@memberjunction/ng-shared": patch
---

Await `UserInfoEngine.Instance.Config(false)` in `HomeAppPinService.LoadPins()` (and deduplicate concurrent cold-load calls) so pinned Home items and pinned dashboards never race against `UserInfoEngine` bootstrap on cold page load.
