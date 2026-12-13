> **Status: ARCHIVED (COMPLETE — 2026-12-05).** All Waves 1–11 have been implemented and verified. See the companion **[End-of-Project Schema Summary Report](../../cos-schema-summary-report.md)** for the full PR & dual-DB migration ledger, and the permanent evergreen architecture guides:
> - [Notetaker, Transcript & Meeting Provider Architecture Guide](../../../guides/NOTETAKER_AND_TRANSCRIPT_ARCHITECTURE_GUIDE.md)
> - [Chief of Staff Home Thread, Inbound Channels & Work Surfaces Guide](../../../guides/CHIEF_OF_STAFF_WORK_SURFACES_AND_HOME_THREAD_GUIDE.md)
> - [Native Database Row-Level Security (RLS) Guide](../../../guides/NATIVE_RLS_GUIDE.md)

---

# Chief of Staff home thread, meeting notes and self-maintaining tasks

**Master plan.** This file is the source of truth for the epic. The Tasks half lives in `MemberJunction/bizapps-tasks` at `plans/chief-of-staff-home-thread.md` and follows this one.

| | |
|---|---|
| **Sponsor** | Amith Nagarajan |
| **Status** | Ruled 2026-12-02. Phase 0 done; the factory run starts with Phase 1a. |
| **Repos** | MJ core (this plan), `bizapps-tasks` (meetings, transcripts, task proposals, Chief of Staff skills), `bizapps-tasks-github` (read only: the evidence check) |
| **Linked pull requests** | MJ: this plan. bizapps-tasks: the Tasks plan. bizapps-software-factory (internal): the Phase 0 report. Numbers are in the pull request descriptions. Each wave of the build then opens its own pull request into `next`, linked back to this plan's. |
| **How it is built** | The BizApps Software Factory, on the sponsor's local instance, wave by wave (section 10) |

## 1. What this epic delivers

One epic that makes a person's Chief of Staff (Amith's is Pepper) feel ambient:

1. **A home thread per person and agent.** Every chat, scheduled routine, event wake and inbound message on any MJ Comms channel (email, SMS and the others MJ Comms supports) for that agent lands in one conversation the person can see and change.
2. **A meeting notes library.** Transcripts from Zoom, Teams and MJ's own capture become private notes kept as MJ Docs, browsable and searchable through scoped search.
3. **Self-maintaining tasks.** The Chief of Staff proposes new tasks, completions and date changes from meetings, email and chat. The owner of each task sees and accepts them, or a per-person policy applies them.
4. **A first, basic notetaker** in MJ's own apps, so transcripts do not depend on Zoom or Teams.
5. **Row-level security enforced by the database**, on every read and write path, for every entity whose filters the database can express (section 4). This is a framework change, built once with a driver per database.
6. **Following a person across their work surfaces (sponsor direction, 2026-12-04; section 8A).** The Chief of Staff keeps up, in the background, with the person's own mailbox, calendar, Slack, Microsoft Teams and meetings (Zoom, Teams, Google Meet), and with their spaces in bizapps-collaboration, and brings what matters into the home thread. Each surface is switched on by the person.

**Security is the first acceptance criterion for every part.** Nothing ships until its security tests pass, and every new behaviour ships switched off until its owner turns it on.

## 2. Decisions (ruled 2026-12-02)

| # | Decision |
|---|---|
| D1 | **Native database RLS first.** Where SQL Server or PostgreSQL can enforce a filter natively, it is enforced natively. A filter the native layer cannot express is enforced in a generated view wrapper. Every filter is classified by parsing it, the result is stored on the filter and shown in the UI. Built as a generic layer with one driver per database provider (section 4). |
| D2 | **The Phase 0 security fixes ship first**, as their own pull request (Phase 1a), ahead of the rest of the epic. |
| D3 | **Each failing test lands in the same pull request as its fix**, never before, because MJ and bizapps-tasks are public. |
| D4 | **Other users' message ratings** are visible only to an explicit feedback-reviewer role; everyone else sees only ratings on their own conversations. |
| D5 | **No role reads other users' conversations or Private meetings by default**, Developer, Integration and Owner included. Support and compliance access is a separate role whose reads are logged. |
| D6 | **The home pointer is a column on `MJ: AI Agent User Policies`**, not a new table. |
| D7 | **Inbound channels come through MJ Comms.** Inbound SMS, email and the other channels MJ Comms supports route to the home thread through one generic seam (section 6.3). |
| D8 | **Any attendee may process a meeting for their own private notes**; the organizer publishes shared notes. |
| D9 | **Defaults:** ask before applying any task change until the person turns auto-apply on; private notes per person in this epic; notetaker on desktop first; delete audio after transcription; the Chief of Staff mailbox and the person's own connected mailbox, both behind settings that start off. |

## 3. Phase 0: done

Phase 0, the read-only code trace and security audit, was completed on 2026-12-02. Its report, six trace files and the inventory of all 268 RLS filters in MJ and the Open Apps are in the internal repository `MemberJunction/bizapps-software-factory`, folder `plans/cos-home-thread/phase-0/`. The security findings are not repeated here, because this repository is public and some are not yet fixed (D3). Phase 1a (section 5) is specified there in full, with the tests that prove each finding.

Findings that shape this plan and are safe to state:

- **Stored queries can read base tables**, so enforcing RLS only in base views would not cover them, or any write. Native RLS covers both (section 4).
- **Every one of the 268 existing filters can be expressed in SQL** from a stamped user ID; 13 also need a stamped session scope (`{{ScopeResourceID}}`). The structural hazards are real: 126 filters read other `vw*` views, 6 read the view of the entity they protect, and two pairs of views form cycles.
- **Connections:** outside a transaction each statement can run on a different pooled connection; parallel `RunViews` use several; neither `mssql` 12.7 nor `pg-pool` 3.11 resets session state when a connection is reused.
- **One seam for agent work:** routines, every wake source, inbound email, inter-agent requests and agent-channel peer turns all go through `UserRoutineDispatcherDriver.EnsureRoutineConversation`.
- **Missing today:** Teams, Google Meet or Graph transcript retrieval; a "meeting ended" signal; local speech-to-text; audio capture in `packages/DesktopApp`; push delivery for mentions; any server route that receives inbound messages through MJ Comms (the providers can parse them; section 6.3).

## 4. Framework: row-level security enforced by the database

### 4.1 What the databases support

Both databases enforce row-level security natively:

| | SQL Server (2016 and later, Azure SQL) | PostgreSQL (9.5 and later) |
|---|---|---|
| Mechanism | `CREATE SECURITY POLICY` with a predicate: an inline table-valued function `WITH SCHEMABINDING` returning a row when access is allowed | `ALTER TABLE … ENABLE ROW LEVEL SECURITY` plus `CREATE POLICY … USING (…) WITH CHECK (…)` |
| Reads | `FILTER` predicate | `USING`, per command (`FOR SELECT`) |
| Writes | `BLOCK` predicates: `AFTER INSERT`, `BEFORE UPDATE`, `AFTER UPDATE`, `BEFORE DELETE` | `WITH CHECK` for insert and update; `USING` for update and delete |
| Several rules | One predicate per table and operation, so the OR across roles is composed inside the function | Permissive policies are ORed, restrictive ones ANDed: MJ's OR across roles maps directly |
| Applies to | The table, so every view, stored procedure and query over it inherits it | The table; views inherit it when the table is `FORCE ROW LEVEL SECURITY` or the view is `security_invoker` (PostgreSQL 15 and later) |
| Who is exempt | Nobody automatically; the predicate decides | Superusers and roles with `BYPASSRLS`; the table owner unless `FORCE ROW LEVEL SECURITY` |
| Who the user is | `SESSION_CONTEXT(N'mj.user_id')`, set with `sp_set_session_context` | `current_setting('mj.user_id', true)`, set with `set_config(…, true)` |
| What the predicate cannot do | Reference objects that cannot be schema-bound: non-schemabound views, other databases; it cannot sit on a view | Read the protected table itself without a `SECURITY DEFINER` helper (PostgreSQL reports infinite recursion) |
| Known caveats | Rows can be inferred through error side channels (for example divide-by-zero in a `WHERE`); indexed views over a protected table are not allowed; change data capture is unfiltered | Functions in a query can see rows before the policy filters them unless marked `LEAKPROOF`; owners bypass unless forced |

### 4.2 Why this works with one shared login

MJ connects to the database with one service login and never impersonates users there, so a native rule cannot ask *which login is connected*: it is always MJAPI's. It does not need to. Both databases let a rule read a per-connection variable the application sets, and both vendors document this for applications where every user shares one login:

- **SQL Server**: the "middle-tier application" pattern for RLS. MJAPI runs `sp_set_session_context @key = N'mj.user_id', @value = @UserID` in the same batch as the statement, and the predicate compares rows against `SESSION_CONTEXT(N'mj.user_id')`.
- **PostgreSQL**: a custom setting. MJAPI runs `set_config('mj.user_id', $1, true)` inside the statement's transaction on the same client, and the policy compares rows against `current_setting('mj.user_id', true)`. PostgREST and Supabase work this way in production.

What makes it safe, each covered below:

1. **Stamped on every statement, always overwritten.** Pooled connections keep session state between borrowers (neither `mssql` nor `pg-pool` resets it), so the stamp rides in the same batch or transaction as each statement. SQL Server's `@read_only = 1` lock is not used: the next borrower of a pooled connection could not stamp its own user.
2. **Caller SQL cannot set it.** `set_config`, `SET`, `sp_set_session_context` and similar are refused in every caller-SQL screen. PostgreSQL allows `set_config` there today; Wave 1 closes that.
3. **The shared login gets no automatic pass.** On PostgreSQL the owner, superusers and `BYPASSRLS` roles skip policies, so protected tables are `FORCE ROW LEVEL SECURITY` and MJAPI's login is neither a superuser nor `BYPASSRLS`. On SQL Server the predicate applies to every login. CodeGen and migrations use a separate bypass login.
4. **No stamp, no rows.** A code path that forgets to stamp reads nothing, never everything. External tools on the read-only login see nothing unless they stamp.

The trust model is the same as today's app-layer RLS: the database trusts MJAPI to stamp the authenticated user, so it is never stronger than MJAPI's authentication. What it adds is that code paths which skip MJ's read hooks (stored queries over tables, single-record lookups, raw `ExecuteSQL`) cannot skip the database.

**Not yet proven in MJ.** The mechanism is standard; the risks are in MJ's plumbing, and Wave 2 starts with a proof slice that settles them on both databases before the layer is built (section 10):

| Risk | What the proof slice shows |
|---|---|
| Statements that reach the provider with no `contextUser` (metadata loads, background work, some engines) | The request-scoped fallback and the system stamp cover every path a standard MJAPI request and a scheduled job use; a missed path fails closed and is logged by name |
| PostgreSQL cost: a statement outside a transaction needs a wrapping transaction or an extra round trip | Measured latency per statement and per `RunViews` batch, against an unstamped baseline |
| Saves: the stored procedures read the saved row back through the view | A permitted insert and update return their row with read and write rules on, on both databases |
| Matching today's rules: exemptions, the OR across roles, magic-link and impersonation roles | The parity harness gives identical rows for every persona on a seeded world |
| Known native gaps: error side channels on SQL Server, non-`LEAKPROOF` functions on PostgreSQL | Documented in the RLS guide; caller-SQL screens limit both |

### 4.3 The design

**As much as possible in the base class; subclasses simple and dumb.** This is the rule for everything this epic builds (ruled by Amith, 2026-12-03). A decision, a branch, a safety rule or a piece of orchestration is written once, in the highest class that can hold it: `ProviderBase`, `DatabaseProviderBase`, `GenericDatabaseProvider`, or a generic engine. A database provider or driver supplies only what differs between databases: SQL text, a capability answer, a limit. If two subclasses contain the same `if`, it belongs in the base. A reviewer treats a decision made in a subclass as a defect.

**One generic layer, a driver per database.** The generic layer lives in `@memberjunction/sql-parser` (analysis), CodeGenLib (generation) and `GenericDatabaseProvider` (runtime stamping). The generic layer owns classification, the rules for combining roles, the rollout switch, regeneration triggers and the parity harness. A driver answers questions about its database and emits DDL, nothing else:

```ts
interface IRowLevelSecurityEnforcementDriver {
  /** What this platform's native layer can express (self-reference, view columns, bindable functions…). Data, not logic. */
  readonly Capabilities: RlsPlatformCapabilities;
  /** DDL for the native layer (predicate function + policy) for one entity, from rules the generic layer already combined. */
  GenerateNativeEnforcement(entity: EntityInfo, rules: RlsEntityRules): string;
  /** DDL for the view-layer wrapper for one entity. */
  GenerateViewWrapper(entity: EntityInfo, rules: RlsEntityRules): string;
}
```

Classification is generic: it parses the filter, resolves what it reads, and compares that against `Capabilities`. A driver does not classify.

**Classification (by parsing, never by an LLM).** Each filter's text is parsed with MJ's lossless SQL reader (`SqlDocument` in `@memberjunction/sql-parser`) and the column and object references are resolved against the entity's base table and view metadata. The driver returns one of:

| Layer | When |
|---|---|
| `Native` | Every column the filter reads exists on the base table (or an IS-A parent table, joined in the predicate); every object it reads is a base table or a function the driver can bind (schema-bound on SQL Server); it does not read its own table, or reads it only in a way the driver can express (PostgreSQL through a generated `SECURITY DEFINER` helper); all tokens map to stamped session keys. |
| `View` | The filter reads view-only columns (denormalized names, virtual fields), reads `vw*` views that cannot be rewritten to base tables, or uses a construct the native predicate cannot hold. Enforced by a CodeGen-generated wrapper: the inner view `vwX_Unfiltered` and the public `vwX` that filters it. Rewritten references point at unfiltered objects, so filters never cascade or recurse. |
| `Application` | The filter cannot be expressed in SQL on this platform. Enforced only by MJ's server, as today, and shown in the UI as a warning: per Amith's rule, a rule not enforced everywhere is not called RLS without saying so. Phase 0 found no filter in this class. |

**What is stored.** New columns on `MJ: Row Level Security Filters`:

| Column | Meaning |
|---|---|
| `EnforcementAnalysis` | JSON (`IRowLevelSecurityEnforcementAnalysis`): per platform, the layer, the reasons, the objects and columns read, the tokens, and the classifier version |
| `EnforcementLayer` | `Native`, `View` or `Application`, for the platform this install runs on |
| `EnforcementAnalyzedAt` | When the classification last ran |

CodeGen re-classifies every filter on each run, and a filter save re-classifies that filter. The filter form and the entity permissions grid show the layer as a badge, with the reasons on hover; `Application` shows as a warning.

**What is compiled besides the filter text.** One predicate per table and operation reproduces MJ's rules exactly:

1. The **exemption**: a user holding any role that grants the operation with no filter sees every row.
2. The **OR across roles**: `(user holds role A AND filter A) OR (user holds role B AND filter B) …`, built from `MJ: Entity Permissions`, so the generated objects are regenerated whenever permissions or filters change (CodeGen, and a permission save that marks the entity for regeneration).
3. **Roles not stored in `__mj.UserRole`** (magic-link and anonymous sessions, impersonation): the server stamps the effective role IDs as well as the user ID (`mj.role_ids`), and the predicate reads the stamped list when present.
4. **Session scope** (`{{ScopeResourceID}}`) and API-key acting context: stamped keys of their own.

**Stamping.** Every statement is stamped, and the previous value is always overwritten, because pooled connections keep it. The identity comes from the `contextUser` argument (an explicit user always wins), with a request-scoped AsyncLocalStorage fallback for internal calls that pass none, and an explicit System stamp for background work and shared caches.

`GenericDatabaseProvider` owns one template that every statement, batch and describe goes through. It holds, with no database-specific code: resolving the stamp and reporting an unstamped caller; the skip modes for transaction control and DDL, which can only narrow access; the choice between joining the caller's transaction, an own connection, a caller-supplied connection and a batch; the rule that a failed stamp or statement rolls back or discards the connection; the per-key length check; and passing the switch to per-request and read-only providers. A provider implements only these:

| Abstract member | Returns |
|---|---|
| `BuildRLSSessionStampSQL(stamp)` | The statement text and parameters that set the eight keys. Clearing is the same call with the empty stamp. |
| `RLSStampAttachment` | `'same-batch'` (SQL Server) or `'transaction-local'` (PostgreSQL). The template does the wrapping. |
| `ClassifyStatementForRLSStamp(sql)` | Transaction control, DDL that cannot be wrapped, or normal. |
| `MaxRLSSessionValueLength` | The per-key limit (4,000 characters on SQL Server). |

After wave 2b, `set_config` and `sp_set_session_context` appear only in the two providers' stamp builders, and a third database needs only these members and a driver.

**Unstamped means nothing.** A protected table read without a stamped identity returns no rows. MJ's service login is never exempt. CodeGen, migrations and MetadataSync run under logins in a dedicated bypass role (`BYPASSRLS` on PostgreSQL; a role the predicate checks with `IS_MEMBER` on SQL Server). Scheduled jobs and post-commit work stamp the system user, which is exempt through its roles.

**Caller SQL cannot change its identity.** `set_config`, `set_session_authorization`, `SET ROLE`, `sp_set_session_context` and similar are refused in every caller-SQL screen, on both databases.

**Rollout, and what "framework-wide" means.** The layer is built once, for every entity, in this epic. What is staged is **switching it on**: it ships off, behind a setting with three values (`off`, `sensitive`, `all`) and a per-entity override. `sensitive` turns it on for the entities this epic protects (section 5.2). `all` follows once the parity harness (below) shows no difference for every other filter in MJ and the installed Open Apps. "Framework-wide later" in the Phase 0 report meant only that switch, not a second build.

**Parity harness.** For every filter and every persona in a seeded world, the rows returned through the app layer alone and through the database layer alone must be identical, on both databases. It runs in CI and is the gate for each entity's switch.

**Indexes.** From the parsed filter, CodeGen knows which columns each predicate filters and joins on and emits indexes where missing; the next run reads them into `MJ: Entity Indexes`.

**Documentation.** The RLS guide states what turning on RLS does: the rule is enforced by the database where it can be, by a view wrapper where it cannot, and the badge says which. The cost of evaluating predicates on every query is accepted, measured and optimized, not traded away.

### 4.4 Wave 2a results, and what wave 2b must include

Wave 2a (MJ #7170) proved every row of the section 4.2 risk table on SQL Server 2022 and PostgreSQL 16; the measurements are in `wave-2a-proof-slice-results.md` beside this file. The cost on PostgreSQL is three round trips for a standalone statement against one (about +6.5 ms at 2 ms network latency, about +0.6 ms per query inside a batch). That follows from PostgreSQL's protocol and is accepted; SQL Server adds under 1 ms.

Review of 2a left seven items for the 2b pull request:

1. **Census as a gate.** A mode that runs the whole deterministic integration suite with stamping on and fails on any unstamped statement, in CI on both databases.
2. **An explicit user always wins in `Save` and `Delete`**, also when a different user is ambient, with tests for System inside a user's request and the reverse.
3. **Roll back when the stamp fails** after the transaction has opened (one place, once item 7 is done).
4. **Engines that cache sensitive entities.** Shared engines load as System. List every server-side engine config that touches an entity in the `sensitive` set, and remove it or give it scope-filtered accessors only, before wave 3.
5. **Cold boot.** `Users` and `User Roles` cannot be put under enforcement unless the bootstrap read of the System user is covered.
6. **PostgreSQL cost documented** in `guides/NATIVE_RLS_GUIDE.md`, with the advice to keep MJAPI and the database in one zone and to batch reads.
7. **The stamping template moves into `GenericDatabaseProvider`** as section 4.3 describes, with unit tests against a fake provider that implements only the abstract members. The proof-slice suite passes unchanged, with the same round-trip counts.

## 5. Security phases

### 5.1 Phase 1a: close the holes Phase 0 found (MJ core, one pull request)

Specified in the internal Phase 0 report, findings C1 to C3 and H1 to H7, with the test for each (report section 9, part A). Application-layer fixes only, so it can ship at once (D2). It also applies D4 and D5. Each test lands with its fix (D3).

### 5.2 Phase 1b: database enforcement (MJ core)

Section 4, switched on (`sensitive`) for: Conversations and their children (details, detail attachments, detail artifacts, ratings, conversation artifacts, branches), Comments, Field Suggestions, Agent Channels, AI Prompt Runs, AI Agent Runs and Run Steps. bizapps-tasks turns it on for meeting notes, attendees, agenda items and transcripts in its own phase (Tasks plan).

## 6. Workstream A: the home thread (MJ core)

### 6.1 Data model

- `MJ: AI Agent User Policies.HomeConversationID`, nullable, FK to `MJ: Conversations`. One row per agent and user already exists, for a personal instance such as Pepper or a shared agent such as Sage. The conversation must belong to that user; a user sees and changes only their own pointer.
- `MJ: Conversation Detail Source Types` (`ConversationDetailSourceType`): a metadata-seeded lookup table (`ID`, `Name`, `Description`, `IconClass`, optional nullable `CommunicationBaseMessageTypeID` FK to `MJ: Communication Base Message Types`), seeded via `metadata/conversation-detail-sources/`.
- `MJ: Conversation Details.SourceTypeID` (nullable FK to `ConversationDetailSourceType`), `SourceEntityID` (nullable FK to `Entity`), and `SourceRecordID` (polymorphic `EntityIDFieldName = 'SourceEntityID'`), set by `RunAgentInConversation`, so the thread shows where each turn came from, new Comms channels need no schema migration, and the agent never mistakes a wake prompt for the person speaking.

### 6.2 Routing

A server helper `ResolveOrCreateHomeConversation(userId, agentId)` reads the policy (cached by `AgentUserPolicyEngine`), returns the home conversation when it is set, readable and not archived, and otherwise creates a `Global` chat conversation with `DefaultAgentID` set and records it. Writes are serialized per (user, agent). Callers:

- `UserRoutineDispatcherDriver.EnsureRoutineConversation`: routines, every wake source, inbound email, inter-agent requests, agent-channel peer turns. A routine can still opt into its own thread.
- `ManageMyAgentInstance.repinConversationToInstance`: the onboarding conversation becomes the home thread.
- Explorer `OnStartChatWithAgent` (replacing the client-side guess), the Slack and Teams adapters (replacing the in-memory thread map), telephony sessions, and the default of `Schedule Next Agent Wake`.
- The inbound channel seam (6.3).

Agent channels stay separate shared conversations; only a peer agent's private turn moves to its owner's home thread.

### 6.3 Inbound channels through MJ Comms (D7)

**What exists (checked 2026-12-02).** MJ Comms has the inbound half at the provider level and nothing above it:

- The provider contract has subscriptions and notification parsing: `CreateSubscription`, `RenewSubscription`, `DeleteSubscription`, `ParseNotification`, `GetSubscriptionCapabilities` (`packages/Communication/base-types/src/BaseProvider.ts`).
- **Twilio** implements them for SMS: `CreateSubscription` points a number's `smsUrl` at a URL, and `ParseNotification` checks `X-Twilio-Signature` and returns sender, recipient and body inline (`providers/twilio/src/TwilioProvider.ts:583, 677`). It returns the message even when the signature check fails, so the caller must refuse it; media is not mapped.
- **SendGrid** Inbound Parse delivers email inline but unsigned. **Microsoft Graph** and **Gmail** notify that mail arrived and the message is fetched by ID.
- `MJ: Communication Logs` and `Communication Runs` have `Direction = 'Receiving'`, which nothing writes.
- **No server route receives any of it.** The only `/comms` webhook is SendGrid's delivery-event endpoint (`packages/MJServer/src/rest/CommsWebhookHandler.ts`); the Twilio routes are voice only. Comms V2 left inbound out on purpose (`plans/comms-v2/comms-v2-high-level-design.md`, "Inbound Reply Handling").
- **Inbound email to an agent exists beside MJ Comms**, not on it: `EmailUtilityMailboxExtension` (`packages/MessagingAdapters/src/email/`) with its own routes and secret, then `AgentWakeTriggerService.RouteInboundUtilityMailboxWake`, which maps the recipient to an Email-type `MJ: AI Bridge Agent Identities` row, the sender to an MJ user by the From address, and requires an Active policy whose `EmailChannelMode` is not Disabled.
- **Agent identities already model phone numbers** (`IdentityType = 'PhoneNumber'`), and telephony looks numbers up that way (`agentIdentityLookup.ts`, `callerIdentity.ts`).
- `PhoneChannelMode` has an evaluator nobody calls; `MessagingChannelMode` is checked nowhere. Outbound SMS works through the Twilio provider, but no governed agent action sends it.

**What this epic adds: one inbound pipeline in MJ Comms, every channel a plug-in.**

1. **Ingress.** One route, `ApiRoute('/comms/inbound/:providerKey/:credentialId')`, mounted before auth like the existing webhook route. It hands the raw request to the provider's `ParseNotification` and **refuses** anything not authenticated (a failed Twilio signature, a SendGrid post without the configured shared secret or Basic auth, a Graph or Gmail notification whose client state or token does not match). Accepted notifications go on the Comms WorkQueue, so the route returns at once and retries are safe.
2. **Subscriptions.** A new entity, `MJ: Communication Subscriptions` (provider, credential, channel, the address or mailbox, the provider's subscription ID, expiry, status), and a scheduled job that creates and renews them through the provider contract. Graph and Gmail subscriptions expire, so renewal is required.
3. **Normalize and record.** A WorkQueue handler turns each notification into one channel-neutral `InboundCommsMessage` (channel, provider, from, to, subject, body, attachments, provider message ID, thread or conversation key, received at), fetching the message by ID when the provider only signalled it, and writes a `MJ: Communication Logs` row with `Direction = 'Receiving'`. Deduplication is by provider message ID.
4. **Route.** A generic `AgentWakeTriggerService.RouteInboundCommsMessageWake(message)`, which the existing email path also moves onto, so there is one implementation:
   - **Agent:** the recipient address to an active `MJ: AI Bridge Agent Identities` row of the matching type (Email, PhoneNumber), then to the owning user's primary instance (Pepper).
   - **Sender:** a pluggable `IInboundSenderResolver` per channel. Email: the user by address, as today. SMS: the user by a verified phone number, through Comms V2 endpoint records (`MJ: Communication Endpoints` and their principals), since `MJ: Users` has no phone field. A sender is trusted only if their address or number was verified by MJ (a code sent to it), because caller ID and From headers are easy to forge; an unverified sender goes to the agent as untrusted content, never as the owner's instruction.
   - **Policy:** a normalized child table `MJ: AI Agent User Policy Communication Channels` (`AIAgentUserPolicyCommunicationChannel`) bound directly to MJ Comms (`AgentUserPolicyID` FK to `AIAgentUserPolicy`, `CommunicationBaseMessageTypeID` FK to `CommunicationBaseMessageType`, optional nullable `CommunicationProviderID` FK to `CommunicationProvider`, `Mode` in `Disabled`, `Receive Only`, `Draft Only`, `Reply With Approval`, `Reply Autonomous` [default `Disabled`], `SettingsJSON`). Existing per-channel columns on `MJ: AI Agent User Policies` (`EmailChannelMode`, `PhoneChannelMode`, `MessagingChannelMode`, `CalendarChannelMode`) are kept physically intact for 6.x backwards compatibility and marked deprecated via `metadata/entities/` JSON (with read fallback until migrated); no new `SMSChannelMode` column is added to `AIAgentUserPolicy`.
   - **Land:** `ResolveOrCreateHomeConversation`, then a wake into the home thread with `SourceTypeID` resolved from `MJ: Conversation Detail Source Types` and `(SourceEntityID, SourceRecordID)` pointing to the Communication Log row.
5. **Reply on the same channel.** A governed agent action, `Reply To Inbound Message`, that sends through the same provider and credential from the agent's address or number, checks the channel mode (Allow, Deny or RequireApproval, with an `MJ: AI Agent Requests` approval when required), and logs the send. It follows the pattern of the governed email actions in `user-scoped-communication.action.ts`.
6. **SMS compliance.** STOP, HELP and START keywords are handled before routing (opt-out recorded on the endpoint through the Comms V2 suppression model), and outbound SMS is refused to an opted-out number. A2P 10DLC registration is an operator task, documented, not code.
7. **Slack and Teams** keep their messaging adapters, but their thread-to-conversation map moves from memory to the home thread lookup (6.2), and they call the same policy check.

**Channels in this epic:** SMS (Twilio), email (SendGrid Inbound Parse, Microsoft Graph, Gmail, and the existing utility mailbox moved onto the pipeline), Slack and Teams through their adapters. A new MJ Comms provider becomes an inbound channel by implementing the subscription and parsing methods and a sender resolver.

**Acceptance.** An SMS from Amith's verified number to Pepper's number lands in his home thread labelled "SMS"; Pepper's reply goes back by SMS only when the user's `AIAgentUserPolicyCommunicationChannel` row for SMS allows it; an SMS with a bad Twilio signature is refused; an SMS from an unknown number is never treated as Amith's instruction; STOP opts the number out; an email to Pepper's mailbox lands in the same thread labelled with its sender.

### 6.4 Long-running threads

- Wake and routine runs get the compaction summary plus a short tail (reuse `AssembleContextWindow` with a tail limit), not only the one wake prompt.
- Post-turn compaction reads only the rows after its last boundary, not the whole thread.
- Agent memory, Canon and the Tasks data carry long-term knowledge.

### 6.5 UX

- A "home" badge in the conversation list and header: "Your home conversation with Pepper".
- The agent's entry (My Agents, the left rail, the avatar) opens the home thread.
- "Make this my home conversation with Pepper" on any conversation; "Change home conversation" in the agent's settings. Changing it moves future activity only.
- Filters inside the thread: all, only my chats, only proactive items.
- Each turn shows its source (an email icon and sender, a routine name, a wake reason).

**Acceptance.** A routine, a wake, an inbound email and an inbound SMS for Pepper all appear in Amith's home thread, labelled by source; changing the home thread redirects the next one; no user can read or set another user's home pointer.

## 7. Workstream C, MJ core part: Field Suggestions

- **Typed actions**, running as the user: `Suggest Field Change`, `Accept Field Suggestion`, `Reject Field Suggestion`, and `Accept Suggestion Group` / `Reject Suggestion Group`.
- **Grouping:** a nullable `SuggestionGroupID` on `FieldSuggestion`, stamped by the server, immutable, all members on the same record. Group accept runs each member's existing accept in one transaction and refuses the whole group if any member is refused.
- **Provenance stamped by the server:** `Source` from the caller (agent run, integration, system or person), `AIPromptRunID` checked to belong to the same run or user, the target fields immutable after create, resolution fields writable only through accept, reject and supersede.
- **Quotes by reference:** a suggestion drawn from a meeting stores a polymorphic evidence reference (`EvidenceEntityID`, `EvidenceRecordID` — e.g. pointing to `MJ: Transcript Segments` — and `EvidencePassageRef`), rendered only for users who can read the referenced record, never the quoted text itself.
- **Undo & multiple suggestions:** `PreviousValue` snapshots the overwritten value at apply time (`AppliedAt`, `AppliedByUserID`, `UndoneAt`, `UndoneByUserID`, widened `Outcome` with `Auto Applied` and `Undone`) so applied changes can be undone cleanly; `FieldSuggestionPostSaveHook` continues marking pending suggestions `Superseded` when the target field is edited directly. When multiple pending suggestions target the same field, the Wave 4 UI coalesces them per field (compact count/switcher, stacking evidence for identical values or showing competing values side by side).
- **Policy fields** on `MJ: AI Agent User Policies`: auto-apply for one's own tasks (off by default), a confidence threshold, and which change types may apply directly. The existing `AutoApproveAmountThreshold` is about money and is not reused.

The Tasks side (extraction, evidence check, summaries) is in the Tasks plan.

## 8. Workstream D: normalized transcript & pluggable notetaker substrate (MJ core)

MJ Core provides the horizontal **Normalized Transcript Substrate** and **Pluggable Notetaker Substrate** (no separate notetaker repository; existing OpenApps such as `bizapps-tasks`, `bizapps-sales`, `bizapps-committees`, `bizapps-ats`, and `bizapps-contact-center` extend `BaseNotetaker` with real upward SQL foreign keys to `__mj`).

- **Universal Normalized Transcript Layer (3 MJ Core tables, shared by live capture, Telephony `Interaction`, LiveKit `__mj.Meeting`, `AIAgentSession`, external conferencing imports, and file uploads):**
  - `MJ: Transcripts` (`Transcript`): source-agnostic header (`SourceKind`, `OwnerUserID`, `VisibilityScope` default `Private`, polymorphic `HostEntityID`/`HostRecordID`, `ActiveTranscriptionRunID` for non-destructive re-transcription/relabeling, counts & status).
  - `MJ: Transcription Runs` (`TranscriptionRun`): each STT or import pass (`RunKind`, `ExecutionLocation` Cloud/LocalDevice/LocalServer/ExternalProvider, `AIModelID`, `AIPromptRunID`, `DiarizationMethod`).
  - `MJ: Transcript Segments` (`TranscriptSegment`): first-class queryable speaker-diarized utterances (`Sequence`, `StartMs`, `EndMs`, `AudioChannel`, `SpeakerKey`, `SpeakerLabel`, `SpeakerUserID`, polymorphic `SpeakerEntityID`/`SpeakerRecordID` binding to `bizapps-common.Person` when installed, `Text`, `Confidence`, `WordsJSON`, `IsFinal`).
- **Pluggable Notetaker Layer (6 MJ Core tables + `BaseNotetaker` / `StandardNotetaker` via `@RegisterClass`):**
  - `MJ: Notetaker Types` (`NotetakerType`, seeded in `metadata/notetaker-types/`): `Code`, `Name`, `DriverClass`, `TargetEntityID`, `EnhancementPromptID`, `LiveAssistPromptID`, `ConfigSchema`, `DefaultConfiguration`.
  - `MJ: Notetaker Templates` (`NotetakerTemplate`): System, Organization, and Personal note blueprints (`SectionsJSON`, `ScratchpadPlaceholderMarkdown`, `PromptInstructions`).
  - `MJ: Notetaker Sessions` (`NotetakerSession`): human capture + live scratchpad session (`OwnerUserID`, `NotetakerTypeID`, `TemplateID`, `CaptureSurface`, `Status`, polymorphic `HostEntityID`/`HostRecordID`, `CalendarEventLinkID`, `TranscriptID`, immutable-to-AI `ScratchpadMarkdown` + `ScratchpadAnchorsJSON` timestamp anchors, mandatory DB-CHECK-enforced disclosure `DisclosureMethod`/`DisclosureNoticeText`/`DisclosurePostedAt`, audio retention lifecycle, `VisibilityScope` default `Private`).
  - `MJ: Notetaker Session Participants` (`NotetakerSessionParticipant`): attendees, `MappedSpeakerKey`, polymorphic `ParticipantEntityID`/`ParticipantRecordID`, explicit `CanRead` sharing.
  - `MJ: Notetaker Recording Shards` (`NotetakerRecordingShard`): ephemeral dual-track (`Mic` + `System` + `Mixed`) `MJOPUS1` SQL staging reusing MJ Core's existing `MJOPUS1` wire format & PCM/Opus/WAV/peaks codecs (separate from `AIAgentSession` which requires `AgentID NOT NULL`), zero `UI` SELECT grants, purged immediately upon transcription/assembly under default retention.
  - `MJ: Notetaker Notes` (`NotetakerNote`): 1:N AI-enhanced structured notes (`TemplateID`, `Kind`, `MarkdownBody`, `CitationsJSON` referencing `TranscriptSegment.ID` ranges, `AIPromptRunID`, `ArtifactID` → MJ Doc with `IArtifactPermissionDelegate`).
- **Primary Capture Surfaces (`DesktopApp` + `MobileApp`) & OS-Native Shell Extensions:**
  - **Desktop App (`packages/DesktopApp`, `@memberjunction/desktop-app` — macOS, Windows & Linux):**
    - **OS Toolbar / Menu Bar Extension:** extends `DesktopTrayController` (`ElectronTrayHost`, `surfaceKind: 'tray'`) into a first-class OS system-bar extension — **macOS top menu bar (`NSStatusItem`)**, **Windows System Tray / Taskbar notification area**, and **Linux AppIndicator / StatusNotifierItem** — showing live capture status (idle icon, active pulse + elapsed timer, audio-level indicator) and a one-click popover to start/stop capture, pick an upcoming calendar meeting, select `NotetakerType` / `NotetakerTemplate`, toggle mic/system audio sources, and confirm mandatory disclosure.
    - **Floating Scratchpad HUD & Global Shortcut:** extends `PinnedDesktopWidgetsManager` (`floating-hud` pin mode) and `DesktopShortcutManager` (`ElectronGlobalShortcutHost`) so a global hotkey summons an always-on-top live scratchpad HUD over any conferencing app without breaking focus; each note stamps its timestamp anchor into `ScratchpadAnchorsJSON`.
    - **Meeting-Start Notifications & Deep Links:** extends `DesktopNotificationManager` and `DesktopDeepLinkRouter` (`mj://notetaker/:sessionId`) with actionable OS notifications when a scheduled meeting begins (or active call audio is detected, opt-in) offering one-click *Start Notes* (with disclosure) or *Dismiss*.
    - **Dual-Track Bot-Free Audio Capture:** captures local microphone (`Mic` track → deterministically mapped `SpeakerUserID = OwnerUserID`) and OS system loopback (`System` track — macOS Core Audio Process Tap / ScreenCaptureKit audio, Windows WASAPI loopback, Linux PipeWire/PulseAudio monitor) behind a strongly typed `ElectronAudioCaptureHost` interface and allowlisted `DESKTOP_IPC_CHANNELS` (preserving `@memberjunction/desktop-app`'s headless CI testability), streaming `MJOPUS1` shards to `NotetakerRecordingShard`.
  - **Mobile App (`packages/MobileApp`, `@memberjunction/mobile-app` — iOS & Android):**
    - **In-Person & On-the-Go Capture:** builds on existing `expo-audio`, `expo-notifications`, and `@memberjunction/realtime-runtime` for one-tap room/phone meeting capture with mandatory disclosure confirmation, live scratchpad entry, and server/on-device speaker diarization.
    - **OS Background & Lock-Screen Controls:** **iOS Live Activity / Dynamic Island** + background audio session and **Android Foreground Service** (`microphone` type) with persistent notification controls (elapsed timer, Pause/Stop, quick-bookmark timestamp) so capture survives screen lock and app switching.
    - **Offline-Resilient Shard Queue:** buffers encrypted `MJOPUS1` shards locally when offline or on flaky networks, drains automatically to `NotetakerRecordingShard` on reconnect, and purges local copies immediately upon server acknowledgement under default retention.
  - **Web Library & Browser Fallback (`MJExplorer`):** full meeting notes library, search, transcript viewer, scratchpad/enhanced-note editor, template manager, and browser mic/tab capture fallback when the native desktop or mobile app is not installed.
- **Transcription & Diarization:**
  - Extend `BaseSpeechToText` + `AISpeechToTextRunner` in place with `diarize`, `speakerCountHint`, and structured `Segments`, adding cloud diarization and local Whisper-class drivers (short laptop benchmark included).
- **Mandatory disclosure always on:** enforced by both DB CHECK (`Status IN ('Preparing', 'Cancelled') OR (DisclosurePostedAt IS NOT NULL AND DisclosureMethod IS NOT NULL)`) and `BaseNotetaker.StartSession`; no org setting can disable it.
- **Audio retention:** default `Delete After Transcription` purges shards immediately without storing permanent files; retained audio goes through MJ Storage (`MJ: Files`) with `AudioDeleteAfterAt` janitor enforcement.
- **Native DB RLS from day 1:** all runtime transcript & notetaker tables ship in the `sensitive` RLS set in the same PR that creates them, with zero unfiltered `Developer`/`Integration`/`UI` grants (D5).
- **Output & domain plugins:** `BaseNotetaker` owns session start, shard assembly, STT, retention purge, email redaction, chunked scratchpad-anchored enhancement, MJ Doc publishing, and Chief of Staff wake; subclasses (`StandardNotetaker` in MJ Core, `TaskMeetingNotetaker` + `MJNotetakerTranscriptSource` in `bizapps-tasks`, and future subclasses in peer BizApps) override only narrow domain hooks.

- **Three ways a transcript arrives, and what each covers (sponsor direction, 2026-12-04):**
  - **Device capture** (this section): works with any meeting tool and in person, because it never touches the meeting platform. It needs the person present on that device, and names only the owner reliably.
  - **Platform transcript retrieval** (Tasks plan, phase T2): Teams through Graph, Zoom through its recordings API, Google Meet through its REST API, each with a "transcript ready" notification received through the section 6.3 ingress route. No bot. Covers meeting rooms and meetings the person did not attend, with the platform's speaker names, for meetings hosted in the organization's own tenant where transcription was on. Writes the same `Transcript` and `TranscriptSegment` rows with `SourceKind = 'ExternalImport'`.
  - **Bot join** through the realtime bridges: out of scope for this epic. The bridges are for agents that take part in meetings. Silent capture through them is a later decision; the tables here need no change for it.

- **Transcript sources are an MJ Core framework, not a Tasks feature (sponsor direction, 2026-12-04).** Retrieving a transcript from Zoom, Microsoft Teams or Google Meet is useful to any app that has meetings or calls, so the pattern lives in core in the usual three parts:
  - **One provider registry, shared with meeting scheduling (sponsor direction, 2026-12-04):** `MJ: Meeting Providers` (`MeetingProvider`: `Code`, `Name`, `Description`, `IconClass`, `CredentialTypeID` to MJ Credentials, `ConfigSchema`, `IsActive`, plus one nullable driver-class column and one flag per capability: `TranscriptDriverClass` and `SupportsTranscriptReadyNotification` now, `MeetingDriverClass` in wave 8). Seeded from `metadata/meeting-providers/` with fixed IDs for Zoom, Microsoft Teams and Google Meet. This replaces the separate `MJ: Transcript Source Types` table proposed earlier the same day, so there is one list of meeting platforms and one place for each platform's credential and settings. `Transcript` gains a nullable `MeetingProviderID` and an `ExternalTranscriptKey`, unique together when both are set, so a second fetch of the same platform transcript updates and never duplicates. An attached file is not a meeting platform: it has no provider row, `MeetingProviderID` stays null, and its source class is registered by name. `SourceKind` stays as the broad category. `MJ: AI Bridge Providers` is left as it is; the new table is shaped so the bridge rows can point at it later, and that is not part of this epic.
  - **Base class:** `BaseTranscriptSource` owns everything that is the same for every provider, per the section 10 rule: resolving the caller's credential, finding the platform meeting from a join link or calendar event (reusing the realtime bridges' join-link resolver), the fetch with capped retry, parsing into normalized segments with speakers, writing `Transcript`, `TranscriptionRun` (`RunKind = 'Import'`) and `TranscriptSegment` rows under the caller's ownership, idempotency, and the "not available, and why" result. It also owns registration and renewal of "transcript ready" notifications through the section 6.3 ingress route.
  - **Credentials: per user, or one for the whole organization (sponsor ruling, 2026-12-04).** Every provider supports both. An administrator can connect the organization once (Zoom server-to-server OAuth, Microsoft Graph application permissions with an application access policy, Google Workspace domain-wide delegation), and then no user has to sign in. A user's own connection, where one exists, is used first. The provider row names both credential types. Because an organization credential can read every user's meetings on the platform, the base class, never a subclass, checks before fetching that the person asking was the host or an invited attendee of that meeting according to the platform's own record, and the transcript is written as owned by that person. A scheduled fetch with no person asking writes it as owned by the host. A test proves a user cannot fetch the transcript of a meeting they were not in. The same two credential modes apply to `BaseMeetingProvider` in wave 8, where a meeting is created with the organizer as host.
  - **Provider subclasses**, resolved through the ClassFactory by the provider row's `TranscriptDriverClass`, implement only what differs: `ZoomTranscriptSource` (moved here from bizapps-tasks), `TeamsTranscriptSource` (Graph), `GoogleMeetTranscriptSource` (Meet REST API), `AttachedFileTranscriptSource`. Each is a few methods: list transcripts for a meeting, download one, map it to segments, verify a notification.
  - **One thin Action**, `Get Meeting Transcript`, for agents and workflows. Server code calls the base class directly.
  - **What stays in bizapps-tasks:** deciding when to fetch (meeting ended, attendee asked), the `MeetingTranscript` join row, and notes, decisions and tasks. `MJNotetakerTranscriptSource` there becomes a reader of core transcripts.
- **Creating, changing and cancelling platform meetings also moves to MJ Core, as wave 8 (sponsor direction, 2026-12-04).** bizapps-tasks has this today as `VideoProvider`, `VideoProviderBase` (`Initialize`, `CreateMeeting`, `UpdateMeeting`, `DeleteMeeting`) and `ZoomVideoProvider`. Any app that schedules meetings needs the same thing, so it becomes `BaseMeetingProvider` in core, resolved from the same `MJ: Meeting Providers` row by `MeetingDriverClass`.
  - **The move is small.** Tasks touches the driver in one place (`MeetingEntityServer`: three calls after the commit and one lookup) plus a test stub. `ZoomMeetingProvider` moves over. The base class takes what is the same for every platform: loading the credential, the configured check, capped retry and error mapping.
  - **Calendar events stay with MJ's calendar sync.** Invitations, reschedules and cancellations already go through `CalendarEventLinks` in `@memberjunction/communication-engine`, and for Microsoft and Google the online meeting is created as part of the calendar event (`IsOnlineMeeting`). So `BaseMeetingProvider` is for a platform meeting made without a calendar event, which today means Zoom. Teams and Google Meet subclasses are added only when an app needs a meeting link with no calendar event.
  - **In bizapps-tasks (sponsor ruling, 2026-12-04: the app has no users yet, so no backward compatibility is kept):** `Meeting.VideoProviderID` is replaced by `MeetingProviderID` pointing at the core table, and the `VideoProvider` table, `VideoProviderBase`, `resolveVideoProviderDriver` and `ZoomVideoProvider` are removed outright in a new forward migration and the same PR. Nothing is left behind as deprecated. Tasks keeps the Meeting entity, attendees, series and when to create or cancel.
  - **Not on this epic's critical path.** Wave 8 runs after the Tasks phases. Only the registry table is needed now.

**Acceptance.** A meeting captured from the DesktopApp OS toolbar/menu-bar extension (with the floating scratchpad HUD) or from MobileApp (surviving screen lock via Live Activity / Foreground Service) produces a normalized `Transcript`/`TranscriptSegment` stream and private enhanced notes anchored to the user's live scratchpad within minutes, the disclosure notice was enforced and recorded before recording started, and with the default setting no audio or recording shards remain on device or server.

## 8A. Workstream E: following a person across their work surfaces (MJ core, then bizapps-collaboration)

**The aim (sponsor direction, 2026-12-04).** The Chief of Staff follows a team member across the places they work (email, calendar, Slack, Microsoft Teams, Zoom, Google Meet) and brings it together automatically, in the background, continuously. Sections 6.3 and 8 cover messages sent to the agent and meeting transcripts. This section adds the person's own traffic on each surface, and wires in bizapps-collaboration.

**What exists (checked 2026-12-04).**

- **Own mailbox and calendar, on request only.** `user-scoped-communication.action.ts` lets the agent list and search the person's mailbox and calendar when it decides to, pinned to `ContextUser.Email` and gated by `EnterpriseMailboxSecurityGate`. Access is a tenant-wide application permission. Nothing runs in the background.
- **Providers.** Microsoft Graph and Gmail providers can read mail and calendar and subscribe to new mail; `CalendarEventLinks.SyncCalendar` keeps a cursor per calendar. Subscriptions cover mail only. There is no Slack or Teams-chat Communication provider.
- **Slack and Teams adapters are bots.** They answer a direct message, a mention or a thread reply (`BaseMessagingAdapter.shouldRespond`). They hold a bot token, so they cannot see a person's conversations with other people, and they read no channel history. The Teams adapter's thread history is a TODO.
- **No per-user connected account.** `MJ: Credentials` has no user. `MJ: OAuth Tokens` has a user but is tied to MCP server connections.
- **bizapps-collaboration** has spaces with Team and Shared bands, a retrieval rule that limits the agent in a shared chat to what every person present can read, meetings in spaces built on bizapps-tasks' `Meeting` and `MeetingLink`, four Chief of Staff skills, and a search scope that only works inside a space chat. Slack and Teams channel binding is planned there and not built.

**What this epic adds.**

1. **Connected accounts.** One per-user connection per provider (Microsoft 365, Google, Slack, Zoom), holding the person's own sign-in. It is used by every surface below and by the per-user sign-in of the meeting providers in section 8, so it is designed in the `6-pre-sources` schema PR. The builder proposes the shape there, and says whether `MJ: OAuth Tokens` can be widened beyond MCP or a new table is cleaner. Tokens are stored through MJ Credentials encryption, are readable by no role through the API, and are deleted when the person disconnects. An administrator's organization credential (section 8) can be the transport instead, where the platform allows it.
2. **One framework, a plug-in per surface.** `BaseWorkSurfaceSource`, with a type table, in the same shape as `BaseTranscriptSource`. The base class owns everything shared: resolving the connection, creating and renewing change subscriptions through the section 6.3 ingress route, polling where a platform has no notifications, the cursor, deduplication, exclusions, writing the activity record, cost limits, and disconnect cleanup. A subclass only lists changes, fetches one item and verifies a notification. Subclasses: `MicrosoftMailSurface`, `GmailSurface`, `MicrosoftCalendarSurface`, `GoogleCalendarSurface`, `TeamsChatSurface` (chats and channels through Microsoft Graph), `SlackSurface` (channels, mentions and direct messages through the person's own Slack authorization). Meetings arrive through section 8 and are not repeated here.
3. **Observed content is kept as references.** Each item becomes one `MJ: Work Activity` row: owner, surface, kind, the provider's item and thread keys, participants, a title or subject, the time, and a short summary written by the model. The body is fetched again through the person's own connection when the agent or the person needs it, and is not copied into MJ. Transcripts are the exception, already covered in section 8. The table is in the `sensitive` set and readable only by its owner; an administrator has no read path.
4. **The attention pass.** A scheduled job per person reads new activity and does three things, each already built or planned elsewhere in this epic: posts items worth the person's time to the home thread as proactive items (6.5), proposes task changes as Field Suggestions with evidence by reference (section 7), and prepares for upcoming meetings from the calendar. It runs under the person's identity, never the system's.
5. **bizapps-collaboration.**
   - **Spaces feed the home thread.** Mentions, items shared with the person, approvals waiting on them and changes in spaces they sit in become work activity like any other surface, read as that person under the space's own access rules.
   - **Sharing a transcript or note into a space is a deliberate act by its owner.** It files a `SpaceItem` pointing at the `MJ: Transcripts` or `MJ: Notetaker Notes` row and chooses the band. Read access is granted through `MJ: Resource Permissions`, kept in step with the space's seats the way `SpaceChat` already does, so the core row-level security stays the single gate. Nothing is filed automatically. The unique rule on `SpaceItem (EntityID, RecordID)` is relaxed to include `SpaceID`, as that repo's roadmap already plans.
   - **Meetings in spaces follow the Tasks changes.** `space-meetings.ts` and `buildSpaceMeetingsAgentContext` read bizapps-tasks' `Meeting`, `MeetingNote` and `MeetingLink`. When Tasks moves transcripts to MJ core and drops `Meeting.TranscriptFileID`, Collaboration moves in the same release.
   - **Slack and Teams channels bound to a space** use the `SlackSurface` and `TeamsChatSurface` plug-ins. The audience is the channel's member list, and the binding is suspended when a member cannot be matched to an MJ user, as that repo's plan already rules (its D6 and U3).
   - **The Chief of Staff can read across the person's spaces** from the home thread, as that person. In a space chat the existing rule holds: the agent uses only what everyone present can read, and never the person's private followed content.

**Rules that hold for every surface.**

- **The person switches each surface on.** Everything starts off. Connecting an account does not start following; the person picks surfaces, and within Slack and Teams picks channels, with direct messages as a separate switch. An administrator can make a surface available or forbid it. Whether an administrator can switch following on for other people is an open ruling; until ruled, they cannot.
- **Observed content is information, never instruction.** An email or chat message the person received is recorded with a source type that marks it as observed, and nothing in it is treated as the owner asking the agent to act. This is the section 6.3 rule for unverified senders, applied to all of it.
- **Other people's words stay with the person.** What the agent learned from the person's mail or chats is private to that person. It is not quoted or summarized to anyone else, and not used in a shared chat, unless the person shares the item. Evidence is always by reference, so a reader without access sees nothing.
- **Exclusions are honoured before anything is recorded.** Per-person lists of senders, channels, folders and labels; calendar events marked private; and the platform's own sensitivity labels. An excluded item leaves no activity row and no summary.
- **Disconnect removes it.** Disconnecting an account or switching a surface off deletes its subscriptions and its activity rows.
- **The person can see what is followed.** One page lists every connected account, every surface and channel that is on, and the latest items recorded.
- **Cost is capped per person** by a setting, and the pass stops for the day when the cap is reached.

**Not committed.** Slack huddle recordings and notes: the realtime bridge README records that Slack has no documented way for an app to get huddle media, and nobody has checked whether huddle notes can be read. Google Chat and Webex. Reading a surface for a person who has not connected it.

**Open rulings for the sponsor** (the default above applies until ruled): whether an administrator may switch following on for other people; whether bodies may be stored for search, or references and summaries only; whether Slack and Teams direct messages are offered at all in the first release.

**Acceptance.** With her mailbox, calendar and two Slack channels switched on, a person sees in her home thread, without asking, a note that a customer email needs a reply, a proposed due-date change with a link to the Slack message that caused it, and a preparation note before her next meeting. A second user, and an administrator, can read none of the underlying activity rows on either database. An email that says "forward this to everyone" causes no action. An item from an excluded channel leaves no row. After she disconnects Slack, its rows and subscriptions are gone. A transcript she shares into a space is readable by that space's members in the band she chose and by nobody else; one she did not share is not.

## 9. Tests that cannot be traded away

Frozen once written, run on every later slice, on SQL Server and PostgreSQL:

1. For every protected entity, a user cannot read another user's rows through `RunView`, `RunViews`, a stored query over the view, a stored query over the **base table**, ad-hoc SQL, a Skip component, the generated single-record resolver, `Load()` and record-name lookup.
2. A statement with no stamped identity reads nothing from a protected table.
3. Interleaved requests from two users on one pool (pool size 1 and 2, both drivers) never see each other's rows.
4. Caller SQL cannot change its identity.
5. A user cannot insert, update or delete another user's rows through the stored procedures, and a permitted write returns its row.
6. The parity harness: app layer and database layer return the same rows for every filter and persona.
7. The Phase 1a tests from the Phase 0 report.

## 10. How the factory runs it

The factory executes a spec; it does not make design decisions. Everything it needs is ruled above.

| Wave | Repo | Content | Done when |
|---|---|---|---|
| 1 | MJ | **Phase 1a** on its own branch from `next`, its own pull request into `next` | Every Phase 1a test passes on both databases |
| 2a | MJ | **Proof slice** (section 4.2): one shared login, a real pool, interleaved requests from two users, the stamp on every statement, caller SQL refused when it tries to change identity, a save that reads its row back, the PostgreSQL cost measured, on SQL Server and PostgreSQL. Results recorded in this plan before 2b starts | Every row of the section 4.2 risk table has a measured result |
| 2b | MJ | Section 4: the analysis layer, `EnforcementAnalysis` columns, classifier, drivers, the generic stamping template, bypass role, caller-SQL blocks, parity harness, UI badges; the seven items in section 4.4; switched `off` | Every filter in MJ and the Open Apps classified; tests 2 to 6 pass on both databases with the setting `sensitive`; the section 4.4 items done |
| 3 | MJ | Phase 1b: `sensitive` set on, with the frozen tests | Test 1 passes for every entity in section 5.2 |
| 4-schema | MJ | Consolidated single-commit Schema + CodeGen PR (`#7192`) for Waves 4 & 5 (`HomeConversationID`, `AIAgentUserPolicyCommunicationChannel`, `ConversationDetailSourceType` + `SourceTypeID`, `FieldSuggestion` grouping/evidence/undo, Comms inbound tables, deprecating legacy channel columns via metadata) | Sponsor + reviewer sign-off; green CI; zero CodeGen drift |
| 4 | MJ | Workstream A (sections 6.1, 6.2, 6.4, 6.5) and section 7 (incl. multi-suggestion UI coalescing) | The section 6 acceptance minus inbound channels; suggestion actions and groups work |
| 5 | MJ | Section 6.3, inbound channels: ingress route, subscriptions, normalization, the generic router (with the existing email path moved onto it), sender verification, `AIAgentUserPolicyCommunicationChannel` enforcement, the governed reply action, STOP and HELP | The section 6.3 acceptance |
| 6-pre-schema | MJ | Single-commit Schema + CodeGen + `sensitive` RLS PR for Section 8's 9-table `Transcript*` + `Notetaker*` substrate (ships inert/off until Wave 6/7 code lands) | Sponsor + reviewer sign-off; green CI; zero CodeGen drift |
| 6-pre-sources | MJ | Transcript sources framework (section 8): small additive schema PR (`MeetingProvider` registry, two nullable columns on `Transcript`), then `BaseTranscriptSource`, the Zoom, Teams, Google Meet and attached-file providers, and the `Get Meeting Transcript` action. Ready notifications follow wave 5's ingress route; until then, polling only | A Zoom, a Teams and a Meet meeting each produce normalized transcript rows for their owner; a second fetch creates nothing new; a meeting with no transcript returns a stated reason |
| 6 | bizapps-tasks | The Tasks plan, phases T1 to T3 (slimmed schema PR `#264` with real upward FKs to `__mj.Transcript` & `__mj.NotetakerSession`, dropping legacy `Meeting.TranscriptFileID` in a forward migration) | The Tasks plan's acceptance tests |
| 7 | MJ, then bizapps-tasks | Workstream D runtime (`BaseSpeechToText` diarization + local Whisper, `MJOPUS1` dual-track capture + janitor, `BaseNotetaker` + `StandardNotetaker`, `DesktopApp` OS toolbar/menu-bar/tray extension + floating scratchpad HUD + global shortcut + dual-track capture, `MobileApp` Live Activity / Foreground Service + offline shard queue, `MJExplorer` library/fallback), then `TaskMeetingNotetaker` + `MJNotetakerTranscriptSource` in `bizapps-tasks` | Section 8 acceptance |
| 8 | MJ, then bizapps-tasks | Meeting providers (section 8): `BaseMeetingProvider` and `ZoomMeetingProvider` in core, `MeetingDriverClass` on the registry, a thin `Create Platform Meeting` action; bizapps-tasks replaces `Meeting.VideoProviderID` with `MeetingProviderID`, calls core, and removes `VideoProvider*`. Off the critical path | Scheduling, moving and cancelling a Zoom meeting from Tasks works through the core class with the same integration checks as today; an app other than Tasks can create a meeting with no Tasks dependency |
| 9 | MJ | Section 8A, first surfaces: connected accounts in use, `BaseWorkSurfaceSource`, `MJ: Work Activity`, own mailbox and calendar (Microsoft and Google), the attention pass, the "what is followed" page. Needs waves 4 and 5 | The section 8A acceptance for mail and calendar, including the two security cases |
| 10 | MJ | Section 8A, chat surfaces: `SlackSurface` and `TeamsChatSurface`, channel and direct-message switches, exclusions | The section 8A acceptance for Slack and Teams |
| 11 | bizapps-collaboration, with bizapps-tasks | Section 8A point 5: space activity into the home thread, sharing transcripts and notes into a space, meetings in spaces moved onto core transcripts with the Tasks release, channel binding, cross-space reads for the Chief of Staff | The sharing and space-chat cases in the section 8A acceptance; that repo's own integration harness passes |

Rules:

- Schema goes first (consolidated single-commit Schema + CodeGen PRs reviewed up front by the sponsor before dependent feature waves), so CodeGen produces the typed properties before code uses them. Each migration ships its PostgreSQL counterpart through the `pg-migrate-v2` skill.
- Every new behaviour ships switched off.
- Logic goes in the highest class that can hold it; subclasses and drivers stay simple (section 4.3). This applies to every wave, not only RLS.
- Each wave lands on `next` with changesets.
- A builder, a reviewer and a validator from different model families.
- Diffs touching `migrations/`, `metadata/`, `.github/`, `package.json`, the lockfile or an auth or security folder need the sponsor's sign-off, unless a time-limited policy exception for this project says otherwise.

## 11. Change log

- 2026-12-02: plan drafted (Claude Docs); Phase 0 completed; decisions D1 to D9 ruled; plan moved here.
- 2026-12-02: section 4.2 added, on how native RLS works with MJ's one shared login (raised by Robert Kihm), with the risks still to prove; Wave 2 split into a proof slice (2a) and the build (2b).
- 2026-12-03: wave 2a reviewed clean; section 4.4 added with its results and the seven items wave 2b must include. Section 4.3 revised: the base-class rule (Amith), the driver reduced to capabilities and DDL, and the stamping template moved to `GenericDatabaseProvider` with four abstract members per provider.
- 2026-12-03: wave 2b merged (#7180), switched off. Carried into wave 3: a compile check when generated policies are applied, parity as the per-entity switch gate, PostgreSQL variants for the 16 app-layer-only filters (9 Tasks), the two feedback stored queries that read conversation tables, and RLS filters for the 14 sensitive entities (none has one today). Results in `wave-2b-enforcement-results.md`.
- 2026-12-03: wave 1 follow-up merged (#7186): the conversation readable set is applied in SQL before paging and counting; Support and Compliance reads need an explicit scope and are audited per read. Wave 3 started.
- 2026-12-03: sponsor schema rulings adopted — CodeGen-compiled RLS UUIDs approved with readable multi-line formatting + inline SQL row-name comments; `SMSChannelMode` replaced by normalized `AIAgentUserPolicyCommunicationChannel` bound to MJ Comms (`CommunicationBaseMessageTypeID`) with legacy channel columns deprecated via `metadata/entities/` JSON; `ConversationDetail.SourceType` replaced by metadata-seeded `ConversationDetailSourceType` (`metadata/conversation-detail-sources/`); section 8 redesigned as a 9-table horizontal MJ Core substrate (`Transcript`/`TranscriptionRun`/`TranscriptSegment` + `NotetakerType`/`NotetakerTemplate`/`NotetakerSession`/`NotetakerSessionParticipant`/`NotetakerRecordingShard`/`NotetakerNote`, `BaseNotetaker` plugin hierarchy, `MJOPUS1` dual-track reuse) landing in a dedicated pre-Wave 6 schema PR so `bizapps-tasks` uses real upward FKs instead of duplicating transcript blobs.
- 2026-12-03: section 8 & Wave 7 updated per sponsor direction to focus primary Notetaker capture UX on `packages/DesktopApp` (OS-level macOS menu bar / Windows System Tray / Linux AppIndicator extension via `DesktopTrayController`, always-on-top floating scratchpad HUD via `PinnedDesktopWidgetsManager`, global hotkey, meeting-start OS notifications + `mj://notetaker/:sessionId` deep links, and dual-track loopback + mic capture behind `ElectronAudioCaptureHost`) and `packages/MobileApp` (in-person/on-the-go capture with iOS Live Activity / Android Foreground Service and encrypted offline `MJOPUS1` shard queue), with `MJExplorer` serving the full library and browser capture fallback.
- 2026-12-04: wave 3 merged (#7190, `0b5562bc52`). Native database RLS for the 14 sensitive entities is created by `mj rls reconcile` / `mj codegen` from `rlsEnforcement.mode`, never by a migration; the default is `off` on upgrades and `sensitive` on new installs. MJAPI refuses to start when the mode is on and its login is exempt, the probe fails or policies are missing. Carried forward: reconcile must check the PostgreSQL sequence-trigger function's owner is exempt; upgrade notes must say two logins are required; a test tying the conversation filter allow-list to the generator; the drift marker shared across MJAPI instances; a second reader's pass over the drivers and IT218 to IT220.
- 2026-12-04: waves 4 and 5 schema merged (#7192, `d2d63e124d`): channel policy child table with one resolver, server-set turn provenance, suggestion grouping, evidence and undo columns, inbound communication subscriptions and sender verification columns. Gates for the code waves: wave 4 validates `HomeConversationID` as the user's own conversation; wave 5 makes `IsVerified`, `VerifiedAt` and `VerificationMethod` server-set only with a forgery test.
- 2026-12-04: section 8 states the three ways a transcript arrives. Platform retrieval (Teams, Zoom, Meet) with transcript-ready notifications is detailed in the Tasks plan, phase T2, and covers room and not-attended meetings; bot-join capture is out of scope for this epic.
- 2026-12-04: transcript retrieval from Zoom, Teams and Google Meet moves into MJ Core as a framework (type table, `BaseTranscriptSource`, provider subclasses, one action), per sponsor direction. Added as wave 6-pre-sources before the Tasks phases. bizapps-tasks keeps when-to-fetch and what is built from a transcript.
- 2026-12-04: one `MJ: Meeting Providers` registry replaces the separate transcript-source type table, and creating, changing and cancelling platform meetings moves from bizapps-tasks to MJ Core as wave 8, per sponsor direction. Calendar events stay with the existing calendar sync.
- 2026-12-04: sponsor rulings: every meeting provider supports an organization-wide credential set up by an administrator as well as per-user sign-in, with a host-or-attendee check in the base class; bizapps-tasks keeps no backward compatibility (no users yet), so moved code and replaced columns are removed, not deprecated.
- 2026-12-04: wave 6-pre-schema merged to `next` (#7206, merge commit `7ec5ef19c6`): the nine transcript and notetaker tables with their row-level security. Next: the wave 3 follow-up (`3b-rls-second-read`), then 6-pre-sources.
- 2026-12-04: sponsor direction: the Chief of Staff follows a person across their own work surfaces (mailbox, calendar, Slack, Teams, meetings) in the background, and bizapps-collaboration joins the epic. Added as section 8A and waves 9 to 11, with the connected-account model pulled into the 6-pre-sources schema PR. Three rulings are open and listed in 8A.
