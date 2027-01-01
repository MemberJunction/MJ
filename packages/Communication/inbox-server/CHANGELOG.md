# @memberjunction/inbox-server

## 6.3.0-edge.9

### Minor Changes

- de4e013: Add dedicated Agent-owned Unified Inbox accounts (`InboxAccount.AgentID`), canonical normalized unique agent email/phone columns and cross-provider bridge identity constraints, message trust/sanitizer/agent-handled columns, nullable permanent `BodyRetentionDays`, the `SendGridMail` Unified Inbox channel provider, deterministic Tier-0 inbound sanitization, facts-only untrusted summary action, entity/vector/CommunicationLog agent isolation guards, and Unified Inbox enforcement for inbox-backed agent email replies.
- b50cb91: Add dedicated Agent Inboxes section in the Unified Inbox (excluded from Combined View by default, with `?account=` URL round-trip and quarantine/provenance banners), lift the Simple My Agents Overview into L0/L1 `@memberjunction/agent-ux-core`, L1R `@memberjunction/agent-ux-react`, and L3A `@memberjunction/ng-agents` with an ultra-thin L4A Explorer host, and back overview loading, handle updates, and safety preset application with server-enforced Remotable Operations (`AgentInbox.GetAgentOverview`, `AgentInbox.UpdateAgentHandle`, `AgentInbox.ApplyPolicyPreset`).
- dfb7548: Auto-enable Tier-2 AI triage within durable spend caps and governance locks on dedicated Agent-owned Inbox accounts, register the `Get Agent Inbox Briefing` contributor action (`Role: Briefing`) on the `Inbox Management` skill, and inject a bounded owner-only Agent Inbox prompt digest with balanced external-data boundaries, checkpoint scrub, and `CleanContext` suppression.
- 0f4c647: Lift MJ's canonical Filter Builder and Filter Pill Bar into L0/L1 `@memberjunction/filter-core` and L1R `@memberjunction/filter-react` (with true lift-and-shift delegation in `@memberjunction/ng-filter-builder`), build the Agent Channel Rule Builder & Live Sample-Message Simulator on `@memberjunction/filter-core/dom` inside L0/L1 `@memberjunction/agent-ux-core`, L1R `@memberjunction/agent-ux-react`, and L3A `@memberjunction/ng-agents`, add server-enforced Remotable Operations (`AgentInbox.SaveChannelPolicyRule`, `AgentInbox.SimulateChannelPolicy`, `AgentInbox.GetUntrustedMessageSummary`), add Colleague Free/Busy and External Polite Decline presets with configurable `ColleagueDomains` (default `[]`), tool-less facts-only untrusted trust ratings, RFC 3834 1/day/sender polite decline enforcement, and the persistent `guides/AGENT_INBOXES_GUIDE.md` guide.
- b09fde2: Declared (virtual) columns: an entity's `Configuration.AdditionalSchemaInfo` (or `additionalSchemaInfo.json`) can declare columns CodeGen calculates in the base view or adds to the table, and settings for existing fields.
  - Eleven junction and action entities gain a `RecordName` name field, and four entities gain an `EntityAction` name column.
  - A name field someone pinned by hand stays the name, also when an upgrade adds a declared one; CodeGen warns about it.
  - A declared column is hidden from users who may not read what it is built from, and from everyone when it reads a server-only field, or an encrypted field the API may not decrypt.
  - CodeGen applies and retracts value lists, and materializes base views, only for entities in the schemas it manages.
  - A comment that quotes a hidden declared column or is anchored to one is hidden from the same users, and a comment is refused when the server cannot read the record to check it.
  - `spDeleteUnneededEntityFields` keeps the field of every declared column until CodeGen has finished removing the column.
  - Only a metadata push may set `Entity.Configuration.AdditionalSchemaInfo`, and only CodeGen may set `EntityField.Configuration.DeclaredColumn`.
  - `GetEntityRecordNames` makes one query per entity batch and reports a failed lookup separately from "no name".
  - `baseViewExcludedFields` no longer leaves out other computed columns.
  - On PostgreSQL, user search covers a declared text column that is marked searchable, although its field has no recorded length.
  - On PostgreSQL, rewriting a base view keeps the grants and the comment a database administrator gave it.
  - Sort, date and total pickers in views no longer offer fields hidden from the user.

- 5bed7dd: Explicit access grants for AI agents, AI skills, MCP server connections and file storage accounts:
  - Agent, skill, MCP server connection and file storage account permissions get a grant type: `Everyone`, `Role` or `User`. Access comes from explicit grants, plus the record owner, Owner-type users and the system user. `Everyone` grants apply to signed-in users, not anonymous ones.
  - The migration writes explicit rows for existing records so current access carries over, and shipped agents and skills carry `Everyone` grants in metadata. Related row-level security filters use the same rule.
  - When a new permission row sets only `UserID` or `RoleID`, the server sets `Type` to match. A saved grant can't be moved to another record.
  - Creators of new MCP connections and storage accounts get a grant row, saved together with the record.
  - Deleting a storage account or an AI skill also deletes its permission rows in the same transaction.
  - Open App installs, upgrades and `mj sync push` give catalog agents and skills that arrive with no permission rows an `Everyone` grant and a deprecation warning. When the records can't be read reliably, the step is skipped with a warning.
  - Default permissions for the `UI` role are updated in metadata.
  - The agent, skill and storage permission panels show and offer `Everyone` grants.

  Upgrade notes:
  - A record with no permission rows is available only to its owner, Owner-type users and the system user.
  - Grants on shipped agents and skills can be changed by Owner-type users and the system user. Grants on MCP connections and storage accounts can also be changed by users who hold modify (MCP) or write (storage) access through a grant; they can only grant access they hold themselves, and only Owner-type users and the system user can change `Everyone` grants. Entity-level permission on the permission tables alone is not enough.
  - MCP connection access comes only from explicit grants, ownership, Owner-type users and the system user.
  - Voice sessions always run through a co-agent (the shipped Realtime Co-Agent unless another is configured). An agent pinned to a web widget after the upgrade therefore needs grants for the widget's guest role (`Widget Guest`) on the agent, its co-agent and its parent agents. Colleague agents listed in a co-agent's configuration that were open to everyone before the upgrade also need a grant for the guest role. Widget guests are anonymous, so `Everyone` grants do not reach them.

- f0ddf1c: Enable the `Unified Inbox Background Sync` scheduled job (`metadata/scheduled-jobs/.inbox-background-sync-job.json`) by default (`Status: "Active"` instead of `"Disabled"`) so active inbound-capable Unified Inbox accounts synchronize automatically out of the box, with administrators able to disable the job as the single org-wide switch. Updated Unified Inbox guides and the live dual-DB background sync integration check to match the active-by-default configuration.
- 49c0e2c: Enforce fail-closed `CachePolicy: 'NoCache'` across Unified Inbox synchronization, reconciliation, outbound approvals/drafts/cancellations, search, semantic vector indexing, AI triage/promotion, graph contribution, and live read-through hydration, and align `LocalJsonMultiSource` channel capability metadata with its cached driver configuration.
- f60591d: Add opt-in mailbox snooze folder/label mirroring (`MJ Snoozed`) across Microsoft Graph (Outlook), Gmail, and LocalJson providers with metadata-driven `SupportsSnoozeFolderMirror` capability, user preference `Inbox.MirrorSnoozeToFolder` (default `false`), durable per-message reconciliation, and deterministic integration test coverage (`IT262`).
- e2e3f20: Add scheduled background sync for inbound-capable Unified Inbox accounts (Outlook, shared mailboxes, Microsoft Teams, Gmail, MJ Collaboration, and Agent Inboxes) with ten guarded SQL Server & PostgreSQL atomic lease, transactional write-fencing, bookkeeping, claim-fenced ACID reauth notification delivery, reconnect reset, and live-anchor config stored procedures plus `TR_InboxAccount_GuardOperationalUpdate`; strict per-owner and scoped background principal isolation; resumable Gmail and Teams pagination with anchored watermarks; bounded concurrency with jitter/backoff/Retry-After cooldown preservation; explicit stage-tracked ingestion crash recovery; open-browser quiet coexistence with generated `InboxSyncAccountInput.Automatic` foreground fallback; Chief of Staff overnight briefing action (`Get Inbox Briefing Summary`); and fail-closed batched `Work Surface Poll` overlap deduplication.
- c9e096d: Add Unified Multi-Account Availability, Governed AI Agent Scheduling Actions, and MJ Pages Public & Team Booking Links (`/book/{profile}/{event}`).
  - **Dual-DB Schema & Stored Busy Projection (`migrations/v6/` + `migrations-pg/v6/*.pg.sql`)**: Introduces 7 scheduling & booking tables (`CalendarAvailabilityAccount`, `CalendarAvailabilityProjection`, `AvailabilitySchedule`, `SchedulingHostPool`, `SchedulingHostPoolMember`, `SchedulingEventType`, `SchedulingBooking`) and extends `PublicEndpoint.ResourceType` with `'Booking'`. Maintains privacy-stripped `{ StartAt, EndAt, BusyStatus }` windows across opted-in accounts (`Both` | `PublicOnly` | `OwnerOnly`) without storing or exposing event titles or attendees.
  - **L0/L1/L1R/L3A Scheduling & Booking UI (`@memberjunction/scheduling-core`, `@memberjunction/scheduling-react`, `@memberjunction/ng-inbox-workspace`, `@memberjunction/ng-dashboards`, `@memberjunction/react-display-showcase`)**: Adds DST-safe IANA timezone & interval availability math, Owner vs Colleague privacy-projected Team Scheduling Assistant inside Unified Inbox (`?view=scheduling`), and One-on-One / Collective / Round-Robin booking widget in Angular, React 19, and React Display Showcase.
  - **Governed AI Agent Scheduling Actions & Concurrency-Safe Booking Engine (`@memberjunction/inbox-server`)**: Adds `Find Unified Availability`, `Find Mutual Meeting Times`, `Schedule Calendar Invite`, and `Reschedule or Cancel Booking` actions plus 6 Inbox scheduling Remote Operations. Enforces per-host `ConsentStatus` + `PolicyRevision`, sorted transaction-scoped DB locks (`sp_getapplock` / `pg_advisory_xact_lock`), Hold-First + Risk-Based 6-digit OTP verification, two-phase host-only calendar dispatch, async conferencing fallback, and single-use HMAC-SHA256 revision-bound manage links.
  - **Public & Team Booking Edge (`@memberjunction/server`)**: Mounts pre-auth `/book/:profile/:event` SSR booking pages and `/booking/v1/*` + `/booking/page-island.js` endpoints (strictly separate from `/meet/*`), serving anonymous slot queries exclusively from Stored Busy Projection with per-request nonce CSP, rate limiting, honeypot protection, and zero-leak slot payloads.
  - **3-Layer Testing (`IT266` + `T203`)**: Adds deterministic SQL Server & PostgreSQL integration checks (Functional, Concurrency Lock Race, Cyber/AuthZ/Consent/Zero-Leak) and MJ Explorer regression test `T203`.

### Patch Changes

- 9479376: Bridge MJ Core scheduling (`/book`), MJ Meet rooms, calendar event links, AI Memory follow-up task writers, and Explorer's Meet Home BizApps merge shim:
  - Fix schema drift in `meet-home-bizapps-merge.ts` (`Name`, `StartsAt`, `EndsAt`, `TimeZone`, `OrganizerPersonID`, `'InProgress'`, metadata-gated `CoreMeetingID`, avoiding direct writes to server-managed `VideoMeetingID`).
  - Bridge `/book` scheduling bookings to `MJ: Calendar Event Links` (canonical `ICalUID`), provision real `MJ: Meetings` LiveKit rooms via `MJMeetProvider` when `LocationMode === 'MJMeet'`, and dispatch strongly-typed post-booking lifecycle hooks (`BaseSchedulingBookingCreatedHandler` + `MJGlobal` events) with zero Core → BizApps compile coupling.
  - Extract pluggable `@RegisterClassEx` `BaseMeetingFollowUpTaskWriter` / `IBaseMeetingFollowUpTaskWriter` strategy in `meet-ai-memory-operations.ts` (defaulting to Core `MJ: Tasks` at effective priority `0` so downstream apps can target `MJ_BizApps_Tasks: Tasks`).
  - Add `guides/MEETINGS_ARCHITECTURE_GUIDE.md` documenting the 4-Tier Meetings Architecture, correlation keys, extension seams, IS-A subtype authoring, and testing patterns, indexed in `guides/README.md`.

- 68dde59: Persist all Unified Inbox and Calendar per-user UI preferences inside the strongly-typed `InboxUserSettings` JSON document stored in `MJ: User Settings` (`Inbox/UserSettings`) via `UserInfoEngine`:
  - Add `Stream` (`UnreadOnly`, `HasAttachmentsOnly`, `ActiveView`, `ActiveUserViewID`, `ChannelTypeID`), `Calendar` (`ViewMode`, `ShowMyDayRail`, `HiddenCalendarSourceIDs`, `SchedulingOpen`, `SchedulingSubView`), and `Layout.ListCollapsed` to `InboxUserSettings` and `InboxWorkspaceLayoutPrefs`, and fix `ParseInboxUserSettings` / `SerializeInboxUserSettings` so `ShowMyDayRail` and `CalendarViewMode` are no longer dropped on serialize/parse.
  - Wire every Inbox & Calendar UI toggle in `MJInboxWorkspaceController` and `MJInboxConnectedWorkspaceComponent` to persist via `UserInfoEngine` with JSON deduplication, synchronous-when-loaded hydration before initial fetch, `pagehide`/`visibilitychange`/`ngOnDestroy` flush via `FlushPendingSettings()`, explicit URL deep-link precedence, and graceful handling of stale saved IDs.
  - Delegate server-side `InboxUserSettings` parsing/serialization in `@memberjunction/inbox-server` to `@memberjunction/inbox-core` so server-side triage steering updates never strip client UI preferences.

- db29064: Fix Scheduling tab connected calendar availability, default profile slug derivation, and Create Booking Link form layout and bindings:
  - Automatically include active connected M365/Google calendars from `MJ: User Connected Accounts` (and active calendar `MJ: Inbox Accounts`) in Unified Availability with live privacy-stripped free/busy fallback and best-effort busy-only projection when no projection rows exist yet.
  - Prefer the user's display name (`SanitizeBookingSlug(name)`) over email local-part in `DeriveDefaultProfileSlug`.
  - Fix Duration `<select>` default selection binding (`30 minutes`), make the Create Booking Link form grid wrap cleanly without right-edge clipping, and harden Host Pool lookup/reuse and save error reporting.
- f080217: Enforce strict `MJ: Conversations` `ApplicationScope` isolation in `MJCollaborationInboxProvider` and `InboxService`: exclude application-scoped (`ApplicationScope = 'Application'`), application-bound (`ApplicationScope = 'Both'` or non-null `ApplicationID`), and `SystemUser`-owned conversations during sync, and fail closed across read-through (`GetThread`, `ListThreads`, `Search`), audience resolution, reactions, draft updates, and outbound reply dispatch — including for pre-existing legacy threads — while preserving global ad-hoc shared conversations.
- 3ffd2a8: Upgrade Unified Inbox attachment preview tiles to render real lazily hydrated raster image thumbnails (via `IntersectionObserver` and a bounded LRU object-URL cache with deterministic `URL.revokeObjectURL` teardown), inline `<video>` and `<audio>` players with single-active playback coordination and Preview Pane expansion across L0/L1 DOM, React 19 (`L1R`), and Angular (`L1A`/`L3A`), plus magic-byte raster thumbnail verification and expanded provider support across Teams `hostedContents`, Outlook, Gmail, OneDrive/SharePoint, and LocalJson.
- f076491: Add thread list multi-select (hover/active checkboxes, Cmd/Ctrl+Click, Shift+Click range, Select All visible, Esc clear), unobtrusive Bulk Action Bar, and capability-aware cross-provider Bulk Right-Click Context Menu; reconcile stale locally-unread Microsoft Teams threads ranked past the top-25 page and treat verified outbound-newest chats as read when Graph omits or lags viewpoint; and modernize and collapse Compose/Reply formatting toolbars by default behind a sleek metadata-driven `Aa` toggle while keeping rich-text keyboard shortcuts active.
- d914fb5: Switch Unified Inbox left-rail view badges to the standard unread-focused convention: show unread thread count (`InboxUnread`) on Inbox (hidden when `0`, subtly emphasized when `> 0`, with a `"<unread> unread · <total> total"` tooltip), show active counts on Needs Reply, Snoozed, and Starred only when `> 0`, and omit noisy left-rail badges on Archive, Sent, and Attachments while preserving counts in the center list header.
- f343fae: Add Core User Calendars in Unified Inbox across Microsoft Graph, Google Calendar, and LocalJson providers with capability-gated Week/Day/Agenda views, collapsible My Day split rail, live cross-calendar meeting invite conflict detection, read-only Meeting Prep Dossier, and React/Angular L0–L4A wrappers.
- fdd066b: Sign-in, authorization and server default updates:
  - One shared rule for how the built-in system and anonymous users are handled on every sign-in path: MJServer, the MCP server, the A2A server and API keys.
  - API key and magic-link invite records are created and changed through the server's own services.
  - New `userHandling.requireVerifiedEmail` setting. It is on in the config a new install starts from, the server logs a warning at startup when it is off, and `guides/AUTH_PROVIDER_VERIFIED_EMAIL_SETUP.md` covers provider setup.
  - Consistent authorization checks across a set of GraphQL resolvers and remote operations.
  - Read limits: `MaxViewRows` defaults to 100,000, `MaxQueryRows` (10,000) applies to ad-hoc SQL, `0` turns a row limit off (the byte limit still applies), and errors name the limit that applied.
  - Rate limiting is on by default, with a per-IP limit and a per-user GraphQL limit applied after sign-in. `rateLimiting.trustProxy` sets Express's `trust proxy` for deployments behind a load balancer.
  - `StrictBoolean()` in `@memberjunction/config` replaces `z.coerce.boolean()` in config schemas.
  - New package `@memberjunction/nunjucks-sandbox`, used by every package that renders Nunjucks templates. `@memberjunction/templates` keeps its existing exports.

  Upgrade notes:
  - The user named in `scheduledJobs.systemUserEmail` is the system user. It can't sign in with a token or use an API key. If an install set a real person's address there, change it to a dedicated address.
  - Config booleans accept `true`/`false`, `1`/`0`, `yes`/`no`, `y`/`n` and `on`/`off`, in any case. Any other value stops the server at startup with a message naming the setting. `ENABLE_INTROSPECTION=1` or `ENABLE_INTROSPECTION=TRUE` now turns introspection on; before, only the exact value `true` did.
  - Rate limiting is on by default. Behind a load balancer or proxy, set `rateLimiting.trustProxy` so each client gets its own allowance.
  - Prompt run options that change how a prompt runs (system prompt, model or configuration overrides, response format, validation and logging options) need Update permission on `MJ: AI Prompts`.

- bf182b1: Harden template compilation, action authorization, transport boundaries, entity write policies, and runtime resource limits across MJ core packages:
  - **Template engine & preloading:** Restrict compiler-internal loop identifiers (`loop`, `t_*`, etc.), async loop tags, and file-loader tags (`include`/`import`/`from`/`extends`) in `NunjucksCompileGuard`; enforce an explicit keyword allowlist (`AIModel`, `AllowFormatting`) on `{% AIPrompt %}` tags; preserve compile guards across `SetupNunjucks()`; enforce principal visibility, render budgets, and closed-scope isolation in template extensions while allowing server-rendered prompts (such as agent/voice prompts) to render for widget guests and non-template-reader users; parse `EntityDocumentTemplateParserBase` expressions in a single plan over original source (custom entity document functions are no longer evaluated); project `AgentDataPreloader` rows as plain objects per acting user; pin `nunjucks` to `3.2.4` across all workspace consumers and installer templates.
  - **Action engine, scheduled jobs & bindings:** Enforce server-owned `ActionExecutionPrincipal`/`ActionExecutionContext` and `ActionExecutionPolicy` inside `ActionEngineServer.RunAction` across GraphQL, MCP, routines, scheduled jobs, record processors, autotag pipelines, and nested workflow actions (supporting `RunNestedAction` for fixed server-declared helper actions, schema-declared child→parent wrappers, and runtime `actionChanges` with `mode: 'add'`); enforce write-time authorization on agent action, agent step, skill action, agent skill, entity action, invocation, and filter bindings; backfill NULL-owner shipped scheduled jobs to the system user on startup (even when `scheduledJobs.systemUserEmail` names a custom user), auto-assign ownership when an Owner activates an ownerless shipped job, run scheduler ticks and task-graph passes as fresh action roots (`RunAsActionRoot`), and refuse ownerless execution and non-Owner hijacking of other users' jobs; support alias-aware API key scope evaluation (`ID` and `Name`) and expose the `ResourcePattern` field in the Explorer API key creation dialog for non-Owner keys.
  - **Transport, multi-tenancy & administrative resolvers:** Enforce subscription-only execution and depth/alias/batch limits over HTTP and `graphql-ws`; remove global provider fallback in `TransactionGroupResolver`; add fail-closed multi-tenancy `PreDelete` and stored-row truth loading for tenant-scoped updates (admins now require a valid tenant header when multi-tenancy is enabled for tenant-scoped entities, while unscoped shared core entities remain readable without a tenant context); guard all four `IntegrationDiscoveryResolver` mutations and all `RSUResolver`, `RunTestResolver`, and `VectorizeEntityResolver` operations via `RequireAdministrativeAccess` (**note:** user API keys—including Owner user API keys—are rejected on `RSUResolver`, `RunTestResolver`, and `VectorizeEntityResolver`, which now require either the System API Key `x-mj-api-key` or an interactive Owner JWT); prevent non-Owner API key forging, scope escalation, or reactivation while still allowing Owners to revoke deactivated users' keys; add `Owner`-only server guards on core configuration entities (with system-user bookkeeping for MCP `LastSyncAt`) and entity-permission-backed template-write guards on `MJ: Template Contents` and `MJ: AI Prompts`.
  - **Diagnostics, error redaction, authentication & runtime policies:** Keep encryption key lookup metadata out of client responses and `.mjdiag` bundles while emitting deduplicated server-side warnings via `WithoutDiagnosticCapture`; redact raw database driver errors and unmarked application resolver errors (`"The operation failed."`) across GraphQL, REST, MCP, and A2A while preserving server-side diagnostic logs, client-safe validation/conflict/`REMOTE_BROWSER_REFUSED`/GraphQL protocol (`Unknown argument`, etc.) messages, and internal server diagnostics for ad-hoc SQL classification; keep `userHandling.requireVerifiedEmail` default `false` (opt-in `true` or implied by `inviteOnly: true`), treat local-dev tokens as verified internal identities, keep `verifiedEmailOptionalProviders` working for Entra ID tokens carrying only `preferred_username`, and skip `MJ: Authentication Providers` database rows whose `Name` matches a server-configured or environment-discovered provider (such as `'auth0'`) so database rows cannot override server configuration (**upgrade note:** installs that set provider env variables alongside a same-named `MJ: Authentication Providers` row to enable per-provider `requireVerifiedEmail` should move the provider into `mj.config.cjs` `authProviders`, enable global `userHandling.requireVerifiedEmail: true`, or remove the env variables); require verified-sender authentication evidence on inbound email wake triggers; keep `<mj-react-component>` defaulting to `'in-realm'` with opt-in `'iframe-opaque'` and approval-gated isolation policy; add `usage` and read-limit (`limits.resourceGuards`) settings, with default limits per user per day of `$10` of direct AI use (`usage.DailyCostUsd`, which also counts the user's agent runs) and `100` message recipients (`usage.DailyRecipients`) (**upgrade note:** both are on by default; raise them in `mj.config.cjs`, see "Usage and read limits" in the MJServer README), token/model-price-based daily AI usage reservations across `ExecuteSimplePrompt`, `EmbedText`, `RunAIPrompt`, and inline `{% AIPrompt %}` template tags (exempting system-key callers consistently), multi-channel recipient policy and daily caps on `send-single-message` (with a standalone default policy for CLI hosts), and request-scoped read/batch ceilings (`MaxViewRows: 10,000`, `MaxBatchItems: 100`) with `ServerOperationScopeManager.RunWithUnboundedRead` for trusted server scans and full-refresh fallback for differential cache overflow; gate the CodeGen database pool behind Runtime Schema Update enablement and verify read-only/ad-hoc pools independently; stop `CodeGenLib` from auto-granting `UI` read permission on newly created entities; add a reusable multi-principal live verification harness (`scripts/security/live-security-verification.mjs`).

- 84c62db: Fixes five smoke-test UX and runtime issues across Unified Inbox Calendar, Teams chat threads, MJ Diagrams Studio, and Text-to-Speech voice previews, and ships the Option C Morphing Workspace Switcher Pill for Inbox ↔ Calendar navigation:
  - Replaces the redundant static Inbox brand header next to the Calendar toggle with the high-contrast Option C Morphing Workspace Switcher Pill (`Inbox` with unread badge | `Calendar` | optional `Scheduling`) and contextual right-side primary CTA (`+ Compose` in Inbox, `+ New Event` in Calendar).
  - Adds an immediate skeleton shimmer grid and `"Loading calendar..."` spinner overlay to Unified Inbox Calendar while events load or date windows change.
  - Polishes the New Calendar Event modal to auto-focus Title on open, hide the Calendar dropdown when only one writable calendar exists, display an explicit spinner + `"Saving event..."` indicator while disabling fields during submission, and eliminates redundant account OAuth resolutions and `ListCalendars` round-trips in `InboxCalendarService.CreateEvent`.
  - Scopes Teams/chat message hover reaction pills strictly to the message bubble and floating pill (with `pointer-events: inherit` on descendants) rather than empty horizontal row whitespace.
  - Unlocks solo/offline editing and keeps the default Stencils shape palette open in `DiagramArtifactViewerComponent` when live Yjs collaboration sync is unavailable without remote collaborators, enforces conflict detection on panel-hosted diagram saves, and reserves edit-pause lockout for active multi-user conflict recovery and access revocation.
  - Adds `AI_VENDOR_API_KEY__OPENAILLM` fallback resolution for `OpenAIAudioGenerator` so OpenAI `gpt-4o-mini-tts` voice previews work out of the box when only the shared OpenAI API key is configured.

- a5054b0: Consolidate Data Viewing and Unified Inbox calendars onto a single canonical L0/L1 calendar stack (`@memberjunction/calendar-core`) with thin Angular (`@memberjunction/ng-calendar`, L1A) and React 19 (`@memberjunction/calendar-react`, L1R) adapters. Multi-account Inbox features (calendar sources sidebar, mini-month, conflict indicators, RSVP actions, live current-time line, loading skeleton, and Meeting Prep Dossier drawer) are strictly prop/event-gated and disabled by default so Data Viewing surfaces remain clean and 100% backwards-compatible. Eliminates duplicated calendar engines, DOM controllers, and CSS across `@memberjunction/inbox-core`, `@memberjunction/display-core`, `@memberjunction/inbox-react`, and `@memberjunction/mobile-app`, and documents the standing Lift-and-Gate anti-reinvention rule in `guides/UI_LAYERING_GUIDE.md`.
- Updated dependencies [86b37a2]
- Updated dependencies [de4e013]
- Updated dependencies [7b03e2c]
- Updated dependencies [91c8f10]
- Updated dependencies [b50cb91]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [0f4c647]
- Updated dependencies [d131c0f]
- Updated dependencies [45830d2]
- Updated dependencies [ad93126]
- Updated dependencies [2f3929d]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [ca5e5af]
- Updated dependencies [b744825]
- Updated dependencies [2fb1a39]
- Updated dependencies [e4faf5f]
- Updated dependencies [6a6b684]
- Updated dependencies [f0ddf1c]
- Updated dependencies [5db905b]
- Updated dependencies [68dde59]
- Updated dependencies [c416f75]
- Updated dependencies [9031c11]
- Updated dependencies [222197a]
- Updated dependencies [49c0e2c]
- Updated dependencies [4213d60]
- Updated dependencies [953f32c]
- Updated dependencies [79e78ad]
- Updated dependencies [bb702c3]
- Updated dependencies [5c4b582]
- Updated dependencies [3ffd2a8]
- Updated dependencies [f60591d]
- Updated dependencies [f076491]
- Updated dependencies [d914fb5]
- Updated dependencies [e2e3f20]
- Updated dependencies [7559c6b]
- Updated dependencies [f343fae]
- Updated dependencies [0fc1764]
- Updated dependencies [489bca4]
- Updated dependencies [345e3d8]
- Updated dependencies [89077b6]
- Updated dependencies [d2c28ec]
- Updated dependencies [6d352bd]
- Updated dependencies [08f9c75]
- Updated dependencies [b70c735]
- Updated dependencies [8cb6ecf]
- Updated dependencies [d9f9681]
- Updated dependencies [024dae9]
- Updated dependencies [ff750f8]
- Updated dependencies [48ba4c7]
- Updated dependencies [b1ad22f]
- Updated dependencies [9c21173]
- Updated dependencies [fdd066b]
- Updated dependencies [bf182b1]
- Updated dependencies [14c53f6]
- Updated dependencies [ef89166]
- Updated dependencies [84c62db]
- Updated dependencies [a5054b0]
- Updated dependencies [c9e096d]
  - @memberjunction/communication-types@6.3.0-edge.9
  - @memberjunction/communication-engine@6.3.0-edge.9
  - @memberjunction/ai-agents@6.3.0-edge.9
  - @memberjunction/core-entities@6.3.0-edge.9
  - @memberjunction/core-entities-server@6.3.0-edge.9
  - @memberjunction/core-actions@6.3.0-edge.9
  - @memberjunction/ai-core-plus@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/scheduling-engine@6.3.0-edge.9
  - @memberjunction/notifications@6.3.0-edge.9
  - @memberjunction/inbox-core@6.3.0-edge.9
  - @memberjunction/calendar-core@6.3.0-edge.9
  - @memberjunction/actions-base@6.3.0-edge.9
  - @memberjunction/generic-database-provider@6.3.0-edge.9
  - @memberjunction/search-engine@6.3.0-edge.9
  - @memberjunction/scheduling-core@6.3.0-edge.9
  - @memberjunction/ai-prompts@6.3.0-edge.9
  - @memberjunction/content-pipeline@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/actions@6.3.0-edge.9
  - @memberjunction/credentials@6.3.0-edge.9
  - @memberjunction/ai@6.3.0-edge.9
  - @memberjunction/ai-segmentation@6.3.0-edge.9
  - @memberjunction/meeting-providers@6.3.0-edge.9
  - @memberjunction/ai-vectordb@6.3.0-edge.9
  - @memberjunction/pii-protection@6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- 2ede1b6: Prefer the governed `Inbox Management` Unified Inbox skill in Chief of Staff, package all 12 governed Inbox actions with hardened action/binding contracts, and add deterministic (`IT252`) and live-model (`IT253`) integration tests.
  - **Chief of Staff prompt routing (`metadata/prompts/templates/chief-of-staff/chief-of-staff.template.md`):** Instructs Chief of Staff to prefer the governed `Inbox Management` skill first for Email and Microsoft Teams reading, searching, categorizing, tagging, drafting, and governance-checked sending (working seamlessly without requiring direct MS Email/Teams OAuth binding on Chief of Staff), while retaining direct OAuth tools as secondary fallbacks.
  - **Complete `Inbox Management` skill packaging (`metadata/ai-skills/.inbox-management-skill.json`, `templates/inbox-management.skill.md`, `metadata/actions/.inbox-actions.json`):** Packages all 12 governed Inbox actions (`Search Inbox Messages`, `Get Inbox Thread`, `Draft Inbox Reply`, `Send Inbox Message`, `Categorize & Tag Inbox Thread`, `Attach Inbox Message to Record`, `Snooze or Archive Inbox Thread`, `Simulate Inbox Triage Plan`, `Apply Inbox Triage Plan`, `Rollback Inbox Triage Plan`, `Explain Inbox Thread Triage`, and `Execute Inbox Provider Action`), anchors all 12 in `LoadInboxServer()`, and aligns action parameter & result-code metadata (`PENDING_APPROVAL`, `AGENT_NOT_BOUND`, `Priority`, `UnreadOnly`, `TagName`, `AccountID`, `BodyPlainText`, `Subject`).
  - **Inbox action & binding-gate fixes (`@memberjunction/inbox-server`):**
    - Forward `Priority`, `UnreadOnly`, `TagName`, and bounded `Limit` in `SearchInboxMessagesAction` and enrich projected `ThreadsJSON` rows with FLS-safe channel/sender/tag summary provenance.
    - Support direct `BodyPlainText` / `Subject` governed drafting in `DraftInboxReplyAction` / `InboxService.DraftReply` while continuing to enforce `AllowAgentDrafting` governance and canonical audience hashing.
    - Auto-resolve a single unambiguous Email account in `SendInboxMessageAction` when `AccountID` is omitted (failing closed on `AGENT_NOT_BOUND` or ambiguity) and allow omitting `AccountID`/`RecipientsJSON` on `Reply`/`Reply All` with `ThreadID`.
    - Normalize case-insensitive `Priority` and parse JSON-array or comma-separated `Tags` in `CategorizeAndTagInboxThreadAction`.
    - Enforce `TrustedAgentID` / `AGENT_NOT_BOUND` binding checks in `ApplyInboxTriagePlanAction` and `RollbackInboxTriagePlanAction`, and revalidate `INBOX_HMAC_SECRET` in `getActionInboxService()`.
  - **Pure-MJ Integration Tests (`@memberjunction/integration-test-suite`, `metadata-optional/integration-test`):**
    - `IT252` (`inbox-management-skill`, deterministic `$0`): verifies all 12 governed Inbox actions end-to-end across Email + Teams, governance enforcement, cross-user RLS isolation, and fail-closed OAuth `AGENT_NOT_BOUND` checks.
    - `IT253` (`cos-inbox-skill-live`, live-model): verifies a derived personal Chief of Staff instance activating `Inbox Management` across synthetic Email + Teams threads with zero direct OAuth bound, tagging + drafting without sending, and blocking unapproved external sends under governance.

- e46f23a: Unified Inbox Live UX Wave 2 improvements:
  1. **Inline Markdown shortcuts & outbound HTML normalization:** Live composer shortcuts for `` `code` ``, ` ```code``` `, `**bold**`, and `*italic*` plus outbound HTML normalization (`NormalizeOutboundInboxHtml`) so code pills render cleanly in Inbox bubbles and Microsoft Teams/Outlook/Gmail recipients.
  2. **Outlook attachment metadata fix, auto-backfill & tight email height:** Fixed Microsoft Graph OData v4 `$select` to use `microsoft.graph.fileAttachment/contentId` (with base-`$select` HTTP 400 fallback, `LogError` logging, `Prefer: IdType="ImmutableId"`, Shared Mailbox attachment wiring, and automatic `AttachmentsJSON IS NULL` backfill) and eliminated excess blank vertical space at the bottom of HTML emails.
  3. **Compact queued message cards:** Removed excess shaded highlight padding and empty height on pending/undo-window email and chat cards.
  4. **Fail-closed Outlook Email reactions:** `OutlookGraphInboxProvider` and `SharedMailboxInboxProvider` now report `{ Supported: false }` for email reactions (eliminating Graph HTTP 400 `/setReaction` errors) while keeping Teams, Slack, and MJ Collaboration reactions active.
  5. **Outlook-style linger before marking read (`AutoMarkReadDelaySeconds`):** Configurable cancellable linger timer (default `2s`; `Instant`, `1s`, `2s`, `3s`, `5s`, `10s`) persisted via `UserInfoEngine` (`InboxUserSettings`).
  6. **Teams-style document thumbnail cards & slide-in side-by-side preview pane:** Upgraded attachment cards with lazy Graph DriveItem / raster thumbnails backed by a per-user `UserScopedCacheKey` LRU server cache (`Inbox.GetAttachmentContent` `Variant: 'thumbnail'`) and a resizable slide-in side-by-side document preview pane.
  7. **Sync lookback window + org governance cap:** Added per-account `SyncLookbackDays` presets (`7d`, `30d`, `90d`, `1 year`) and on-demand "Load older history" backfill across Outlook, Shared Mailbox, Teams, and Gmail, strictly clamped server-side by the new `MJ: Application Settings` key `Inbox.MaxSyncLookbackDays` (seeded default `365`).

- 53de261: Fix SQL Server `NCHAR(15)` trailing-space `User.Type` comparisons across Workflow Studio and the monorepo by using the canonical `UserInfo.IsOwner` getter (and trimming role names in `WorkflowReader.IsAdmin()`), add read-only viewer fallback with Safe Preview and Clone-to-Edit in Workflow Studio when a user has `canView` without `canEdit`, and wrap literal Nunjucks syntax examples in `agent-manager.template.md` inside `{% raw %}...{% endraw %}` with a regression test scanning Agent Manager and Workflow prompt templates.
- e8b98e6: Lift user-scoped graph provisioning, extensible private-entity registration, `BaseGraphContributor` registry, structured provenance retraction, and directed federation edge/concept metadata into MJ's single generalized Graph Engine, and enforce Zero-Bypass per-user Inbox RLS while keeping private Inbox messages searchable in scoped `⌘K` Universal Search.
- 0e177fd: Enforce an unbypassable Entity-Layer Agent Inbox Binding Guard alongside the 2-Layer Inbox Action Binding Gate: add browser-safe ambient `AgentExecutionContext` (`@memberjunction/core`) backed by Node `AsyncLocalStorage` (`NodeAsyncAgentExecutionContextTracker` in `@memberjunction/generic-database-provider`) and wired into `BaseAgent.Execute` / `ExecuteSingleAction` / `StartBridgeRealtimeSession` / `AgentPreExecutionRAG.Execute` (`@memberjunction/ai-agents`), partition `ProviderBase.ComputeRunViewDedupContextScope` by active `AgentID`, and guard all 5 personal Inbox entities (`MJ: Inbox Threads`, `MJ: Inbox Messages`, `MJ: Inbox Entity Links`, `MJ: Inbox Accounts`, `MJ: Inbox Rules`) across `BaseEntity.Load`/`InnerLoad`/`Save`/`Delete`, `PreRunView`/`PostRunView`, `RegisterEntitySingleRecordReadChecker`, and `RegisterPostRunViewProtectedEntity` so unbound agents (e.g. `Sage` via `Scoped Search`, `Get Record`, `Get Records`, saved views, or `MJ: Record Changes`) fail closed with `AgentInboxBindingError` while human UI callers, background sync, and bound agents continue unaffected. Remove `IsEnabledForOrg` and `AllowMultiplePerUser` from `metadata/user-connected-account-types/.user-connected-account-types.json` so `mj sync push` never overwrites live org connector toggles, add Microsoft 365 delegated Graph scopes (`User.ReadBasic.All` default + `Mail.ReadWrite.Shared`, `Mail.Send.Shared`, `Chat.ReadWrite`, `ChannelMessage.Send`, `ChatMessage.Send` optional) across metadata, catalogs, allowlists, and `guides/USER_CONNECTED_ACCOUNTS_GUIDE.md`, and restrict the external-recipient confirmation error suffix in `inbox-core` composers so it never appears on permission or provider dispatch errors.
- eb48f51: Add Extensible Inbox Triage, Declarative Provider Actions, Agent-Compiled Workflow Engine, Unified `InboxUserSettings` (`Inbox/UserSettings`), Conversational Coach lifecycle (`SimulateTriagePlan`, `ApplyTriagePlan`, `RollbackTriagePlan`, `ExplainThreadTriage`, `ExecuteProviderAction`), and L1/L2 Triage Provenance & Dry-Run Replay UI surfaces (zero DB migrations).
- 5b4b46c: Implement MJ Inbox Front Door (Phase 1 & Phase 2):
  - **Phase 1 (Deterministic Front Door & `MJ: User Views`):** Metadata-driven `ExtendedType = Email` sender matching (`DeterministicT0Resolver`, zero `bizapps-common` coupling), `$0` deterministic `<150ms` sender fact strip, docked `MJRecordPreviewCardController` cards, explicit cross-system discrepancy badges, inline sender disambiguation (`State = Confirmed` persistence), and `MJ: User Views`-backed Inbox views (`Inbox`, `Needs Reply`, `Starred`, `Snoozed`, `Archive`, `Sent`, plus custom Filter Builder / Smart Filters under Advanced).
  - **Phase 2 (User-Scoped Personal Graph, Pre-Filtered Semantic Search & Revocation):** Strict User RLS SQL Server & PostgreSQL migrations (`V202612280600`, `V202612280605`), outbound-only edge invariant, derived `InboxEntityLinkEdgeProvider`, composable `Personal Context Graph` skill + actions (`Query Personal Graph`, `Record Personal Context`, `Traverse User Context`), unbypassable entity-layer `AgentExecutionContext` binding guard on `MJGraphEntityServer` & `MJGraphEdgeEntityServer`, mandatory native pre-filtered zero-prose semantic search with non-`Off` PII redaction & self-contained durable vector deletion, `SpaceGrantRevoked` end-to-end cache/vector/graph/DOM revocation wiring, and the permanent live dual-DB (PostgreSQL & SQL Server) Permission-Revocation Killer integration check.
- 3a6128e: Add the first-class live Gmail channel driver (`GmailOAuthInboxProvider`, `DriverClass: 'GmailOAuth'`) and declarative `MJ: Inbox Channel Types` metadata seed row with delegated Google OAuth token resolution, incremental `historyId` sync (strictly `INBOX`-only by default), RFC 2822 MIME dispatch with `X-MJ-Thread-ID` / `X-MJ-Message-ID` correlation headers, on-demand attachment downloads, bidirectional `ApplyAction` mutations, Gmail user-label `GetSourceTags` / `SetSourceTags` (auto-creating missing labels while preserving system labels), and declarative `gmail.applyLabels`, `gmail.archive`, and `gmail.star` provider actions.
- 85a5a81: Inbox can identify exact references to records, documents, policies and previous conversations when AI triage is enabled. Confirming or dismissing a suggestion updates the reader's personal graph. The server rechecks access before displaying a suggestion and keeps the message text out of Decision and Search execution records.

  Inbox marks exact references with category icons and dotted or solid underlines. Readers can inspect a match, confirm or dismiss it, and preview supported documents alongside the conversation.

- 424f1c8: Inbox Wave 3.5 pre-build hotfixes:
  - Split forked/forwarded email side-branches (`::branch:<hash>`) deterministically across Exchange/Outlook and Gmail so dropped-recipient private forwards never merge with full group threads, while stripping branch suffixes on upstream reply dispatch and isolating branch recipients.
  - Add `Files.Read.All` to Microsoft 365 delegated OAuth defaults, allowlist, catalog, and metadata for OneDrive/SharePoint inline previews, updating the fallback prompt and Enterprise Deployment Guide.
  - Expand Document Preview Pane (`⤢`) to 100% of the reading workspace with `Back to Split View` (`⤡`) and `Esc` collapse-first behavior.
  - Anchor Server Undo toasts bottom-left with zero overlap, add an inline `Undo` button inside Queued message status banners, and cap wide-screen chat streams to a left-aligned 960px reading lane while keeping email full-width.
  - Auto-scroll and highlight `⌘K` deep-linked `?thread=<id>` rows in the thread list, fetching off-page threads and clearing conflicting custom/unread filters when needed.
- 5c73090: MJ Core Workflows Dogfood Initiative:
  - **C1 (Unified Inbox Message Triage — Smart 3-Tier Intelligence Stack):** Migrate Unified Inbox message triage (`InboxService.runIngestionPipeline`, `TriageThread`, and `ReTriageThread`) into a first-class 6-step shipped MJ Flow workflow (`Inbox: Message Triage Workflow`) with org-pluggable workflow resolution (`ResolveConfiguredWorkflow` / `Inbox.TriageWorkflow` application setting protected against `Developer`/`Integration` writes via `inbox.%` RLS, enforcing `Type = 'Flow'` and deterministic `$0` convergence judge), 6 overrideable `@RegisterClass(BaseAction, ...)` step actions (`Load Context` -> `Evaluate Rules` -> `Fast Decision Triage` -> `AI Classify and Triage` -> `Apply Outcomes and Sync` -> conditional `Urgent / VIP Hook`), and narrow `#8324` Entity-Layer Agent Inbox Binding scope enforcement:
    - **Tier 1 (Explicit Hard Policies):** `MJ: Inbox Rules` handles explicit org/user hard policies; explicit `SkipAITriage: true` always takes precedence over smart overrides on ingestion.
    - **Tier 2 (Fast Smart Decision Model):** `Inbox: Fast Decision Triage` (`InboxFastDecisionTriageAction`) invokes MJ's native `AIDecisionRunner` (`Default Decision` prompt: Gemini Decision 2 -> Jev -> LLM Decision) over sanitized opaque-ID live org/user `MJ: Inbox Categories`, `priority`, `needsReply`, `disposition` (`Keep`/`Archive`/`Snooze`), and `isComplexOrAmbiguous` in milliseconds (governed monotonically via `EffectivePolicy.FastDecisionMode: 'Active' | 'Shadow' | 'Off'`, default `'Active'`), reading message content strictly from server-only `AsyncLocalStorage` `ScopeState` so zero message text leaks into `MJ: AI Agent Runs`, `Run Steps`, or `Action Execution Logs` (`MJ: AI Prompt Runs.Messages` retains sanitized inputs under standard MJ prompt auditing). _Upgrade Notice:_ Routine threads settled directly by Tier 2 persist category, priority, `NeedsReply`, and confident executable disposition without generating a prose `TriageSummary`, suggested tags, follow-up, or draft proposal; threads with an existing `TriageSummary` or a custom org `DefaultTriagePromptID` automatically escalate to Tier 3.
    - **Tier 3 (Smart General LLM Escalation):** Automatically routes to `Inbox: AI Classify Thread` on unrounded confidence `< 0.75` across `priority`/`category`/`disposition`, effective `Urgent`/`High` priority or `VIP` (including deterministic rule outcomes), `isComplexOrAmbiguous >= 0.5`, `Snooze` (`DispositionRequiresDetails`), personal user steering, rule/user smart overrides, custom `DefaultTriagePromptID`, existing thread summary refresh, `ManualReTriage` (skipping Tier 2), large category catalogs (`TooManyCategories` > 20), `Shadow`/`Off` mode, or Decision timeout/unavailable failover (preserving Tier 2 category/priority with `Disposition` stripped if Tier 3 subsequently fails or its prompt is unavailable on ingestion).
  - **C2 (Agent Learning Canon Cycle):** Ship the first-class 6-step `Agent Learning: Canon Cycle Workflow` MJ Flow workflow resolved via `AgentLearning.CycleWorkflow` (app-scoped -> global -> canonical fallback, enforcing `Type = 'Flow'` and deterministic `$0` convergence judge), `DefaultCanonLearningCycleWorkflowRunner`, `Run Agent Learning Cycle` orchestrator action, an **Active** daily scheduled job (`0 7 4 * * *` UTC with `MaxRuntimeMinutes: 60` and `ConcurrencyMode: 'Skip'`, staggered from the 15-minute Memory Manager cron), and 6 overrideable `@RegisterClass(BaseAction, ...)` stage actions (`Sync Agent Memory` with durable cross-worker SQL locking -> `Run Dreaming Stage` -> `Verify and Review Proposals` -> `Process Provisional Expiry` -> `Finalize Learning Cycle` -> extensible `Notify Steward Queue` hook). Preserves all compiled D33, D34, D41/A50 blind-sample redaction, A2 unknown-cost, A36 Canon-graph permission, A64 replay-only isolation, D61 chunked batched note-source pre-check, `DryRun` zero-mutation, and cooperative `AbortSignal` invariants, plus V4 durable creation and independent `__mj_UpdatedAt` mutation keyset watermarks (with sub-millisecond `SameMsIDs` safety, a 2,000-entry semantic note content-hash cache committed on window completion plus `MJ: Record Changes` fallback so metadata-only score decay avoids re-billing, and a 3-attempt cap on failing pairs), scope-aware non-graph `ClaimHash` with atomic DB serialization, two-step in-transaction falsifier verification, `Pending` `'Create Note'` and `'Supersede Notes'` settlement (`Active` on Approve / `Archived` on Reject or Withdrawal, exempt from Memory Manager's 7-day stale-Pending sweep), keyset-paged AI review with fenced claim leases, replay budget enforcement, provider-scoped catalog & graph isolation (with fail-closed cross-database refusal in `AgentRunner`/`BaseAgent` when a request provider targets a different database than `AIEngine.Instance`), and `canon.%`/`agentlearning.%`/`inbox.%` application-layer RLS protection.
  - **C3 (Knowledge Hub Ingestion, Autotag & Canon Promotion):** Ship the shared `ExecuteConfiguredFlowWorkflow` helper in `@memberjunction/ai-agents` and the 5-step `Knowledge Hub: Ingestion and Canon Promotion Workflow` Flow agent (`KnowledgeHub.IngestionWorkflow` setting, disabled-by-default nightly schedule, and 6 overrideable `@RegisterClass(BaseAction, ..., 1)` step actions coordinating content autotagging, entity & Canon vector sync, compiled Canon contradiction sweeping, conditional knowledge steward review routing, and cycle finalization while preserving per-graph `Use` permissions, verdict freshness guards, `DryRun`, and USD caps).
  - **C4 (User Onboarding and Provisioning):** Ship the 4-step `Users: Post-Creation Onboarding Workflow` Flow agent (`Users.OnboardingWorkflow` setting, 5 overrideable `@RegisterClass(BaseAction, ..., 1)` actions in `@memberjunction/core-actions`, and an asynchronous post-commit dispatch hook in `NewUserBase.createNewUser`) replacing bespoke `NewUserBase` TypeScript subclasses for profile linking and welcome notices while keeping AuthN token checks, invite-only domain gates, and atomic user/role creation strictly compiled.
  - **C5 (Duplicate Detection Review and Governed Merge):** Ship the 4-step `Data Governance: Duplicate Review and Governed Merge Workflow` Flow agent (`DataGovernance.DuplicateReviewWorkflow` setting and 5 overrideable `@RegisterClass(BaseAction, ..., 1)` actions in `@memberjunction/core-actions`) enforcing `MJ: Entity Documents` `AutomationLevel` & threshold floors, live survivor/loser existence checks, bare/prefixed `CompositeKey` survivor resolution, `LLMProposedFieldMap` preservation, Steward Review routing (including deferred overlaps and `AllowAutoMerge=false`), and compiled transactional `DatabaseProviderBase.MergeRecords`.
  - **C6 (Stored Query and Generated Action Code Approval):** Ship the 4-step `Governance: Query and Action Code Approval Workflow` Flow agent (`Governance.ArtifactApprovalWorkflow` setting and 5 overrideable `@RegisterClass(BaseAction, ..., 1)` actions in `@memberjunction/core-actions`) enforcing definition/code-relevant `MJ: Record Changes` authorship resolution, in-memory static/AI security & performance pre-review with zero SQL/code in payloads or logs, and fail-closed non-author approval routing alongside compiled `MJQueryEntityServer` and `MJActionEntityServer` guards.
  - **C7 (Sampled Agent Eval and Regression Triage):** Ship the 4-step `Testing: Sampled Agent Eval and Regression Triage Workflow` Flow agent (`Testing.SampledEvalTriageWorkflow` setting, 5 overrideable `@RegisterClass(BaseAction, ..., 1)` actions in `@memberjunction/scheduling-engine`, and `EvaluateSampledAgentRunsDriver` workflow integration with unseeded fallback and lease heartbeats) orchestrating compiled `ProductionSamplingJob` and `DriftSeries`/`PeriodMeans`/`DriftDeltas` cross-version regression detection keyed by `CriterionKey`.
  - **C8 (Connected Account Expiry and Scope Remediation Nudge):** Ship the 4-step `Auth: Connected Account Expiry and Remediation Workflow` Flow agent (`Auth.ConnectedAccountHealthWorkflow` setting, disabled-by-default daily schedule, and 5 overrideable `@RegisterClass(BaseAction, ..., 1)` actions in `@memberjunction/core-actions`) coordinating non-secret expiry/binding scans, compiled `DefaultUserDelegatedOAuthTokenResolver` single-flight silent refresh (discarding tokens immediately with `RedactOAuthSecrets`), and owner reconnect remediation nudges.
  - **Documentation:** Add [`guides/MJ_CORE_WORKFLOWS_CATALOG_GUIDE.md`](guides/MJ_CORE_WORKFLOWS_CATALOG_GUIDE.md) (indexed in `guides/README.md`) documenting the complete `C1`–`C8` MJ Core Workflows Dogfood catalog, settings, compiled security boundaries, and extensibility patterns.
  - **Upgrade Notice (Smart-ON Learning Default):** `canon.learning.dreamingEnabled` now defaults to `"true"` (previously `"false"`) and the unified `Agent Learning: Canon Cycle Workflow` scheduled job ships `Active`, with stage-level `$0` no-op guards (zero eligible memory-enabled agents, all eligible samples already covered under V4 creation/mutation checkpoints, fewer than 2 distinct credentialed LLM models, zero active Canon graphs, or zero credentialed independent reviewer models) and a shared host `$1.00` USD pre-call budget cap (`canon.learning.maxDreamCycleCostUSD`) enforced across Dreaming, Counterfactual Replay, and AI Proposal Review (using a 75%/25% soft pre-call target between Dreaming and AI Review — an already-started Dreaming call may consume the remaining reserve, while Step 0 Memory Manager retains its own batch/cooldown controls). Deployments wishing to disable only Dreaming should set `canon.learning.dreamingEnabled = 'false'`; to disable the entire unified Agent Learning workflow (including Step 0 Memory Sync, AI Review, and Provisional Expiry), set `AgentLearning.CycleWorkflow = 'disabled'` (or pause the scheduled job).
  - **Upgrade Notice (Active-Only Action Execution Gate):** `ActionEngineServer.RunAction` now enforces `Action.Status === 'Active'` centrally before validation, filters, or executor dispatch (returning `ResultCode: 'ACTION_NOT_ACTIVE'` and logging a warning for `Pending`/`Disabled` actions). Entity-action bindings referencing a non-Active action are skipped with a warning log rather than failing entity saves. Deployments with custom actions left in default `'Pending'` status should update them to `'Active'` if they are intended to run.
- 66701e9: Scrub sensitive QA credentials, personal/third-party email addresses, residual real thread fixtures, and local developer home paths across shipped runtime code, onboarding prompt metadata, test fixtures, scripts, and documentation. In `@memberjunction/ng-entity-communications`, derive the preview sender address from the active provider's current user email with a neutral `sender@example.com` fallback.
- 05c4a9f: Introduce the Unified Inbox v3 Core Primitive schema (11 new tables + additive outbox claim/send-auth migration `V202612250200` with paired SQL Server and PostgreSQL migrations), generated entities and RO-3 operation bases, multi-`To` delivery support on communication providers (`@memberjunction/communication-types`, `MSGraphProvider`, `LocalJsonCommunicationProvider`), disk-backed multi-source JSON fixtures across Email, Calendar, Slack, and Teams with in-memory overlay vs. atomic disk write-back modes and Loom continuous-append helpers (`AppendLocalJsonItems`, `.chunks/*.json`, `.append.ndjson`) in `@memberjunction/communication-engine`, `@memberjunction/inbox-server` (4 plugin registries, multi-source `LocalJsonMultiSourceInboxProvider` with per-source capabilities and bidirectional `ApplyAction` write-back, 3-tier monotonic governance engine, Compose/Reply/Forward, `AudienceHash` TOCTOU guardrail, Server Undo Outbox with atomic DB claim & MJServer startup dispatcher, content-bound single-use approvals, deterministic rules, T0 HMAC `TextQuoteAnchor` linking with keyset pagination & live RLS/FLS checks, `PrivateLink` vs. CRLF-safe redacted `SharedSnapshot` promotions, swappable fast AI triage & draft services, 24 RO-3 operations including `Inbox.PreviewAudience`, `Inbox.SetStarred`, `Inbox.SendDraft`, and `Inbox.ListSnapshotsForRecord`, and 7 governance-enforced Actions), strict textbook `L0 -> L5` `Inbox` UI stack (`@memberjunction/inbox-core` L0 headless engines & semantic `--mj-*` CSS + L1 Vanilla DOM controllers, `@memberjunction/inbox-react` L1R React 19 wrappers + live `Inbox` tab in `@memberjunction/react-display-showcase`, `@memberjunction/ng-inbox` L1A Angular wrappers mounting the exact same L1 DOM controllers, `@memberjunction/ng-inbox-workspace` L3A RO-3 connected workspace & `<mj-inbox-record-timeline>`, and `InboxDashboardResourceComponent` L4A Explorer app with default-install persistent top-right icon via `metadata/applications/.inbox-application.json`), dedicated Unified Inbox v3 Integration Test World & deterministic live-DB integration suite, declarative metadata (channel types with local fixture seeded inactive, entity resolvers, promotion sinks, categories, default org governance policy, prompts, polymorphic FK, RLS filters, permissions, `Inbox Management` AI skill), and skill-only attachment to `Chief of Staff`.

### Patch Changes

- 62d2b48: De-duplicate email thread headers, add smart inline `cid:` and remote image privacy controls, lift low-luminance HTML colors in dark mode, collapse embedded HTML quoted chains, add right-click context menus for thread rows and messages, add Outlook-style auto-mark-read and trusted image sender settings persisted via `UserInfoEngine`, and fix the email composer Reply / Reply All / Forward toggle with editable Cc chips.
- 5148e7d: Add generic, provider-capability-driven Message Reactions for MJ Unified Inbox (`InboxReactionCapabilities` contract, `BaseInboxChannelProvider.GetReactionCapabilities` / `AddMessageReaction` / `RemoveMessageReaction`, Microsoft 365 Outlook Email 6-emoji reactions with Graph `reactions[]` / `OwnerReactionType` syncing and graceful 400/403/404 handling, Microsoft Teams chat & channel reactions, Slack `reactions.add`/`reactions.remove`, Native MJ Collaboration unrestricted reactions, Gmail/unsupported fail-closed behavior, server-side capability validation, hydration of per-provider capabilities, and generic UI reaction bar/picker with inline rollback error notices).
- 07374c4: Implement true two-way read/unread synchronization across Microsoft Teams (`viewpoint.lastMessageReadDateTime` watermark + `markChatReadForUser`/`markChatUnreadForUser` write-back), Outlook, Gmail, and multi-source channels, trigger optimistic `MarkRead` on opening unread threads, establish a crisp native system UI font stack and unlayered heading typography shield in `.mj-inbox-root`, and stretch expanded chat/email composers to full panel height with docked bottom actions.
- 7b2fb89: Fix two Unified Inbox issues affecting Microsoft Teams and outbound thread previews:
  1. **Microsoft Teams file attachments:** Parse `chatMessage.attachments[]` (including SharePoint/OneDrive `contentType: "reference"` links with URL space/apostrophe normalization, Adaptive Cards, code snippets, forwarded messages, and `hostedContents` inline images) during `TeamsDelegatedChatInboxProvider.SyncAccount`, implement `GetAttachmentContent` for hosted images and Graph `/shares/` downloads (with streaming 25 MiB cap, timeout, Microsoft redirect allowlist, and safe `https://` `ExternalUrl` fallback), strip `<attachment>` placeholders and dead `hostedContents` `<img>` tags in linear time without backtracking, backfill pre-existing rows on re-sync, and render semantic-token file attachment cards with safe `target="_blank" rel="noopener noreferrer"` open links.
  2. **Middle-rail outbound preview attribution & unread state:** Track `LastMessageDirection`, `LastMessageSenderName`, `LastMessageSenderAddress`, and `LastMessageIsCurrentUser` for the latest committed (`None` / `Sent`) message across `InboxService.ListThreads`, `InboxRemoteDataAdapter`, and `MJInboxThreadListController` so self-sent replies display `"You: <snippet>"` without misattributing `Org Shared` teammate replies or queued/failed drafts, and ensure verified self-sent outbound messages never falsely mark threads unread (while preserving manual "Mark unread" on subsequent syncs and resisting forged `From` headers).

- 68bc425: Fix Unified Inbox `AudienceHash` verification and TOCTOU recovery for Microsoft Teams, Slack, and Email replies so preview, queue, draft send, and dispatch compute identical driver-classified hashes and surface actionable external confirmation when audiences change.
- 93dde1b: Add generalized Graph Related Context remote operations (`Graph.GetRelatedContext`, `Graph.ConfirmRelatedContext`, `Graph.DismissRelatedContext`, `Graph.RecordContext`) with Stage 1 broad RLS-scoped recall, Stage 2 fast Decision Model (`Gemini Decision 2`) classification and noise filtering, 3-target directed outbound federation (Canon concepts, entity rows, artifacts/tracked files/external storage pointer concepts), and Inbox & Notetaker graph contributors.
- 3e3aceb: Smoke-test UX polish across Inbox and MobileApp: elevate Teams/Slack multi-party group-chat titles as primary in thread list rows with vendor channel icon badge, unread count pill, and speaker-prefixed snippets; allow Teams re-sync to upgrade legacy `"Teams: ..."` / generic thread subjects to clean chat topics or non-self participant titles; add a 250ms hover-close grace timer and popover hover bridge to slim-rail flyouts (`Accounts`, `Views`, `Channels & Folders`); and register native `InboxResource`, `ChatConversationsResource`, and `ChatCollectionsResource` drivers in MobileApp so **Apps → Inbox** and **Apps → Chat** open natively instead of falling back to "opens on desktop".
- acba28a: Add sleek thread list attachment paperclip count badges (`📎 N`, strictly hidden when 0) and a first-class built-in `Attachments` view & `HasAttachmentsOnly` quick filter across `inbox-server`, `inbox-core`, `inbox-react`, `ng-inbox`, `ng-inbox-workspace`, and `ng-dashboards`. `InboxService.ListThreads` and `InboxService.GetViewCounts` batch-compute non-inline `AttachmentCount` and authoritative independent `Attachments` view counts under caller RLS/FLS without N+1 queries, and `InboxEngine` caches attachment-filtered slices cleanly without zeroing other view badges.
- 4ac72bb: Add metadata-driven outbound file attachments (button + drag-and-drop) to both Compose and thread Reply/Forward composers, a dynamic From/Account provider selector in Compose, provider-scoped smart recipient autocomplete (`Inbox.SearchRecipients`), and remove the duplicate floating Queued toast notification in favor of the inline Queued Undo card.
- 18ee0d6: Harden Unified Inbox for enterprise Stage and Production deployments:
  - Skip read-only and EntityDocumentID-keyed vector providers (such as `SimpleVectorServiceProvider`) cleanly during Inbox semantic auto-configuration, indexing, search, and deletion (eliminating `CreateRecords` sync failures and `Inbox/PVD/*` delete-queue poison rows while preserving SQL keyword search), and wire colocated vector hosts (`PgVectorColocated` / `SQLServerVectorDatabase`) per operation.
  - Support `INBOX_INTERNAL_DOMAINS` env var and `MJ: Application Settings` (`Inbox.InternalDomains`) alongside validated Organization `ConfigJSON.InternalDomains`, preserve monotonic lower-tier narrowing (`InternalDomainsLockedByLowerTier`), expand consumer/ISP domain exclusions, and self-heal stale `IsExternalAudience` flags on email resync and `GetThread` with an `AudienceHash` de-escalation compatibility shim.
  - Pass `SkipMailboxScopeCheck: true` on Microsoft Teams chat and avatar delegated token requests, negatively cache HTTP 403 avatar responses, validate `@odata.nextLink` host/cycles on Outlook read-state delta sync, remove the public fallback secret in revocation callbacks, and gracefully drain in-flight sweeps in `InboxOutboxDispatcher.Stop()`.
  - Add zero-secret-leaking `RunInboxDeploymentPreflight` startup diagnostics in `@memberjunction/inbox-server` / `@memberjunction/server` and author the comprehensive `guides/INBOX_ENTERPRISE_DEPLOYMENT_GUIDE.md` Corporate IT & Azure Entra ID deployment handbook.

- 6c0dde4: Add L0/L1 inline Attachment Preview Modal (provider-abstracted via `Inbox.GetAttachmentContent` with safe image/SVG, sandboxed PDF, TextDecoder text/JSON/code, zero-dep DOCX paragraph extraction, unsupported binary fallback, download, hidden-iframe print, and Escape dismissal) and ship 4 Inbox Front Door Phase 0 fixes: include `From` sender (`SenderAddress`/`SenderName`) in `DeterministicT0Resolver` across all providers, extract Microsoft Graph `from.emailAddress.name` into `SenderName` for Outlook Graph and Shared Mailbox sync, replace naive full-table scans and substring `indexOf` matching in `DeterministicT0Resolver` with targeted batched `IN (...)` `ExtraFilter` queries and word-boundary matching, and auto-clear hidden channel filters back to All (Unified Inbox).
- 34471cd: Add generic Outlook-caliber Meeting Invite Scheduling Cards across Unified Inbox email providers (Microsoft Graph `eventMessageRequest` / `eventMessage` OData subtype casts, linear RFC 5545 `.ics` / `text/calendar` parsing with CLDR Windows timezone + `VTIMEZONE` fallback for Gmail and external invites, and `LocalJsonMultiSource` fixtures) with live 1-click RSVP (`Inbox.RespondToMeetingInvite`) on calendar-backed providers (Outlook Graph, Shared Mailboxes, and `LocalJsonMultiSource`), persisted in `MJ: Inbox Messages.MetadataJSON.meetingInvite` with zero schema changes.
- 0b517b5: Add Axis 5 pluggable downstream `BaseInboxMessageAction` and `InboxMessageActionRegistry` to `@memberjunction/inbox-server` with generic `Inbox.ListMessageActions` and `Inbox.ExecuteMessageAction` remotable operations (enforcing RLS, `#8324` `AgentExecutionContext` connected-account bindings, `TriggerEntityNames` fast-path filtering, per-plugin timeout/error isolation, and server-side eligibility re-evaluation). Surface contextual Suggested Actions with subtle App badges in the Inbox Connected Records right rail, message action dropdowns, and one shared generic typed input popover in `@memberjunction/inbox-core` and `@memberjunction/ng-inbox-workspace` with automatic Connected Records refresh and downstream action chaining.
- 85cfe54: Mount `@memberjunction/html-editor-core/dom` (`MJHtmlEditorController`) directly inside Inbox's inline Reply composer and New Message Compose modal for true WYSIWYG formatting (bold, italic, underline, strikethrough, inline code, bullet/numbered lists, blockquote, inline link popover, paste fidelity, dual `BodyHTML` + `BodyPlainText` output, and `Cmd/Ctrl+Enter` send), forward `BodyHTML` through `@memberjunction/ng-inbox-workspace`, and add an XSS-safe L0 Markdown-to-HTML / Slack `mrkdwn` fallback engine (`@memberjunction/inbox-core` + `@memberjunction/inbox-server`) so Teams (`contentType: 'html'`), Outlook (`HTMLBody`), Gmail (`multipart/alternative`), Slack (`mrkdwn`), and persisted outbound `MJ: Inbox Messages` rows always render crisp rich formatting for both WYSIWYG and plain-text/Markdown callers.
- 9ce862f: Inbox Wave 3 polish and architecture upgrades:
  - Inline PDF.js canvas + unsandboxed `%PDF-`-validated blob viewer fixing Chromium sad-page PDF previews.
  - Server-side OneDrive/SharePoint Graph Shares API inline preview resolution (including `?format=pdf` for Word/PowerPoint documents and multi-hop allowlisted Microsoft redirects with `Files.Read` fallback messaging).
  - Native inline multi-sheet spreadsheet previewer (`.xlsx`, `.xls`, `.csv`, `.tsv`) with sticky headers and semantic design tokens.
  - Decluttered thread header with compact `📎 N` attachments popover, zero-chrome Tag icon + searchable tag picker (`L` shortcut), and hidden empty `⚡ Actions` buttons.
  - 100% provider-metadata-driven channel capabilities (`ConversationModel`, `SupportedReplyModes`, `SupportsRecipientEditing`, `SupportsSubjectEditing`, `SupportsReactions`, `ReactionPalette`, `SupportsQuoteReply`, `SupportsCalendar`), compact Teams composer with inline expand, and user preferences (`DefaultEmailReplyMode`, `AlwaysShowEmailComposer`, `ReadingPaneWidth`, `BumpOnOwnReply`) persisted via `UserInfoEngine`.
  - Teams-style upper-right message hover pill with quick reactions on all messages, `⋯` overflow menu, and unclipped Queued/Draft outbox card bottom borders.
  - Authoritative independent per-view sidebar counts (`Inbox.GetViewCounts` + `Inbox.ListThreads` `IncludeViewCounts`), user-scoped `InboxEngine` client cache, background next-page prefetch with seamless `IntersectionObserver` infinite scroll, Teams 1:1 DM & 2/3/4-quadrant composite avatars with `48x48` base64 caching, and accurate outbound `SenderName` resolution.

- 3cbc00a: Two timing tests no longer fail when the CI runner is busy: the inbox `cid:` scan is limited by CPU time instead of wall time, and the SQL parser's known-slow template methods are measured again before the test fails.
- Updated dependencies [d0ba4d4]
- Updated dependencies [e1de6f8]
- Updated dependencies [7e0a44c]
- Updated dependencies [52a53a7]
- Updated dependencies [407583d]
- Updated dependencies [5f43cc0]
- Updated dependencies [4839ce4]
- Updated dependencies [1b361b0]
- Updated dependencies [29a9a26]
- Updated dependencies [d4e0d79]
- Updated dependencies [6f6c2ac]
- Updated dependencies [e778978]
- Updated dependencies [3aa674d]
- Updated dependencies [60cb5c3]
- Updated dependencies [e40c625]
- Updated dependencies [077e75d]
- Updated dependencies [78100ae]
- Updated dependencies [89b1eeb]
- Updated dependencies [37c534b]
- Updated dependencies [7ac5bb1]
- Updated dependencies [2ede1b6]
- Updated dependencies
- Updated dependencies [83519f0]
- Updated dependencies [40bc8ae]
- Updated dependencies [fb0e6b1]
- Updated dependencies [2d639a2]
- Updated dependencies [0eed551]
- Updated dependencies [71c6988]
- Updated dependencies [7b4afd3]
- Updated dependencies [143d79a]
- Updated dependencies [62d2b48]
- Updated dependencies [5148e7d]
- Updated dependencies [f32b2cd]
- Updated dependencies [fa1e499]
- Updated dependencies [a62e908]
- Updated dependencies [e1a822c]
- Updated dependencies [23f4e2e]
- Updated dependencies [7870f5f]
- Updated dependencies [f185101]
- Updated dependencies [7feeea1]
- Updated dependencies [d8be849]
- Updated dependencies [e46f23a]
- Updated dependencies [07374c4]
- Updated dependencies [7b2fb89]
- Updated dependencies [68bc425]
- Updated dependencies [f6f497a]
- Updated dependencies [6588fbe]
- Updated dependencies [f10b54c]
- Updated dependencies [e47b858]
- Updated dependencies [c83d105]
- Updated dependencies [bdff0b8]
- Updated dependencies [53de261]
- Updated dependencies [e8b98e6]
- Updated dependencies [2da739a]
- Updated dependencies [93dde1b]
- Updated dependencies [4af179c]
- Updated dependencies [0e177fd]
- Updated dependencies [3e3aceb]
- Updated dependencies [acba28a]
- Updated dependencies [4ac72bb]
- Updated dependencies [6a2990d]
- Updated dependencies [eb48f51]
- Updated dependencies [6c0dde4]
- Updated dependencies [5b4b46c]
- Updated dependencies [3a6128e]
- Updated dependencies [5ac2250]
- Updated dependencies [c31fdd7]
- Updated dependencies [34471cd]
- Updated dependencies [0b517b5]
- Updated dependencies [85cfe54]
- Updated dependencies [85a5a81]
- Updated dependencies [424f1c8]
- Updated dependencies [9ce862f]
- Updated dependencies [74d8174]
- Updated dependencies [71607a5]
- Updated dependencies [c14f0dd]
- Updated dependencies [302ac42]
- Updated dependencies [45b5871]
- Updated dependencies [7f52fcb]
- Updated dependencies [f226e57]
- Updated dependencies [07f701b]
- Updated dependencies [b3db50e]
- Updated dependencies [a44b618]
- Updated dependencies [ce90e62]
- Updated dependencies [235b9fe]
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [4a01865]
- Updated dependencies [27113b0]
- Updated dependencies [c693312]
- Updated dependencies [eb9c69d]
- Updated dependencies [8d4c404]
- Updated dependencies [326b44a]
- Updated dependencies [cd5a96a]
- Updated dependencies [cf585f9]
- Updated dependencies [cab949c]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [fd45e9d]
- Updated dependencies [8408e88]
- Updated dependencies [64b76a9]
- Updated dependencies [247b8ba]
- Updated dependencies [77e8490]
- Updated dependencies [e0e6006]
- Updated dependencies [b7002ac]
- Updated dependencies [8618012]
- Updated dependencies [5460078]
- Updated dependencies [1e44a3f]
- Updated dependencies [f8c18e0]
- Updated dependencies [5695bf3]
- Updated dependencies [b801051]
- Updated dependencies [9400d64]
- Updated dependencies [c0e888f]
- Updated dependencies [05c4a9f]
- Updated dependencies [a9aeb09]
- Updated dependencies [0d53669]
- Updated dependencies [e0b6b7c]
- Updated dependencies [86708c2]
- Updated dependencies [e041051]
- Updated dependencies [22a2db3]
  - @memberjunction/ai-agents@6.3.0-edge.8
  - @memberjunction/ai-core-plus@6.3.0-edge.8
  - @memberjunction/ai-prompts@6.3.0-edge.8
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/core-entities@6.3.0-edge.8
  - @memberjunction/core-entities-server@6.3.0-edge.8
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/ai@6.3.0-edge.8
  - @memberjunction/core-actions@6.3.0-edge.8
  - @memberjunction/generic-database-provider@6.3.0-edge.8
  - @memberjunction/content-pipeline@6.3.0-edge.8
  - @memberjunction/inbox-core@6.3.0-edge.8
  - @memberjunction/search-engine@6.3.0-edge.8
  - @memberjunction/communication-types@6.3.0-edge.8
  - @memberjunction/communication-engine@6.3.0-edge.8
  - @memberjunction/actions-base@6.3.0-edge.8
  - @memberjunction/actions@6.3.0-edge.8
  - @memberjunction/pii-protection@6.3.0-edge.8
  - @memberjunction/ai-segmentation@6.3.0-edge.8
  - @memberjunction/ai-vectordb@6.3.0-edge.8
  - @memberjunction/credentials@6.3.0-edge.8
