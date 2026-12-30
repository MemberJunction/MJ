# MemberJunction User Connected Accounts & OAuth Architecture Guide

> **Start here before connecting personal user credentials, adding a new connected account type, binding accounts to AI Agents or Applications, or implementing delegated OAuth execution across Mail, Calendar, Meetings, and Work Surfaces.**

**A metadata-driven, Calendly-style per-user connection and encrypted token-custody substrate (`OAuth2 PKCE`, `OAuth2`, `API Key`, and `Personal Access Token`), paired with strict owner-only isolation, polymorphic default-deny bindings, and non-fallback runtime enforcement.**

---

## Table of Contents

1. [Executive & Architectural Overview](#1-executive--architectural-overview)
2. [End-to-End Architecture & PKCE Flows](#2-end-to-end-architecture--pkce-flows)
3. [Schema, Metadata Catalog & Server Custody Entities](#3-schema-metadata-catalog--server-custody-entities)
4. [Polymorphic Bindings & Scope Intersection (`EvaluateConnectedAccountAccess`)](#4-polymorphic-bindings--scope-intersection-evaluateconnectedaccountaccess)
5. [OAuth HTTP Subsystem, Cryptography, SSRF & Cluster Hardening](#5-oauth-http-subsystem-cryptography-ssrf--cluster-hardening)
6. [Delegated Runtime Consumption & Enterprise Policy Enforcement](#6-delegated-runtime-consumption--enterprise-policy-enforcement)
7. [Explorer User Experience (`My Connected Accounts` & `My Agents`)](#7-explorer-user-experience-my-connected-accounts--my-agents)
8. [Administrator Configuration Walkthrough](#8-administrator-configuration-walkthrough)
9. [Implementation & Hardening Status](#9-implementation--hardening-status)

---

## 1. Executive & Architectural Overview

Historically, integrations either relied on privileged **organization-wide credentials** (which grant broad tenant access that application code must carefully filter user by user) or forced teams to build bespoke OAuth endpoints for every new SaaS connector.

MemberJunction **User Connected Accounts** solves both problems cleanly:

- **Personal delegation by default:** Individual users authorize only their own external identity (Microsoft 365, Google, Slack, Zoom, GitHub, HubSpot, Linear, or any custom metadata-defined connector) using **OAuth 2.0 with PKCE (`S256`)** or a **Personal Access Token / API Key**. Tokens operate under that user's own external permissions rather than tenant-wide admin secrets.
- **Metadata-driven extensible catalog (`MJ: User Connected Account Types`):** Adding a new OAuth2 PKCE provider or API-key integration requires adding one metadata row (`OAuthConfigJSON` or `FieldSchemaJSON`) — no custom controllers, UI modals, or database migrations.
- **Zero-API-access encrypted vault (`MJ: User Connected Account Tokens`):** Access tokens, refresh tokens, and API keys are stored encrypted 1:1 with `AllowAllRowsAPI = 0`, zero UI/Developer/Integration API grants, and `System`-only server custody. Neither AI agents nor client browsers ever receive raw secrets.
- **Default-deny polymorphic bindings (`MJ: User Connected Account Bindings`):** Connecting an external account grants **zero** agents or applications automatic access. Every user explicitly toggles which **`MJ: AI Agents`** or **`MJ: Applications`** records may access each connected account — and optionally narrows allowed OAuth scopes (`AllowedScopesJSON`).
- **Fail-closed safety (`SF-1`):** If a user connects a personal account that later expires, is revoked, is disabled by organization policy, or lacks a required agent/application binding, runtime resolvers fail cleanly with an actionable reconnect message rather than falling back silently to organization or utility mailboxes.

### Key Shipped Packages & Metadata

| Layer | Location | Primary Responsibilities |
|---|---|---|
| **Migrations** | `migrations/v6/V202612061500__v6.3.x__User_Connected_Account_Types_And_Bindings.sql` (+ `migrations-pg/v6/V202612061500__v6.3.x__User_Connected_Account_Types_And_Bindings.pg.sql`) | `UserConnectedAccountType`, mandatory `UserConnectedAccount.TypeID` + `Label` (`Provider` dropped), `UserConnectedAccountBinding` composite FK + triggers, inline RLS, `EntityPermission` lockdown, & core seeds. |
| **Metadata Seeds** | `metadata/user-connected-account-types/.user-connected-account-types.json`, `metadata/authorizations/.connected-accounts-authorizations.json`, `metadata/authorization-roles/.connected-accounts-authorization-roles.json`, `metadata/applications/.my-connected-accounts-application.json` | 7 shipped account types, `"Connected Accounts: Manage Organization Connectors"` authorization (`Developer` Allow + `UseAuditLog`), and the top-level **My Connected Accounts** Explorer app. |
| **Entities & Pure Policy** | `@memberjunction/core-entities` (`packages/MJCoreEntities/src/custom/connectedAccountAccess.ts`, `meetingProviderConstants.ts`) | Generated entity classes, JSON schemas (`OAuthConfigJSON`, `FieldSchemaJSON`), URL/IP SSRF helpers, strict scope parsing, and `EvaluateConnectedAccountAccess`. |
| **Server Custody & SSRF** | `@memberjunction/core-entities-server` (`MJUserConnectedAccount*EntityServer.server.ts`, `safeOAuthFetch.ts`) | Server mutations, pre-`RunView` / single-record read hooks, DNS-pinned `SafeOAuthHttpsFetch`, upstream disconnect revocation hooks, and vault/binding/work-surface disconnect cleanup (disabling preferences, deleting activities). |
| **OAuth HTTP Routes & Crypto** | `@memberjunction/server` (`packages/MJServer/src/oauth/*`, `coreRoutes.ts`, `index.ts`) | `/oauth/connected-accounts/*` routes (`ApiRoute`), HKDF-derived HMAC-SHA256 `state` + AES-256-GCM AEAD PKCE/launch-ticket/cookie binding, Redis replay store, allowlisted CORS, and secret entry. |
| **Runtime Resolvers & Drivers** | `@memberjunction/core-actions`, `@memberjunction/ai-agents`, `@memberjunction/communication-*` | `DefaultUserDelegatedOAuthTokenResolver`, `DefaultMeetingCredentialResolver`, `DefaultWorkSurfaceOAuthResolver`, `/v1.0/me` pinning (`MSGraphProvider`), and per-request Gmail delegation. |
| **Explorer UI** | `@memberjunction/ng-dashboards` (`packages/Angular/Explorer/dashboards/src/ConnectedAccounts/`) | `ConnectedAccountsResourceComponent` (**My Connected Accounts**) and `AgentConnectedAccountsPanelComponent` (**My Agents → Agents → Connected Accounts**). |

---

## 2. End-to-End Architecture & PKCE Flows

### 2.1 High-Level Component & Custody Architecture

```mermaid
flowchart TB
    subgraph Client["MemberJunction Explorer (Browser)"]
        MCA["My Connected Accounts App<br/>(ConnectedAccountsResourceComponent)"]
        ACP["My Agents -> Connected Accounts Tab<br/>(AgentConnectedAccountsPanelComponent)"]
    end

    subgraph Server["MJAPI Express OAuth Subsystem (/oauth/connected-accounts/*)"]
        CORS["Strict Origin CORS Middleware<br/>(Allowlisted Explorer Origins Only)"]
        ROUTES["UserConnectedAccountOAuthRoutes<br/>(Rate-Limited Public & Auth Routers)"]
        CRYPTO["connectedAccountStateCrypto<br/>(HMAC-SHA256 State + AES-256-GCM PKCE & 60s Ticket)"]
        REDIS["Redis Store (REDIS_URL)<br/>Atomic Nonce Replay + 35s Refresh Lease"]
        FETCH["SafeOAuthHttpsFetch<br/>(DNS-Pinned, No Redirects, Public IPs Only)"]
    end

    subgraph Data["SQL Server / PostgreSQL + Native DB RLS"]
        TYPES["MJ: User Connected Account Types<br/>(Catalog, Config, IsEnabledForOrg)"]
        ACCTS["MJ: User Connected Accounts<br/>(Owner Metadata, TypeID, Label, Status)"]
        TOKENS["MJ: User Connected Account Tokens<br/>(System-Only AES-256-GCM Encrypted Vault)"]
        BINDS["MJ: User Connected Account Bindings<br/>(Agent / App Target + AllowedScopesJSON)"]
    end

    subgraph Execution["Delegated Runtime Consumption"]
        GATE["EvaluateConnectedAccountAccess<br/>(Owner + Active Type + 0-Binding Deny + Scope Intersection)"]
        MAIL["User-Scoped Mail & Calendar Actions<br/>(MSGraph /v1.0/me, Gmail primary)"]
        MEET["DefaultMeetingCredentialResolver<br/>(Zoom / Teams / Meet)"]
        SURF["DefaultWorkSurfaceOAuthResolver<br/>(Observed Activity Polling)"]
    end

    MCA -->|"Authenticated REST"| CORS --> ROUTES
    ACP -->|"GraphQL / RunView (Owner RLS)"| BINDS
    ROUTES --> CRYPTO
    ROUTES --> REDIS
    ROUTES --> FETCH
    ROUTES -->|"System Vault Custody"| TOKENS
    ROUTES -->|"Owner Account Metadata"| ACCTS
    TYPES --> GATE
    ACCTS --> GATE
    BINDS --> GATE
    TOKENS -->|"Read Strictly as System"| MAIL & MEET & SURF
    GATE --> MAIL & MEET & SURF
```

### 2.2 Calendly-Style OAuth 2.0 PKCE + Launch-Ticket Flow (`H-1` / `M-1`)

When Explorer (`http(s)://explorer...`) and MJAPI (`http(s)://api...`) run on different origins or ports, browsers withhold `SameSite=Lax` cookies on background `fetch()` calls or subresource redirects. MemberJunction solves this without lowering cookies to `SameSite=None` by separating **authenticated initiation**, a **single-use top-level popup launch ticket (`/start-redirect`)**, an **unauthenticated binding-cookie callback**, and an **authenticated `/complete` exchange**:

```mermaid
sequenceDiagram
    actor User as Authenticated MJ User
    participant Explorer as My Connected Accounts UI
    participant MJAPI as MJAPI /oauth/connected-accounts/:typeCode/*
    participant Vault as System Token Vault + Redis
    participant IdP as External OAuth Provider (Entra, Google, Slack, Zoom)

    User->>Explorer: Click "Connect" (+ optional Label / Scopes)
    Explorer->>MJAPI: POST /start (Bearer JWT + Origin)
    MJAPI->>MJAPI: Verify Origin allowlist, Type active+enabled, seal PKCE S256 verifier (AES-256-GCM) inside HMAC-SHA256 state + 60s AEAD LaunchTicket
    MJAPI-->>Explorer: 200 { authorizeUrl, launchUrl, expiresAt } + Set-Cookie mj_oauth_cb (HttpOnly; SameSite=Lax)

    Explorer->>MJAPI: Open Popup -> GET /start-redirect?ticket=... (Top-level navigation)
    MJAPI->>Vault: Redeem single-use LaunchTicket & validate authorizeUrl SSRF policy
    MJAPI-->>IdP: 302 Redirect to IdP Authorize URL + Set-Cookie mj_oauth_cb (HttpOnly; SameSite=Lax; Max-Age=600)

    User->>IdP: Authenticate & Grant Consent
    IdP-->>MJAPI: GET /callback?code=...&state=... (delivers SameSite=Lax mj_oauth_cb cookie)
    MJAPI->>MJAPI: Clear mj_oauth_cb cookie immediately; verify HMAC-SHA256 state, AEAD PKCE box & cookie (nonce NOT yet consumed, code NOT exchanged)
    MJAPI-->>Explorer: Callback HTML posts { Status: 'pending_completion', Code, State } strictly to verified opener TargetOrigin

    Explorer->>MJAPI: POST /complete (Bearer JWT + { code, state })
    MJAPI->>Vault: Atomically consume one-time nonce in Redis / store
    MJAPI->>IdP: POST tokenUrl via SafeOAuthHttpsFetch (PKCE code_verifier, DNS-pinned, 0 redirects)
    MJAPI->>IdP: GET userInfoUrl via SafeOAuthHttpsFetch (resolve profileMapping)
    MJAPI->>MJAPI: Check ValidateConnectPolicy & 409 identity_mismatch guard
    MJAPI->>Vault: Save Account + Encrypted Token JSON strictly as System user
    MJAPI-->>Explorer: 200 { success: true, connectedAccountId, externalEmail }
```

### 2.3 Secret Credential Flow (`API Key` & `Personal Access Token`)

Connectors whose `AuthFlow` is `'API Key'` or `'Personal Access Token'` (such as GitHub or Linear) bypass OAuth popups cleanly:

1. `GET /oauth/connected-accounts/providers` returns the catalog of active `MJ: User Connected Account Types`, including org enablement, app readiness, metadata-driven `FieldSchemaJSON` (field names, display types `text` / `password` / `url` / `email`, validation flags), and `availableScopes`.
2. In **My Accounts**, clicking **`+ Connect Account`** (or **`Reconnect`**) launches the 3-step **`ConnectAccountWizardComponent`** modal (`Choose Type` → `Connect & Label` [rendering a dynamic form from `FieldSchemaJSON` alongside an optional `Account Label`] → `Grant Access` [toggling immediate AI Agent bindings]).
3. Submitting Step 2 calls `POST /oauth/connected-accounts/:typeCode/connect-secret` over authenticated JSON with optional `Label`, `AccountId` (rotation/update), and `GrantedScopes`.
4. MJAPI validates every field against `FieldSchemaJSON`, rejects reserved/prototype keys and oversized values, derives `ExternalAccountID`, `ExternalEmail`, `DisplayName`, and `TenantID` from mapped fields, persists `MJ: User Connected Accounts` + encrypted `MJ: User Connected Account Tokens` under `System`, and **never echoes submitted secret fields back in HTTP responses**.

---

## 3. Schema, Metadata Catalog & Server Custody Entities

Four tightly coordinated entities model types, user accounts, encrypted tokens, and agent/application bindings:

### 3.1 Entity Reference

| Entity (`BaseTable`) | Sensitivity / API Posture | Key Columns & Structural Constraints |
|---|---|---|
| **`MJ: User Connected Account Types`** (`UserConnectedAccountType`) | Admin-configured metadata catalog (`EntityPermission` `CanRead = 1` / write flags `0` for `UI`/`Developer`/`Integration` and full CRUD for `System`; direct `MJUserConnectedAccountTypeEntityServer` mutations require `System` or `Owner`; `Organization Connectors` tab & `POST /org-enabled` gated by `CanUserManageOrganizationConnectors`) | `Name` (`UNIQUE`), `Code` (`UNIQUE`), `Category` (`Productivity \| Communication \| Meetings \| CRM \| Developer Tools \| Project Management \| Other`), `AuthFlow` (`OAuth2 PKCE \| OAuth2 \| API Key \| Personal Access Token`), `OAuthConfigJSON`, `FieldSchemaJSON`, `OrgAppCredentialID` (FK → `MJ: Credentials`), `DriverClass`, `IsEnabledForOrg` (default `0`), `AllowMultiplePerUser` (default `0`), `Status` (`Active \| Deprecated \| Disabled`). |
| **`MJ: User Connected Accounts`** (`UserConnectedAccount`) | Sensitive owner-only (`SENSITIVE_RLS_ENTITY_NAMES`, `UI: User Connected Accounts - Owner Rows` DB RLS, pre-`RunView` & single-record read hooks, always-on immutable trigger `trgUserConnectedAccount_ImmutableOwnership` on `UserID` & `TypeID`) | Mandatory **`TypeID`** FK (`NOT NULL` — legacy `Provider` column backfilled and dropped in `V202612061500`), optional `Label NVARCHAR(100)`, `UserID`, `ExternalAccountID`, `ExternalEmail`, `DisplayName`, `TenantID`, `Status` (`Connected \| Expired \| Revoked \| Error \| Disconnected`), `GrantedScopes`, `ConnectedAt`, `LastRefreshedAt`, `ExpiresAt`, `LastError`, `DisconnectedAt`. Composite `UQ_UserConnectedAccount_ID_UserID (ID, UserID)` + filtered `UQ_UserConnectedAccount_User_Type_Ext`. |
| **`MJ: User Connected Account Tokens`** (`UserConnectedAccountToken`) | Strictly `System`-only encrypted vault (`AllowAllRowsAPI = 0`, `AllowUserSearchAPI = 0`, `AllowCaching = 0`, `TrackRecordChanges = 0`; `AllowCreateAPI`/`AllowUpdateAPI`/`AllowDeleteAPI = 1` so `System` `BaseEntity` calls pass provider API gates while `REVOKE SELECT/EXECUTE` on `cdp_UI`/`cdp_Developer`/`cdp_Integration`/`PUBLIC`, zero non-`System` `EntityPermission` rows, strict-deny DB RLS, and `MJUserConnectedAccountTokenEntityServer` + `PreRunView` `1 = 0` hook block every non-`System` caller) | 1:1 `UserConnectedAccountID` FK (cascades cleanly on disconnect), `EncryptedTokenJSON` (AES-256-GCM payload encrypted via `@memberjunction/encryption` `EncryptionEngine`). |
| **`MJ: User Connected Account Bindings`** (`UserConnectedAccountBinding`) | Sensitive owner-only (`SENSITIVE_RLS_ENTITY_NAMES`, `UI: User Connected Account Bindings - Owner Rows` DB RLS, pre-`RunView` & single-record read hooks, always-on `trgUserConnectedAccountBinding_ImmutableOwnership`) | `UserConnectedAccountID`, `UserID` (enforced equal to parent `Account.UserID` via composite FK `FK_UserConnectedAccountBinding_Account (UserConnectedAccountID, UserID) ON DELETE CASCADE`), `TargetEntityID` (allowlisted to `MJ: AI Agents` or `MJ: Applications`), `TargetRecordID` (UUID), `IsEnabled` (default `1`), `AllowedScopesJSON` (optional strict allowlist array). |

### 3.2 Shipped Connected Account Types (`metadata/user-connected-account-types/`)

Every built-in connector ships with **`IsEnabledForOrg: false`** until an administrator enables it:

| Name (`Code`) | Category | `AuthFlow` | Multiple Per User | Shipped Deterministic ID | Primary Integrations |
|---|---|---|---|---|---|
| **Microsoft 365** (`microsoft365`) | `Productivity` | `OAuth2 PKCE` | `false` | `48AB30EF-A276-4296-A6CB-2FDE7DADFA85` | Outlook Mail, Outlook Calendar, OneDrive/SharePoint Inline Previews (`Files.Read.All`), Teams Chats/Meetings/Transcripts, Teams Channels Work Surface |
| **Google** (`google`) | `Productivity` | `OAuth2 PKCE` | `false` | `152F51CD-B915-4F9A-8294-38B677A2BCBD` | Gmail (Read & Compose Drafts), Google Calendar, Google Meet Transcripts |
| **Slack** (`slack`) | `Communication` | `OAuth2 PKCE` | `false` | `5BD74A9F-AE6B-4B41-91C6-CEB34763F983` | Slack Channel Work Surface & Workspace Directory |
| **Zoom** (`zoom`) | `Meetings` | `OAuth2 PKCE` | `false` | `9AEDAB74-7EAD-4151-9057-54B126A7CE7D` | Zoom Meeting Creation, Cloud Recordings & Transcripts |
| **GitHub** (`github`) | `Developer Tools` | `Personal Access Token` | `true` | `41431084-3060-4A8A-92C7-C3641FB2EA60` | Personal GitHub PATs (`repo:read`, `repo:write`) |
| **HubSpot** (`hubspot`) | `CRM` | `OAuth2 PKCE` | `false` | `27348321-FC2C-4AFF-8FF1-D9C90F7F4CD4` | HubSpot Contacts, Companies, and Deals |
| **Linear** (`linear`) | `Project Management` | `API Key` | `true` | `BFAB1956-CC15-4BBE-BBB6-B512B998050E` | Personal Linear API Keys (`issues:read`, `issues:write`) |

> **Migrations-only bootstrap guarantee:** Migration `V202612061500__v6.3.x__User_Connected_Account_Types_And_Bindings.sql` (and `migrations-pg/v6/V202612061500__v6.3.x__User_Connected_Account_Types_And_Bindings.pg.sql`) seeds the four core types (`Microsoft 365`, `Google`, `Slack`, `Zoom`) inline with the exact deterministic UUIDs above so existing `UserConnectedAccount` rows backfill cleanly before `mj sync push` runs.

### 3.3 Server Entity Invariants (`@memberjunction/core-entities-server`)

- **`MJUserConnectedAccountEntityServer`:**
  - Non-`System` callers cannot create new `MJ: User Connected Accounts` rows directly (`Status = 'Connected'` rows can only be minted by `System` inside `/oauth/connected-accounts/*` after PKCE verification or `connect-secret`).
  - Owner updates from the UI may only edit `Label` or transition `Status` to `'Disconnected'` — modifying `UserID`, `TypeID`, or any field in `SERVER_MANAGED_CONNECTED_ACCOUNT_FIELDS` (`ExternalAccountID`, `ExternalEmail`, `DisplayName`, `TenantID`, `GrantedScopes`, `ConnectedAt`, `LastRefreshedAt`, `ExpiresAt`, `LastError`, `DisconnectedAt`) is refused fail-closed.
  - OAuth REST (`POST /oauth/connected-accounts/:typeCode/disconnect`) and Work Surfaces (`WorkSurface.DisconnectConnectedAccount`) disconnect via **`DisconnectUserConnectedAccounts`**, which reads tokens as `System`, runs best-effort upstream revocation (`RegisterConnectedAccountProviderRevoker`) **before** opening `RunInEntityTransaction`, and inside that atomic transaction deletes vault tokens (`PurgeConnectedAccountTokens`) and bindings (`PurgeBindingsForConnectedAccount`), **disables** linked `MJ: User Work Surface Preferences` rows (`IsEnabled = 0`, stamping `UserOptedOutAt` on owner-initiated disconnects) and **deletes** matching `MJ: Work Activities` and `MJ: Communication Subscriptions` (`PurgeWorkSurfacesForConnectedAccount`), and sets `Status = 'Disconnected'`. Direct `MJUserConnectedAccountEntityServer` `Save()` (transitioning to `'Disconnected'`/`'Revoked'`) and `Delete()` calls likewise run best-effort upstream revocation first and invoke the same cleanup helpers sequentially without an outer wrapping transaction.
- **`MJUserConnectedAccountBindingEntityServer`:**
  - Only the owning user (or `System`) can create, read, toggle, scope-narrow, or delete bindings; `UserID` must match the parent connected account's `UserID`.
  - When creating or enabling a binding, enforces that the parent account is `Status === 'Connected'` and its `TypeID` is `Status === 'Active'` and `IsEnabledForOrg === true`.
  - Enforces `TargetEntityID` allowlist (`MJ: AI Agents` or `MJ: Applications` only); when binding to an `MJ: AI Agents` record, verifies the caller actually has access along the agent's inheritance chain (`MAX_AGENT_INHERITANCE_DEPTH = 5`).
  - Validates `AllowedScopesJSON` strictly via `ParseBindingAllowedScopesStrict` (valid JSON array of non-empty scope strings without `*` wildcards or whitespace).
- **`MJUserConnectedAccountTypeEntityServer` & Org Connector Authorization (`CanUserManageOrganizationConnectors`):**
  - Direct `BaseEntity` writes (`MJUserConnectedAccountTypeEntityServer`) require `System` or `Owner` privileges (`EntityPermission` grants `UI`, `Developer`, and `Integration` read-only access while reserving direct CRUD for `System`).
  - Both the Explorer **`Organization Connectors`** tab and the REST route `POST /oauth/connected-accounts/:typeCode/org-enabled` (`ExecuteSetTypeEnabledForOrgFlow`) enforce the shared helper **`CanUserManageOrganizationConnectors`** (`packages/MJCoreEntities/src/custom/connectedAccountAccess.ts`), which grants access to holders of the **`MJ: Authorizations`** capability **`"Connected Accounts: Manage Organization Connectors"`** (granted `'Allow'` to **`Developer`** via `metadata/authorization-roles/.connected-accounts-authorization-roles.json` with `UseAuditLog: true` and fail-closed explicit `'Deny'` precedence), plus `Owner` (`User.Type === 'Owner'`) and `System` fallback, updating `IsEnabledForOrg` under `System` context (`SetTypeEnabledForOrg`).
  - Validates every `OAuthConfigJSON` endpoint URL (`authorizeUrl`, `tokenUrl`, `userInfoUrl`, `revokeUrl`) with `ValidateConnectedAccountOAuthUrl`, enforces safe `envPrefix` and `defaultTenantId`, validates `FieldSchemaJSON` (blocking reserved token-envelope field names and prototype pollution keys), and sanitizes `IconClass` / `LogoURL`.

---

## 4. Polymorphic Bindings & Scope Intersection (`EvaluateConnectedAccountAccess`)

Every delegated token consumer calls the single shared gate **`EvaluateConnectedAccountAccess`** (`@memberjunction/core-entities`, `packages/MJCoreEntities/src/custom/connectedAccountAccess.ts`) before returning any credential:

1. **Owner Match (`owner_mismatch`):** Verifies `UUIDsEqual(Account.UserID, OwnerUserId)`.
2. **Account Active (`not_connected`):** Requires `Account.Status === 'Connected'`.
3. **Type Active & Org-Enabled (`type_disabled`):** Loads `MJ: User Connected Account Types` and requires `Status === 'Active'` **and** `IsEnabledForOrg === true`. Disabling a type immediately halts all runtime token resolution organization-wide without waiting for token expiry.
4. **Polymorphic Binding Gate (Fail-Closed Default-Deny):** Whenever `AgentId`, `ApplicationId`, or `RequireExplicitBinding: true` is present:
   - **Zero bindings (`ownerBindings.length === 0`) → DENIED (`binding_required`).** Connecting an account never implicitly authorizes any agent or app.
   - **Agent binding precedence (`not_bound_or_disabled`):** When `AgentId` is present, an enabled binding targeting that exact `AgentId` is mandatory. An Application binding **never** bypasses a missing or disabled Agent binding. If both `AgentId` and `ApplicationId` bindings exist and the Application binding is explicitly disabled, access is denied.
   - **Application-only check:** When `ApplicationId` is supplied without `AgentId`, an enabled binding targeting that `ApplicationId` is mandatory.
5. **Scope Allowlist & Multi-Target Intersection (`invalid_binding_scopes` / `scope_denied`):**
   - `AllowedScopesJSON = null` allows all scopes granted on that connected account.
   - `AllowedScopesJSON = []` denies all scoped operations fail-closed.
   - Malformed JSON or wildcards (`*`) deny access (`invalid_binding_scopes`).
   - When both Agent and Application bindings are enabled, `intersectScopeAllowlists` computes the strict case-insensitive intersection of both allowlists and checks every `RequiredScopes` item (`scope_denied` if any required scope is missing).

---

## 5. OAuth HTTP Subsystem, Cryptography, SSRF & Cluster Hardening

### 5.1 Mounted Routes (`ApiRoute('/oauth')`)

`coreRoutes.ts` mounts connected-account routers under `ApiRoute('/oauth/connected-accounts')` (`UserConnectedAccountOAuthRoutes.ts`), and `packages/MJServer/src/index.ts` exempts that prefix from `CreateGlobalCorsMiddleware` so `CreateConnectedAccountCorsMiddleware` handles all CORS preflights and headers strictly using the explicit HTTP/HTTPS allowlist in `ResolveAllowedConnectedAccountOrigin` (never `*`):

| Method & Path | Auth & Rate Limit | Purpose |
|---|---|---|
| `GET /oauth/connected-accounts/providers` | Auth + API limiter | Lists active `MJ: User Connected Account Types` with org enablement, app credential readiness, `FieldSchema`, and `AvailableScopes`. |
| `POST /oauth/connected-accounts/:typeCode/org-enabled` | Auth (`Connected Accounts: Manage Organization Connectors`, `Owner`, or `System`) + API limiter | Toggles `MJ: User Connected Account Types.IsEnabledForOrg` via `ExecuteSetTypeEnabledForOrgFlow`. |
| `POST /oauth/connected-accounts/:typeCode/start` | Auth + Origin check + API limiter | Initiates PKCE `S256` flow, sets `HttpOnly; SameSite=Lax` cookie, returns `{ authorizeUrl, launchUrl, expiresAt }`. |
| `GET /oauth/connected-accounts/:typeCode/start-redirect` | Public + Callback limiter (`ticket=...`) | Redeems 60-second single-use AEAD launch ticket in top-level popup navigation, sets `HttpOnly; SameSite=Lax` `mj_oauth_cb` cookie (`Max-Age=600`), validates `authorizeUrl`, and sends `302` redirect to IdP. |
| `GET /oauth/connected-accounts/:typeCode/callback` | Public + Callback limiter (`code`, `state`) | Immediately expires `mj_oauth_cb` cookie, validates single-occurrence query parameters, verifies HMAC-SHA256 `state` signature, AES-256-GCM PKCE box, and `mj_oauth_cb` cookie **without** consuming the state nonce or exchanging `code`, and posts `{ Status: 'pending_completion', Code, State }` strictly to the verified opener `TargetOrigin`. |
| `POST /oauth/connected-accounts/:typeCode/complete` | Auth + Origin check + API limiter | Consumes single-use nonce (via Redis store when configured), exchanges PKCE authorization code via `SafeOAuthHttpsFetch`, maps profile fields, enforces domain/tenant policy + `409 identity_mismatch` check, and saves account + encrypted token under `System`. |
| `POST /oauth/connected-accounts/:typeCode/connect-secret` | Auth + API limiter | Validates `fields` payload against `FieldSchemaJSON`, writes encrypted token under `System`, and returns non-secret connection metadata only. |
| `POST /oauth/connected-accounts/:typeCode/disconnect` | Auth + API limiter | Triggers best-effort upstream revocation before opening an atomic DB transaction that deletes vault tokens, bindings, `MJ: Work Activities`, and subscriptions, disables linked `MJ: User Work Surface Preferences`, and disconnects account(s). |

### 5.2 Cryptographic & Multi-Instance Safeguards

- **Dedicated Key Material (`MJ_OAUTH_STATE_HMAC_SECRET`):** OAuth state and ticket artifacts use HKDF domain-separated sub-keys derived from `MJ_OAUTH_STATE_HMAC_SECRET` (>= 32 characters, strictly isolated from `MJ_COMMS_HMAC_SECRET`) (`connectedAccountStateCrypto.ts`): the outer OAuth **`state`** token is **HMAC-SHA256 signed with an HKDF-derived key** (`base64url(payload).mac`), while the embedded PKCE `code_verifier` (`pkceBox`), 60-second `/start-redirect` **launch tickets**, and **browser-binding cookie secret (`cbh`)** are **AES-256-GCM AEAD encrypted** (`iv.tag.ciphertext`). MJAPI fails startup loudly when `NODE_ENV=production`, `MJ_MULTI_INSTANCE=true`, or `MJAPI_PUBLIC_URL` is non-loopback without a valid `MJ_OAUTH_STATE_HMAC_SECRET`.
- **Identity Mismatch Protection (`409 identity_mismatch` & `IdentityChanged` Cleanup):** When reconnecting a specific existing slot (`AccountId` supplied), if `userInfoUrl` returns a different `ExternalAccountID`, `/complete` rejects with `HTTP 409` (`errorCode: 'identity_mismatch'`) instead of overwriting that connection slot's identity or bindings. When replacing a single-account slot (`AllowMultiplePerUser = false`) without `AccountId`, an `IdentityChanged` transition automatically purges prior agent/application bindings (`purgeAccountBindings`) so permissions never carry over to a different external identity.
- **SSRF & DNS-Rebinding Protection (`ValidateConnectedAccountOAuthUrl` + `SafeOAuthHttpsFetch`):**
  - Only `https:` on default port `443` is permitted; embedded credentials, backslashes, `{accessToken}` placeholders, single-label internal hostnames, loopback, RFC1918 private, link-local, CGNAT (`100.64.0.0/10`), cloud IMDS (`169.254.169.254`), NAT64, Teredo, 6to4, and IPv6 ULA ranges (`IsPrivateOrLoopbackIpAddress`) are rejected.
  - Outbound token exchanges, profile fetches, revocations, and token refreshes resolve DNS upfront via `SafeOAuthHttpsFetch`, reject any non-public IP, pin the TCP socket lookup directly to the verified public IPs (eliminating TOCTOU DNS rebinding), block all HTTP `3xx` redirects (`redirect: 'error'` and socket-level 3xx refusal), enforce a `15s` timeout, and cap responses at `1 MiB`.
- **Multi-Instance Redis Requirement (`REDIS_URL`):**
  - `packages/MJServer/src/index.ts` wires `REDIS_URL` into both `SetConnectedAccountOAuthReplayStore` (atomic Redis `SET ... PX ... NX` nonce consumption) and `SetDelegatedOAuthRefreshLeaseProvider` (`35s` distributed refresh-token rotation lock).
  - Without `REDIS_URL`, `ConsumeOAuthNonce` checks only an in-process map (`consumedNonces`) — single-use nonce protection is enforced within **one MJAPI process only** (not across replicas) — and MJAPI refuses startup **only** when `MJ_MULTI_INSTANCE=true` (`ValidateConnectedAccountClusterConfiguration` logs a startup warning otherwise). **Therefore, any deployment running more than one MJAPI replica MUST configure `REDIS_URL` even when `MJ_MULTI_INSTANCE` is not set.**
- **Disconnect Lifecycle (`DisconnectUserConnectedAccounts` vs. Entity Server) & Upstream Revocation Semantics:**
  - OAuth HTTP (`POST /oauth/connected-accounts/:typeCode/disconnect` → `ExecuteDisconnectConnectedAccountFlow`) and Work Surfaces (`WorkSurface.DisconnectConnectedAccount`) call **`DisconnectUserConnectedAccounts`** (`packages/MJCoreEntitiesServer/src/custom/MJUserConnectedAccountEntityServer.server.ts`).
  - `DisconnectUserConnectedAccounts` reads tokens as `System`, runs best-effort upstream revocation **before** opening `RunInEntityTransaction`, and inside that atomic transaction deletes vault tokens and bindings, **disables** linked `MJ: User Work Surface Preferences` rows (`DisabledPreferences`, preserving sticky user opt-out history), and **deletes** matching `MJ: Work Activities` and `MJ: Communication Subscriptions` rows (supporting **Google** `oauth2.googleapis.com/revoke`, **Slack** `slack.com/api/auth.revoke`, **Zoom** `zoom.us/oauth/revoke`, and custom metadata types declaring `OAuthConfigJSON.revokeUrl`). Direct `MJUserConnectedAccountEntityServer` `Save()` (transitioning `Status` to `'Disconnected'`/`'Revoked'`) and `Delete()` calls preserve the same revoke-before-cleanup guarantee via the shared cleanup helpers, though sequentially without an outer wrapping transaction.
  - **Microsoft Entra ID v2 caveat:** Microsoft Entra ID v2 exposes no unprivileged per-grant HTTP revocation endpoint for single delegated applications. Disconnecting Microsoft 365 immediately deletes MJ's encrypted vault tokens, bindings, `MJ: Work Activities`, and subscriptions while disabling linked work-surface preferences; users who also want to remove Microsoft-side application consent can revoke it directly at [`https://myaccount.microsoft.com`](https://myaccount.microsoft.com).

---

## 6. Delegated Runtime Consumption & Enterprise Policy Enforcement

Three MJ runtime subsystems consume `MJ: User Connected Accounts` tokens automatically when authorized:

### 6.1 Mail & Calendar Actions (`DefaultUserDelegatedOAuthTokenResolver`)

- **4-Gate Policy Evaluation (`UserScopedCommunication` / `Verify My Communication Capabilities`):**
  1. Checks `MJ: Communication Providers.AllowUserDelegatedOAuth` (ships **`0`** / disabled by default).
  2. Resolves `MJ: User Connected Accounts` for the active `contextUser` under `EvaluateConnectedAccountAccess` (`AgentId`, `ApplicationId`, `RequiredScopes`).
  3. Validates the connected account's `ExternalEmail` against `AllowedEmailDomains` and `TenantID` against `AllowedOAuthTenantIDs` (including handling multi-tenant Microsoft Entra ID authorities via `ResolveMicrosoftEntraAuthorityTenantId`). When `AllowUserDelegatedOAuth = 1` with an **empty** `AllowedEmailDomains`, personal consumer accounts (such as `@gmail.com` or `@outlook.com`) are permitted unless restricted by domain/tenant allowlists.
  4. **No Silent Fallback (`SF-1` — `InspectBrokenDelegatedConnection`):** Whenever a user holds a non-`Disconnected` personal connection that is expired, revoked, errored, disabled at the org/type level, unbound to the running agent, or blocked by domain/tenant policy, `EnterpriseMailboxSecurityGate` refuses silent fallback to enterprise credentials or utility mailboxes and returns a structured reconnect prompt.
- **Strict Per-User Endpoint Pinning:**
  - **`MSGraphProvider`:** When `delegatedAccessToken` is passed, `MSGraphProvider` unconditionally locks `useDelegatedMeEndpoint = true` (ignoring `useDelegatedMeEndpoint: false` overrides) and pins Mail and Calendar calls to `/v1.0/me` (and Subscription creation to `/me/mailFolders(...)`) rather than `/v1.0/users/{mailbox}` — whereas `MSGraphProvider.VerifyMailboxAccess` evaluates `params.Identifier` first (falling back to `'me'` only when omitted) as its reported `Identifier` while calling `getUserBaseUri` (`/v1.0/me` under `useDelegatedMeEndpoint`), and outbound send actions keep `allowDelegatedSend` opt-in.
  - **`GmailProvider`:** Authenticates solely with the per-request `accessToken` / `delegatedAccessToken` (never inheriting `GMAIL_REFRESH_TOKEN` or client secrets), pins Calendar calls to `'primary'` (`usePrimaryCalendar`) when `delegatedAccessToken` or `useDelegatedMeEndpoint` is active, and requires explicit `allowDelegatedSend: true` opt-in for outbound send/reply/forward actions.
- **Single-Flight & Distributed Refresh:** Near expiry (`DEFAULT_TOKEN_REFRESH_BUFFER_MS`, 2 minutes), `DefaultUserDelegatedOAuthTokenResolver` coalesces concurrent in-process refreshes, acquires a distributed Redis lease (`DelegatedOAuthRefreshLeaseProvider`, `OAUTH_REFRESH_LEASE_TTL_MS = 35_000` when `REDIS_URL` is configured), polls peer-refreshed vault writes, exchanges refresh tokens via `SafeOAuthHttpsFetch`, and persists redacted failure diagnostics (`RedactOAuthSecrets`) on terminal token revocation.

### 6.2 Conferencing & Transcripts (`DefaultMeetingCredentialResolver`)

- `BaseMeetingProvider` and `BaseTranscriptSource` call `DefaultMeetingCredentialResolver` (`packages/Actions/CoreActions/src/custom/meetings/meeting-provider-credentials.ts`).
- It checks for an active user connected account matching `MJ: Meeting Providers.ConnectedAccountProvider` FIRST under `EvaluateConnectedAccountAccess` (`AgentId`, `ApplicationId`, `RequiredScopes`) before considering `OrgCredentialID`, and threads `VerifiedExternalEmails` / `VerifiedExternalAccountIDs` cleanly into participant verification and host-credential checks (e.g., Zoom and Teams).

### 6.3 Work Surfaces (`DefaultWorkSurfaceOAuthResolver`)

- Work Surface polling drivers (`MicrosoftMailSurface`, `GmailSurface`, `MicrosoftCalendarSurface`, `GoogleCalendarSurface`, `SlackSurface`, `TeamsChatSurface`) call `DefaultWorkSurfaceOAuthResolver` (`packages/AI/Agents/src/work-surfaces/work-surface-default-stores.ts`).
- `DefaultWorkSurfaceOAuthResolver` evaluates `EvaluateConnectedAccountAccess` with `RequireExplicitBinding: true` by default so Work Surface background polling only executes for bound, active, org-enabled accounts and stops immediately on disconnect or type disablement.

---

## 7. Explorer User Experience (`My Connected Accounts` & `My Agents`)

MemberJunction ships integrated Explorer views in `@memberjunction/ng-dashboards`:

1. **My Connected Accounts (`ConnectedAccountsResourceComponent`, `metadata/applications/.my-connected-accounts-application.json`):**
   - Registered as a default user application (`DefaultSequence: 16`, `DefaultForNewUser: true`) with URL query-param state (`?tab=&search=&category=&status=`).
   - **Role-split workspace (`My Accounts` vs `Organization Connectors`):**
     - **`My Accounts` (default for every user; for regular users `TabsConfig` returns `[]` so zero admin chrome appears):** Lists the signed-in user's own connected accounts (Active plus Disconnected/Expired/Revoked/Error/Disabled for Org), searchable and filterable via **`All`**, **`Active`**, and **`Disconnected & Needs Attention`** status chips, with prominent **`+ Connect Account`** primary action and per-account **`Access & Bindings`**, **`Reconnect`**, and **`Disconnect`** controls.
     - **`+ Connect Account` Guided 3-Step Wizard (`ConnectAccountWizardComponent`):** Step 1 (**Choose Type**, filtering strictly to org-enabled & configured connectors) → Step 2 (**Connect & Label**, supporting multi-account `Label` plus OAuth consent popup or dynamic `FieldSchemaJSON` API-key/PAT entry) → Step 3 (**Grant Access**, letting users toggle immediate `MJ: AI Agents` bindings right after connecting or open full bindings/scopes).
     - **`Access & Bindings` Slide-Out Drawer (`ConnectedAccountBindingsDrawerComponent`, 540px wide):** Searches and toggles bindings across accessible **`AI Agents`** (`MJ: AI Agents`) and **`Applications`** (`MJ: Applications`) targets, pauses/resumes `IsEnabled`, and narrows per-binding `AllowedScopesJSON` checkboxes mapped to `OAuthConfigJSON.availableScopes` / `FieldSchemaJSON.availableScopes`.
     - **`Organization Connectors` Admin Tab (visible strictly when `CanUserManageOrganizationConnectors` is true — `Developer` via `"Connected Accounts: Manage Organization Connectors"`, `Owner`, or `System`):** Category-grouped catalog of `MJ: User Connected Account Types` with **`Org Access`** `<mj-switch>` toggles (`POST /oauth/connected-accounts/:typeCode/org-enabled`), readiness pills (**`Ready`**, **`Missing OAuth Credentials`**, **`Disabled for Org`**), **`Filters`** popover (`Category`, `Status`), and inline env-var / callback / `MJ: Credentials` setup hints.
   - **Co-agent safety boundary:** Exposes only read-only navigation/tab/search/filter/refresh client tools (`RefreshConnectedAccounts`, `SwitchConnectedAccountsTab`, `SearchConnectedAccounts`, `FilterConnectedAccountsByCategory`, enforcing `CanManageOrgConnectors` on admin tab/filter calls); connecting, disconnecting, org enablement, secret submission, and binding edits are strictly human-driven UI actions and co-agent context never receives tokens, secret inputs, or setup env hints.
2. **My Agents → Agents → [Agent] → Connected Accounts (`AgentConnectedAccountsPanelComponent`):**
   - Embedded as the **Connected Accounts** sub-tab inside `ChiefOfStaffGovernanceComponent` (`packages/Angular/Explorer/dashboards/src/ChiefOfStaff/`).
   - Lets the user see which personal connected accounts exist, toggle whether that specific agent is bound to each account, customize scoped permissions (`AllowedScopesJSON`), or jump straight to **My Connected Accounts**.
3. **What Is Followed (`ChiefOfStaffFollowedSurfacesComponent`):**
   - Links directly to connected accounts status and routes full account/surface disconnects through `WorkSurface.DisconnectConnectedAccount` (`DisconnectUserConnectedAccounts`).

---

## 8. Administrator Configuration Walkthrough

Follow these steps to enable **My Connected Accounts** in a deployment:

### Step 1 — Configure Server Security & Clustering Environment Variables

Set on every MJAPI instance:

```bash
# Required in production, multi-instance, or any non-loopback MJAPI_PUBLIC_URL (>= 32 chars, dedicated secret)
MJ_OAUTH_STATE_HMAC_SECRET="replace-with-a-unique-64-char-random-secret"

# Strongly required for any multi-replica deployment (enforced at startup if MJ_MULTI_INSTANCE=true)
REDIS_URL="redis://..."
MJ_MULTI_INSTANCE="true"

# Ensure public API URL matches the redirect base registered with external IdPs
MJAPI_PUBLIC_URL="https://api.example.com"
```

Verify that Explorer's URL is allowed in MJAPI CORS configuration (`configInfo.cors` / `MJAPI_PUBLIC_URL` / Explorer origin) so `CreateConnectedAccountCorsMiddleware` accepts credentialed `/oauth/connected-accounts/*` requests.

### Step 2 — Register External OAuth App Redirect URIs & Credentials

Register the callback URI `<MJAPI_PUBLIC_URL>/oauth/connected-accounts/<typeCode>/callback` (respecting `MJAPI_BASE_PATH` if MJAPI is mounted under a subpath) in each provider portal, then store credentials either in `MJ: Credentials` (linked via `UserConnectedAccountType.OrgAppCredentialID` or matching `OAuthConfigJSON.credentialNames`) or via environment variables (`OAUTH_<ENVPREFIX>_CLIENT_ID`, `_CLIENT_SECRET`, `_TENANT_ID`, `_REDIRECT_URI`):

| Connector (`typeCode`) | Redirect URI | Credential Lookup Names (`MJ: Credentials`) or Env Prefix | Provider Portal Notes |
|---|---|---|---|
| **Microsoft 365** (`microsoft365`) | `https://<api>/oauth/connected-accounts/microsoft365/callback` | `OAuth - Microsoft 365`, `ConnectedAccount:Microsoft 365`, `OAuth:microsoft365` · `OAUTH_MICROSOFT365_*` | Entra ID App Registration (Web redirect URI). Delegated Microsoft Graph permissions: **Default** (`openid`, `profile`, `email`, `offline_access`, `User.Read`, `User.ReadBasic.All` for colleague profiles/photos via `GET /v1.0/users/{id}/photo/$value`, `Mail.ReadWrite`, `Calendars.ReadWrite`) plus **Optional / Incremental** (`Mail.Read`, `Mail.Send`, `Mail.ReadWrite.Shared`, `Mail.Send.Shared`, `Calendars.Read`, `OnlineMeetings.ReadWrite`, `OnlineMeetingTranscript.Read.All`, `Team.ReadBasic.All`, `Channel.ReadBasic.All`, `ChannelMessage.Read.All`, `ChannelMessage.Send`, `Chat.Read`, `Chat.ReadWrite`, `ChatMessage.Send`). Use `TENANT_ID=common` for multi-tenant SaaS (and restrict via `MJ: Communication Providers.AllowedOAuthTenantIDs`), or pin a single directory GUID. |
| **Google** (`google`) | `https://<api>/oauth/connected-accounts/google/callback` | `OAuth - Google`, `ConnectedAccount:Google`, `OAuth:google` · `OAUTH_GOOGLE_*` | Google Cloud Console OAuth 2.0 Web Client. Enable Gmail, Google Calendar, and Google Meet REST APIs; `extraAuthorizeParams` requests `access_type=offline&prompt=consent` for refresh tokens. |
| **Slack** (`slack`) | `https://<api>/oauth/connected-accounts/slack/callback` | `OAuth - Slack`, `ConnectedAccount:Slack`, `OAuth:slack` · `OAUTH_SLACK_*` | Slack App OAuth & Permissions. Grant User Token Scopes (`channels:read`, `channels:history`, `users:read`). |
| **Zoom** (`zoom`) | `https://<api>/oauth/connected-accounts/zoom/callback` | `OAuth - Zoom`, `ConnectedAccount:Zoom`, `OAuth:zoom` · `OAUTH_ZOOM_*` | Zoom Marketplace General/OAuth App (`basic` token auth). Add `user:read`, `meeting:read`, `meeting:write`, `cloud_recording:read`. |
| **HubSpot** (`hubspot`) | `https://<api>/oauth/connected-accounts/hubspot/callback` | `OAuth - HubSpot`, `ConnectedAccount:HubSpot`, `OAuth:hubspot` · `OAUTH_HUBSPOT_*` | HubSpot Public App with CRM read scopes (`crm.objects.contacts.read`, `crm.objects.companies.read`, `crm.objects.deals.read`). |
| **GitHub** (`github`) / **Linear** (`linear`) | *(None — Secret entry flow)* | *(Per-user PAT / API Key submitted via modal)* | Enable `IsEnabledForOrg = 1` in `MJ: User Connected Account Types`; no org-wide OAuth client ID is required. |

### Step 3 — Enable Account Types & Communication Provider Opt-Ins

1. Users holding **`Connected Accounts: Manage Organization Connectors`** (granted to **`Developer`** by default), `Owner`, or `System` can enable connectors directly in **My Connected Accounts → Organization Connectors** (`POST /oauth/connected-accounts/:typeCode/org-enabled` with `{ "enabled": true }`), whereas direct entity-level edits to `MJ: User Connected Account Types.IsEnabledForOrg` require an **`Owner`** admin (or `System`). Both `IsEnabledForOrg` and `AllowMultiplePerUser` are omitted from `metadata/user-connected-account-types/.user-connected-account-types.json` (relying on database `DEFAULT 0` for fresh installs) so `mj sync push` and release upgrades never overwrite live organization connector toggles.
2. For personal delegated **Mail & Calendar** execution, inspect the target `MJ: Communication Providers` record (such as `Microsoft Graph` or `Gmail`) and explicitly opt in:
   - Set **`AllowUserDelegatedOAuth = 1`**.
   - Configure **`AllowedEmailDomains`** (comma-separated corporate domains; `IsDelegatedEmailDomainAllowed` splits on commas only) and, for Microsoft Entra ID, **`AllowedOAuthTenantIDs`** if external personal accounts should be blocked.
3. Remind users to bind their connected account to **Chief of Staff** (or another target agent/app) either in Step 3 (**Grant Access**) of the **`+ Connect Account`** wizard, inside **`Access & Bindings`**, or in **My Agents → Agents → Connected Accounts**.

### Step 4 — Add Custom Metadata-Driven Account Types (Zero Code Changes)

To add an internal or third-party connector (such as Salesforce, Notion, Jira, or a custom REST API):

1. Create a new `MJ: User Connected Account Types` row with unique `Name`, URL-safe `Code`, `Category`, and `AuthFlow` (`'OAuth2 PKCE'`, `'OAuth2'`, `'API Key'`, or `'Personal Access Token'`).
2. Supply **`OAuthConfigJSON`** (`authorizeUrl`, `tokenUrl`, optional `userInfoUrl`, optional `revokeUrl`, `defaultScopes`, `scopeParam`, `tokenAuthMethod`, `credentialNames`/`envPrefix`, `profileMapping`, `availableScopes`) **or** **`FieldSchemaJSON`** (`secretFields`, `fields`, `availableScopes`). Note that all OAuth URLs must pass strict HTTPS SSRF validation.
3. Set `IsEnabledForOrg = 1` and configure app credentials if using OAuth — **My Connected Accounts** discovers and renders the new connector dynamically.

---

## 9. Implementation & Hardening Status

| Capability | Status | Enforcement & Verification Scope |
|---|---|---|
| **Metadata-driven catalog (`MJ: User Connected Account Types`, 7 shipped types)** | Implemented (`#7265`) | SQL Server + PostgreSQL migration (`V202612061500`), metadata seeds, `"Connected Accounts: Manage Organization Connectors"` authorization (`CanUserManageOrganizationConnectors`), and `MJUserConnectedAccountTypeEntityServer` validation + SSRF checks. |
| **Mandatory `TypeID`, multi-account `Label`, dropped legacy `Provider` column** | Implemented (`#7265`) | Schema backfill trigger, `trgUserConnectedAccount_ImmutableOwnership`, `UQ_UserConnectedAccount_ID_UserID`, `UQ_UserConnectedAccount_User_Type_Ext`. |
| **Polymorphic `MJ: User Connected Account Bindings` + fail-closed `EvaluateConnectedAccountAccess`** | Implemented (`#7265`) | Default-deny (`0` bindings = denied), Agent-precedence gate, strict `AllowedScopesJSON` intersection, Native DB RLS (`SENSITIVE_RLS_ENTITY_NAMES`, 27 entities). |
| **OAuth PKCE `S256` + `SameSite=Lax` `start-redirect` ticket + Secret flow (`/connect-secret`) & `DisconnectUserConnectedAccounts`** | Implemented (`#7262`, `#7265`) | HKDF-derived HMAC-SHA256 `state` + AES-256-GCM AEAD PKCE box, 60s launch tickets & cookie binding, authenticated `/complete`, DNS-pinned SSRF `SafeOAuthHttpsFetch`, `409 identity_mismatch`, and revoke-before-cleanup across all paths (`DisconnectUserConnectedAccounts` uses an atomic wrapping transaction on REST/Work Surface disconnects; entity `Save()`/`Delete()` revokes first and runs the same cleanup helpers without a wrapping transaction — deleting tokens/bindings/activities while disabling preferences). |
| **Redis replay store & distributed 35s refresh lease (`REDIS_URL` / `MJ_MULTI_INSTANCE`)** | Implemented (`#7262`, `#7265`) | Without `REDIS_URL`, nonce replay checks are single-process only; MJAPI refuses startup when `MJ_MULTI_INSTANCE=true` without `REDIS_URL` and warns otherwise (multi-replica deployments require `REDIS_URL` regardless). |
| **Delegated Mail, Calendar, Meeting & Work Surface enforcement (`SF-1`, `/v1.0/me`)** | Implemented (`#7262`, `#7265`) | `DefaultUserDelegatedOAuthTokenResolver`, `DefaultMeetingCredentialResolver`, `DefaultWorkSurfaceOAuthResolver`, `InspectBrokenDelegatedConnection` non-fallback. |
| **Explorer UI (`My Connected Accounts` app & `My Agents → Connected Accounts` tab)** | Implemented (`#7265`) | Role-split **`My Accounts`** (`+ Connect Account` 3-step wizard `ConnectAccountWizardComponent`, `Access & Bindings` 540px drawer `ConnectedAccountBindingsDrawerComponent`) + auth-gated **`Organization Connectors`** tab (`CanUserManageOrganizationConnectors`), and read-only co-agent safety boundary. |

---

## Companion Guides

- **[MemberJunction Unified Inbox Guide](UNIFIED_INBOX_GUIDE.md)** — Multi-channel inbox workspace, deterministic Front Door context, Personal Context Graph, pre-filtered semantic search, `BaseInboxMessageAction`, and the unbypassable entity-layer Agent Binding Guard.
- **[Extensible Inbox Triage & Automation Guide](INBOX_EXTENSIBLE_TRIAGE_GUIDE.md)** — Org safety ceilings, declarative provider actions, compiled `MJ: Inbox Rules`, and Conversational Coach.
- **[MemberJunction Chief of Staff Guide](CHIEF_OF_STAFF_GUIDE.md)** — Executive overview, `My Agents`, inbound channels, Field Suggestions, Work Surfaces, and rollout playbook.
- **[Notetaker, Transcript & Meeting Provider Architecture Guide](NOTETAKER_AND_TRANSCRIPT_ARCHITECTURE_GUIDE.md)** — How meeting providers and transcript sources consume per-user connected accounts before `OrgCredentialID`.
- **[Native Database Row-Level Security (RLS) Guide](NATIVE_RLS_GUIDE.md)** — SQL Server and PostgreSQL native RLS across `MJ: User Connected Accounts`, `Tokens`, and `Bindings`.
- **[Unified Permissions Guide](UNIFIED_PERMISSIONS_GUIDE.md)** — Authorizations, Entity Permissions / RLS, and per-record permissions across MemberJunction.

---

## Related Guides & Package References

- [User and Role Administration Guide](USER_AND_ROLE_ADMINISTRATION_GUIDE.md) — User identity and lifecycle
- [Unified Permissions Guide](UNIFIED_PERMISSIONS_GUIDE.md) — Access control for connected account actions
- [External Data Sources Guide](EXTERNAL_DATA_SOURCES_GUIDE.md) — Using user credentials against external systems
- [`packages/Credentials/Engine/README.md`](../packages/Credentials/Engine/README.md) — Credential storage and retrieval engine
- [`packages/Encryption/README.md`](../packages/Encryption/README.md) — At-rest encryption for OAuth tokens and secrets
