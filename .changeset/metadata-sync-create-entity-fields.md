---
"@memberjunction/metadata-sync": patch
---

Allow `mj sync push` to create new `MJ: Entity Fields` rows (including virtual fields) from metadata JSON without requiring a hand-written SQL heal migration (#4769). Because `spCreateEntityField` omits schema-reflected columns (`EntityID`, `Sequence`, `Name`, `Type`, `Length`, `Precision`, `Scale`, `AllowsNull`, `DefaultValue`, `AutoIncrement`, `IsVirtual`), `PushService` now inserts new `MJ: Entity Fields` rows via parameterized SQL inside the push transaction (with apply-time `COALESCE(MAX(Sequence), 0) + 1` when `Sequence` is omitted and `AllowUpdateAPI = false` defaulted for virtual fields), then reloads the row and saves business-level columns via `spUpdateEntityField`. `ValidationService` stops emitting read-only warnings or errors for those schema-reflected columns on new `MJ: Entity Fields` records while continuing to warn on updates.
