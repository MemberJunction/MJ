---
"@memberjunction/server": minor
"@memberjunction/core-entities": minor
"@memberjunction/integration-test-suite": minor
---

Restrict create, update, and delete on `canon.*` rows in `MJ: Application Settings` to Administrators at the application layer via MJ Row-Level Security filters on the `Developer` and `Integration` entity permissions (plus unrestricted `System` grant), while noting that full boundary enforcement against permission/RLS self-modification depends on Owner-only writes to `MJ: Row Level Security Filters` and `MJ: Entity Permissions` (`#7331`) and direct database stored-procedure calls remain outside application-layer RLS. Wire-supplied `ReplayOnly` on `DeleteOptionsInput` is no longer honoured (`DeleteOptionsInput.SanitizeFromWire` forces `ReplayOnly: false` and logs the attempt, matching REST `EntityCRUDHandler.deleteEntity`) so GraphQL callers cannot bypass `DeleteRLSFilterID` or evict cached settings via `OnAfterDeleteExecute`. Also updates `Who may change` metadata comments and guide documentation, and adds dual-database Developer, Integration API key, and Administrator verification tests (`W3A6`).
