---
"@memberjunction/communication-types": patch
"@memberjunction/communication-engine": patch
"@memberjunction/server": patch
---

Fix per-recipient `CorrelationData` persistence, portable UTC timestamp parameters in deferral sweep SQL for SQL Server and PostgreSQL, double opt-in initiation (`InitiateDoubleOptIn`), and pluggable `ApiRoute()`-mounted `/comms/webhooks/:provider` routing; add `SendToAudience` holdout exclusions/preview/correlation, non-destructive `SuppressionListService.SyncList`, `BulkImportConsent`, `RecordPublicConsent`, Agent Endpoint owner opt-out inheritance and dual-format dispatch, and generic ClassFactory-discovered `BaseCommunicationConsentBridge` with `OriginBridgeKey` loop prevention.
