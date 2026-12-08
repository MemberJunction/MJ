---
"@memberjunction/server": minor
"@memberjunction/ai-agents": minor
"@memberjunction/sql-parser": minor
"@memberjunction/integration-test-suite": minor
---

Restrict create, update, and delete on `canon.*` rows in `MJ: Application Settings` to Administrators at the application layer via MJ Row-Level Security filters on the `Developer` and `Integration` entity permissions (plus unrestricted `System` grant), strip `ReplayOnly` from wire-supplied `DeleteOptionsInput` in `DeleteOptionsInput.SanitizeFromWire` so clients cannot bypass `DeleteRLSFilterID` or evict cached settings, update `Who may change` metadata and guide documentation (including `#7331` and direct-SP boundary notes), and add dual-database Developer, Integration API key, and Administrator verification tests (Canon Follow-up Slice 10).
