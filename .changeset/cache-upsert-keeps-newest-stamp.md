---
"@memberjunction/core": patch
---

`LocalCacheManager.ApplyRowChanges` no longer rescans every row of a slot for its newest `__mj_UpdatedAt` when an upsert replaces the row that held it with one as new or newer — the case for every ordinary save, which moves the stamp forward. The delta's own stamp already gives the slot's new maximum; a rescan is still done when the replacement is older or unstamped, or the row is removed. On a 2,000-row slot this halves the cost of an in-place delta (PB17: 50 deltas 31 ms → 16 ms).
