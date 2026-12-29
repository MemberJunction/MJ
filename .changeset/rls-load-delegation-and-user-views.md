---
"@memberjunction/core": minor
"@memberjunction/core-entities-server": minor
---

Enforce direct `Load(ID)` security delegation across server entity subclasses and add Row-Level Security metadata for `MJ: User Views`:

- **Delegate `Load(ID)` to `this.InnerLoad(...)` on 7 `MJCoreEntitiesServer` security subclasses**: Added `Load(ID, EntityRelationshipsToLoad)` overrides delegating to `this.InnerLoad(CompositeKey.FromID(ID), EntityRelationshipsToLoad)` on `MJRecordChangeEntityServer`, `MJAIAgentNoteEntityServer`, `MJUserConnectedAccountEntityServer`, `MJUserConnectedAccountTokenEntityServer`, `MJUserConnectedAccountBindingEntityServer`, `MJWorkActivityEntityServer`, and `MJUserWorkSurfacePreferenceEntityServer` so callers invoking `.Load(id)` no longer bypass `InnerLoad()` read-security enforcement via generated `super.InnerLoad(...)`.
- **`MJ: User Views` Row-Level Security for the `UI` role**: Added the dual-dialect `UI: Own or Shared User Views` RLS filter (SQL Server `([UserID] = '{{UserID}}' OR [IsShared] = 1 OR [ID] IN (...))`, PostgreSQL `("UserID" = '{{UserID}}' OR "IsShared" = TRUE OR "ID" IN (...))`, preserving access to the 5 baseline seeded system relationship views) and wired `MJ: User Views` `UI` permissions to allow reading own/shared/system-relationship views and creating/updating/deleting only own views (`UI: Own Rows by UserID`), alongside an unfiltered CRUD grant for the `System` role.
