---
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/server": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
---

Add the unified `MJ: Meeting Providers` registry (Zoom, Microsoft Teams, Google Meet), nullable `MeetingProviderID` and server-set `ExternalTranscriptKey` columns with filtered unique index on `MJ: Transcripts`, and the per-user connected-account model (`MJ: User Connected Accounts` and server-only encrypted `MJ: User Connected Account Tokens` vault) with Native DB RLS, DB-layer immutability triggers, impersonation guards, and server-side security subclasses.
