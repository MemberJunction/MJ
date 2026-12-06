---
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/ai-agents": minor
"@memberjunction/scheduling-engine": minor
"@memberjunction/server": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/sqlglot-ts": minor
---

Hardens Chief of Staff Work Surfaces and Observed Work Activity across migrations, server entity guards, background sync/attention passes, and Explorer UI (F7–F13 + Sponsor Rulings R1–R4):

- **F7 & F8:** Adds forward migrations `V202612061100` and `V202612061105` (SQL Server + PostgreSQL) to seed owner-only RLS filters and lock down `EntityPermission` rows inline on `MJ: Work Activities`, `MJ: User Work Surface Preferences`, and `MJ: Work Surface Types`, revoke `PUBLIC` EXECUTE and align routine EXECUTE privileges on generated work-surface sprocs/functions, disable `TrackRecordChanges` and server caching on both user-scoped tables (in migration + metadata), and clean up pre-existing `RecordChange` rows. Also extends `mj_postgres.py` to emit `ON ROUTINE` and unquoted `PUBLIC` for `GRANT`/`REVOKE EXECUTE`.
- **F9:** Scopes work-surface OAuth account lookups, preference loads, dedupe checks, and pending activity reads to `ownerUser`, documents the narrow `System`-only boundaries, and rejects cross-user reads/writes fail-closed.
- **F10 (R4):** Purges covered `MJ: Work Activities` rows when disconnecting a surface/account, toggling direct messages off, deselecting channels, or adding exclusions; keeps Home Thread notes by default with an opt-in `DeleteHomeThreadNotes` flag (owner/`System`-only) and Explorer UI toggle; re-reads live preference snapshots during sync and attention passes and removes orphan notes if a row is purged concurrently.
- **F11:** Excludes Microsoft Graph `confidential` and `personal` items (and Google Calendar `confidential` events) by default alongside `private`, and documents sensitivity label coverage and polling delivery mode in `guides/CHIEF_OF_STAFF_GUIDE.md`.
- **F12 & F13 (R1/R3):** Adds `AdminOptedInByUserID`, `AdminOptedInAt`, and `UserOptedOutAt` columns on `UserWorkSurfacePreference`, seeds the `Work Surface Admin Opt-In` `AuditLogType`, and exposes `AdminSetWorkSurfaceOptInForUser` so enterprise admins (`Owner`) may opt users into Work Surfaces while: (1) showing a visible WHO & WHEN notice on Explorer "What Is Followed", (2) enforcing sticky user opt-out (`ERR_USER_OPTED_OUT_STICKY`) so admins cannot re-enable after the user turns a surface off, (3) writing a durable `MJ: Audit Logs` entry fail-closed on every admin opt-in, (4) keeping `MJ: Work Activities` strictly owner-only with zero admin read access, (5) keeping direct messages strictly owner-opt-in and preventing admins from weakening owner exclusions or widening existing channel lists, (6) enforcing per-surface org-admin daily cost cap ceilings and per-user daily budgets, (7) validating `SelectedChannelsJSON` (refusing DM IDs) and `ExclusionsJSON` fail-closed, and (8) sanitizing/trimming upstream errors and user IDs from job failure summaries.
