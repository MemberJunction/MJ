---
"@memberjunction/inbox-server": patch
"@memberjunction/server": patch
---

Harden Unified Inbox for enterprise Stage and Production deployments:

- Skip read-only and EntityDocumentID-keyed vector providers (such as `SimpleVectorServiceProvider`) cleanly during Inbox semantic auto-configuration, indexing, search, and deletion (eliminating `CreateRecords` sync failures and `Inbox/PVD/*` delete-queue poison rows while preserving SQL keyword search), and wire colocated vector hosts (`PgVectorColocated` / `SQLServerVectorDatabase`) per operation.
- Support `INBOX_INTERNAL_DOMAINS` env var and `MJ: Application Settings` (`Inbox.InternalDomains`) alongside validated Organization `ConfigJSON.InternalDomains`, preserve monotonic lower-tier narrowing (`InternalDomainsLockedByLowerTier`), expand consumer/ISP domain exclusions, and self-heal stale `IsExternalAudience` flags on email resync and `GetThread` with an `AudienceHash` de-escalation compatibility shim.
- Pass `SkipMailboxScopeCheck: true` on Microsoft Teams chat and avatar delegated token requests, negatively cache HTTP 403 avatar responses, validate `@odata.nextLink` host/cycles on Outlook read-state delta sync, remove the public fallback secret in revocation callbacks, and gracefully drain in-flight sweeps in `InboxOutboxDispatcher.Stop()`.
- Add zero-secret-leaking `RunInboxDeploymentPreflight` startup diagnostics in `@memberjunction/inbox-server` / `@memberjunction/server` and author the comprehensive `guides/INBOX_ENTERPRISE_DEPLOYMENT_GUIDE.md` Corporate IT & Azure Entra ID deployment handbook.
