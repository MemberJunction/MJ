---
"@memberjunction/core-entities": minor
"@memberjunction/meeting-providers": minor
"@memberjunction/core-actions": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
"@memberjunction/ng-core-entity-forms": minor
---

Add `MJ: Meeting Provider Accounts` (`__mj.MeetingProviderAccount`, SQL Server + PostgreSQL) and extract meeting platform infrastructure into a dedicated `@memberjunction/meeting-providers` package (`MeetingProviderEngine`, 4-tier credential resolution precedence, Zoom/Teams/Google Meet recording catalog & bounded SSRF-validated downloads, deterministic path/naming templates, and `MeetingRecordingSyncService` with MJStorage upload & `MJ: Files` registration). Refactor `@memberjunction/core-actions` meeting actions into thin wrappers (`Create Platform Meeting`, `Get Meeting Transcript` with optional `DownloadRecordings`, and new `Sync Meeting Recordings` action) with declarative metadata.
