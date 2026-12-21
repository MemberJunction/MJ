---
"@memberjunction/ng-shared": patch
---

Fix `NavigationService.ObserveTabQueryParams` deduplication so owner visibility participates in `distinctUntilChanged` before filtering. Switching a shared tab away from resource A to resource B and back to A now re-emits A's query params even when they are unchanged, while consecutive identical emissions for the same visible owner (and ownerless observers) remain deduplicated. To prevent plain tab switches from resetting cached resources before `savedQueryParams` is restored, per-subscription state skips a transient empty `{}` emission on a hidden-to-visible transition when that owner previously had non-empty params. Returning with non-empty params still emits immediately, clearing params while the owner stays visible still emits `{}`, and explicit resets continue to flow through `SwitchToAppHome` (`NotifyQueryParamsChanged(tabId, {}, true)`).
