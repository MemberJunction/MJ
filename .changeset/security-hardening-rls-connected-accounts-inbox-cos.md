---
"@memberjunction/actions-apollo": minor
"@memberjunction/actions-bizapps-accounting": minor
"@memberjunction/actions-bizapps-social": minor
"@memberjunction/actions-peopledatalabs": minor
"@memberjunction/ai-agents": minor
"@memberjunction/ai-mcp-client": minor
"@memberjunction/communication-engine": minor
"@memberjunction/core": minor
"@memberjunction/core-actions": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/credentials": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/inbox-server": minor
"@memberjunction/installer": minor
"@memberjunction/integration-progress-artifacts": minor
"@memberjunction/integration-test-suite": minor
"@memberjunction/messaging-adapters": minor
"@memberjunction/ng-inbox": minor
"@memberjunction/scheduling-engine": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/sql-parser": minor
"@memberjunction/sqlserver-dataprovider": minor
---

Consolidated platform security hardening across RLS, FLS, external ops isolation, connected accounts, credentials, Chief of Staff / agent channels, unified inbox, MCP OAuth, subscriptions, conversations, and paired SQL Server / PostgreSQL migrations:

- **External Ops Isolation & PG Native RLS DDL (White Hat findings):** Fail-closed HTTP 404 on `/graphql/ops` (plus exact-path enforcement on primary `/graphql`) and `/api/v1/ops` when external ops are disabled; quote mixed/upper-case identifiers in PostgreSQL Native RLS DDL via `rlsFilterClassifier`.
- **Connected Accounts, Credentials & Calendar Lockdown:** Enforce caller ownership and `TypeID` scoping in `DisconnectUserConnectedAccounts` / OAuth disconnect; lock down `MJ: Calendar Availability Accounts` (owner-only RLS, owned `UserConnectedAccountID`, delegated OAuth only); block impersonation on `MJ: User Connected Account*` entities; enforce `IsActive` centrally in `CredentialEngine.GetCredential()`; harden caller-supplied credential overrides in Buffer, GitHub, Accounting, and PeopleDataLabs actions; guard `ID` mutation in connected-account ownership triggers.
- **Chief of Staff, Agent Channels & Inter-Agent Wake:** Remove self-enrollment bypass from `UI: Agent Channel Participant Create` and add `MJAgentChannelParticipantEntityServer`; reject forged `Comments` inter-agent envelopes and fail closed on missing sender policy in `SendInterAgentRequestAction`; run `GetAgentChannelAction` under `contextUser` with FLS and enforce owner/update authorization on `ResolveChannel`; lock down policy rules, rate ledgers, session bridges, and personal routine/notification tables.
- **Files, Conversation Memory, RunView Cache & ALS:** Verify `MJ: Files` read access before binding `FileID`/`RecordingFileID` and lock `Conversation.RecordingFileID`; validate `conversationID`/`lastSessionID` ownership for non-system callers; enforce secondary scope and recap ownership isolation; fail closed on `ResolveRunViewEntitySync`, wire `_rlsViewGraph` + `ComputeRLSCachePosture`, add donor cache guards in `RelatedRecordCollection`, preserve ALS `RLSSessionContext` across SQLServerDataProvider RxJS queues, and enforce API-key row filters in `RecordChangesReadSecurityHook`.
- **Unified Inbox, SendGrid, Sproc Grants, MCP OAuth & Subscriptions:** Enforce account/thread ownership in Inbox RLS and entity servers; remove unauthorized fallback in `loadThreadWithAgentBinding`; add scope gate and credential lookup fix in SendGrid inbox provider and route agent inbound mail via `AIAgent.EmailAddress`; enforce draft exclusion, FLS, path confinement, admin-only org-shared config/trash, and fail-closed `AllowedScopesJSON`; revoke `cdp_UI` execute on internal Inbox sync/reauth sprocs and add session-context guards on outbox sprocs; harden MCP OAuth (cookie binding, single-use state, SSRF guard, redacted URLs, redirect allowlisting) and scope realtime GraphQL subscriptions to authorized owners.
- **Conversations, Views, Metadata & Widget Guests:** Attach Read RLS to `MJ: Resource Permissions`, `MJ: Conversation Compaction Runs`, and `MJ: Conversation Skills`; scope stored conversation SQL queries (SQL Server and PostgreSQL); isolate widget-guest tool calls and memory extraction; enforce per-caller authorization in `UserViewEngine` / `ResolverBase` and filter `MJ_Metadata` dashboards and queries per principal; ship paired SQL Server and PostgreSQL migrations (`V202701020800`).
