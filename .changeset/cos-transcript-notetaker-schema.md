---
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/sqlserver-dataprovider": minor
"@memberjunction/server": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/integration-test-suite": minor
---

Add MJ Core normalized transcript substrate (`Transcript`, `TranscriptionRun`, `TranscriptSegment`) and pluggable notetaker substrate (`NotetakerType`, `NotetakerTemplate`, `NotetakerSession`, `NotetakerSessionParticipant`, `NotetakerRecordingShard`, `NotetakerNote`) with full CodeGen, PostgreSQL migration, native `sensitive` RLS metadata/reconciliation enrollment, non-destructive re-transcription segment reference resolution, server-side disclosure-before-recording shard enforcement, and PostgreSQL base-view `security_invoker`/`security_barrier` preservation plus live RLS catalog integrity inspection across CodeGen and startup health checks.
