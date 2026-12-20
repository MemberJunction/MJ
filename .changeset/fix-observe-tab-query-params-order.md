---
"@memberjunction/ng-shared": patch
---

Fix `NavigationService.ObserveTabQueryParams` deduplication so owner visibility participates in `distinctUntilChanged` before filtering. Switching a shared tab away from resource A to resource B and back to A now re-emits A's query params even when they are unchanged, while consecutive identical emissions for the same visible owner (and ownerless observers) remain deduplicated.
