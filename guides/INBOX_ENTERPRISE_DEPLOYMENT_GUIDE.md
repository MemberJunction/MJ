# MemberJunction Unified Inbox — Enterprise Stage & Production Deployment Guide

> **Audience:** Corporate IT Administrators, Azure Entra ID Administrators, Platform / DevOps Engineers, and Security / Compliance Reviewers deploying MemberJunction **Unified Inbox** to Stage and Production (including Azure App Service, Azure Container Apps, AKS, Azure Front Door / Application Gateway, and VPN-isolated environments).
>
> **Companion guides:**
> - [Unified Inbox Architecture & Developer Guide](UNIFIED_INBOX_GUIDE.md)
> - [User Connected Accounts & OAuth Architecture Guide](USER_CONNECTED_ACCOUNTS_GUIDE.md)
> - [Extensible Inbox Triage & Governance Guide](INBOX_EXTENSIBLE_TRIAGE_GUIDE.md)
> - [Native Database Row-Level Security (RLS) Guide](NATIVE_RLS_GUIDE.md)

---

## 1. Executive Architecture & Day-1 Prerequisites

Unified Inbox connects to Microsoft 365 (Outlook Mail & Microsoft Teams), Gmail, Slack, and native MJ Collaboration Spaces using **per-user delegated OAuth 2.0 (PKCE `S256`)** stored encrypted in `MJ: User Connected Account Tokens` (`System`-only access, `AllowAllRowsAPI = 0`).

```mermaid
flowchart LR
  Browser["MJ Explorer<br/>(https://app.corp.example)"] -->|"GraphQL + Credentialed<br/>/oauth/connected-accounts/*"| Edge["Reverse Proxy / WAF<br/>(Front Door / App Gateway)"]
  Edge -->|"MJAPI_BASE_PATH<br/>(/ or /api)"| MJAPI["MJAPI Replica(s)<br/>@memberjunction/inbox-server"]
  MJAPI <-->|"OAuth State Nonce Replay<br/>+ 35s Token Refresh Lease"| Redis["Redis<br/>(Required when MJ_MULTI_INSTANCE=true)"]
  MJAPI <-->|"Atomic Outbox Claim<br/>+ Per-User App RLS"| DB["SQL Server / PostgreSQL"]
  MJAPI -->|"Outbound HTTPS :443 ONLY<br/>(No Inbound Webhooks Needed)"| Graph["Microsoft Entra ID &<br/>Microsoft Graph API"]
```

### Critical Deployment Facts (Verify Before Rollout)

1. **Zero Inbound Webhooks Required (VPN-Friendly Stage):** Unified Inbox uses **outbound incremental pull sync** (`Inbox.SyncAccount`) over HTTPS port `443` to `login.microsoftonline.com` and `graph.microsoft.com`. A Stage environment behind a corporate VPN or private firewall works with **zero inbound exposure** from Microsoft's servers and produces zero webhook error loops. (Optional MJ Comms webhooks at `/comms/inbound/msgraph/:credentialId` are separate and strictly opt-in.)
2. **Shipped Metadata Defaults Are Safe & Fail-Closed:** Core `MJ/metadata/` ships with **zero** demo triage rules, **zero** hardcoded demo domains (`morecheese.org` / `localhost`), `LocalJsonMultiSource` and `SharedMailbox` **disabled (`IsActive = 0`)**, `EnableAITriage = 0`, `AllowExternalAutoSend = 0`, `AllowInternalAutoSend = 0`, `RequireApprovalForExternal = 1`, and `UndoWindowSeconds = 10`.
3. **Zero External Vector DB Required Out of the Box:** Deployments with only the default built-in `SimpleVectorServiceProvider` automatically skip semantic vector indexing (with zero sync errors and zero embedding API calls) while full SQL keyword search works cleanly.
4. **Boot-Time Zero-Secret Preflight:** MJAPI automatically runs `RunInboxDeploymentPreflight()` at boot and logs a concise `[UnifiedInbox Preflight]` diagnostic summary covering secrets (8-hex HMAC fingerprints only — never raw values), exact Entra ID Redirect URI, Explorer CORS origins, `Microsoft Graph` provider settings, `InternalDomains`, Vector DB readiness, and Outbox health.

---

## 2. Azure Entra ID App Registration Walkthrough

### Step 1: Create the App Registration

1. Open **Microsoft Entra admin center** (`https://entra.microsoft.com`) → **Identity** → **Applications** → **App registrations** → **New registration**.
2. **Name:** e.g. `MemberJunction Unified Inbox (Stage)` / `MemberJunction Unified Inbox (Prod)` (use separate registrations per environment).
3. **Supported account types:**
   - **Recommended (Single-Tenant Enterprise):** *Accounts in this organizational directory only (`Single tenant`)*. Record the **Directory (tenant) ID** GUID and set `OAUTH_MICROSOFT365_TENANT_ID=<tenant-guid>`.
   - **Multi-Tenant (`common` / `organizations`):** Only choose this if users from multiple Entra ID tenants will connect accounts. **Mandatory:** you MUST also populate `MJ: Communication Providers.AllowedOAuthTenantIDs` (comma-separated GUID allowlist) on the `Microsoft Graph` row — MJ fails closed and rejects multi-tenant tokens when `AllowedOAuthTenantIDs` is empty.
4. **Redirect URI:**
   - **Platform:** Select **Web** (**NOT** *Single-page application (SPA)* — MJ redeems authorization codes server-side with PKCE `S256` plus the confidential client secret!).
   - **Exact URI Formula:** MJServer builds the callback URL via `ApiRoute('/oauth/connected-accounts/microsoft365/callback', { absolute: true })`.

> [!IMPORTANT]
> **`MJAPI_PUBLIC_URL` vs `MJAPI_BASE_PATH` Rule:** When `MJAPI_PUBLIC_URL` is set, `ApiRoute(subpath, { absolute: true })` appends `subpath` directly to `MJAPI_PUBLIC_URL` — it does **NOT** append `MJAPI_BASE_PATH` to `MJAPI_PUBLIC_URL`. Therefore, `MJAPI_PUBLIC_URL` must always be the **exact external base URL** (including any `/api` prefix) at which browsers and Entra ID reach MJAPI.

| Reverse Proxy Topology | `MJAPI_PUBLIC_URL` | `MJAPI_BASE_PATH` | Exact Entra ID **Web** Redirect URI |
|---|---|---|---|
| Dedicated API subdomain | `https://api.corp.example.com` | `/` *(or unset)* | `https://api.corp.example.com/oauth/connected-accounts/microsoft365/callback` |
| Path-preserving proxy (e.g. Front Door / CloudFront forwarding `/api/*` → `/api/*`) | `https://app.corp.example.com/api` | `/api` | `https://app.corp.example.com/api/oauth/connected-accounts/microsoft365/callback` |
| Path-stripping proxy (e.g. App Gateway rewriting `/api/*` → `/*`) | `https://app.corp.example.com/api` | `/` *(or unset)* | `https://app.corp.example.com/api/oauth/connected-accounts/microsoft365/callback` |
| Local developer machine | *(unset, port 4000)* | `/` | `http://localhost:4000/oauth/connected-accounts/microsoft365/callback` |

Confirm the exact computed URI at runtime from MJAPI's boot log line:
`[UnifiedInbox Preflight] ... urls.publicAndRedirect: Entra ID Web Redirect URI: https://...`

### Step 2: Provision Client Credentials (Secret & Rotation Hygiene)

1. Go to **Certificates & secrets** → **Client secrets** → **New client secret**.
2. Choose an enterprise expiry window (6–12 months) and set a calendar/Key Vault rotation alert **30 days before expiry**.
   - **Blast radius warning:** An expired client secret causes Entra token refreshes to return `invalid_client`, breaking token refresh org-wide for all connected users until rotated.
3. Copy the secret **Value** (not Secret ID) and store it in Azure Key Vault (mapped to `OAUTH_MICROSOFT365_CLIENT_SECRET`, or stored in an encrypted `MJ: Credentials` row named `OAuth - Microsoft 365` and linked via `MJ: User Connected Account Types.OrgAppCredentialID`).
   - *Note on Managed Identity / Certificates:* MJ's current delegated OAuth code exchange and refresh flow uses `client_id` + `client_secret` (`tokenAuthMethod: "body"`). Store the secret in Azure Key Vault and inject via Key Vault references on App Service / Container Apps / AKS CSI Driver; rotate secrets cleanly by creating a new secret in Entra ID, updating Key Vault + rolling MJAPI pods, and only then deleting the old secret in Entra ID.

### Step 3: Configure API Permissions & Admin Consent

1. Go to **API permissions** → **Add a permission** → **Microsoft Graph** → **Delegated permissions**.
2. Add the scopes for your target rollout tier from [Section 3 (Microsoft Graph Permissions Matrix)](#3-microsoft-graph-permissions-matrix).
3. Click **Grant admin consent for `<Your Organization>`**.
   - Most enterprise tenants restrict user consent; granting tenant-wide admin consent up front prevents `AADSTS65001` / `consent_required` errors for end users.
   - `ChannelMessage.Read.All` and `OnlineMeetingTranscript.Read.All` **always** require Admin Consent in Entra ID.

### Step 4: Enable Delegated OAuth in MemberJunction Database

On a fresh MJ install, `MJ: Communication Providers` (`Name = 'Microsoft Graph'`) ships locked down by default (`AllowUserDelegatedOAuth = 0`, `EnterpriseScopeMode = 'UtilityMailboxesOnly'`). Before users connect Outlook/Teams:

1. **Enable Microsoft 365 Connector:** Open **My Connected Accounts** → **Organization Connectors** (requires Owner or `"Connected Accounts: Manage Organization Connectors"` authorization) and toggle **Microsoft 365** (`IsEnabledForOrg = 1`).
2. **Update `MJ: Communication Providers` (`Name = 'Microsoft Graph'`):**
   - Set `AllowUserDelegatedOAuth = 1` (required for ALL delegated Outlook & Teams access).
   - Set `EnterpriseScopeMode = 'TenantWide'` (or `'SecurityGroupScoped'` for security-group-scoped rollouts) to enable personal Outlook mailboxes + Teams chats.
     - *Teams-only / Locked Mailboxes:* If IT intentionally leaves `EnterpriseScopeMode = 'UtilityMailboxesOnly'`, personal Outlook mail sync is blocked by policy while Microsoft Teams chats (`TeamsDelegatedChat`) and Teams avatars continue working cleanly via `SkipMailboxScopeCheck: true`.
   - If using multi-tenant authority (`common` / `organizations`), populate `AllowedOAuthTenantIDs` with your approved tenant GUID(s).

---

## 3. Complete Microsoft Graph Permissions Matrix

Every endpoint below is verified directly against `@memberjunction/inbox-server`, `@memberjunction/communication-ms-graph`, and `@memberjunction/server`.

### Delegated Permissions (Per-User OAuth 2.0 PKCE)

| Scope | Type | Rollout Tier | In `defaultScopes` | In Allowlist | Inbox Feature & Exact Graph Endpoints | Graceful Degradation if IT Withholds Scope |
|---|---|---|---|---|---|---|
| `openid`, `profile`, `email`, `offline_access` | Delegated | **Minimum Viable** | Yes | Yes | OAuth sign-in, ID token tenant verification, and background refresh token rotation (`/oauth2/v2.0/authorize`, `/token`). | **Required.** Cannot sign in or keep sessions alive without these. |
| `User.Read` | Delegated | **Minimum Viable** | Yes | Yes | Verified identity & tenant check (`GET /v1.0/me`, `GET /v1.0/organization?$select=id`). | **Required.** Connection verification fails without `User.Read`. |
| `Mail.Read` | Delegated | **Minimum Viable (Read-Only)** | Via `Mail.ReadWrite` | Yes | Sync messages, folders, attachments, and read-state delta (`GET /me/messages`, `/mailFolders`, `/attachments`, `POST /$batch`). | Cannot sync Outlook mail. |
| `Mail.ReadWrite` | Delegated | **Standard Interactive** | Yes | Yes | Mark read/unread, archive, move folders, create/edit drafts, categories/source tags, email reactions (`PATCH /messages/{id}`, `POST /move`, `DELETE`, `POST /messages`). | Read-only inbox only; mark-read write-back, archive, move, drafts, and tagging fail with `Reauth Required`. |
| `Mail.Send` | Delegated | **Standard Interactive** | **No** *(wizard opt-in)* | Yes | Send new emails, replies, reply-all, forwards (`POST /messages/{id}/send`, `createReply`, `createReplyAll`, `createForward`, `/sendMail`). | Users can read/triage mail and save drafts, but outbound email sends return `Reauth Required` until user/admin grants `Mail.Send`. |
| `User.ReadBasic.All` | Delegated | **Standard Interactive** | Yes | Yes | Colleague display photos (`GET /users/{id}/photo/$value`). | **Degrades cleanly:** Inbox negatively caches HTTP `403` responses (avoiding Graph throttling) and renders crisp initials avatars instead of photos. |
| `Chat.Read` | Delegated | **Standard Interactive (Teams)** | **No** *(wizard opt-in)* | Yes | Sync 1:1 & group Teams chats, chat members, messages, and inline hosted images (`GET /me/chats`, `/members`, `/messages`, `/hostedContents/{id}/$value`). | Teams channel cannot sync; Outlook email continues normally. |
| `ChatMessage.Send` | Delegated | **Standard Interactive (Teams)** | **No** *(wizard opt-in)* | Yes | Send Teams chat replies and toggle Teams message reactions (`POST /me/chats/{id}/messages`, `/setReaction`, `/unsetReaction`). | Teams chats remain read-only; replying shows clear prompt to grant `ChatMessage.Send`. |
| `Chat.ReadWrite` | Delegated | **Full-Featured (Teams)** | **No** *(wizard opt-in)* | Yes | Two-way Teams read/unread sync back to Microsoft Teams (`POST /chats/{id}/markChatReadForUser`, `markChatUnreadForUser`). | **Degrades cleanly:** Reading & replying in Teams still work; marking read inside MJ updates MJ state locally without syncing read receipts back to Teams. |
| `Mail.ReadWrite.Shared` | Delegated | **Full-Featured (Shared Mailboxes)** | **No** *(wizard opt-in)* | Yes | Delegated access to Exchange shared mailboxes the user has Full Access on (`GET /users/{shared}/messages`). | Personal mailbox & Teams unaffected; delegated shared mailboxes unavailable. |
| `Mail.Send.Shared` | Delegated | **Full-Featured (Shared Mailboxes)** | **No** *(wizard opt-in)* | Yes | Send replies from delegated shared mailboxes (requires Exchange *Send As* / *Send on Behalf*). | Shared mailbox remains read-only. |
| `Calendars.Read` / `Calendars.ReadWrite` | Delegated | **Full-Featured (Calendar)** | Yes (`ReadWrite`) | Yes | Calendar views & meeting invite RSVP actions (`calendarView`, `events`, `events/delta`). | Calendar RSVP features disabled; email & Teams unaffected. |
| `Files.Read.All` | Delegated | **Standard Interactive (Inline Previews)** | **Yes** | **Yes** | Direct inline preview & Office-to-PDF conversion of OneDrive and SharePoint files shared inside Outlook emails and Teams chats (`GET /shares/u!{encoded}/driveItem/content`, `?format=pdf`, `/thumbnails`). Requires `Files.Read.All` (not `Files.Read`) because shared Teams/SharePoint files reside outside the signed-in user's personal OneDrive. | **Degrades cleanly:** On HTTP `401`/`403`, Inbox surfaces an explicit reconnect/admin-consent notice citing `Files.Read.All` and falls back to opening the authenticated SharePoint/OneDrive web link in a new browser tab. |

> [!TIP]
> **Opt-In Scopes (`Mail.Send`, `Chat.Read`, `ChatMessage.Send`, `Chat.ReadWrite`) vs Default `Files.Read.All`:** By default, `metadata/user-connected-account-types/.user-connected-account-types.json` ships `defaultScopes` with `User.ReadBasic.All`, `Mail.ReadWrite`, `Calendars.ReadWrite`, and `Files.Read.All` (so OneDrive/SharePoint inline previews work out of the box once Entra Admin Consent is granted, while outbound send and Teams scopes remain opt-in). Users can check **Mail (Send)** and **Teams Chats** in the **Connect Account Wizard**, OR admins can update `OAuthConfigJSON.defaultScopes` on `MJ: User Connected Account Types` (`Code = 'microsoft365'`) so all employees request them automatically on first connect.

### Application Permissions (Optional App-Only `SharedMailbox` Driver)

> [!WARNING]
> The `SharedMailbox` channel type ships **`IsActive = 0`** and is intended for opt-in shared-mailbox workflows (`support@`, `billing@`). If you enable app-only `SharedMailbox` via an `MJ: Credentials` client-credentials app (`Mail.ReadWrite` + `Mail.Send` **Application** permissions):
> - **NEVER leave Application `Mail.ReadWrite` / `Mail.Send` unscoped tenant-wide.** Always restrict the Entra Enterprise Application strictly to specific shared mailboxes using **Exchange Online RBAC for Applications** (`New-ManagementScope` + `New-ServicePrincipal` + `New-ManagementRoleAssignment`) before production go-live.
> - Prefer **delegated shared mailbox access** (`Mail.ReadWrite.Shared` / `Mail.Send.Shared`) when users already hold Exchange shared-mailbox permissions.

---

## 3b. Google Workspace & Google Chat Setup (Opt-In)

Unified Inbox supports **Gmail** (`GmailOAuth`) and **Google Chat** (`GoogleChat`) through the same **Google** Connected Account (`MJ: User Connected Account Types.Code = 'google'`). Because the Google Chat REST API v1 (`https://chat.googleapis.com/v1`) requires a **Google Workspace** domain with the Google Chat API enabled (personal `@gmail.com` accounts are not supported by Google), **Google Chat ships disabled by default at the organization level** (gated fail-closed on runtime `MJ: Application Settings` key `Inbox.GoogleChatEnabled` with `ApplicationID IS NULL`, so release metadata syncs never reset an organization's choice).

### Step 1: Enable the Google Chat API in Google Cloud Console

1. Open [Google Cloud Console](https://console.cloud.google.com/) in the project hosting your `OAUTH_GOOGLE_CLIENT_ID` / `OAUTH_GOOGLE_CLIENT_SECRET` OAuth client.
2. Navigate to **APIs & Services → Library**, search for **Google Chat API** (`chat.googleapis.com`), and click **Enable**.
3. Open **APIs & Services → Enabled APIs → Google Chat API → Configuration** and configure the Chat app metadata (App name, avatar URL, description, and visibility within your Google Workspace domain). Even when using user-delegated OAuth only (no incoming webhooks), Google requires the Chat API Configuration screen to be saved once per project.
4. Confirm your **OAuth consent screen** is set to **Internal** (recommended for Google Workspace orgs) or verified for External Workspace domains, and add the Google Chat scopes below under **Data Access / Scopes**.

### Step 2: Google Chat Delegated OAuth Scopes

All Google Chat scopes are declared in `MJ: User Connected Account Types` (`Code = 'google'`) under `availableScopes` (and intentionally omitted from `defaultScopes` so personal `@gmail.com` users connecting Gmail are unaffected):

| Scope | Required For | Graceful Degradation if Withheld |
|---|---|---|
| `https://www.googleapis.com/auth/chat.spaces.readonly` | Listing Google Chat Spaces, Group Chats, and 1:1 Direct Messages (`spaces.list`, `spaces.get`) | Connected Accounts & Channels displays a Missing Scopes callout with 1-click **Reconnect**; Gmail is unaffected. |
| `https://www.googleapis.com/auth/chat.messages` *(or `chat.messages.readonly` for read-only)* | Reading messages & threaded replies (`spaces.messages.list`) and posting new messages/replies (`spaces.messages.create`) | Read-only mode when only `chat.messages.readonly` is granted; surfaces Reconnect guidance when missing. |
| `https://www.googleapis.com/auth/chat.messages.create` | Sending new posts and threaded replies (`spaces.messages.create`) if using split read/write scopes | Outbound sends fail with clear missing-scope guidance. |
| `https://www.googleapis.com/auth/chat.messages.reactions` | Adding and removing full Unicode emoji reactions (`spaces.messages.reactions.create`, `.list`, `.delete`) | Reaction toggles report missing reaction scope; reading & replying continue unaffected. |
| `https://www.googleapis.com/auth/chat.memberships.readonly` | Resolving Space/Group Chat/DM member rosters, display names, and external audience classification (`spaces.members.list`) | Falls back gracefully to message sender display names and space-level fallback audience addresses. |

### Step 3: Turn On Google Chat at the Organization Level

1. Sign in to MJ Explorer as an organization **Owner** (or a user holding the `"Connected Accounts: Manage Organization Connectors"` authorization).
2. Open **My Connected Accounts → Organization Connectors**.
3. Ensure the **Google** connector is **Enabled** (`IsEnabledForOrg = 1`) and configured (`OAUTH_GOOGLE_CLIENT_ID` / `OAUTH_GOOGLE_CLIENT_SECRET`, or an encrypted `OAuth - Google` `MJ: Credentials` record).
4. Inside the **Google** connector card under **Unified Inbox Channels**, switch **Google Chat** to **Enabled** (persists runtime-only `MJ: Application Settings` row `Name = 'Inbox.GoogleChatEnabled'`, `ApplicationID IS NULL`, `Value = 'true'` via `POST /oauth/connected-accounts/google/inbox-channels/:channelTypeId/org-enabled` so subsequent metadata syncs never reset the organization setting).
5. Users connecting or reconnecting their Google Workspace account will now automatically see **Google Chat** alongside **Gmail** in the Connect Account wizard (with Google Chat OAuth scopes pre-selected when connecting from Unified Inbox) and in Unified Inbox's **Connected Accounts & Channels** dialog (starting in explicit opt-in space selection mode with `channel-threaded` Space rendering).

> [!NOTE]
> **Sync, Governance & Org-Disable Semantics:**
> - **Poll & Deletion:** Google Chat REST API v1's `spaces.messages.list` filters incrementally by `createTime` (`DeletionSemantics: 'ProbeConfirmed'`, `EditableMessages: false`).
> - **External Audience & DLP:** Spaces with `externalUserAllowed: true`, cross-domain `domainId` members, consumer `@gmail.com` guests (missing `domainId`), or unverified/failed rosters fail closed — triggering Tier-0 prompt-injection sanitization on inbound messages and `RequireExternalSendConfirm` guardrails on outbound replies.
> - **Settings Access & Disabling:** The Connected Accounts UI toggle enforces Owner / `"Connected Accounts: Manage Organization Connectors"` authorization (`POST /oauth/connected-accounts/google/inbox-channels/:channelTypeId/org-enabled`). Note that `MJ: Application Settings` itself also grants write access to `Developer` and `Integration` roles in baseline MJ entity permissions. Turning `Inbox.GoogleChatEnabled` off immediately stops discovery, syncing, and outbound dispatch while preserving already-synced historical threads read-only until normal retention cleanup.

> [!NOTE]
> **Personal `@gmail.com` Accounts:** If a user attempts to use Google Chat on a personal `@gmail.com` or `@googlemail.com` account, `GoogleChatInboxProvider` detects the limitation cleanly and surfaces an actionable notice explaining that Google Chat requires a Google Workspace domain account while keeping their Gmail inbox completely unaffected.

---

## 4. Environment Variables & Azure Key Vault Mapping

All secrets should be stored in **Azure Key Vault** (or AWS Secrets Manager / Kubernetes Sealed Secrets) and injected as environment variables into MJAPI. **Never** bake secrets into Docker images or commit them to Git.

| Environment Variable | Required? | Recommended Key Vault Secret Name | Stage Value Example | Prod Value Example | Multi-Replica Rule | Notes & Failure Mode if Missing/Wrong |
|---|---|---|---|---|---|---|
| `INBOX_HMAC_SECRET` | **Required** | `mj-inbox-hmac-secret` | `openssl rand -hex 32` *(64 hex chars)* | Separate `openssl rand -hex 32` | **Identical across ALL replicas** | Signs `CanonicalDigest`, `AudienceHash`, and `TextQuoteAnchor` HMACs. **Missing:** Inbox fails closed and `InboxOutboxDispatcher` is NOT started (boot logs explicit error). **Do NOT reuse** `MJ_OAUTH_STATE_HMAC_SECRET`. Treat as **long-lived** (changing it invalidates existing `AudienceHash` and text-quote anchors). |
| `MJ_OAUTH_STATE_HMAC_SECRET` | **Required** *(Stage/Prod)* | `mj-oauth-state-hmac-secret` | `openssl rand -hex 32` *(>=32 chars)* | Separate `openssl rand -hex 32` | **Identical across ALL replicas** | HKDF master key sealing stateless OAuth `state`, PKCE boxes, launch tickets, and browser-binding cookies. Enforces `>=32 chars` in prod/non-loopback/multi-instance. |
| `MJ_BASE_ENCRYPTION_KEY` | **Required** *(if using env encryption key source)* | `mj-base-encryption-key` | 32-byte base64 (`openssl rand -base64 32`) | Separate 32-byte base64 | **Identical across ALL replicas** | Backs MJ field encryption (`MJ: Encryption Keys`) and PII pseudonymization. If missing or changed, encrypted `MJ: User Connected Account Tokens` become unreadable. |
| `OAUTH_MICROSOFT365_CLIENT_ID` | **Required** *(unless `OrgAppCredentialID` used)* | `mj-oauth-m365-client-id` | Stage Entra App Client ID | Prod Entra App Client ID | Identical | App Registration Application (client) ID. |
| `OAUTH_MICROSOFT365_CLIENT_SECRET` | **Required** *(unless `OrgAppCredentialID` used)* | `mj-oauth-m365-client-secret` | Stage Entra Client Secret | Prod Entra Client Secret | Identical | Confidential Web client secret. Rotate before expiry to avoid org-wide `invalid_client` outage. |
| `OAUTH_MICROSOFT365_TENANT_ID` | **Recommended** | `mj-oauth-m365-tenant-id` | `<your-entra-tenant-guid>` | `<your-entra-tenant-guid>` | Identical | Single-tenant GUID. Defaults to `common` if unset (which requires `AllowedOAuthTenantIDs` on `Microsoft Graph` provider). |
| `MJAPI_PUBLIC_URL` | **Required** | *(Config / App Setting)* | `https://stage.corp.example.com/api` | `https://app.corp.example.com/api` | Identical | External HTTPS URL reaching MJAPI (include path prefix if behind `/api`). If unset, `ApiRoute(..., { absolute: true })` falls back to `baseUrl:graphqlPort + MJAPI_BASE_PATH` (e.g. `http://localhost:4000/...`), causing `AADSTS50011` redirect URI mismatches in Stage/Prod. |
| `MJAPI_BASE_PATH` | Conditional | *(Config / App Setting)* | `/api` *(if proxy preserves prefix)* or `/` | `/api` or `/` | Identical | Mount prefix for Express routes via `ApiRoute()`. Set to `/api` only when reverse proxy forwards `/api/*` without stripping. |
| `MJ_EXPLORER_URL` | **Required** *(Stage/Prod)* | *(Config / App Setting)* | `https://stage.corp.example.com` | `https://app.corp.example.com` | Identical | **Critical:** Populates strict credentialed CORS & `postMessage` origin allowlist for `/oauth/connected-accounts/*`. Wildcard `cors.allowedOrigins: ['*']` is deliberately ignored in prod — omitting `MJ_EXPLORER_URL` causes HTTP `403` on Connect Account! |
| `INBOX_INTERNAL_DOMAINS` | **Recommended** | *(Config / App Setting)* | `northstar.example,memberjunction.com` | `northstar.example,memberjunction.com` | Identical | Comma-separated or JSON array of corporate email domains (supports `*.domain.tld`). Prevents false amber `External` badges on colleagues across sister domains or `*.onmicrosoft.com` UPNs. |
| `NODE_ENV` | **Required** | *(Config / App Setting)* | `production` | `production` | Identical | Enforces `Secure` OAuth cookies, `>=32`-char OAuth HMAC secrets, and production preflight checks. |
| `MJ_MULTI_INSTANCE` | Required when `replicas > 1` | *(Config / App Setting)* | `false` *(1 pod)* or `true` | `true` | Identical | Enables cluster-safety enforcement (requires `REDIS_URL` at boot). |
| `REDIS_URL` | **Required when `MJ_MULTI_INSTANCE=true`** | `mj-redis-url` | `rediss://:pass@stage-redis:6380` | `rediss://:pass@prod-redis:6380` | Identical | Powers cluster-wide OAuth nonce replay protection and 35-second distributed OAuth token refresh leases (preventing rotating refresh-token races across pods). |
| `MJ_INBOX_VECTOR_DB_CLASS_KEY` | Optional | *(Config / App Setting)* | *(unset for SQL keyword search)* | `PgVectorColocated` / `PineconeDatabase` / `QdrantDatabase` | Identical | Pin a specific writable pre-filtering Vector DB class key when multiple Vector DB rows exist. |
| `VECTOR_DB_API_KEY__<CLASSKEY>` / `PINECONE_API_KEY` | Optional | `mj-vector-db-api-key` | *(optional)* | Remote Vector DB API key | Identical | Only needed for external vector services (Pinecone, Qdrant). Not needed for colocated DB vectors or SQL keyword search. |
| `AI_VENDOR_API_KEY__<DRIVER>` | Optional | `mj-ai-vendor-key-...` | *(optional)* | Vendor key | Identical | **Data Residency Note:** If BOTH a writable Vector DB AND an active Embeddings model key are present, PII-scrubbed message text is embedded on sync. |
| `MJ_MOCK_COMM_DIR` | **MUST BE UNSET** | *(Never set in Stage/Prod)* | *(unset)* | *(unset)* | Unset | Dev/test fixture directory only. Setting this in Stage/Prod triggers an `[ERROR]` in startup preflight. |

### Generating Secrets Safely (Never Reuse Across Roles)

```bash
# Generate 3 distinct 256-bit secrets (64 hex chars / 32 bytes base64)
INBOX_HMAC_SECRET=$(openssl rand -hex 32)
MJ_OAUTH_STATE_HMAC_SECRET=$(openssl rand -hex 32)
MJ_BASE_ENCRYPTION_KEY=$(openssl rand -base64 32)
```

On startup, MJAPI logs an **8-hex HMAC fingerprint** (`fp=a1b2c3d4`) for each secret. Compare fingerprints across replicas to verify identical Key Vault injection without ever exposing a single byte of secret material.

---

## 5. Organization `InternalDomains` & The Amber `External` Badge

### What Is the Amber `External` Badge?

The amber **`External`** pill shown on Inbox threads and messages is a **built-in governance and Data Loss Prevention (DLP) indicator**, **NOT** a user tag. It renders directly from `MJ: Inbox Threads.IsExternalAudience` and controls:
- Visual warning pill in the thread list and thread header.
- Human **External Send Confirmation** prompts (when `ConfigJSON.RequireExternalSendConfirm = true`).
- Agent **External Auto-Send / Approval** guardrails (`AllowExternalAutoSend`, `RequireApprovalForExternal`).
- External remote image blocking and DLP promotion warnings.

### Configuring `InternalDomains` on Day 1

Unified Inbox builds the **Organization baseline `InternalDomains`** as the validated union of three IT-controlled sources:

1. **Environment Variable (Highest Deploy-Time Ergonomics):**
   ```bash
   INBOX_INTERNAL_DOMAINS="northstar.example,memberjunction.com"
   ```
   Supports comma/semicolon/whitespace separation, JSON arrays, exact domains (`northstar.example`), and explicit subdomain wildcards (`*.northstar.example`).
2. **`MJ: Application Settings` (Owner-Editable, Audited by Record Changes):**
   Create or update a global row (`ApplicationID = NULL`) with `Name = 'Inbox.InternalDomains'` and `Value = 'northstar.example,memberjunction.com'` (or JSON `["northstar.example","memberjunction.com"]`).
3. **Organization Governance Policy (`MJ: Inbox Governance Policies`):**
   Edit `Organization Default Policy` (`ScopeLevel = 'Organization'`) → `ConfigJSON`:
   ```json
   {
     "InternalDomains": ["northstar.example", "memberjunction.com"],
     "RequireExternalSendConfirm": true
   }
   ```

### Security & Self-Healing Rules

- **Strict Validation:** Consumer/ISP domains (`gmail.com`, `outlook.com`, `hotmail.com`, `yahoo.com`, `icloud.com`, `comcast.net`, `att.net`, `web.de`, etc.), bare `*`, single-label TLDs (`com`), and public suffixes (`co.uk`, `onmicrosoft.com`) are rejected automatically.
- **Monotonic Narrowing:** Department, Role, or User policies can only **narrow** (intersect) `InternalDomains` (e.g., Legal setting `InternalDomains: []` to treat all recipients as external). When a lower tier explicitly narrows `InternalDomains`, `InternalDomainsLockedByLowerTier` prevents account-domain inference from ever re-widening it.
- **Single-Domain Inference & Why Explicit Config Matters:** When Organization `InternalDomains` is unset (and not locked by a lower tier), Inbox infers the connected mailbox's own non-consumer domain (excluding all consumer/ISP domains in `CONSUMER_EMAIL_DOMAINS`). However, **multi-domain enterprises** (e.g. `northstar.example` + `memberjunction.com`) or tenants whose Entra UPN differs from their SMTP domain (`user@corp.onmicrosoft.com`) **must** configure `INBOX_INTERNAL_DOMAINS` / `Inbox.InternalDomains` so colleagues are never flagged `External`.
- **Automatic Self-Healing of Stale Threads:** When you configure or update `InternalDomains`, existing email threads heal automatically both on incremental/full sync AND lazily when a user opens a thread (`InboxService.GetThread`), clearing stale `External` badges cleanly while keeping genuinely external threads flagged. Queued/approved sends created before a domain update also dispatch cleanly under the strict de-escalation `AudienceHash` check (never allowing address changes or internal→external escalation).

---

## 6. Vector Database & Semantic Search Setup

Unified Inbox enforces **mandatory native pre-filtering** (`OwnerUserID` / authorized `AccountID` pushdown **before** `topK`) and stores **strictly zero-prose routing metadata** in vector records.

| Deployment Option | Vector DB ClassKey | External Infra? | Inbox Search Mode | Notes |
|---|---|---|---|---|
| **Built-In Default (Recommended Day-1 Baseline)** | `SimpleVectorServiceProvider` *(seeded default)* | None | **SQL Keyword Search** | `SimpleVectorServiceProvider` is read-only (`IsReadOnly = true`) and keyed by `EntityDocumentID` (cannot honor `OwnerUserID`/`AccountID` pre-filters). Inbox automatically detects this, logs a single `INFO` notice, skips vector indexing with **zero errors**, burns **zero** embedding tokens, and keeps full SQL keyword search active. |
| **Colocated PostgreSQL (`pgvector`)** | `PgVectorColocated` | None *(uses MJ Postgres DB + `pgvector` extension)* | **Hybrid SQL + Semantic** | Writable & pre-filtered inside your own PostgreSQL database. Inbox wires the colocated host per operation (never pinning stale request connections). |
| **Colocated SQL Server 2025+** | `SQLServerVectorDatabase` | None *(uses MJ SQL Server 2025 DB)* | **Hybrid SQL + Semantic** | Writable & pre-filtered inside SQL Server 2025 (`VECTOR` type). Requires SQL Server major version `>= 17` (2025). |
| **External Vector DB (Pinecone / Qdrant)** | `PineconeDatabase` / `QdrantDatabase` | Managed SaaS or Self-Hosted | **Hybrid SQL + Semantic** | Set `VECTOR_DB_API_KEY__<CLASSKEY>` (or `PINECONE_API_KEY`) and optionally `MJ_INBOX_VECTOR_DB_CLASS_KEY`. |

> [!WARNING]
> **Data Residency & DPA Disclosure:** Whenever **both** a writable pre-filtering Vector DB **and** an active `MJ: AI Models` (`AIModelType = 'Embeddings'`) provider with a configured `AI_VENDOR_API_KEY__*` are present, Inbox automatically sends **PII-scrubbed** (`Redact` mode) subject and body text to that embeddings provider during sync — even if `EnableAITriage = false`. Startup preflight emits an explicit `[WARN] search.vectorStore` naming the exact Vector DB and embeddings vendor so IT/Security can verify DPA and data-residency compliance. Use a local embeddings driver or leave writable Vector DBs unconfigured if you require zero external text egress.

---

## 7. Enterprise Stage & Production Setup Checklist

### 7.1 Database Bootstrapping & RLS

Run in order against your target Stage or Production database (SQL Server or PostgreSQL — all Unified Inbox migrations ship with verified dual-DB parity):

```bash
# 1. Apply schema, stored procedures (spInboxClaimMessageForSend / spInboxCancelMessageByState / spInbox*AccountSyncLease), and grants
mj migrate

# 2. Push declarative metadata (channel types, fail-closed org policy, RLS filters, permissions, settings)
mj sync push

# 3. Reconcile native database RLS policies (when rlsEnforcement.mode != 'off')
mj rls reconcile
```

> [!NOTE]
> **Honest Compliance & Security Posture (Verify Against Your Security Review):**
> - **Row-Level Security:** All `MJ: Inbox *` entities enforce strict per-user **application-layer RLS** via `MJ: Row Level Security Filters` (`.inbox-rls-filters.json`) and entity permissions (`.inbox-entity-permissions.json`, denying `Developer`/`Integration` roles). However, `MJ: Inbox *` tables are **not yet** included in the default native database `SENSITIVE_RLS_ENTITY_NAMES` list in `rlsEnforcementDriver.ts`. Restrict direct SQL / BI logins and ad-hoc query roles from querying `InboxThread` / `InboxMessage` directly until native DB RLS coverage for Inbox ships in a follow-up release.
> - **Body Encryption & Retention:** Message bodies (`BodyPlainText`, `BodyHTML`) are stored in standard relational columns protected by your database's transparent encryption at rest (TDE / Azure SQL / Azure Postgres disk encryption) — **not** MJ column-level field encryption. `BodyRetentionDays` (default `90`) is persisted in governance policies but does **not** yet run an automated purge sweeper.

### 7.2 Reverse Proxy, WAF, Cookies & CSP

- **Credentialed CORS (`MJ_EXPLORER_URL`):** Set `MJ_EXPLORER_URL=https://<your-explorer-host>` (and/or list explicit origins in `cors.allowedOrigins`). Never rely on `['*']` in Stage/Prod.
- **Forwarded Headers:** Ensure Azure Front Door / Application Gateway / NGINX passes `X-Forwarded-Proto: https` (MJ also forces `Secure` cookies whenever `NODE_ENV=production` or the redirect URI is `https://`).
- **Express `trust proxy`:** MJServer does not set `app.set('trust proxy', ...)` by default; if you rely on per-client-IP rate limiting behind a corporate load balancer, configure `trust proxy` via a thin server middleware (otherwise rate limits key on the ingress proxy IP).
- **Email HTML Rendering Sandbox:** Unified Inbox renders email HTML strictly inside `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer">` with `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;">` (no scripts, no same-origin access). Allow `blob:` and `data:` in your outer Explorer CSP `frame-src` / `img-src` if you enforce a strict corporate CSP header on Explorer.
- **Outbound Firewall Egress Allowlist:**
  - `https://login.microsoftonline.com:443` (OAuth authorize, code exchange, token refresh)
  - `https://graph.microsoft.com:443` (Outlook mail, folders, attachments, avatars, Teams chats)
  - Optional: configured Embeddings / LLM / external Vector DB endpoints only if enabled.

### 7.3 Multi-Replica Safety Matrix (`MJ_MULTI_INSTANCE=true`)

| Mechanism | Cluster-Safe Across Pods? | Backing Mechanism |
|---|---|---|
| OAuth state & PKCE verification | **Yes** | Stateless HKDF/AES-256-GCM sealed tokens (`MJ_OAUTH_STATE_HMAC_SECRET`) + Redis nonce replay store (`REDIS_URL`). |
| Delegated OAuth refresh-token rotation | **Yes** | 35-second Redis distributed refresh lease (`REDIS_URL`) prevents concurrent pods from invalidating rotating refresh tokens. |
| Outbox send claim & cancel | **Yes** | Atomic database stored procedures (`spInboxClaimMessageForSend`, `spInboxCancelMessageByState`). |
| Account background & foreground sync lease & fenced bookkeeping | **Yes** | Ten guarded static stored procedures (`spInboxAcquireAccountSyncLease`, `spInboxRenewAccountSyncLease`, `spInboxReleaseAccountSyncLease`, `spInboxAssertAccountSyncLeaseHeld`, `spInboxCommitAccountSyncBookkeeping`, `spInboxClaimReauthNotificationDelivery`, `spInboxAssertReauthClaimHeld`, `spInboxMarkReauthNotificationDelivered`, `spInboxResetAccountAfterReconnect`, `spInboxUpdateAccountSyncConfig`) plus `TR_InboxAccount_GuardOperationalUpdate` with `LOCK_TIMEOUT` + row-lock fencing, transactional write guards, and ACID claim-fenced reauth notification commits shared by background workers and foreground `Inbox.SyncAccount`. |
| Graceful rolling-deploy shutdown | **Yes** | `InboxOutboxDispatcher.Stop()` drains any in-flight sweep (up to 10s) via `ShutdownRegistry` before pod exit. |
| `MaxAutoSendsPerHour` agent rate cap | **Per-pod** *(N× across N pods)* | Leave `AllowExternalAutoSend = 0` / `AllowInternalAutoSend = 0` (shipped defaults) or account for replica count when setting hourly caps. |
| Read-state local push debounce & avatar LRU cache | **Per-pod** | Benign; worst case is a brief read-state UI flicker or one extra avatar cache fill per pod. |

### 7.4 Governance, Scheduled Jobs & Production Hygiene

- Confirm `MJ_MOCK_COMM_DIR` is **unset** and `LocalJsonMultiSource` channel type has `IsActive = 0`.
- Keep `SharedMailbox` `IsActive = 0` unless explicitly configured with Exchange RBAC for Applications.
- Confirm `Organization Default Policy` reflects your organization's AI and outbound stance (`EnableAITriage`, `RequireExternalSendConfirm`, `UndoWindowSeconds`, `InternalDomains`).
- **Scheduled Background Sync (`Unified Inbox Background Sync`):** Ships `Status = 'Active'` by default (`CronExpression = '0 * * * * *'`, `ConcurrencyMode = 'Skip'`), running background sync automatically for all active inbound-capable Unified Inbox accounts (**Outlook, Shared Mailboxes, Teams, Gmail, MJ Collaboration, and Agent Inboxes**; Slack remains excluded until inbound Slack sync is implemented). Flip `Status` to `'Disabled'` as the single org-wide switch if you want to disable background sync. Configure org cadence via `Inbox.BackgroundSyncDefaultIntervalMinutes` (default `5`), `Inbox.BackgroundSyncMinIntervalMinutes` (default `1`), and `Inbox.BackgroundSyncAllowUserOverride` (default `true`).
- **`MJ_SERVER_ROLE` Isolation:** Only replicas running `MJ_SERVER_ROLE=all` or `MJ_SERVER_ROLE=worker` start `ScheduledJobsService` and execute `Unified Inbox Background Sync`; keep stateless API pods at `MJ_SERVER_ROLE=api`.
- **Coexistence with `Work Surface Poll`:** Optional scheduled jobs (`Connected Account Expiry and Remediation Watch`, `Work Surface Poll`) ship `Status = 'Disabled'`. When `Work Surface Poll` is enabled alongside active `Unified Inbox Background Sync`, `Work Surface Poll` (`SkipInboxCoveredSurfaces: true` by default) evaluates per-account coverage across every active `MJ: User Connected Accounts` connection (failing closed to preserve fallback polling if inventory lookups fail or bindings are unbound), ranks candidate users by their oldest uncovered surface before applying `MaxUsersPerRun`, and skips `MicrosoftMail`, `Gmail`, and `TeamsChat` only when every active connection is affirmatively covered — keeping `Work Surface Poll` focused on **Calendars (`MicrosoftCalendar`, `GoogleCalendar`), `Slack`, `GoogleChat`**, and any uncovered connections.

---

## 8. Day-1 Smoke Test & Troubleshooting Matrix

### 10-Minute Day-1 Smoke Test

1. **Check Boot Preflight Log:** Start MJAPI and verify `[UnifiedInbox Preflight]` reports `0 error(s)` and prints the exact Entra ID Web Redirect URI + matching 8-hex secret fingerprints across all replicas.
2. **Connect Microsoft 365 Account:** Sign in to MJ Explorer as a pilot user → **My Connected Accounts** → **Connect Microsoft 365** → select **Mail (Read, Draft & Organize)**, **Mail (Send)**, and **Teams Chats** → verify popup completes cleanly and status shows **Connected**.
3. **Sync & Verify Internal vs External Classification:** Open **Unified Inbox** → click **Refresh**:
   - Confirm **zero** red error banners (including on `SimpleVectorServiceProvider`-only deployments).
   - Open an internal colleague email → confirm **no** amber `External` badge appears.
   - Open an outside vendor email → confirm the amber `External` badge **does** appear.
4. **Verify Outbound Undo & Send:** Send a test email to yourself → verify the 10-second Undo bar appears, test **Undo** once (cancels cleanly), then send again and confirm delivery in Outlook Sent Items.
5. **Verify Teams Chat (If Enabled):** Confirm Teams chats load, inline images render, and sending a reply works (even if `EnterpriseScopeMode = 'UtilityMailboxesOnly'`).
6. **Verify Multi-User RLS Isolation:** Sign in as a second non-Owner user and verify zero threads, messages, or accounts from User 1 are visible.

### Troubleshooting Matrix

| Symptom / Error | Root Cause | Exact Fix |
|---|---|---|
| `AADSTS50011: The redirect URI specified in the request does not match` | Entra ID Web Redirect URI does not match `ApiRoute('/oauth/connected-accounts/microsoft365/callback', { absolute: true })` (often `/api` duplicated or missing, or registered under SPA instead of Web). | Check `[UnifiedInbox Preflight] urls.publicAndRedirect` log line and register that **exact** URL under **Web** platform in Entra ID. Ensure `MJAPI_PUBLIC_URL` already includes `/api` when behind a `/api` proxy. |
| `HTTP 403` / CORS error when clicking **Connect Microsoft 365** | `MJ_EXPLORER_URL` (and explicit `cors.allowedOrigins`) unset in Stage/Prod; wildcard `['*']` is ignored for credentialed OAuth routes. | Set `MJ_EXPLORER_URL=https://<your-explorer-host>` on all MJAPI replicas and restart. |
| `HTTP 400/401/403` `Reauth Required` on Outlook sync or send | Either (a) `MJ: Communication Providers` (`Microsoft Graph`) has `AllowUserDelegatedOAuth = 0` or `EnterpriseScopeMode = 'UtilityMailboxesOnly'`, (b) `AllowedOAuthTenantIDs` is empty with `defaultTenantId = 'common'`, or (c) user didn't grant `Mail.Send` / admin consent is pending. | Verify `AllowUserDelegatedOAuth = 1` and `EnterpriseScopeMode = 'TenantWide'` (or `'SecurityGroupScoped'`); set `OAUTH_MICROSOFT365_TENANT_ID=<tenant-guid>`; grant Admin Consent in Entra ID and reconnect in **My Connected Accounts**. |
| Teams sync fails with `Reauth Required` while Outlook works | `Chat.Read` (or `ChatMessage.Send` for replies) was not requested during connect (not in default `defaultScopes`). | Reconnect Microsoft 365 in **My Connected Accounts** with **Teams Chats** checked (or add `Chat.Read ChatMessage.Send` to `OAuthConfigJSON.defaultScopes`). |
| `Inline preview requires Microsoft 365 file access permission (Files.Read.All)` when previewing a OneDrive/SharePoint file | Shared OneDrive/SharePoint attachments in Outlook and Teams use `GET /shares/u!{encoded}/driveItem/content`, which requires delegated **`Files.Read.All`** (not personal-only `Files.Read`), and the Entra ID app registration or user token does not yet hold `Files.Read.All`. | In **Entra admin center → App registrations → API permissions**, add Microsoft Graph **Delegated** permission **`Files.Read.All`**, click **Grant admin consent**, verify `Files.Read.All` is in `MJ: User Connected Account Types` (`microsoft365`) `OAuthConfigJSON.defaultScopes`, and have affected users click **Reconnect** in **My Connected Accounts**. |
| Internal colleagues stamped with amber `External` badge | `InternalDomains` was empty (multi-domain org or `*.onmicrosoft.com` UPN) or threads were ingested before `InternalDomains` was configured. | Set `INBOX_INTERNAL_DOMAINS` (or `MJ: Application Settings` `Inbox.InternalDomains` / Org Policy `ConfigJSON.InternalDomains`). Opening a thread or clicking **Refresh** automatically heals stale `External` badges. |
| `SimpleVectorServiceProvider does not support CreateRecords` during Refresh | Older Inbox build bound semantic indexing to the read-only seeded `SimpleVectorServiceProvider`. | Upgrade to this release — Inbox now automatically skips read-only/EntityDocumentID-keyed Vector DBs cleanly (SQL keyword search stays active with zero errors). |
| `Dispatch blocked: AudienceHash missing or does not match current recipients` | Either (a) replicas have **different** `INBOX_HMAC_SECRET` values, (b) `INBOX_HMAC_SECRET` was rotated while sends were queued, or (c) recipient list was mutated after approval. | Compare `secrets.inboxHmac` 8-hex fingerprints across all pods in boot logs; ensure identical `INBOX_HMAC_SECRET` from Key Vault. (De-escalation after configuring `InternalDomains` is handled automatically without cancelling queued sends.) |
| Queued sends / Approvals / Snooze wakeups never fire | `INBOX_HMAC_SECRET` is unset (so `InboxOutboxDispatcher` was not started) or all replicas have `MJ_SERVER_ROLE=api` with no worker replica. | Set `INBOX_HMAC_SECRET` (`>=32` chars) and ensure at least one replica runs with `MJ_SERVER_ROLE=all` or `worker`. Check boot log for `[UnifiedInbox Preflight] outbox.health`. |
| Message permanently stuck in `OutboxState = 'Sending'` | A pod crashed or was hard-killed (`SIGKILL`) between atomic claim and post-send save. | Check `[UnifiedInbox Preflight] outbox.health` stale `Sending` count, verify whether the email landed in the user's Outlook **Sent Items**, and reconcile the row state. Graceful `SIGTERM` shutdown now drains in-flight sweeps up to 10s. |
| Users abruptly marked `Revoked` after Conditional Access MFA / CAE policy | Entra ID returns `interaction_required` on Conditional Access sign-in frequency / MFA challenges, and MJ does not yet implement Entra Continuous Access Evaluation (CAE) claims challenges (expect up to 60–90 min access-token expiry latency on revocation). | User clicks **Reconnect** in **My Connected Accounts** to satisfy MFA. If **all** users fail simultaneously, check Entra ID Client Secret expiration (`invalid_client`). |
| High `MJ: User Settings` rows matching `Inbox/PVD/%` | Prior runs against an unavailable/read-only Vector DB queued durable delete retries. | Check `[UnifiedInbox Preflight] search.deleteQueue`; once upgraded past the `SimpleVectorServiceProvider` fix, delete obsolete `Inbox/PVD/%` rows if no writable Vector DB was ever populated. |
