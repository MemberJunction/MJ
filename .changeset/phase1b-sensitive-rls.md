---
"@memberjunction/core": minor
"@memberjunction/sql-parser": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/sqlserver-dataprovider": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/server": minor
"@memberjunction/cli": minor
"@memberjunction/installer": minor
"@memberjunction/testing-integration": minor
"@memberjunction/testing-cli": minor
---

Deliver Phase 1b database-level Row-Level Security enforcement across the 14 sensitive conversation, comment, field-suggestion, agent-channel, and AI-run entities on both SQL Server and PostgreSQL:

- **Reconciliation-driven policy lifecycle & rollout defaults (W1):** Migration `V202612031300` ships only the `mj_rls_bypass` role, `mj_rls_trigger_exec` (SQL Server), `System` role + `System` user assignment, sequence trigger RLS updates, and composite predicate indexes; policies are reconciled by `mj rls reconcile` / `mj codegen` according to `rlsEnforcement.mode`. Existing upgrades default to `mode: 'off'` (opt-in by setting `rlsEnforcement: { mode: 'sensitive' }` in `mj.config.cjs` and running `mj rls reconcile`), while fresh installs scaffolded by `MJInstaller` configure `mode: 'sensitive'`. `mj codegen` refuses to drop live policies as a side effect when `mode: 'off'` (only explicit `mj rls reconcile --mode off` removes protection), and `mj rls reconcile --mode <sensitive|all>` refuses to diverge from `mj.config.cjs`.
- **Login & runtime health verification (W2, W5):** Consolidated live catalog & login-exemption introspection into one canonical provider method per dialect (`SQLServerDataProvider` / `PostgreSQLDataProvider`), called by `mj migrate`, `mj codegen`, `mj sync push`, `mj rls reconcile` (including first-enable refusal before creating any policies with a non-exempt login), and MJAPI startup. `strictStartupCheck` defaults to `true` whenever `rlsEnforcement.mode !== 'off'` (opt-out via `strictStartupCheck: false`), empty-table probes report `'inconclusive'` instead of `'passed'`, and runtime saves/deletes to `MJ: Entity Permissions` or `MJ: Row Level Security Filters` on enforced entities log drift warnings and surface on `/healthcheck`.
- **Formatted, commented generated RLS SQL & rule-hash idempotency:** Generated `fn_rls_*`, `pol_rls_*`, and view-wrapper SQL uses multi-line indentation with sanitized inline `/* Role: ... | Filter: ... */` comments and deterministic SHA-256 rule hashes (`-- @mj-rls-rule-hash:` / `COMMENT ON POLICY`) so repeated CodeGen runs skip unchanged entities.
- **Dedicated Support & Compliance session keys (W3):** Added `UserInfo.SupportAccessScope` and stamped UUID session keys `mj.support_scope_user_id` (`{{SupportScopeUserID}}`) and `mj.support_scope_conversation_id` (`{{SupportScopeConversationID}}`), replacing `MagicLinkScope` / `APIKeyActingContext` reuse so ordinary magic links or API keys cannot satisfy Support & Compliance filters.
- **Behavioral change — unresolved `{{Acting*}}` tokens fail closed (W8):** Row-level security filters referencing unresolved `{{ActingOrganizationID}}`, `{{ActingPersonID}}`, `{{ActingScopeID}}`, or `{{ActingCompanyIDs}}` tokens now evaluate fail-closed to `(1=0)` rather than substituting empty strings (alongside empty-identity `{{ScopeResourceID}}` / `{{UserEmail}}` returning SQL `NULL` for native RLS parity).
- **Single-source conversation filter generator & parity verification (W6, W7):** Consolidated all 8 conversation-readable/writable/support filter variants into `metadata/row-level-security-filters/generate-sensitive-rls-filters.mjs` with UUID-typed `ResourcePermission` share joins, documented anchored-thread DB-superset / server-exact semantics, and expanded dual-DB integration parity tests (`IT218`).
- **Conversation read query-plan trade-off:** When database enforcement is verified (healthy startup health report, non-exempt login, passed unstamped probe, no missing/drifted/needs-reconciliation entities, exact conversation hook predicate, and only built-in conversation role filters active on the caller), the app-layer role filter is not applied to conversation reads (API-key row filters, custom role filters, unverified/degraded/drifted states, and all non-conversation hooks always keep the app-layer role filter).
