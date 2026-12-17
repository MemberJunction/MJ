---
"@memberjunction/core": minor
"@memberjunction/core-entities-server": minor
---

Harden cross-user row-level security enforcement across `MJ: Record Changes`, `MJ: AI Agent Notes`, `MJ: User Routines`, and personal user-scoped metadata entities:

- **Universal target-entity and target-record read security on `MJ: Record Changes`**: Added `RecordChangesReadSecurityHook` and wired it into `GraphRecordChangesPreRunViewHook`, `GraphRecordChangesPostRunViewHook`, `EvaluateGraphRecordChangeQueryRows`, `MJRecordChangeEntityServer.InnerLoad`, and `RegisterEntitySingleRecordReadChecker('MJ: Record Changes', ...)`. Non-exempt callers now have `PreRunView` SQL `EntityID` pushdown to readable entities, batched target-record visibility verification via `RunViews` as `contextUser` for row-restricted entities, accurate `count_only` / paged `TotalRowCount` calculation, saved-query authoritative re-reads even without Graph entities, and target-entity FLS payload projection on direct `InnerLoad`.
- **Personal agent memory isolation on `MJ: AI Agent Notes`**: Added `AIAgentNoteReadSecurityHook` (`PreRunView` SQL pushdown, `PostRunView` row verification against readable `MJ: AI Agents`, direct `InnerLoad`, and single-record GraphQL checker), write/delete ownership guards in `MJAIAgentNoteEntityServer`, declarative `UI: Accessible AI Agent Notes` RLS filter (SQL Server + PostgreSQL) and `EntityPermission` metadata, and `AllowCaching: false`.
- **Defense-in-depth `Delete()` ownership guard on `MJ: User Routines`**: Added fail-closed ownership verification in `MJUserRoutineEntityServer.Delete()` (rejecting missing `ContextCurrentUser` and cross-user deletes using pre-save `OldValue` before touching dependent rows, while exempting Owner/System principals consistent with `Save()`).
- **Personal user-scoped metadata RLS metadata**: Added SQL Server + PostgreSQL RLS filters, `UI`/`System` `EntityPermission` bindings, and `AllowCaching: false` for `MJ: User Applications`, `MJ: Workspaces`, `MJ: Dashboard User Preferences` (preserving `UserID IS NULL` default reads while scoping writes to own rows), and `MJ: Artifact Uses`.
