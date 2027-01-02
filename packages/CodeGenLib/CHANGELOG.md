# Change Log - @memberjunction/codegen-lib

## 6.3.0-edge.9

### Minor Changes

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

- ff750f8: Harden Remote Operations security, add first-class governance metadata and sync-exempt operator override columns to `MJ: Remote Operations` (SQL Server + PostgreSQL), unify dispatch-layer enforcement under `Code Floor ∩ Release Metadata ∩ Operator Override`, and add opt-in wire-level isolated external surfaces (`/graphql/ops` and `/api/v1/ops/:opName`) with four thin core external portal operations (`Portal.BootstrapSession`, `UserProfile.GetMe`, `UserSettings.GetMine`, `UserSettings.SetMine`) and a static `RemoteOperationSurfaceCompliance` source guard.
- c9e096d: Add Unified Multi-Account Availability, Governed AI Agent Scheduling Actions, and MJ Pages Public & Team Booking Links (`/book/{profile}/{event}`).
  - **Dual-DB Schema & Stored Busy Projection (`migrations/v6/` + `migrations-pg/v6/*.pg.sql`)**: Introduces 7 scheduling & booking tables (`CalendarAvailabilityAccount`, `CalendarAvailabilityProjection`, `AvailabilitySchedule`, `SchedulingHostPool`, `SchedulingHostPoolMember`, `SchedulingEventType`, `SchedulingBooking`) and extends `PublicEndpoint.ResourceType` with `'Booking'`. Maintains privacy-stripped `{ StartAt, EndAt, BusyStatus }` windows across opted-in accounts (`Both` | `PublicOnly` | `OwnerOnly`) without storing or exposing event titles or attendees.
  - **L0/L1/L1R/L3A Scheduling & Booking UI (`@memberjunction/scheduling-core`, `@memberjunction/scheduling-react`, `@memberjunction/ng-inbox-workspace`, `@memberjunction/ng-dashboards`, `@memberjunction/react-display-showcase`)**: Adds DST-safe IANA timezone & interval availability math, Owner vs Colleague privacy-projected Team Scheduling Assistant inside Unified Inbox (`?view=scheduling`), and One-on-One / Collective / Round-Robin booking widget in Angular, React 19, and React Display Showcase.
  - **Governed AI Agent Scheduling Actions & Concurrency-Safe Booking Engine (`@memberjunction/inbox-server`)**: Adds `Find Unified Availability`, `Find Mutual Meeting Times`, `Schedule Calendar Invite`, and `Reschedule or Cancel Booking` actions plus 6 Inbox scheduling Remote Operations. Enforces per-host `ConsentStatus` + `PolicyRevision`, sorted transaction-scoped DB locks (`sp_getapplock` / `pg_advisory_xact_lock`), Hold-First + Risk-Based 6-digit OTP verification, two-phase host-only calendar dispatch, async conferencing fallback, and single-use HMAC-SHA256 revision-bound manage links.
  - **Public & Team Booking Edge (`@memberjunction/server`)**: Mounts pre-auth `/book/:profile/:event` SSR booking pages and `/booking/v1/*` + `/booking/page-island.js` endpoints (strictly separate from `/meet/*`), serving anonymous slot queries exclusively from Stored Busy Projection with per-request nonce CSP, rate limiting, honeypot protection, and zero-leak slot payloads.
  - **3-Layer Testing (`IT266` + `T203`)**: Adds deterministic SQL Server & PostgreSQL integration checks (Functional, Concurrency Lock Race, Cyber/AuthZ/Consent/Zero-Leak) and MJ Explorer regression test `T203`.

### Patch Changes

- 6947cdb: Simplify `reconcileRLSEnforcement.ts` into focused, low-complexity helpers while preserving all public exports and behavior, add comprehensive parity and AST quality-gate tests in `reconcileRLSEnforcementParity.test.ts`, and document RLS enforcement reconciliation APIs in `packages/CodeGenLib/README.md`.
- 44ac492: `mj codegen manifest` no longer adds a package to `dependencies` when it is already declared in `peerDependencies`. Doing so gave an Open App its own copy of a package the host provides, which splits the class-factory registry.
- 48ba4c7: Allow the startup RecordAccess grant drift probe to run safely under a non-`mj_rls_bypass` runtime database login on PostgreSQL and SQL Server, and distinguish unchecked or failed probes from clean results in logs and `/healthcheck`:
  - **`@memberjunction/codegen-lib`**: Reconcile a count-only privileged drift probe helper (`__mj.fn_mj_rls_check_record_access_drift()` `SECURITY DEFINER` owned by `mj_rls_bypass` on PostgreSQL; `[__mj].[sp_mj_rls_check_record_access_drift]` `WITH EXECUTE AS N'mj_rls_trigger_exec'` on SQL Server) during `mj rls reconcile` / `mj codegen`, returning aggregate drift counts and checksums only without granting direct table `SELECT` on `RecordAccessGrant`, `RecordHierarchyClosure`, or `UserConnectedAccount` to `cdp_*` roles.
  - **`@memberjunction/core-entities-server`**: Add inline-literal support for drift check query parts, a non-throwing catalog preflight check, and `PreferPrivilegedDriftHelper` support in `RecordAccessEngine.CheckGrants` so startup probes continue using direct live-policy queries when the login can read `RecordAccessGrant` and `RecordHierarchyClosure`, fall back to the single count-only helper otherwise, and fail fast with `ProbeStatus: 'not_checked'` when neither is permitted instead of emitting 31 permission-denied query errors.
  - **`@memberjunction/server`**: Pass `PreferPrivilegedDriftHelper: true` from `ProbeRecordAccessGrantDriftAtStartup`, log one concise actionable message when the probe cannot run, and report `grantDriftProbeStatus` (`'not_checked'` vs `'drift_detected'` vs `'clean'`) on `/healthcheck` so permission failures, query errors, and timeouts are never masked as clean.

- 7117c9a: `mj migrate` and `mj codegen` no longer fail when a deadlock interrupts the row-level security step. If PostgreSQL (SQLSTATE 40P01) or SQL Server (error 1205) cancels the transaction that applies an entity's policies or its declarative access triggers, for example because autovacuum was running, the transaction is rolled back and retried up to three times. Other errors are still reported at once.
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

- Updated dependencies [de4e013]
- Updated dependencies [7b03e2c]
- Updated dependencies [91c8f10]
- Updated dependencies [b50cb91]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [0f4c647]
- Updated dependencies [d131c0f]
- Updated dependencies [45830d2]
- Updated dependencies [2f3929d]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [ca5e5af]
- Updated dependencies [b744825]
- Updated dependencies [e4faf5f]
- Updated dependencies [5db905b]
- Updated dependencies [68dde59]
- Updated dependencies [49c0e2c]
- Updated dependencies [4213d60]
- Updated dependencies [79e78ad]
- Updated dependencies [bb702c3]
- Updated dependencies [5c4b582]
- Updated dependencies [f60591d]
- Updated dependencies [e2e3f20]
- Updated dependencies [f343fae]
- Updated dependencies [0fc1764]
- Updated dependencies [489bca4]
- Updated dependencies [89077b6]
- Updated dependencies [d2c28ec]
- Updated dependencies [6d352bd]
- Updated dependencies [08f9c75]
- Updated dependencies [b70c735]
- Updated dependencies [8cb6ecf]
- Updated dependencies [d9f9681]
- Updated dependencies [024dae9]
- Updated dependencies [ff750f8]
- Updated dependencies [8560651]
- Updated dependencies [48ba4c7]
- Updated dependencies [b1ad22f]
- Updated dependencies [fdd066b]
- Updated dependencies [bf182b1]
- Updated dependencies [14c53f6]
- Updated dependencies [84c62db]
- Updated dependencies [98723d6]
- Updated dependencies [c9e096d]
  - @memberjunction/core-entities@6.3.0-edge.9
  - @memberjunction/core-entities-server@6.3.0-edge.9
  - @memberjunction/server-bootstrap-lite@6.3.0-edge.9
  - @memberjunction/ai-core-plus@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/actions-base@6.3.0-edge.9
  - @memberjunction/generic-database-provider@6.3.0-edge.9
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.9
  - @memberjunction/sql-parser@6.3.0-edge.9
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.9
  - @memberjunction/ai-prompts@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/config@6.3.0-edge.9
  - @memberjunction/query-processor@6.3.0-edge.9
  - @memberjunction/actions@6.3.0-edge.9
  - @memberjunction/ai@6.3.0-edge.9
  - @memberjunction/aiengine@6.3.0-edge.9
  - @memberjunction/external-data-sources@6.3.0-edge.9
  - @memberjunction/external-data-source-databricks@6.3.0-edge.9
  - @memberjunction/external-data-source-mongodb@6.3.0-edge.9
  - @memberjunction/external-data-source-mysql@6.3.0-edge.9
  - @memberjunction/external-data-source-oracle@6.3.0-edge.9
  - @memberjunction/external-data-source-postgres@6.3.0-edge.9
  - @memberjunction/external-data-source-sqlserver@6.3.0-edge.9
  - @memberjunction/external-data-source-snowflake@6.3.0-edge.9
  - @memberjunction/ai-provider-bundle@6.3.0-edge.9
  - @memberjunction/cli-core@6.3.0-edge.9
  - @memberjunction/sql-dialect@6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- 407583d: Fix real defects surfaced by the AN-DEV-100 unified certification suite:
  - **SQL Server CodeGen & Sensitive Entity Grants (`IT229.WS4`):** Filter `CanRead === false` and `IsDeny` roles in `SQLServerCodeGenProvider.GenerateViewPermissionsForTarget` and `generateCRUDPermissions`, align `Developer`/`Integration` `EntityPermission` metadata and SQL grants for `MJ: AI Agent Suggestions`, `MJ: AI Agent User Policies`, `MJ: AI Agent User Policy Communication Channels`, and `MJ: Communication Subscriptions`, and ship matching SQL Server + PostgreSQL migrations.
  - **AfterKey Client-Safe Refusal (`IT25.V11`):** Mark `AfterKeyNotSupportedError` with `MarkClientSafeRefusal` and honor `IsClientSafeRefusal` in `ClientSafeViewFailure` so composite-PK keyset pagination refusals surface clearly without leaking raw SQL.
  - **Computer Use Replay Entry URL (`REG-MJ-0194`–`REG-MJ-0225`):** Allow `EntryUrlMatches` to accept a non-auth strict app-root path ancestor (e.g., `/app/rubrics` for `/app/rubrics/Catalog`) when the step names its target element (role + name), while preserving sibling-route and auth-detour rejection.
  - **Entity Viewer Unit Test (`@memberjunction/ng-entity-viewer`):** Replace `all.push(...level)` spread in `aggregate-expression.test.ts` with iterative pushes to avoid call-stack overflow on Node 24.
  - Also reconciles legacy `cdp_UI` SQL grants on system-only `MJ: Communication Subscriptions` (whose `UI` EntityPermission is already all-false in `.cos-waves4-5-entity-permissions.json`).

- 29a9a26: Introduce the Universal Binding Request Card (`L0 → L1 → L1R → L2 → L3`) and Pluggable Actionable Commands architecture (`@RegisterClass` server sanitizers/headless handlers + UI card renderers) with the Loop Agent `request:binding` wire protocol (`enableBindingRequests` opt-in gate, default OFF, enabled on Chief of Staff / derived personal agents like Pepper and Sage, plus deterministic tool-error upgrade and GraphQL headless exposure).
- f32b2cd: On PostgreSQL, the "UI: Accessible Files" row filter now contains the artifact access rule once instead of four times, which brings its compiled function back under the size limit that the nightly RLS performance test enforces. On SQL Server, each route from a file to an artifact is its own branch again, because the combined branch was very slow with many files. Who can see which files is unchanged on both databases. The record-access template compiler accepts `LinkPaths` for several routes, of one or more tables each, that lead to the same target, and the filter generator now runs the save-time screen on every filter it writes.
- bdff0b8: Fix Video Studio live production storage, sharing, and playback bugs (Phase 0):
  - Authorize the calling user fail-closed (Read + Write storage account access, target `MJ: Artifacts` `CanEdit` or `CanCreate`, and awaited/ownership-verified `MJ: AI Agent Runs` ownership; rejecting ambiguous multi-account provider resolution) before uploading >2 MiB Video Studio media via the governed system actor so non-admin `UI`-role users persist media to MJ Storage without hitting the 2 MiB inline ceiling.
  - Compensate newly created links, `MJ: Files` rows, and storage objects on post-upload link failure, propagate storage/publication failures end-to-end (including `ProduceVideoAction` `ARTIFACT_SAVE_FAILED`), and reserve `undefined` strictly for verified zero-account installations.
  - Reconcile `MJ: File Entity Record Links` to `MJ: Artifacts` atomically with `TransactionGroup` enlistment, per-artifact serialization, concurrent duplicate-insert idempotency, managed-link provenance (`Configuration.managedVideoFileIds`), and historical `Review.Rounds` contact sheet coverage — plus `RepairVideoProductionArtifactFileLinks` for existing productions and a dual-dialect (`UI: Accessible Files`) RLS branch so collection-shared recipients gain equivalent media access.
  - Surface explicit loading, captured-data (across all versions), and unavailable-fallback warnings in `ArtifactShareModalComponent` (with provider propagation and unsupported guest-link notice) and place the Data-tab sharing notice before captured values.
  - Wire `captions.vtt` through `MJStorageMediaPlayerComponent` / `MJMediaPlayerComponent` (`<track kind="captions">`, `text/vtt` inline disposition on `/media`, reactive caption metadata updates, stale-ID clearing, and expiry/load-error refresh) and render verified Video Production poster thumbnails in Library cards with principal/provider-scoped expiry caching, bounded concurrency, and image-error fallback.

- c14f0dd: IS-A soft-delete groundwork and role-model delete semantics (#6805 PR 1, #3607):
  - **Ancestor soft-delete filtering in CodeGen child base views**: IS-A child base views continue to `INNER JOIN` each ancestor's `BaseTable` directly (`__mj_isa_p1`, `__mj_isa_p2`, ...) and now emit explicit `<alias>.__mj_DeletedAt IS NULL` predicates for every soft-delete ancestor in the `WHERE` clause, hiding descendants of soft-deleted parents without the PostgreSQL planner penalty of composing recursive/lateral parent views.
  - **Core Conversations family soft-delete alignment**: Switch `MJ: Comments`, `MJ: Field Suggestions`, and `MJ: Agent Channels` to `DeleteType = 'Soft'` with `AllowRecordMerge = true`, `__mj_DeletedAt`, `SubtypeSelector.RequireResolvedSubtype = true` on `MJ: Conversations` and `MJ: Comments`, and regenerated base views and soft-delete `spDelete` routines across SQL Server and PostgreSQL.
  - **View-only IS-A child discovery & secured `ISAEntityResolver`**: Child discovery always queries child `BaseView`s directly (no `_IncludeDeleted` companion views). `ISAEntityResolver` now enforces caller authentication, parent and child `CanRead` permissions, row-level visibility when read filters apply, and sanitized error messages. `DeleteOptionsInput.SanitizeFromWire` strips both `IsChildCascadeDelete` and `IsParentEntityDelete` from wire requests.
  - **Role-model IS-A delete semantics, `CascadeDeletes`, & `RequireResolvedSubtype`**:
    - Deleting a role-model parent entity honors `Entity.CascadeDeletes`: when `CascadeDeletes = true`, it cascades downward through all live IS-A descendants bottom-up in a single transaction (discovering live children without caller RLS hiding them, then running each child's own permissions, RLS, validation, and actions so unreadable children fail and roll back rather than skipping); when `CascadeDeletes = false`, deleting a role-model parent while live child records exist is refused.
    - Deleting a child entity removes only that child by default, leaving the parent intact unless the disjoint parent declares `SubtypeSelector.RequireResolvedSubtype: true` — meaning whenever the selector resolves to a subtype entity, that subtype is required on save (and in `MjFoldedSubtypeSectionComponent` when `BaseEntity` will not resolve it automatically), deleting a child directly cascades upward to delete its parent, and deleting the parent cascades downward to its child regardless of `CascadeDeletes` (so `MJ: Conversations` parent deletes such as `ConversationEngine.DeleteConversation` continue to work for Comment/Agent Channel conversations while `MJ: Conversations.CascadeDeletes` remains `false`).
    - Mixed Hard-parent → Soft-child hierarchies emit bottom-up physical purge of already soft-deleted Soft descendants inside the Hard parent's generated `spDelete`.
    - CodeGen validates IS-A hierarchy rules (`ValidateISAHierarchyRules`): warns on mixed Hard/Soft delete types and parent/child delete-permission mismatches, and fails CodeGen on invalid `RequireResolvedSubtype` declarations.
- 5ff32e5: Introduce the unified **MJ Media** artifact pillar (`JSON → Media → { Image Production, Video Production, Audio Production }`) and generic `MJ: Artifact Renditions` schema across SQL Server, PostgreSQL, core/AI engines, agent tools, and Angular Explorer UI:
  - **Schema, Migrations & Security**: Add `MJ: Artifact Renditions` (`__mj.ArtifactRendition`) with deterministic SQL Server and PostgreSQL migrations, direct `FileID` FK to `MJ: Files` (zero base64 in SQL), unique `(SourceArtifactVersionID, RecipeKey, InputDigest)`, `MJ: File Entity Record Links` sidecars, dual-platform RLS coverage (`UI: Accessible Artifact Renditions` & `UI: Accessible Files`), `Conversation.AnchorType` support for `ImageRegion` and `TimelineRange`, and fail-closed Restricted-Data Entitlement Guards across entity servers and `MediaStreamHandler` (16 MiB chunk cap + 60s entitlement re-check).
  - **Unified Media Core, Yjs CRDT & Brand Kit Policy**: Add `MediaProjectSpec` (Image, Video, Audio), fractional lexicographic `OrderKey` ordering, unified `ComputeMediaMasterTimeline` (`ImportedTiming` resolution), strict 512 KiB / zero-base64 / zero-HTML Yjs CRDT codec and native `ArtifactCollaborationServer` rooms, `TimelineRange`/`ImageRegion` anchored `@Agent` comments & Suggesting View normalization, 0/1/N/pinned Brand Kit policy with WCAG AA fallback, and lossless bidirectional `VideoGenerationSpec` 1.0 compatibility adapters.
  - **Engines, Frontier Agents & Tools**: Add per-beat slotted `MJVideo.OnFrame(t)` hydration + zero-LLM typed slot editing, deterministic fast-path `CompileScene` templates, SHA-256 narration stem caching, standalone FFmpeg `AudioBriefingRenderer` (zero Chromium, 900s cap), `ImageProductionEngine` wrapping `AIImageGenerationRunner` with direct `MJ: Files` & `MJ: Artifact Renditions` storage, `MediaToolLibrary` (`@RegisterClass`), `ArtifactSynthesisEngine` `image | video | audio` synthesis targets, realtime `ArtifactWorkspaceChannelServer` Media support, and declarative `Media Producer` AI skill metadata.
  - **Media Studio UI, Docs Suite Interop & Tests**: Add L2 `<mj-media-studio>` & `MediaStudioViewerPlugin` (Image/Video/Audio studios, multi-variant gallery/compare, Brand Kit picker, region/timeline `@Agent` comments, Suggesting View banner, governed 1-click Publish modal), converge Video Studio Explorer dashboard onto `<mj-media-studio>`, add Library preview cards & creation starters, wire playable inline Media embeds in MJ Docs & MJ Slides, extend `ArtifactNavigationAnchor`, add `IT260` Media Artifact Suite integration test bundle, and refresh all server and Angular bootstrap class-registration manifests.

- 05c4a9f: Introduce the Unified Inbox v3 Core Primitive schema (11 new tables + additive outbox claim/send-auth migration `V202612250200` with paired SQL Server and PostgreSQL migrations), generated entities and RO-3 operation bases, multi-`To` delivery support on communication providers (`@memberjunction/communication-types`, `MSGraphProvider`, `LocalJsonCommunicationProvider`), disk-backed multi-source JSON fixtures across Email, Calendar, Slack, and Teams with in-memory overlay vs. atomic disk write-back modes and Loom continuous-append helpers (`AppendLocalJsonItems`, `.chunks/*.json`, `.append.ndjson`) in `@memberjunction/communication-engine`, `@memberjunction/inbox-server` (4 plugin registries, multi-source `LocalJsonMultiSourceInboxProvider` with per-source capabilities and bidirectional `ApplyAction` write-back, 3-tier monotonic governance engine, Compose/Reply/Forward, `AudienceHash` TOCTOU guardrail, Server Undo Outbox with atomic DB claim & MJServer startup dispatcher, content-bound single-use approvals, deterministic rules, T0 HMAC `TextQuoteAnchor` linking with keyset pagination & live RLS/FLS checks, `PrivateLink` vs. CRLF-safe redacted `SharedSnapshot` promotions, swappable fast AI triage & draft services, 24 RO-3 operations including `Inbox.PreviewAudience`, `Inbox.SetStarred`, `Inbox.SendDraft`, and `Inbox.ListSnapshotsForRecord`, and 7 governance-enforced Actions), strict textbook `L0 -> L5` `Inbox` UI stack (`@memberjunction/inbox-core` L0 headless engines & semantic `--mj-*` CSS + L1 Vanilla DOM controllers, `@memberjunction/inbox-react` L1R React 19 wrappers + live `Inbox` tab in `@memberjunction/react-display-showcase`, `@memberjunction/ng-inbox` L1A Angular wrappers mounting the exact same L1 DOM controllers, `@memberjunction/ng-inbox-workspace` L3A RO-3 connected workspace & `<mj-inbox-record-timeline>`, and `InboxDashboardResourceComponent` L4A Explorer app with default-install persistent top-right icon via `metadata/applications/.inbox-application.json`), dedicated Unified Inbox v3 Integration Test World & deterministic live-DB integration suite, declarative metadata (channel types with local fixture seeded inactive, entity resolvers, promotion sinks, categories, default org governance policy, prompts, polymorphic FK, RLS filters, permissions, `Inbox Management` AI skill), and skill-only attachment to `Chief of Staff`.

### Patch Changes

- 49b6ac1: Add per-schema `newEntityDefaults.PermissionDefaultsBySchema` overrides so app schemas can declare their own default role permissions (such as `UI` create/update access) for newly registered entities while keeping the global `UI` role read-only for core/system and unconfigured schemas. Apply the same schema resolution across table-backed, virtual, and materialized query entity permission helpers (preserving per-table `AutoAddPermissions: false` opt-outs and read-only materialized query grants), and document the configuration in `packages/CodeGenLib/README.md`.
- 7effaad: Add DB-free unit tests and live PostgreSQL integration tests verifying `ManageMetadataBase.uuidLit()` (`CAST('<uuid>' AS uuid)`) and `PostgreSQLCodeGenProvider.quoteSQLForExecution` across all `INSERT ... SELECT` and `INSERT ... VALUES` callers, and wire the PostgreSQL integration test into the PostgreSQL deterministic integration CI workflow.
- f6f497a: Fix nine PostgreSQL runtime, migration-converter, CodeGen, workspace, and durable-execution bugs while maintaining full SQL Server parity:
  - **PG-BUG-01 (`SqlLogger` & `PostgreSQLDialect`)**: Use dialect-aware `sql-formatter` (`postgresql` vs `tsql`), comment/string-aware T-SQL `BEGIN`/`END` post-processing, collision-free placeholder masking, and lexically sound `EscapeFlywayStringInterpolation` for dollar-quoted scalar strings and `DO`/`AS` bodies.
  - **PG-BUG-02 & PG-BUG-09 (`SQLConverter`, `SQLGlotTS`, `MJCLI`)**: Emit quoted schema creation headers when converting `--split --schema <app>`, preserve `${flyway:defaultSchema}`, add scope- and schema-aware `BOOLEAN` `1`/`0` literal coercion across `INSERT ... SELECT`, `UNION`/`EXCEPT`/`INTERSECT`, `UPDATE`/`DELETE` joins, `ISNULL`/`COALESCE`, CTEs, correlated subqueries, and incremental cross-file DDL delta tracking without future-migration leakage.
  - **PG-BUG-03, PG-BUG-04 & PG-BUG-08 (`CodeGenLib`)**: Preserve `AllowsNull = false` on virtual entity primary keys and soft PKs, recognize materialized views (`relkind IN ('v','m')`), harden case-insensitive/escaped `excludeTables`/`excludeSchemas` matching, detect base views missing newly-added physical table columns on PostgreSQL (`relkind = 'r'`), honor `baseViewExcludedFields` with `extraBaseTableColumns`, and keep `EntityField` sequence aligned after `ALTER TABLE ADD COLUMN`.
  - **PG-BUG-05 (`MJCLI` `dev-workspace`)**: Respect `0.x` semver compatibility lines, prune excluded-importer and family-shadowed transitive subgraphs in both pnpm and npm lockfiles, and lift same-line resolutions within voting members so direct overrides never downgrade required transitive exports.
  - **PG-BUG-06 (`SplitTests`, `MJCore`)**: Persist `SplitTestEngine.RecordExposure` events when `MJ: Engagement Events` sets `AllowCreateAPI = false` through full `BaseEntity.Save()` via a database-provider-only `AllowServerInternalCreate` / `AllowServerInternalUpdate` gate (keeping external GraphQL `AllowCreateAPI = false` closed), preserving Deny-wins role `CanCreate` + API-key scope, Create FLS suppression, Create RLS, validation, hooks, least-privilege stored procedures (`spUpdateSplitTestAssignment` + `spCreateEngagementEvent`), `RecordChange` audit history, transaction-scoped advisory/applock serialization, and post-commit privacy scrubbing.
  - **PG-BUG-07 (`MJExplorer`)**: Declare direct `decimal.js` and `react-aria` dependencies in `packages/MJExplorer/package.json` for strict pnpm workspaces.
  - **PG-PARITY-01 (`MJCore`, `TaskGraph`, `MJServer`)**: Enable `TaskGraphDispatcher` and `MJServerWorkQueueProviderSource` on PostgreSQL via `CreateIndependentInstance` / `ReleaseIndependentInstance`, drain nested transactions on release, serialize/drain task heartbeats, release failed execution providers before acquiring failure providers, guard `Stop()` during startup/recovery, and duck-type `mssql.ConnectionPool`.

- 7e8675f: MJAPI starts after `mj migrate` on a new or upgraded database, without a manual `mj rls reconcile` (#8237).
  - `mj migrate` now rebuilds field-level security rows and native RLS policies after a successful run, also when no migration was pending. It never drops a policy. It exits non-zero when the rebuild fails, and warns when the migration login is not in the RLS bypass role.
  - New read-only command `mj rls check`: it runs the MJAPI startup RLS check with the MJAPI login, and exits non-zero when MJAPI would refuse to start.
  - PostgreSQL: the policy and view digests no longer depend on the session `search_path`. Migration `V202612282155` corrects the digests that earlier migrations stamped with the core schema in `search_path`.

- bbccf54: PostgreSQL CodeGen hierarchy function names (`fn_<table>_<field>_get_descendants`, `_get_ancestors`, `_get_hierarchy_meta`, `_get_root_id`) that exceed PostgreSQL's 63-character identifier limit now keep their suffix intact and hash the truncated prefix tail with SHA-256 (`FitPGIdentifier`), preventing silent truncation collisions (#5541). Colliding 63-character truncated FK index names similarly disambiguate with an 8-character SHA-256 suffix while leaving non-colliding names unchanged. PostgreSQL CodeGen's phased executor now also executes generated foreign-key and soft-primary-key `CREATE INDEX IF NOT EXISTS` statements in a dedicated `indexes` phase after full-text search and before permissions, warning on table-ownership privilege errors and invalid indexes without blocking permissions (#5217).
- 3ec436f: Grant temporary PostgreSQL `CREATE ON SCHEMA` to `mj_rls_bypass` (and revoke it immediately after) around `ALTER FUNCTION ... OWNER TO mj_rls_bypass` in `mj app install`/`upgrade`, `mj migrate`, native RLS enforcement (`rlsEnforcementDriver`), and generated record-access triggers (`recordAccessTriggerCompiler`), so non-superuser logins on managed PostgreSQL (Aurora/RDS) can install apps, run migrations, and reconcile native RLS without manual schema `CREATE` workarounds.
- 9af977f: Pin `COLLATE SQL_Latin1_General_CP1_CI_AS` on SQL Server character-family columns (`NVARCHAR`, `VARCHAR`, `NCHAR`, `CHAR`) emitted by `SQLServerCodeGenProvider` (`generateMaterializedTableSQL`, `addColumnSQL`, and `alterColumnTypeAndNullabilitySQL`) when no explicit `COLLATE` clause is already declared. This closes the remaining CodeGen gap for #6111 alongside the existing `migration-string-collation` standard and `migrations/CLAUDE.md` rule.
- 9852ac9: Generated forms now label a field that is alone in its section. The label is hidden only when the section's title equals the field's display name, where it would repeat the section header.
- 6677273: Extract pure zero-MJ L1A Angular display widgets (`ng-map`, `ng-cluster-scatter`, `ng-timeline`, `ng-tree-view`, `ng-hierarchy-canvas`) with canonical `MJCancellableEventArgs` events, strict PascalCase APIs, zero `any`, `TemplateRef` slots, and WCAG 2.1 AA keyboard and screen-reader table accessibility. Refactor `ng-map-view`, `ng-clustering`, and `ng-hierarchy-tree` into thin L2A wrappers, and upgrade all 15 hierarchy form panels in `core-entity-forms` with persisted orientation and zoom support.
- Updated dependencies [d0ba4d4]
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
- Updated dependencies [89b1eeb]
- Updated dependencies [37c534b]
- Updated dependencies [7ac5bb1]
- Updated dependencies [2ede1b6]
- Updated dependencies
- Updated dependencies [40bc8ae]
- Updated dependencies [2d639a2]
- Updated dependencies [0eed551]
- Updated dependencies [71c6988]
- Updated dependencies [20ddd4f]
- Updated dependencies [7b4afd3]
- Updated dependencies [f32b2cd]
- Updated dependencies [fa1e499]
- Updated dependencies [a62e908]
- Updated dependencies [f185101]
- Updated dependencies [e46f23a]
- Updated dependencies [f6f497a]
- Updated dependencies [6588fbe]
- Updated dependencies [e47b858]
- Updated dependencies [c83d105]
- Updated dependencies [bdff0b8]
- Updated dependencies [53de261]
- Updated dependencies [e8b98e6]
- Updated dependencies [2da739a]
- Updated dependencies [93dde1b]
- Updated dependencies [4af179c]
- Updated dependencies [0e177fd]
- Updated dependencies [4ac72bb]
- Updated dependencies [eb48f51]
- Updated dependencies [5b4b46c]
- Updated dependencies [3a6128e]
- Updated dependencies [c31fdd7]
- Updated dependencies [85a5a81]
- Updated dependencies [424f1c8]
- Updated dependencies [9ce862f]
- Updated dependencies [71607a5]
- Updated dependencies [c14f0dd]
- Updated dependencies [302ac42]
- Updated dependencies [45b5871]
- Updated dependencies [7f52fcb]
- Updated dependencies [f226e57]
- Updated dependencies [07f701b]
- Updated dependencies [b3db50e]
- Updated dependencies [7e8675f]
- Updated dependencies [a44b618]
- Updated dependencies [ce90e62]
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [4a01865]
- Updated dependencies [27113b0]
- Updated dependencies [eb9c69d]
- Updated dependencies [8d4c404]
- Updated dependencies [8315c81]
- Updated dependencies [3ec436f]
- Updated dependencies [cd5a96a]
- Updated dependencies [cab949c]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [fd45e9d]
- Updated dependencies [64b76a9]
- Updated dependencies [77e8490]
- Updated dependencies [e0e6006]
- Updated dependencies [b7002ac]
- Updated dependencies [5460078]
- Updated dependencies [1e44a3f]
- Updated dependencies [f8c18e0]
- Updated dependencies [161144b]
- Updated dependencies [3cbc00a]
- Updated dependencies [5695bf3]
- Updated dependencies [b801051]
- Updated dependencies [9400d64]
- Updated dependencies [c0e888f]
- Updated dependencies [05c4a9f]
- Updated dependencies [a9aeb09]
- Updated dependencies [0d53669]
- Updated dependencies [41dd067]
- Updated dependencies [e0b6b7c]
- Updated dependencies [86708c2]
- Updated dependencies [e041051]
- Updated dependencies [22a2db3]
  - @memberjunction/ai-core-plus@6.3.0-edge.8
  - @memberjunction/ai-prompts@6.3.0-edge.8
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/core-entities@6.3.0-edge.8
  - @memberjunction/core-entities-server@6.3.0-edge.8
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/server-bootstrap-lite@6.3.0-edge.8
  - @memberjunction/ai@6.3.0-edge.8
  - @memberjunction/generic-database-provider@6.3.0-edge.8
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.8
  - @memberjunction/aiengine@6.3.0-edge.8
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.8
  - @memberjunction/sql-dialect@6.3.0-edge.8
  - @memberjunction/actions-base@6.3.0-edge.8
  - @memberjunction/actions@6.3.0-edge.8
  - @memberjunction/sql-parser@6.3.0-edge.8
  - @memberjunction/ai-provider-bundle@6.3.0-edge.8
  - @memberjunction/external-data-sources@6.3.0-edge.8
  - @memberjunction/external-data-source-databricks@6.3.0-edge.8
  - @memberjunction/external-data-source-mongodb@6.3.0-edge.8
  - @memberjunction/external-data-source-mysql@6.3.0-edge.8
  - @memberjunction/external-data-source-oracle@6.3.0-edge.8
  - @memberjunction/external-data-source-postgres@6.3.0-edge.8
  - @memberjunction/external-data-source-sqlserver@6.3.0-edge.8
  - @memberjunction/external-data-source-snowflake@6.3.0-edge.8
  - @memberjunction/query-processor@6.3.0-edge.8
  - @memberjunction/cli-core@6.3.0-edge.8
  - @memberjunction/config@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- a2621b5: Preserve exact ACLs and ownership across PostgreSQL `generateBaseView` (`DO $vw_regen$`) `42P16` fallback recreates for the target view, dependent views/materialized views, and dependent routines. Captures effective target ACLs via `coalesce(acl, pg_catalog.acldefault(...))` using `pg_catalog.aclexplode`, `pg_catalog.pg_get_userbyid`, and `pg_catalog.pg_get_function_identity_arguments` (preserving `WITH GRANT OPTION`, `PUBLIC`, and all relation privileges), revokes all non-owner grantees added by `ALTER DEFAULT PRIVILEGES` before replaying captured grants, recreates populated materialized views owned by another role via `WITH NO DATA` → `OWNER TO` → `REFRESH MATERIALIZED VIEW`, and runs a pre-flight `pg_has_role(..., 'USAGE')` ownership check before `DROP VIEW ... CASCADE` that refuses with `vw_regen(%.%): refusing 42P16 CASCADE because current_user (%) cannot restore ownership for: %` when `current_user` cannot restore ownership cleanly.
- 9289779: Normalize PostgreSQL catalog string matchers across `@memberjunction/postgresql-dataprovider` and `@memberjunction/codegen-lib` (matching the `| PassThrough (` policy-comment segment and using `ESCAPE '!'` on `_Unfiltered` `ILIKE` predicates), add PostgreSQL-only migration `V202612211000__v6.3.x__Restore_Security_Invoker_Base_Table_Grants.pg-only.sql` to restore missing base-table `SELECT` grants for `EntityPermission`-allowed SQL roles holding `SELECT` on entities whose primary `BaseView` carries `security_invoker = true`, and add PostgreSQL integration check `layered-base-views.LBV8` verifying both outer-to-inner reloption parity and RLS-backed view hardening.
- 3c97651: Restore PostgreSQL runtime role schema/view/table grants and Open App schema grants, preserve action approval status during metadata sync pushes and repair PostgreSQL runtime action seed code, replay offline Redis invalidations on reconnect with bounded tracking and surgical connected-error retries, forward `MJAPI_URI` in `StartExplorer()` and make `MJEnvironmentConfig.AUTH_TYPE` optional, forward full PostgreSQL SSL config in `PostgreSQLCodeGenProvider.SetupDataSource`, and emit `MJWorkLogger` info/warn output in production.
- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [a9792ef]
- Updated dependencies [08ca097]
- Updated dependencies [1670552]
- Updated dependencies [602d647]
- Updated dependencies [64cfd03]
- Updated dependencies [4d21f51]
- Updated dependencies [e6e8007]
- Updated dependencies [fa8f4e4]
- Updated dependencies [22fe5de]
- Updated dependencies [ab2d896]
- Updated dependencies [1e799b1]
- Updated dependencies [931edf2]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [1056b62]
- Updated dependencies [e75317f]
- Updated dependencies [44f9588]
- Updated dependencies [6365e92]
- Updated dependencies [c4d4cf1]
- Updated dependencies [fd477ef]
- Updated dependencies [93c5def]
- Updated dependencies [cefd3c7]
- Updated dependencies [7a6fce5]
- Updated dependencies [7416ce8]
- Updated dependencies [66f3be5]
- Updated dependencies [8c84f53]
- Updated dependencies [19cfc3a]
- Updated dependencies [f3daadc]
- Updated dependencies [9289779]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [bdedecb]
- Updated dependencies [f1a0831]
- Updated dependencies [3c97651]
- Updated dependencies [a8a7f80]
- Updated dependencies [3668d44]
- Updated dependencies [a6f9b2d]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [f64e92d]
- Updated dependencies [e2c3f43]
- Updated dependencies [93be090]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [ae0b66c]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [65c2745]
- Updated dependencies [29987c6]
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/ai@6.3.0-edge.7
  - @memberjunction/ai-provider-bundle@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/aiengine@6.3.0-edge.7
  - @memberjunction/ai-prompts@6.3.0-edge.7
  - @memberjunction/server-bootstrap-lite@6.3.0-edge.7
  - @memberjunction/ai-core-plus@6.3.0-edge.7
  - @memberjunction/core-entities-server@6.3.0-edge.7
  - @memberjunction/generic-database-provider@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/actions@6.3.0-edge.7
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.7
  - @memberjunction/sql-dialect@6.3.0-edge.7
  - @memberjunction/sql-parser@6.3.0-edge.7
  - @memberjunction/actions-base@6.3.0-edge.7
  - @memberjunction/external-data-sources@6.3.0-edge.7
  - @memberjunction/external-data-source-databricks@6.3.0-edge.7
  - @memberjunction/external-data-source-mongodb@6.3.0-edge.7
  - @memberjunction/external-data-source-mysql@6.3.0-edge.7
  - @memberjunction/external-data-source-oracle@6.3.0-edge.7
  - @memberjunction/external-data-source-postgres@6.3.0-edge.7
  - @memberjunction/external-data-source-sqlserver@6.3.0-edge.7
  - @memberjunction/external-data-source-snowflake@6.3.0-edge.7
  - @memberjunction/query-processor@6.3.0-edge.7
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.7
  - @memberjunction/cli-core@6.3.0-edge.7
  - @memberjunction/config@6.3.0-edge.7

## 6.3.0-edge.6

### Minor Changes

- 7335284: Add MJ Meet Slice 9 (P4-A, P4-B, P4-C): multi-segment cloud recording (`__mj.MeetingRecordingSegment` across SQL Server and PostgreSQL with Native RLS), Pause/Resume and `AudioOnly` LiveKit egress with E2EE refusal (`E2EE_RECORDING_UNSUPPORTED`), storage account config check, idempotent `egress_ended` segment registration, synchronized `<mj-meeting-replay>` post-meeting replay workspace (multi-segment playlist, clickable transcript seek, WebVTT captions, Chat Archive, Saved Whiteboards), and unified **Meet Home** hub with nav disambiguation, zero-compile-dep runtime BizApps Meetings merge/deduplication, and mobile `< 768px` 44px touch targets.
- 950a469: Add multi-instance connector support (`InstanceCode` and `StorageMode` on `CompanyIntegration`), allowing a single integration connector to run multiple isolated connections in one MemberJunction installation using either `Shared` storage mode (composite Soft PK `(natural_pk, __mj_integration_InstanceCode)`) or `Per Instance` storage mode (dedicated `<integration>_<instanceCode>` schema with distinct `SchemaInfo` entity-name prefixes).

  Note: A fail-closed guard (`LEGACY_SHARED_TABLE_CONFLICT`) prevents a second active connection of the same integration from syncing into legacy single-PK tables in that integration's derived schema until those tables are migrated to a composite key or the second connection uses `'Per Instance'` storage mode.

### Patch Changes

- be6d288: Fix PostgreSQL Open App and CodeGen issues (#7575–#7579) and CI pnpm lockfile handling:
  - `mj app remove` deletes referencing `EntityIndexField` rows instead of executing `SET NULL` on `EntityFieldID` (avoiding `CK_EntityIndexField_ColumnOrExpression` failures), handles all remaining CHECK-constrained nullable `Entity` edges (including `CommunicationSuppression` endpoint-unlink/principal-delete split with consent audit erase and `MetadataOverride` orphan status), and aborts schema drop when metadata teardown fails (#7575).
  - `mj app *` commands and `mj user clone` close DB connection pools and stop active spinners in `finally` blocks, `CleanupProvider` disposes the provider and bounds `pg.Pool.end()` with a 4-second timeout matching SQL Server, and the MJCLI `postrun` hook flushes stdout/stderr and exits explicitly so lingering handles cannot hang `mj app install` or `mj app upgrade` (#7576).
  - `mj app install` and `mj app upgrade` exit `1` by default when package installation fails and leaves the app `Disabled`, with `--allow-disabled` to opt into exit `0` (#7577).
  - CodeGen excludes `IsComputed` (`GENERATED ALWAYS`) columns from `spCreate`/`spUpdate` INSERT and UPDATE lists, defaults `AllowUpdateAPI = false` for computed columns, marks PostgreSQL generated columns as `IsVirtual = 1` alongside `IsComputed = 1` in `vwSQLColumnsAndEntityFields`, and keeps syncing type/nullability for generated columns in `spUpdateExistingEntityFieldsFromSchema` (#7578).
  - Schema-scoped `mj codegen` (`includeSchemas`/`excludeSchemas`) filters virtual entity, external entity, organic key, soft PK/FK, LLM decoration, entity-config, and PostgreSQL virtual-field nullability metadata passes so core MJ entities are not written into an Open App's `CodeGen_Run_*.sql` (#7579).
  - `BuildPackageInstallPlan` passes `--no-frozen-lockfile` to `pnpm install` so `mj app install` and `mj app upgrade` succeed under `CI=true`.

- b7aacb7: Security: `uuid` is raised to `^13.0.1`, which fixes CVE-2026-41907 (missing buffer bounds check in `v3`, `v5` and `v6`).
- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [fb4c0ed]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [9455f9c]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [9db0caf]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [4763f00]
- Updated dependencies [f0507b7]
- Updated dependencies [303c70b]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [bcdf4ca]
- Updated dependencies [57a3e8c]
- Updated dependencies [efc5416]
- Updated dependencies [7764e64]
- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [e055a4f]
- Updated dependencies [83a7e6a]
- Updated dependencies [0c72686]
- Updated dependencies [5305047]
- Updated dependencies [daf4f82]
- Updated dependencies [1d34911]
- Updated dependencies [b1f263f]
  - @memberjunction/core@6.3.0-edge.6
  - @memberjunction/core-entities@6.3.0-edge.6
  - @memberjunction/generic-database-provider@6.3.0-edge.6
  - @memberjunction/ai@6.3.0-edge.6
  - @memberjunction/ai-prompts@6.3.0-edge.6
  - @memberjunction/ai-provider-bundle@6.3.0-edge.6
  - @memberjunction/aiengine@6.3.0-edge.6
  - @memberjunction/server-bootstrap-lite@6.3.0-edge.6
  - @memberjunction/core-entities-server@6.3.0-edge.6
  - @memberjunction/ai-core-plus@6.3.0-edge.6
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/actions-base@6.3.0-edge.6
  - @memberjunction/actions@6.3.0-edge.6
  - @memberjunction/external-data-sources@6.3.0-edge.6
  - @memberjunction/external-data-source-databricks@6.3.0-edge.6
  - @memberjunction/external-data-source-mongodb@6.3.0-edge.6
  - @memberjunction/external-data-source-mysql@6.3.0-edge.6
  - @memberjunction/external-data-source-oracle@6.3.0-edge.6
  - @memberjunction/external-data-source-postgres@6.3.0-edge.6
  - @memberjunction/external-data-source-sqlserver@6.3.0-edge.6
  - @memberjunction/external-data-source-snowflake@6.3.0-edge.6
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.6
  - @memberjunction/query-processor@6.3.0-edge.6
  - @memberjunction/cli-core@6.3.0-edge.6
  - @memberjunction/sql-dialect@6.3.0-edge.6
  - @memberjunction/sql-parser@6.3.0-edge.6
  - @memberjunction/config@6.3.0-edge.6

## 6.3.0-edge.5

### Minor Changes

- a49cb28: PostgreSQL: repair existing installs that run `mj migrate` without `mj codegen` (#6570). `R__RefreshMetadata.pg-only.sql` now installs CodeGen's current metadata support objects (generated from CodeGenLib and checked in CI) and runs the same metadata refresh as SQL Server's `R__RefreshMetadata.sql`: base views that miss columns are reported, and entity, schema and field metadata are synced from the live schema. Fields that CodeGen parked at `Sequence + 100000` are numbered again, and generated columns no longer report their expression as a default (#6511). A new PG-only migration restores 8 hierarchy EntityField rows that upgraded databases lost and gives back `AllowsNull = false` on the 7 fields of `MJ: Latest Feature Values` that the old refresh set to true. The refresh also recreates 25 unique indexes with `NULLS NOT DISTINCT` so they refuse the same duplicates SQL Server does (#5194). **An index whose table already holds such duplicates, or that a foreign key depends on, is left NULLS DISTINCT, and only a WARNING in the PostgreSQL server log names it (`mj migrate` does not print it).** Every later `mj migrate` tries it again, so it is rebuilt once the duplicates or the foreign key are gone; `scripts/pg-migrate-only-invariants.sql` lists any index still left. Grants on the recreated support objects are kept, including on databases with default privileges. The Open App metadata refresh no longer sets `AllowsNull = true` on the fields of a virtual entity. The PostgreSQL migrations workflow now also checks the migrate-only invariants on a fresh install and on an upgrade from the latest stable release.

### Patch Changes

- 7ef1ce4: Reduce repeated work on cached view reads and reuse eligible immutable results on Redis peers. Keep delayed Redis reads from repopulating invalidated entries. Streamline telemetry analysis, narrow dataset status reads and remove duplicate current-user console messages. The Create Agent dialog and slide-in now load just the fields used to select prompts and actions.

  Avoid retaining encoded row strings alongside decoded results in the browser. Coalesce duplicate shared-tab reads without blocking their owner, and preserve Redis expiry on promoted results. Reuse normalized and encoded rows on eligible columnar and legacy reads while retaining per-request filtering. Preserve custom resolver hooks and charge normalized copies and encoded responses to the same budget.

  SQL Server deployments can opt into `databaseSettings.connectionPool.readOnlyValidation: 'socket'` on the dedicated read-only pool. The default remains a validation query.

  Build the application and entity metadata graphs once on cold start. Keep fields lazy through snapshot writes while preserving search and inactive-field flags, provider ownership and field permission isolation.

  Avoid per-row Date allocations when computing dataset freshness. Reuse JSON for eligible, protected dataset rows within the existing wire-format memory budget. Each response still carries its own item metadata and success state.

  Skip repeated date and number conversion checks on already native, frozen views after the server has encoded them. Recheck the requested field names, aliases and types on each read.

  Transfer dense batch views between tabs as compact columnar tuples, decoding once per caller. Keep sparse rows and legacy results on the decoded path and separate old tabs by cache key.

  Preserve milliseconds on native dataset dates and status checks. This keeps SQL and Redis reads consistent and makes a newer update within the same second visible to dataset clients.

  Recheck item timestamps before accepting cached rows and dataset deltas. Store native SQL precision alongside the whole-second timestamps older servers expect during a rolling upgrade.

  Index application settings and entity links once during metadata assembly and remove three nested UUID scans from the guard baseline.

  Reduce live dataset status traffic by applying the definition timestamp floor after the aggregate returns and omitting exact no-row aggregates after all scope checks. Require a complete response before treating status as current.

  Use the native message snapshot for warm browser storage reads. Retain separate copies for custom senders and check for decorated port methods. Prefer decoded rows when text expansion can overwhelm the savings from compact tuples.

  Batch eligible dataset cache lookups through the existing cache API. Retain the single-slot path and fetch only missing items from SQL.

  Use native snapshots for outbound tab messages and share one isolated storage read among waiters. Limit duplicate-write checks to confirmed resident values. Preserve binary edits, retry failed writes and keep delayed reads from replacing newer data.

  Batch distinct server cache lookups separately before and after SQL verification. Keep per-view eligibility, duplicate-key isolation, invalidation order, caller field projections and totals.

  Send the Redis slot script once per standalone pipeline and use its digest for subsequent keys. Overlap decoding with later replies, retry script misses by source and recheck expiry after freezing large results.

  Apply batched row updates to warm Redis peers in a single ordered pass. Preserve the single-change path, expiration and eviction when a normalized key is ambiguous.

  Keep dense rows compact on checked view refreshes between tabs, honor local cache opt-outs and reject incomplete checked batches. Reduce the size of batch view requests while keeping the ordinary result metadata intact.

  Retain only the bytes of a compressed HTTP response in the middleware cache. Avoid keeping a full codec allocation alive for each small response while preserving the original encoding, validators and shared cache hits.

  Limit conversation search results to the fields used in the panel. Resolve conversation visibility once per search, keep task ownership separate, and skip unused database totals.

  Defer construction of generated Zod fields until a schema is first used. Keep regular object schemas and eager construction on hosts without the deferred object factory. Let browser bundlers omit unreferenced schema factories without affecting class registration.

  During MJAPI startup, install built-in directive resolvers on the freshly merged GraphQL schema. Keep metadata, subscriptions, argument defaults and the public transformer’s copy behavior intact.

  Skip unneeded conversation window counts and recover only the newest agent run after a stalled stream. Read the previous payload only when needed and project just the link field on older runs while validating a chain.

  Reuse the original immutable rows on read-only columnar cache hits when the caller requests every column. Check each row’s shape, retain per-request field checks and hooks, and keep ordinary field projections mutable.

  Refresh the chat window once for a successful loaded completion and merge delegated replies from the current snapshot. Use the already loaded detail to validate conversation membership. Keep retry, reconciliation and stale-view checks. Reduce redundant artifact refreshes when a continuation appears.

  Share one verified narrow projection per immutable source on repeated read-only requests within the existing server memory budget.

  Index TypeGraphQL input definitions per schema build. Retire cached conversion trees after changes, isolate resolver selection by schema and honor the first matching registration in both module formats.

  Check only the fields present in verified compact projections during type normalization. Map reserved GraphQL column names once per uniform frozen recordset and preserve per-row handling when the mapping is ambiguous.

  Reduce the memory used by wide dense GraphQL results in Explorer by creating records with a common field layout. Keep omitted fields absent on every row.

  Load only the metadata used by chat attachment tiles and preserve the identifiers for opening the viewer. Build independent Explorer grid rows with a shared field layout on wide pages, and index selected and edited rows once per page. Skip per-row event snapshots when the output has no subscribers, and keep selection changes in grid order.
  Avoid recalculating the grid footer twice per check and gathering selected rows for a closed bulk editor. Preserve display order when copying multiple selected records.

  Reuse a serialized GraphQL view only when its row text and every selected response field match. On eligible compressed POSTs, use the current encoding and validator while avoiding a second large buffer allocation. Keep both caches within their existing budgets. Compare ordered column names against the mapped result so direct and batched replies can share those names without storing extra copies.

  Avoid throwing for an absent optional read-only pool. Compare canonical provider settings directly during setup. Preserve the full validation digest and rolling cache compatibility while skipping timestamp scans when schema hashes already match.

  Reduce pivot aggregation work by reserving distinct-value sets for distinct counts. Match a drilldown once per cell across its metrics while keeping the existing tab IDs and labels. Resolve date grouping once per predicate while filtering a drilldown.

  Reuse number formatters across cells of the same pivot metric or custom grid column, checking the current style, decimals, grouping and currency on each call.
  Resolve map latitude and longitude fields once per health, bounds, polygon or unmapped scan and honor entity and setting changes on the next pass.
  Resolve Kanban display fields and date and number formats within each board build, so the next build picks up provider, permission and configuration changes.

  Speed up the built-in pixel clustering on maps with many distinct markers. Heatmaps now look up the earliest matching seed and preserve membership and input order. Keep moving centers, inclusive distances and zoom behavior unchanged.

  Group visible Kanban swimlane cells once per checked render and look up multiple selected cards by UUID. Build range order only for Shift selection with an anchor.

  Resolve Explorer’s Kanban read-only state once per checked render. Reuse currency and number formatters for column and lane summaries within a single rebuild.

  Reuse repeated protected cache-check responses and exact frozen field subsets within the existing worker budget. Keep ordinary serialization when the shape, data or remaining allowance differs.

  Send dense, protected metadata with one shared column list when both ends support it. Restore ordinary records on the client, fall back on older servers and cancel retries when the provider context changes.

  Reduce preparation time for wide metadata fields when saving to structured-clone storage. Preserve independent field rows, nested values and lazy field loading.

  Index pending reads within a bounded view batch. Recheck live matches before joining an active query and preserve scheduling hooks for custom providers.

  Skip unused cache fingerprints and storage metadata on uncached view batches. Preserve callback registration, cache eligibility and post-processing for every result.

  Determine scatter plot dimensionality once per drawing pass and sort projected points by precomputed depth. Keep stable ties, custom point styling and in-place edits.

  Look up graph edge endpoints once per drawing pass, with a direct path for single edges and fresh coordinates after layout changes.

  Allow repeated date and number conversions on frozen Redis rows even when the cache check encoded the raw rows first. Keep the existing encoding when a converted copy would exceed the shared budget.

  Release each dynamic renderer’s output subscriptions when Explorer discards it on a context change. Keep subscriptions active while a cached renderer is hidden.

  Use the bound provider’s entity index when loading saved views. Read the ordered notification list once per Angular check to update the counts, filters and groups together.

  Bound memory for repeated checked view selections and legacy JSON within the existing worker allowance. Preserve per-request keys, caller-specific projections and date changes. Distinguish field names that contain commas from multiple names.

  Fit a second hot response into spare space with private lossless UTF-8 storage when possible. Recheck ordered metadata and final response text on every reuse. Wide selections can require more frequent encoding at small memory limits.

  Reduce repeated buffer allocation for wide compressed GraphQL responses on native HTTP. Keep the existing cache size limit and preserve public buffer ownership, custom transports and conditional responses.

  Return space for collected GraphQL replies to the worker allowance when cached source rows change. Keep new replies charged even when cleanup from an older generation is delayed.

  Reuse compressed bytes on repeated native GraphQL POSTs even when the view memo is disabled. Keep the existing size and memory limits, public cache behavior and wrapped response handling.

  Share a frozen mapped result between direct and one-item batch reads when encoding the second response alone lets both fit. Preserve the first response and shared rows under memory pressure.

  Reuse calendar, timestamp, number and currency formatters for the duration of an Explorer card rebuild. Keep every display value and refresh locale settings on the next pass.

- 7ba0ca6: Harden Native Row-Level Security (RLS) runtime isolation, startup checks, installer roles, and SQL Server pool hygiene (#7528, #7509):

  > **Breaking Upgrade Note for Existing Installations:** MJAPI now **refuses startup** under strict RLS startup checks (`strictStartupCheck`, enabled by default whenever RLS session stamping is active) when its runtime database login holds SQL Server `db_owner` / `sysadmin` or PostgreSQL `SUPERUSER` / non-system table ownership (`HasElevatedDDLPrivilege`), or when SQL Server `VIEW DEFINITION` is missing on `__mj` or custom schemas hosting RLS-enforced entities (`CatalogWarning`). MJAPI **always refuses startup** (even with `strictStartupCheck: false`) when visible `sp_rls_*` / `pol_rls_*` policies exist while session identity stamping is disabled. Existing installations configured under legacy `DEPLOYMENT.md` instructions that granted `db_owner` to `MJ_Connect` MUST transition `MJ_Connect` to least-privilege grants (`db_datareader` + `db_datawriter` + `cdp_UI` + `GRANT EXECUTE` + `GRANT VIEW DEFINITION ON SCHEMA::[__mj]` plus any custom RLS schema, never `db_owner` or `mj_rls_bypass`) or explicitly run `mj rls reconcile --mode off` with a bypass login before booting with `rlsEnforcement.mode: 'off'`.
  - **Caller-scoped `RunQuery` caching & ambient permissions (`@memberjunction/core`, `@memberjunction/generic-database-provider`, `@memberjunction/integration-test-suite`):** Unify caller identity resolution (`RLSSessionContext.ResolveExecutionUser`, never falling back to privileged `CurrentUser`) across SQL stamping, cache keying, permission checks (`ValidateQueryForExecution`, `ValidateRenderedQueryForExecution`), and `{{User*}}` templates; always isolate MJ-database `CacheLocal` slots per caller when session stamping is active (preserving shared slots only for external data sources); and close the unstamped TTL cache bypass so no slot is served without permission verification.
  - **`ArtifactMetadataEngine` server cache isolation (`@memberjunction/core-entities`):** Bypass process-global `_artifactCache`, `_versionCache`, and `_versionsByArtifact` memoization on server `Database` providers while preserving client `Network` caching (including explicit `Network` provider overrides).
  - **Startup fail-closed RLS guards (`@memberjunction/generic-database-provider`, `@memberjunction/sqlserver-dataprovider`, `@memberjunction/postgresql-dataprovider`, `@memberjunction/codegen-lib`, `@memberjunction/server`):** Gate the unconditional `"stamping off with active policies"` startup check on `!EnableRLSSessionStamping` (supporting `mode: 'off'` with per-entity `entityOverrides`), flag PostgreSQL non-superuser table owners alongside `rolsuper`, inspect `VIEW DEFINITION` per target schema (`UnreadableSchemas` / `CatalogWarning`) so unreadable custom schemas are never misreported as missing policies, and refuse startup on `CatalogWarning` under strict checks.
  - **SQL Server pool cleanliness & raw pool guard (`@memberjunction/sqlserver-dataprovider`, `@memberjunction/core-entities-server`, `@memberjunction/server`, `@memberjunction/cli`, `@memberjunction/global`):** Pin physical connections on non-transactional batches when hygiene pinning applies, evict any timed-out/cancelled held connection (`wasStamped` or not), clear all 11 `mj.*` `SESSION_CONTEXT` keys on stamped batch failure before returning to the pool, inherit RLS stamping in `ExecuteSQLBatchStatic`, consolidate `RegisterPoolQueryExecutor` with a typed fallback to `SQLServerDataProvider.ExecuteSQLWithPool` for non-`serve()` hosts, annotate `MetadataOverrideAdvisoryLock`'s dedicated lock pool, and run `RawSqlPoolCompliance.test.ts` across files without requiring an explicit `mssql` import.
  - **`RunView` / Native RLS parity & fail-closed token hygiene (`@memberjunction/core`, `@memberjunction/generic-database-provider`):** Align anonymous magic-link/widget-guest resolution (`ResolveRLSScopeResourceID`) without breaking unfiltered lookup entities, collapse unresolved inline/unquoted `{{User*}}` tokens for fail-closed users to `(1=0)`, and verify parity across standard, `Deny`+`Exempt`, lookup, and anonymous callers.
  - **CLI & installer hardening (`@memberjunction/cli`, `@memberjunction/metadata-sync`, `@memberjunction/installer`):** Fail closed on `CatalogWarning` in `mj sync push` and `mj migrate`, warn when `MetadataSync` config omits `dbUsername`, direct `mj sync push` operators to override `DB_USERNAME`/`DB_PASSWORD` with the CodeGen bypass login (never adding the runtime login to `mj_rls_bypass`), reuse `IsAzureSqlHostName` cleanly, reset PostgreSQL `row_security` session state between migrations on pooled managed-host connections, grant `mj_rls_bypass` to `MJ_CodeGen` and least-privilege grants including `VIEW DEFINITION ON SCHEMA::[__mj]` (never `db_owner`) to `MJ_Connect` in `DatabaseProvisionPhase`, and align SQL Server `SESSION_CONTEXT`/RLS documentation.

- Updated dependencies [d1ee189]
- Updated dependencies [b27d08b]
- Updated dependencies [0d6674c]
- Updated dependencies [fb118b7]
- Updated dependencies [cdbe74b]
- Updated dependencies [7bb2acf]
- Updated dependencies [fda9063]
- Updated dependencies [c3d8b49]
- Updated dependencies [8d98e72]
- Updated dependencies [a5ca48e]
- Updated dependencies [8bd7a1d]
- Updated dependencies [0dff249]
- Updated dependencies [182a0a0]
- Updated dependencies [1084584]
- Updated dependencies [8032d59]
- Updated dependencies [26f4e93]
- Updated dependencies [b2d3c8e]
- Updated dependencies [f1a1e37]
- Updated dependencies [77b63fc]
- Updated dependencies [a49cb28]
- Updated dependencies [57852d7]
- Updated dependencies [1ec9030]
- Updated dependencies [ff4f26e]
- Updated dependencies [30e7f45]
- Updated dependencies [c61bb75]
- Updated dependencies [7ef1ce4]
- Updated dependencies [f683a69]
- Updated dependencies [e8ca954]
- Updated dependencies [d445f8c]
- Updated dependencies [7ba0ca6]
- Updated dependencies [c72a3e3]
- Updated dependencies [8ac2001]
- Updated dependencies [3d22d7c]
- Updated dependencies [5623123]
- Updated dependencies [3889157]
- Updated dependencies [ed2e38b]
- Updated dependencies [69ab07b]
- Updated dependencies [529da2b]
- Updated dependencies [57852d7]
- Updated dependencies [20fe755]
- Updated dependencies [57852d7]
- Updated dependencies [8894a30]
  - @memberjunction/core@6.3.0-edge.5
  - @memberjunction/sql-parser@6.3.0-edge.5
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/generic-database-provider@6.3.0-edge.5
  - @memberjunction/core-entities@6.3.0-edge.5
  - @memberjunction/ai@6.3.0-edge.5
  - @memberjunction/core-entities-server@6.3.0-edge.5
  - @memberjunction/server-bootstrap-lite@6.3.0-edge.5
  - @memberjunction/actions-base@6.3.0-edge.5
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.5
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.5
  - @memberjunction/ai-core-plus@6.3.0-edge.5
  - @memberjunction/ai-prompts@6.3.0-edge.5
  - @memberjunction/actions@6.3.0-edge.5
  - @memberjunction/aiengine@6.3.0-edge.5
  - @memberjunction/external-data-sources@6.3.0-edge.5
  - @memberjunction/external-data-source-databricks@6.3.0-edge.5
  - @memberjunction/external-data-source-mongodb@6.3.0-edge.5
  - @memberjunction/external-data-source-mysql@6.3.0-edge.5
  - @memberjunction/external-data-source-oracle@6.3.0-edge.5
  - @memberjunction/external-data-source-postgres@6.3.0-edge.5
  - @memberjunction/external-data-source-sqlserver@6.3.0-edge.5
  - @memberjunction/external-data-source-snowflake@6.3.0-edge.5
  - @memberjunction/query-processor@6.3.0-edge.5
  - @memberjunction/ai-provider-bundle@6.3.0-edge.5
  - @memberjunction/cli-core@6.3.0-edge.5
  - @memberjunction/sql-dialect@6.3.0-edge.5
  - @memberjunction/config@6.3.0-edge.5

## 6.3.0-edge.4

### Minor Changes

- 63a0a01: Clear all 47 PostgreSQL deterministic integration KnownFailures to zero:
  - Add PG-only metadata and view parity migration (`V202612081030__v6.3.x__PG_Metadata_And_View_Parity.pg-only.sql`) restoring the 12 recursive hierarchy views/fields, 7 missing virtual fields (including `vwIdentityClaims` with `LEFT OUTER JOIN` and `security_invoker`/`security_barrier`), `MJ: AI Personas.Name` length parity, removing the stale v5 `MJ: System Events` metadata row, and matching SQL Server's `trgUpdateCommunicationLog` `__mj_UpdatedAt` guard (and updating `PostgreSQLCodeGenProvider.generateTimestampTrigger` so CodeGen preserves explicit `__mj_UpdatedAt` updates going forward).
  - Add the 10 missing PostgreSQL `.pg.sql` query variants for Predictive Studio (`metadata/queries/SQL/predictive-studio-*.pg.sql`, using `MATERIALIZED` CTE + `CROSS JOIN LATERAL` in `LockPipeline`/`LockModel` so the advisory lock runs unconditionally) and add `SHARE` to `PostgreSQLQuotingKeywords` in `@memberjunction/sql-dialect` so `FOR SHARE` row locks are not auto-quoted.
  - Isolate lock retries inside nested `BeginEntityTransaction()` savepoints in `PublishLocks.Acquire` and `FeatureValueLocks.Acquire` when inside an ambient transaction (`IsInTransaction === true`) so PostgreSQL lock-contention errors never poison retries with `25P02`.
  - Default `-c jit=off` in `PGConnectionManager` and `MJServer.ToPGPoolConfig` (`BuildPGStartupOptions`) to avoid PostgreSQL 16 LLVM JIT compilation timeouts on complex multi-view RLS queries such as `GetAgentRunTree`.
  - Add PostgreSQL branches to `V2SendService.tryAtomicClaimLog` and `claimDueDeferredLogs`, and serialize per-provider concurrent `HandoffOfferRegistry.ResolveForUser` calls so savepoints never interleave non-LIFO or leave PostgreSQL transactions aborted.
  - Port dual-dialect integration checks (`predictive-shadow-drift`, `ps-prediction-serving`, `scope-enforcement`, `comms-v2-send`, `fls-*`, `materialized-entity-read`, `materialized-read`, `rubrics`, `realtime-deterministic`), allowlist genuinely SQL-Server-only T-SQL/RxJS skips (`NT9`, `EF16`–`EF19`), and clear `.github/integration-known-failures/postgresql.json` to `{}`.

- 432accc: Canon Post-Merge Follow-Ups Slice 6 (#7254): add `MJ: Graph Contradiction Sweep Verdicts` (`GraphContradictionSweepVerdict`) keyed by graph, pair, and both judge-visible SHA-256 fingerprints with unchanged-pair zero-call skipping, `$2.00` default Strong-tier spend cap + coverage reporting, and disabled scheduled job; record `StoppingDiagnostic` across early sweep exits and document unkeyed-failover fail-closed cost policy; add extracted-vs-persisted drop reconciliation, check-before-call disclosure, and readable `PreSweepContradictsEdges` labels; preserve A69 caller-copy redaction during proposal settlement; extend C15 `MJ: Record Changes` graph-scoped visibility, allow-list redaction, and `RunQuery`/SQL oracle hardening across proposals, proposal sources, and contradiction verdicts; and commit a fresh Strong-tier Gemini live measurement report.
- e75d0be: Add CodeGen-managed optional system user-audit columns (`__mj_CreatedByUserID` and `__mj_UpdatedByUserID`) with full SQL Server and PostgreSQL parity:
  - **Configuration & Tri-State Nullability:** Add global `trackUserAuditColumns` (default `false`) and `userAuditColumnsNullable` (default `true`) in `mj.config.cjs` / `DEFAULT_CODEGEN_CONFIG`, plus per-entity tri-state overrides `TrackUserAuditColumns` and `UserAuditColumnsNullable` in `Entity.Configuration` (`IEntityConfiguration`). Global `userAuditColumnsNullable: false` is automatically ignored on the core `__mj` schema (so CodeGen and release migrations are never broken); per-entity `UserAuditColumnsNullable: false` still works when explicitly set. On populated tables, `NOT NULL` adoption fails fast with two-step instructions (enable nullable -> backfill `NULL` rows -> tighten to `NOT NULL`) without running half-applied DDL.
  - **Core Entity / Field Metadata & Field-Level Security:** Add `ResolveTrackUserAuditColumns`, `ResolveUserAuditColumnsNullable`, `EntityInfo.HasUserAuditFields` (respects explicit `TrackUserAuditColumns: false`), `EntityFieldInfo` helpers (`IsCreatedByUserIDField`, `IsUpdatedByUserIDField`, `IsSpecialUserAuditField`), and `IsLikelySQLWriteStatement`. Extend `DatestampReturnFields`, `GraphQLDataProvider` `datestamps_only` selection, `ReadOnly`, `IsSPParameter`, `SkipValidation`, and `EntityLifecyclePolicy`. Exclude `__mj_CreatedByUserID`, `__mj_UpdatedByUserID`, `__mj_CreatedByUser`, and `__mj_UpdatedByUser` from `IsUnrestrictableField` so field-level security can restrict actor visibility.
  - **CodeGen DDL, Triggers, SPs, Opt-Out & Overhead Reduction:** Generate `__mj_CreatedByUserID` / `__mj_UpdatedByUserID` with session-user `DEFAULT` on both `NULL` and `NOT NULL` columns and `ON DELETE NO ACTION` FKs to `User(ID)` (note: deleting a `User` referenced by audited rows is blocked by the DB and never cascades). Opting in adds two `LEFT JOIN`s to `User` in the base view; automatic FK indexes and reverse `MJ: Users` `EntityRelationship` rows are skipped for user-audit columns. SQL Server `trgUpdate*` preserves explicit `__mj_UpdatedAt`, skips redundant row writes when `spUpdate*` already stamped the matching session user, and still overwrites mismatched/spoofed `__mj_UpdatedByUserID`. Opting out (`true -> false`) drops the session-user `DEFAULT`, relaxes `NOT NULL` to `NULL`, and stops SP/trigger/runtime attribution while preserving existing columns and historical data (note: turning off only the global `trackUserAuditColumns` flag while leaving per-entity `TrackUserAuditColumns` unset drops the `DEFAULT` and relaxes `NOT NULL` at CodeGen time, while runtime `HasUserAuditFields` remains `true` for remaining physical columns unless `Entity.Configuration.TrackUserAuditColumns: false` is set explicitly).
  - **Per-Entity Write-Path & Raw SQL Session Stamping When RLS Is Off:** Stamp `mj.user_id` on write paths with connection-pool-safe cleanup (`BEGIN TRY ... END TRY BEGIN CATCH ... sp_set_session_context NULL; THROW; END CATCH;` + transaction commit/rollback/abandon cleanup on SQL Server; transaction-local `set_config` on PostgreSQL). Non-audited entity `Save`/`Delete` operations pass `stampUserAudit: false` for zero overhead — except `Delete` on a parent with `CascadeDeletes === true`, which sets `stampUserAudit: true` so cascading child `spUpdate*` FK-nulling calls receive `mj.user_id`. Raw `ExecuteSQL` write batches (including multi-statement `SET NOCOUNT ON; UPDATE ...`, `IF EXISTS (...) UPDATE ...`, `SELECT ...; INSERT ...`) are automatically stamped even when `isMutation` is omitted, while pure reads (`SELECT`, `DECLARE @x ...; SELECT ...`) pay zero overhead.

- 9c7c6f9: Align ownership triggers, true conversation soft-delete, PostgreSQL helper ACL introspection, and RLS test gates (F1–F6):
  - **F1:** Enable MJ Core true soft-delete (`DeleteType = 'Soft'`, `CascadeDeletes = false`, `AllowRecordMerge = true`, `__mj_DeletedAt`) on `MJ: Conversations` with a filtered covering index (`IDX_RLS_Conversation_UserID_CreatedAt_Active`), `NOW()` for PostgreSQL `TIMESTAMPTZ` soft-delete timestamps (`PostgreSQLCodeGenProvider`), and regenerated entity/GraphQL/form definitions so owner deletes preserve conversation children and `AIAgentRun` links intact for observability and owner restore while hiding soft-deleted conversations and their children across `vwConversations` and child RLS filters. Block writes to soft-deleted conversations (except owner restore) and child inserts/updates targeting soft-deleted conversations. Align `AIAgentRun.ConversationID` and `NotetakerSession.TranscriptID` triggers so caller-owned detach (`own X` → `NULL`) and caller-owned first-bind (`NULL` → `own active X`, checking both child and target parent ownership) succeed while direct `X` → `Y` reassignment and cross-owner bind/detach are rejected.
  - **F2:** Explicitly reject primary-key `ID` modifications in all 18 ownership triggers across SQL Server and PostgreSQL, and restrict `__mj_DeletedAt` modifications on `Conversation` to the conversation owner (or bypass/System) across all conversations.
  - **F3:** Gate all 18 ownership triggers via `fn_mj_rls_is_table_enforced` (`WITH EXECUTE AS OWNER` matching `sp_rls_*` on SQL Server; `pg_policy` matching `pol_rls_*` on PostgreSQL) after bypass/System short-circuiting so triggers remain inert when `rlsEnforcement.mode = 'off'` and evaluate policy state consistently across database principals.
  - **F4:** Inspect `fn_rls_*_check` `EXECUTE` ACLs for all non-system DML-privileged roles (`r.rolname NOT LIKE 'pg\_%' ESCAPE '\'` in both driver DDL and introspection) and `PUBLIC`, ensuring idempotent `ReconcileRLSEnforcement` repairs stale grants automatically.
  - **F5:** Harden RLS integration test assertions (`IT217`, `IT218`, `IT220`) to verify specific engine error codes, messages, and caller-SQL safety error types alongside rightful-user positive controls.
  - **F6:** Calibrate `IT219` I/O ceilings from measured indexed runs on SQL Server and PostgreSQL with an explicit 2x headroom margin alongside plan scan-operator assertions.

- dbba158: Defensive hardening and follow-up fixes (P4, P6, and validator/connected-account follow-ups):
  - **P6:** Replaces process-wide in-flight field suggestion trackers in `ConversationAndCommentDrivers` with request-scoped `AsyncLocalStorage` contexts bound to the exact authorized entity IS-A chain (`RunWithSuggestionAcceptInFlight`, `RunWithSuggestionDispositionInFlight`, `RunWithSuggestionUndoInFlight`, `RunWithSuggestionSupersedeInFlight`), and enforces trusted auto-apply scope evaluation in `MJFieldSuggestionEntityServer.validateOutcomeTransition` whenever an agent is executing (including under `SystemUser`).
  - **P4:** Adds forward migration `V202612070915__v6.3.x__Sensitive_Entity_Database_Role_Grants` (SQL Server + deterministic PostgreSQL counterpart) aligning base-table, base-view, and CRUD routine privileges for `PUBLIC`, `cdp_UI`, `cdp_Developer`, and `cdp_Integration` across `SENSITIVE_RLS_ENTITY_NAMES` and adjacent owner-only/system-only tables with entity metadata `EntityPermission` definitions; updates `@memberjunction/sql-converter` so standalone hand-authored `REVOKE`/`GRANT` migrations transpile cleanly without being dropped as empty markers; adds cross-DB integration check `work-surfaces-security.WS4` (`CheckSensitiveEntityDatabasePrivileges`).
  - **Binary CHECK-constraint validator generation (`ValidateDataLengthMatchesBytes`):** Adds AST pass `RewriteBinaryLengthAccess` in `@memberjunction/codegen-lib` (plus prompt guidance and automatic `TryBase64ToBytes` header import) so generated validators for `varbinary`/`BYTEA` fields check decoded byte length rather than base64 character length on both client and server; updates `MJNotetakerRecordingShardEntity.ValidateDataLengthMatchesBytes` and removes the redundant server-only override.
  - **Transactional connected-account disconnect:** Routes `MJUserConnectedAccountEntityServer.Save()` (disconnect/revoke) and `.Delete()` through the canonical `DisconnectUserConnectedAccounts` pipeline inside `RunInEntityTransaction` so upstream revocation executes before the transaction and token/binding/work-surface purging plus final persistence commit or roll back atomically.

- 67d5c39: Add MJ Core normalized transcript substrate (`Transcript`, `TranscriptionRun`, `TranscriptSegment`) and pluggable notetaker substrate (`NotetakerType`, `NotetakerTemplate`, `NotetakerSession`, `NotetakerSessionParticipant`, `NotetakerRecordingShard`, `NotetakerNote`) with full CodeGen, PostgreSQL migration, native `sensitive` RLS metadata/reconciliation enrollment, non-destructive re-transcription segment reference resolution, server-side disclosure-before-recording shard enforcement, and PostgreSQL base-view `security_invoker`/`security_barrier` preservation plus live RLS catalog integrity inspection across CodeGen and startup health checks.
- 1cab9bb: Fix entity index metadata issues on `next` after #7106 (#7118):
  - DBAutoDoc's Index Advisor hands its proposals to CodeGen through `additionalSchemaInfo.json` (`ProposedIndexes[]` per table), named exactly as its index migration names them; DBAutoDoc no longer depends on MJ packages.
  - CodeGen stores each proposal as a `Status = 'Proposed'`, `Source = 'DBAutoDoc'` `EntityIndex` row with its `EntityIndexField` rows, inside its atomic index sync. It skips a proposal that the live catalog or a stored row (in any status, including `Rejected`) already has by name or by columns, and promotes a proposal to `Active` once the index exists.
  - Skip indexes with unmapped columns (with a warning) instead of storing partial indexes; preserve `Source = 'DBAutoDoc'` across CodeGen runs; ignore `INCLUDE` column order in `ComputeIndexSignature`.
  - `EnsureEntityIndexesLoaded` returns `Promise<boolean>`, excludes `Rejected` rows, and keeps the `Entity`, `Description` and `EntityField` view columns; `EntityInfo.toJSON()` no longer leaks lazily loaded indexes into the browser metadata cache; `IsIndexed` / `IsLeadingIndexColumn` are cached per entity.
  - Add filtered unique index `UQ_EntityIndexField_EntityIndexID_EntityFieldID` on `EntityIndexField (EntityIndexID, EntityFieldID) WHERE EntityFieldID IS NOT NULL`, with its PostgreSQL migration.
  - Fix `SQLDialect` `toBool` typing and the SQL Server columnstore test fixtures.
- 41f9a49: Fix four P0 RLS, security, and integration defects:
  - Read minimal authorization routing metadata (`ID`, `UserID`, `DelegateEntityID`, `DelegateRecordID`) and direct artifact permission grants via `SystemUser` on database providers in `ArtifactPermissionEngine` so active native RLS on `MJ: Artifacts` and `MJ: Artifact Permissions` does not blind delegate denial reasons or shared-artifact resolution (`IT170.DSL3`, `IT185.DSG4/DSG5`), and use an active `UI`-role peer in `docs-semantic-graph` tests.
  - Mark the intentional startup unstamped RLS health probe in `VerifyRLSEnforcementRuntimeHealth` as `'clear-only'` and scope intentional negative unstamped probes in `IT217`/`IT220` via `RunIntentionalUnstampedProbe` so `rls-stamping-census` does not report false positives while still firing on genuine unstamped paths (`IT217`, `IT218`, `IT220`).
  - Add `LinkOperation` to `PolymorphicAttachmentFilterSpec` and set `LinkOperation: 'Read'` on `CONVERSATION_ALIAS_WRITE` (regenerating `.sensitive-entity-rls-filters.json` and `conversation-rls-targets.mjs`) so writable anchored comments/conversations require `CanUpdate` on direct conversation shares while permitting replies on `CanRead`-accessible anchored targets such as `MJ: Users` (`IT216.CRH10`).
  - Add `OnlyEntities` scoping to `ReconcileRLSEnforcement`, scope `PrepareWave3ArtifactRlsReconcile` to the three artifact entities with `ReconcileDeclarativeTriggers: false`, and set `MaxExecutionTimeMS: 300000` on `IT211` so `canon-wave3-access-control.W3A6` does not exhaust the test timeout on 4-core CI runners.
- f0cea80: Add upgrade-safe layered Metadata Overrides schema (`Entity.AllowMetadataOverrides` and `MJ: Metadata Overrides`), two-layer fail-closed entity/field security backstop, canonical field-value codec, and save-time/delete-time validation (`MJMetadataOverrideEntityServer`).
  - Adds `Entity.AllowMetadataOverrides` (default-OFF) and enables the curated initial allow-list of 17 non-security configuration/behavioral entities on SQL Server and PostgreSQL.
  - Adds `__mj.MetadataOverride` (`ParentID`, `ApplicationID`, nullable `EntityID`, `EntityName`, `RecordID`, `FieldName`, `OverrideValue`, `StoredCoreValue`, `Status`, `ValidationErrorMessage`, `Reason`, `LastAppliedAt`, `LastCoreChangeDetectedAt`, `LastCoreChangeNotifiedAt`) opting into CodeGen-owned Slice 0 user-audit columns (`__mj_CreatedByUserID`, `__mj_UpdatedByUserID`) via `Entity.Configuration.TrackUserAuditColumns: true`, with layered filtered unique indexes (`UX_MetadataOverride_AppLayer`, `UX_MetadataOverride_InstallLayer`), polymorphic FK metadata, `spDeleteEntityWithCoreDependencies` entity-retirement orphaning, `Manage Metadata Overrides` authorization, entity permissions, and `Metadata Override Alert` notification type.
  - Adds shared authorization/status rules and canonical field-value codec (`SerializeOverrideFieldValue`, `DeserializeOverrideFieldValue`, `AreOverrideFieldValuesEqual`) in `@memberjunction/core-entities`.
  - Adds `MetadataOverrideSecurityPolicy` (hardcoded Layer 2 entity denylist unioned with `SENSITIVE_RLS_ENTITY_NAMES`, Layer 1 `AllowMetadataOverrides` gate, and Layer 3 field exclusions) and `MJMetadataOverrideEntityServer` (3-entrypoint authorization + `ReplayOnly` guard, `ParentID` cycle/target/layer-order enforcement, full cloned-target `ValidateAsync()`, and atomic child re-parenting on `Delete()`).

- 29f39b5: Wave 7 unified platform performance optimizations across database, wire protocol, server CPU/memory, and MJ Explorer bundles:
  - **Composite & filtered database indexes** (`V202612090600__v6.3.x__Performance_Wave7_Composite_Indexes`, SQL Server + PostgreSQL via `pg-migrate-v2`) on `UserNotification`, `ConversationDetail`, `AIAgentRunStep`, and active `AIAgentRun` rows.
  - **Columnar `RunViews` / `RunViewsWithCacheCheck` wire format** (`WireFormat: 'columnar'` → `Columns`, `PrimaryKeyColumnIndices`, `RowsJSON`) cutting live multi-row wire payloads by ~66% while preserving full backward compatibility and field-level security key omission.
  - **Negotiated Brotli (`br`) compression, bounded pre-compressed `Buffer` LRU cache, HTTP `ETag`/`304`, and `GetDatasetItemsByCode` warm-stale item delta sync** in `MJServer`, `MJCore`, `GenericDatabaseProvider`, and `GraphQLDataProvider`.
  - **`SaveReturnMode: 'datestamps_only_on_update'`** keeping full base-view virtual field hydration on `Create` while skipping multi-JOIN/recursive-CTE base-view re-reads on `Update` for `MJ: Conversations`, `MJ: Conversation Details`, and `MJ: User Notifications` (SQL Server + PostgreSQL parity).
  - **Azure OpenAI `PrefixPromptCache: true`** enabled in vendor `ModelDefaults` metadata.
  - **Default telemetry `broadcast.excludedEntities`** (`DEFAULT_BROADCAST_EXCLUDED_ENTITIES`) with `broadcast.additionalExcludedEntities` config union and `RegisterBroadcastExcludedEntities()` programmatic registration for downstream Open Apps.
  - **Server CPU hotspots & `Server-Timing`**: WeakMap entity-relation lookup cache + `FieldByName` in `uuidFilterParameterizer`, deduplicated `GetEffectiveRowFilterWhereClause`, precomputed SHA-256 token digest `Map` in `GetDataResolver`, shared `FieldMapper` and batched `ResolvePermissionsBatch` in `ResolverBase`, strictly user-keyed request-scoped `ArtifactPermissionEngine` memoization, and `Server-Timing` response headers (`auth`, `rls`, `sql`, `serialize`, `total`).
  - **SharedWorker diet** (`@memberjunction/graphql-dataprovider/worker` subpath) reducing Explorer's `SharedTabKernel` worker from 5.74 MB to 275 KB (-95.3%).
  - **Explorer lazy loading + idle background prefetch**: severed eager `ConversationsModule` and `CoreGeneratedFormsModule` from `AppModule` and `BootstrapLite`, added wildcard `LazyModuleRegistry` + `requestIdleCallback` background prefetch in `ShellComponent`, cutting initial `AppModule` JS closure from 29.67 MB to 21.08 MB (-29.0%).
  - **Removed legacy per-entity GraphQL read operations & scoped directives to root fields**: stopped emitting unused `All<E>s`, `Find<E>ByID`, and `Run<E>View*` queries (cutting `__mj.ts` from 130,623 → 102,374 LOC and 3,730 → 1,558 operations; reads route through generic `RunView*` / `RunViews` / `GetEntityRecord`), and scoped `ApplyBuiltInDirectivesTransformer` to `MapperKind.ROOT_FIELD` plus `@RequireSystemUser`-annotated object fields.

- 569a39a: Deliver Phase 1b database-level Row-Level Security enforcement across the 14 sensitive conversation, comment, field-suggestion, agent-channel, and AI-run entities on both SQL Server and PostgreSQL:
  - **Reconciliation-driven policy lifecycle & rollout defaults (W1):** Migration `V202612031300` ships only the `mj_rls_bypass` role, `mj_rls_trigger_exec` (SQL Server), `System` role + `System` user assignment, sequence trigger RLS updates, and composite predicate indexes; policies are reconciled by `mj rls reconcile` / `mj codegen` according to `rlsEnforcement.mode`. Existing upgrades default to `mode: 'off'` (opt-in by setting `rlsEnforcement: { mode: 'sensitive' }` in `mj.config.cjs` and running `mj rls reconcile`), while fresh installs scaffolded by `MJInstaller` configure `mode: 'sensitive'`. `mj codegen` refuses to drop live policies as a side effect when `mode: 'off'` (only explicit `mj rls reconcile --mode off` removes protection), and `mj rls reconcile --mode <sensitive|all>` refuses to diverge from `mj.config.cjs`.
  - **Login & runtime health verification (W2, W5):** Consolidated live catalog & login-exemption introspection into one canonical provider method per dialect (`SQLServerDataProvider` / `PostgreSQLDataProvider`), called by `mj migrate`, `mj codegen`, `mj sync push`, `mj rls reconcile` (including first-enable refusal before creating any policies with a non-exempt login), and MJAPI startup. `strictStartupCheck` defaults to `true` whenever `rlsEnforcement.mode !== 'off'` (opt-out via `strictStartupCheck: false`), empty-table probes report `'inconclusive'` instead of `'passed'`, and runtime saves/deletes to `MJ: Entity Permissions` or `MJ: Row Level Security Filters` on enforced entities log drift warnings and surface on `/healthcheck`.
  - **Formatted, commented generated RLS SQL & rule-hash idempotency:** Generated `fn_rls_*`, `pol_rls_*`, and view-wrapper SQL uses multi-line indentation with sanitized inline `/* Role: ... | Filter: ... */` comments and deterministic SHA-256 rule hashes (`-- @mj-rls-rule-hash:` / `COMMENT ON POLICY`) so repeated CodeGen runs skip unchanged entities.
  - **Dedicated Support & Compliance session keys (W3):** Added `UserInfo.SupportAccessScope` and stamped UUID session keys `mj.support_scope_user_id` (`{{SupportScopeUserID}}`) and `mj.support_scope_conversation_id` (`{{SupportScopeConversationID}}`), replacing `MagicLinkScope` / `APIKeyActingContext` reuse so ordinary magic links or API keys cannot satisfy Support & Compliance filters.
  - **Behavioral change — unresolved `{{Acting*}}` tokens fail closed (W8):** Row-level security filters referencing unresolved `{{ActingOrganizationID}}`, `{{ActingPersonID}}`, `{{ActingScopeID}}`, or `{{ActingCompanyIDs}}` tokens now evaluate fail-closed to `(1=0)` rather than substituting empty strings (alongside empty-identity `{{ScopeResourceID}}` / `{{UserEmail}}` returning SQL `NULL` for native RLS parity).
  - **Single-source conversation filter generator & parity verification (W6, W7):** Consolidated all 8 conversation-readable/writable/support filter variants into `metadata/row-level-security-filters/generate-sensitive-rls-filters.mjs` with UUID-typed `ResourcePermission` share joins, documented anchored-thread DB-superset / server-exact semantics, and expanded dual-DB integration parity tests (`IT218`).
  - **Conversation read query-plan trade-off:** When database enforcement is verified (healthy startup health report, non-exempt login, passed unstamped probe, no missing/drifted/needs-reconciliation entities, exact conversation hook predicate, and only built-in conversation role filters active on the caller), the app-layer role filter is not applied to conversation reads (API-key row filters, custom role filters, unverified/degraded/drifted states, and all non-conversation hooks always keep the app-layer role filter).

- 35eb436: Implement Slice 1 of the MJ Core Cross-Entity Record Access & Hierarchy RLS Framework:
  - Add the dual-DB core security substrate (`__mj.PrincipalGroupMember`, `__mj.RecordHierarchyClosure`, `__mj.RecordAccessGrant`, `__mj.EntityAccessPolicy`), `Entity.RecordAccessModel` (`'Catalog' | 'LegacyRowFilter' | 'RecordGrant'`) with active-filter fail-closed promotion triggers, `Entity.HasContainmentClosure`, `vwUserEffectivePrincipals` (8 branches excluding `SHARED_ANONYMOUS_USER_ID` across all branches), least-privilege database role grants, and `spDeleteEntityWithCoreDependencies` updates on both SQL Server and PostgreSQL.
  - Register `vwUserEffectivePrincipals` in `DEFAULT_SCHEMA_BOUND_HELPER_VIEWS` / `DEFAULT_SCHEMA_BOUND_HELPER_VIEW_SPECS`, enforce `EnforceRecordAccessModelInvariant`, exclude `RLS_HELPER_VIEW_SOURCE_ENTITIES` from user-row DB RLS across all rollout modes (`off` / `sensitive` / `all`), add typed `EntityRecordAccessModel` / `RecordAccessModel` / `HasContainmentClosure` metadata properties, and support `IEntityFieldHierarchyConfig` and `IEntityAccessPolicyConditionRule` JSON types.
  - Extend `BuildEntityTeardownPlan` and `entity-delete-fk-policy.json` to purge `PrincipalGroupMember.SourceEntityID`, `RecordAccessGrant.SourceEntityID`, and `EntityAccessPolicy.SourceEntityID` before nullable reference unlinks on app removal or entity deletion.

- 9d8af7d: Implement Slice 3 declarative record access compilers, validation, and template verification:
  - Add fail-closed `recordAccessPolicyValidation` + `MJEntityAccessPolicyEntityServer` validation (`ConditionRulesJSON` scalar AST, `VisibilityTierMapJSON` 0..3 validation, `MaintainClosure` hierarchy metadata validation) and register in `ServerBootstrap` / `ServerBootstrapLite` manifests.
  - Implement dual-dialect `MaintainClosure` (`ClosureInheritanceColumn` and structured subtree-cutting `ClosureInheritanceCondition`) and consolidated Tier-1 `EntityAccessPolicy` (`Owner`, `Company`, `Organization`, `TeamJoin`) trigger compilation, hash-based warm-twice drift checking, and `HasContainmentClosure` syncing in `@memberjunction/codegen-lib` (`ReconcileDeclarativeRecordAccess` wired into `ReconcileRLSEnforcement`).
  - Add canonical `GeneratePolymorphicAttachmentFilter` / `CompileRecordGrantAccessPredicate` compilers and `--check-rls-templates` verification flag to `mj rls reconcile` with query-time `Containment` and cross-entity `ParentInherit` predicates classified `Native / Native` on SQL Server and PostgreSQL.
- 0cea10e: Implement Slice 4 core polymorphic RLS cutover and RecordAccessGrant projection across SQL Server and PostgreSQL:
  - Add computed UUID columns (`LinkedRecordUUID`, `DelegateRecordUUID`, `RecordUUID`), denormalized `CollectionArtifact.ArtifactID`, unified `RecordAccessGrant` backfill, and polymorphic anchor `RecordGrant` cutover across Conversations, Comments, Field Suggestions, Agent Channels, Transcripts, Notetaker Sessions, Artifacts, Collections, Files, and Projects.
  - Extend `GeneratePolymorphicAttachmentFilter` and `CompileRecordGrantAccessPredicate` with nested attachment branches, multi-hop owner chains, catalog read checks, required readable target gates, LegacyRowFilter target inlining, `mj rls reconcile --verify-anchor-cutover`, and compile-barrier `fn_mj_rls_user_effective_principals` MSTVF app-layer parameter rewriting in `SQLServerDataProvider`.
  - Add SQL Server and PostgreSQL server-hook/engine cutover, anonymous-user fail-closed guards across SQL and app layers, parameterized key/RLS binding in `GenericDatabaseProvider`, and updated dual-DB RLS integration coverage.
- f58e880: Enable native database Row-Level Security by default (`rlsEnforcement.mode = 'sensitive'`) and expand Phase 1 sensitive entity coverage from 27 to 57 core entities across SQL Server and PostgreSQL:
  - Refactor `UserInfoEngine` (`MJ: User Notifications`, `MJ: User Notification Preferences`, `MJ: User Settings`) and `UserRoutineEngine` (`MJ: User Routines`, `MJ: User Routine Runs`, `MJ: User Routine Recipients`) off shared process-global server caches into per-user server queries while preserving client-side reactive caching and public APIs; update `NotificationEngine` cross-user delivery and `DefaultAgentResolver` server lookups.
  - Expand `SENSITIVE_RLS_ENTITY_NAMES` to 57 entities with `AllowCaching = false`, dual-DB `Native` RLS filters, role permissions, database role grant alignment (`REVOKE`/`GRANT` across SQL Server and PostgreSQL), composite `IDX_RLS_*` indexes, and 17 new immutable ownership triggers (`trg*_ImmutableOwnership`).
  - Flip the global `rlsEnforcement.mode` default from `'off'` to `'sensitive'` across `CodeGenLib`, `MJServer`, `GenericDatabaseProvider`, `PostgreSQLDataProvider`, and `MJCLI` (retaining `mode: 'off'` as an explicit opt-out), align PostgreSQL MJServer startup ordering with SQL Server, and exit non-zero in `MJAPI` on fatal startup errors.
  - Optimize SQL Server RLS catalog introspection (eliminating startup timeouts at 57+ policies) and fix TVF integrity digest prefix collisions (`LIKE 'fn_rls_<table>_%'` wildcard overlap); close the PostgreSQL CodeGen pool cleanly in `mj rls reconcile`.
  - Update shipped catalog queries (`RubricDriftPeriodMeans` and `Predictive Studio: Lock Agent Session`) to query `vwAIAgentRuns` instead of the RLS-protected `AIAgentRun` base table, update `DiscoverRlsFixture` to prefer cache-eligible entities, and refresh `SQLParser` shipped query goldens.
  - Ship dual-DB migration `V202612071610__v6.3.x__Default_Sensitive_RLS_Policies` (SQL Server + PostgreSQL) and update CI/Docker/workbench workflows to run MJAPI under a non-exempt service login (`mj_api_svc`) and CodeGen/migrations under an exempt bypass login (`mj_rls_codegen`).

- 87c7784: Add the database-level Row-Level Security enforcement layer (shipped switched off by default):
  - Adds `EnforcementAnalysis`, `EnforcementLayer` (`Native` / `View` / `Application`), and `EnforcementAnalyzedAt` columns to `__mj.RowLevelSecurityFilter` on SQL Server and PostgreSQL, and schema-binds `__mj.vwUserHeldAuthorizations` (`WITH SCHEMABINDING` on SQL Server; `security_invoker = true, security_barrier = true` on PostgreSQL).
  - Consolidates provider session-identity stamping into the generic `GenericDatabaseProvider` template (`PrepareSameBatchRLSStampForProvider` / `ExecuteWithTransactionLocalRLSStampForProvider`) with explicit-user precedence, fail-closed guards, and rollback/discard hardening.
  - Adds the deterministic `@memberjunction/sql-parser` RLS classifier (`ClassifyRowLevelSecurityFilter`, `RewriteFilterForNativeEnforcement`, `FindForbiddenRLSObjectReferences`), `IRowLevelSecurityEnforcementDriver`, generic `BuildRLSAllowedExpression` + Deny-row subtraction, per-operation native policy retention, PG dependent joining-view `security_invoker` propagation, rollout orchestrator (`off` / `sensitive` / `all` + bootstrap-entity lockout guard + startup Application-layer warnings), and SQL-only `SQLServerRLSEnforcementDriver` / `PostgreSQLRLSEnforcementDriver`.
  - Integrates filter re-classification and rollout-gated DDL emission into CodeGenLib and `MJRowLevelSecurityFilterEntityServer`, and unifies empty-identity `NULL` semantics across application-layer `RowLevelSecurityFilterInfo` and native policies.
    - **Behavioral note (applies even with `rlsEnforcement.mode = 'off'`):** `RowLevelSecurityFilterInfo.MarkupFilterText` and `MarkupFilterParameterized` now substitute SQL `NULL` (instead of `''`) for empty/absent whole-literal identity tokens (`'{{UserEmail}}'`, `'{{ScopeResourceID}}'`, `'{{ScopeResourceType}}'`), failing closed on negation predicates (`Email <> '{{UserEmail}}'`). Zero shipped MJ/Open App filters are affected; custom filters written as `'{{ScopeResourceID}}' = '' OR ...` should be updated to `'{{ScopeResourceID}}' IS NULL OR ...`.
  - Adds dual-DB live driver DDL parity verification (`NRP11`, including Deny subtraction, per-operation writes, PG dependent joining views, PG `SECURITY DEFINER` non-bypass owner, cross-table enforced policy composition, and IS-A parent-join inheritance), the `MJ_RLS_STAMPING_CENSUS=1` CI unstamped-caller census gate (including OpenApp engine stamping), sensitive-entity `BaseEngine` audit test, Angular enforcement-layer badges (`RLSEnforcementBadgePanel` & `EntityPermissionsGridComponent`), and updated `guides/NATIVE_RLS_GUIDE.md`.
- b3f7d63: Implement the 4-pillar RLS & Record Access performance architecture for SQL Server and PostgreSQL:
  1. Graduate 15 simple owner/broadcast Core entities from `LegacyRowFilter` to declarative `RecordGrant` (`MJ: Entity Access Policies` + compiled projection triggers + idempotent backfill), eliminate 2x-3x `LegacyRowFilterTargets` nesting in `File` and `RecordArtifact`, merge correlated principal/broadcast grant subqueries, and compact generated polymorphic RLS predicates (cutting `fn_rls_File_read` from ~249 KB to ~44 KB and `fn_rls_Conversation_*` / `fn_rls_Artifact_*` from ~77-83 KB to ~16-19 KB).
  2. Materialize `__mj.UserEffectivePrincipal` (with synchronous triggers on `User`, `UserRole`, `Employee`, `PrincipalGroupMember`, and `RecordHierarchyClosure` plus runtime `ExpiresAt` enforcement) on both SQL Server and PostgreSQL, replacing per-predicate `vwUserEffectivePrincipals` / MSTVF evaluation.
  3. Push scalar startup short-circuit guards (`IS_MEMBER(N'mj_rls_bypass') = 0` + `NOT (ExemptRoleMatch)` and self-anchor `IS NOT NULL` preconditions) into SQL Server filtered-role subqueries so bypass/exempt callers and unanchored rows perform 0 ACL reads.
  4. Order `SQLParser` and `CompileRLSEntityEnforcementRules` `RequiredIndexes` columns by selectivity instead of alphabetically, add filtered covering indexes on `AIAgentRunStep`, `FileEntityRecordLink`, and `Conversation`, upgrade SQL Server `spCreate*` codegen and hot-path procedures (`spCreateAIPromptRun`, `spCreateConversationDetail`, `spCreateConversation`) to materialize `@__mj_InsertedID` as a scalar before returning, and expand `IT219` (`RP5` & `RP6`) with hot-path SP, seeded `AIAgentRunStep`, predicate-size ceiling, and `UserEffectivePrincipal` parity gates.
  5. Add lexer-backed `AutoParameterizeLiteralUUIDs` (`OPENJSON(@mj_pN)` / `ANY($N::uuid[])` + typed UUID equality parameters) in `GenericDatabaseProvider`, propagate verified native RLS runtime health proof (`_lastRLSEnforcementHealthReport`, `_verifiedNativeReadEntities`, `_verifiedNativeOpsByEntity`, `_rlsDriftEntities`) across per-request child providers in `CopyRLSSessionStampingConfigFrom`, and introduce SQL Server `WITH SCHEMABINDING` non-inlineable compile-barrier scalar UDFs (`rlsCompileBarrier.ts`, `fn_rls_h_*`) keeping 1-hop owner fast paths SARGable and inline while isolating cold polymorphic/nested branches.
- 5119df4: Harden Row-Level Security enforcement across SQL Server and PostgreSQL:
  - Enforce database-layer ownership and parent-key immutability triggers across sensitive entities and tighten `UI: Own Conversation Details` update predicate.
  - Clear SQL Server `SESSION_CONTEXT` keys on physical transaction commit/rollback before pooled connections return to the pool.
  - Harden SQL comment and dollar-quote sanitization across RLS DDL generators and revoke `PUBLIC` `EXECUTE` privilege on PostgreSQL `fn_rls_*_check` helpers.
  - Fix `VerifyRLSEnforcementRuntimeHealth` unstamped probe targeting for View-layer entities and add live-catalog view-body fallback in `ReconcileRLSEnforcement` when on-disk `.view.generated.sql` is absent.
  - Expand live dual-database RLS integration, performance, and security regression suites (`IT218`, `IT219`, `IT220`).
- 93c92f6: Add metadata-driven `MJ: User Connected Account Types`, migrate `MJ: User Connected Accounts` to mandatory `TypeID` + `Label`, introduce owner-only polymorphic `MJ: User Connected Account Bindings` with fail-closed enforcement across resolvers, and add the top-level "My Connected Accounts" Explorer app plus mirrored agent Connected Accounts tab.

### Patch Changes

- ef43d91: Canon follow-ups Slice 9 (paperwork / C5): update PostgreSQL minimum version documentation from PostgreSQL 14+ to PostgreSQL 16+ (per Decision D71) in `@memberjunction/codegen-lib` and `@memberjunction/ai-vectors-pgvector` READMEs, and bring `canon-master-plan.md`, `canon-factory-run.md`, `canon-factory-run-log.md`, and `canon-punch-list.md` up to date through Waves 0–8 and post-merge follow-up slices.
- 1ea9250: A parameter a query passes straight to a composed query (`{{query:"Path/Child(X=X)"}}`) is now required only when the composed query's parameter is required. Before, the pass-through alone made it required, so a query that only forwarded an optional filter refused every run without it ("Required parameter 'X' is missing"), and every query composing it had to pass the value too (`MJQ_COMPOSITION_MISSING_ARGUMENT`).
  - `TemplateParameter.IsRequired` no longer counts a pass-through argument; the new `ForwardedTo` lists the composed parameters such an argument feeds, and `ParameterUse.ForwardedTo` marks the use. A `default(…)` wrapping a whole composition argument (`Child(X=X | default('ARP'))`) now makes it optional, like a `default` in a hole. An argument expression that reads the parameter (`Lo=Floor + 4`) still makes it required.
  - Query extraction sets a pass-through parameter's stored `IsRequired` from the composed query's stored parameter row (a server-set row never requires it). A chain resolves one level at a time; `mj query refresh` re-extracts queries dependencies first, so rows written before this change are corrected by a refresh. A composed query that cannot be read leaves the parameter optional, with a note in `ExtractionMessage`. `Manual` rows keep their flag as before.
  - Typed query CodeGen takes a pass-through parameter's optionality from its stored row instead of the template.

- b2e0916: Align `SQLCodeGenBase` missing-index detection with the leading-key-column prefix coverage checks in SQL Server and PostgreSQL `IF NOT EXISTS` index DDL so CodeGen does not falsely force-log FK or soft-PK index scripts when an existing unfiltered, enabled, non-hypothetical index already leads with the required key columns.
- 6f3880c: Fix remaining `next` CI failures:
  - Isolate `UserInfoEngine.Instance` settings in `home-default-widgets.dom.test.ts` so collapse-state writes in earlier tests do not leak into subsequent pinned-widget DOM tests.
  - Treat dual-module-load re-registration of built-in core Canon member adapters in `CanonMemberAdapterRegistry` as an idempotent no-op while preserving locked-adapter security invariants against external/spoofed overrides.
  - Reconcile live native artifact RLS policies around temporary restricted role creation in `IT211` (`canon-wave3-access-control` `W3A1` and `W3A2`).
  - Preload existing database index names in `SQLCodeGenBase` so missing auto-generated FK/soft-PK indexes (e.g., introduced via `mj sync push`) are force-logged and executed on the first CodeGen pass for warm-twice idempotency, and emit a bounded SQL preview in `codegen-idempotency-check.mjs` if Run 2 leaves behind a SQL log.
  - Extract `loop-native-tool-step-builders.ts` from `loop-native-tool-router.ts` to keep the file under the 1,000-line `file-line-limit` standard.

- acd8cdf: Harden PostgreSQL CodeGen `TIMESTAMPTZ` `NOW()` defaults/stamps and explicit `PUBLIC`/`cdp_*` default-privilege revocations on generated views, CRUD routines, and base tables.
- Updated dependencies [7df23fc]
- Updated dependencies [5ef6e11]
- Updated dependencies [7bbef32]
- Updated dependencies [662eb16]
- Updated dependencies [5a7e203]
- Updated dependencies [b1d94ee]
- Updated dependencies [2206a9d]
- Updated dependencies [e0a9b18]
- Updated dependencies [89d161b]
- Updated dependencies [63a0a01]
- Updated dependencies [44c3aa4]
- Updated dependencies [2ae81c7]
- Updated dependencies [d9e5bb0]
- Updated dependencies [432accc]
- Updated dependencies [029bb81]
- Updated dependencies [8600c9c]
- Updated dependencies [24fdcd5]
- Updated dependencies [1b0908b]
- Updated dependencies [0d74614]
- Updated dependencies [27ecc39]
- Updated dependencies [e75d0be]
- Updated dependencies [825c48c]
- Updated dependencies [1ea9250]
- Updated dependencies [9ccfb50]
- Updated dependencies [bed927d]
- Updated dependencies [f7bacaf]
- Updated dependencies [9c7c6f9]
- Updated dependencies [8d49a6c]
- Updated dependencies [8953400]
- Updated dependencies [879b310]
- Updated dependencies [b09a7c5]
- Updated dependencies [05b3c73]
- Updated dependencies [f262f8e]
- Updated dependencies [23f0b1d]
- Updated dependencies [dbba158]
- Updated dependencies [8092e61]
- Updated dependencies [67d5c39]
- Updated dependencies [6e30e7a]
- Updated dependencies [7322840]
- Updated dependencies [0a2afc0]
- Updated dependencies [2226ab6]
- Updated dependencies [eb9ec88]
- Updated dependencies [f1087c9]
- Updated dependencies [c42ab64]
- Updated dependencies [f3ff22c]
- Updated dependencies [32469cb]
- Updated dependencies [1cab9bb]
- Updated dependencies [145b3d3]
- Updated dependencies [5dbb9bf]
- Updated dependencies [e384333]
- Updated dependencies [b122654]
- Updated dependencies [628b0c5]
- Updated dependencies [d764d60]
- Updated dependencies [5553c61]
- Updated dependencies [87241a9]
- Updated dependencies [191bae5]
- Updated dependencies [b770f6c]
- Updated dependencies [a116cdc]
- Updated dependencies [7394157]
- Updated dependencies [8a333a1]
- Updated dependencies [6f3880c]
- Updated dependencies [01848f5]
- Updated dependencies [e82070d]
- Updated dependencies [f5cef60]
- Updated dependencies [3d6d905]
- Updated dependencies [41f9a49]
- Updated dependencies [1aa7a89]
- Updated dependencies [31b3b9c]
- Updated dependencies [e88a97d]
- Updated dependencies [2e2c80e]
- Updated dependencies [14efaa9]
- Updated dependencies [a6ae336]
- Updated dependencies [8c7acb8]
- Updated dependencies [de0e568]
- Updated dependencies [f0e2e42]
- Updated dependencies [312ea76]
- Updated dependencies [1b9337e]
- Updated dependencies [f208eb1]
- Updated dependencies [a02f882]
- Updated dependencies [311bca9]
- Updated dependencies [8e8b713]
- Updated dependencies [8b89d4c]
- Updated dependencies [f97a902]
- Updated dependencies [590017c]
- Updated dependencies [35a7a9b]
- Updated dependencies [395ee43]
- Updated dependencies [cb62cb6]
- Updated dependencies [68b4778]
- Updated dependencies [840d915]
- Updated dependencies [d8eb1cf]
- Updated dependencies [f0cea80]
- Updated dependencies [8755efd]
- Updated dependencies [b063e05]
- Updated dependencies [10e23d3]
- Updated dependencies [e7dcc1d]
- Updated dependencies [611f4a4]
- Updated dependencies [8d1a878]
- Updated dependencies [9745fa2]
- Updated dependencies [8713092]
- Updated dependencies [272c84c]
- Updated dependencies [07f49b8]
- Updated dependencies [29f39b5]
- Updated dependencies [e531f28]
- Updated dependencies [569a39a]
- Updated dependencies [eed908a]
- Updated dependencies [4ba07bc]
- Updated dependencies [7f8082b]
- Updated dependencies [286b142]
- Updated dependencies [35eb436]
- Updated dependencies [aec9c43]
- Updated dependencies [9d8af7d]
- Updated dependencies [0cea10e]
- Updated dependencies [7bb3e24]
- Updated dependencies [d2c20d6]
- Updated dependencies [33cdef4]
- Updated dependencies [f58e880]
- Updated dependencies [87c7784]
- Updated dependencies [7ae044e]
- Updated dependencies [b9cb4a1]
- Updated dependencies [54f98c8]
- Updated dependencies [b3f7d63]
- Updated dependencies [f4d0a03]
- Updated dependencies [5119df4]
- Updated dependencies [8902dfc]
- Updated dependencies [3ffb4e4]
- Updated dependencies [9a42cb2]
- Updated dependencies [7b46cd2]
- Updated dependencies [93c92f6]
- Updated dependencies [4abeff5]
  - @memberjunction/core@6.3.0-edge.4
  - @memberjunction/core-entities-server@6.3.0-edge.4
  - @memberjunction/aiengine@6.3.0-edge.4
  - @memberjunction/core-entities@6.3.0-edge.4
  - @memberjunction/ai-core-plus@6.3.0-edge.4
  - @memberjunction/ai-prompts@6.3.0-edge.4
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.4
  - @memberjunction/sql-dialect@6.3.0-edge.4
  - @memberjunction/sql-parser@6.3.0-edge.4
  - @memberjunction/generic-database-provider@6.3.0-edge.4
  - @memberjunction/server-bootstrap-lite@6.3.0-edge.4
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.4
  - @memberjunction/ai@6.3.0-edge.4
  - @memberjunction/actions-base@6.3.0-edge.4
  - @memberjunction/query-processor@6.3.0-edge.4
  - @memberjunction/actions@6.3.0-edge.4
  - @memberjunction/external-data-sources@6.3.0-edge.4
  - @memberjunction/external-data-source-databricks@6.3.0-edge.4
  - @memberjunction/external-data-source-mongodb@6.3.0-edge.4
  - @memberjunction/external-data-source-mysql@6.3.0-edge.4
  - @memberjunction/external-data-source-oracle@6.3.0-edge.4
  - @memberjunction/external-data-source-postgres@6.3.0-edge.4
  - @memberjunction/external-data-source-sqlserver@6.3.0-edge.4
  - @memberjunction/external-data-source-snowflake@6.3.0-edge.4
  - @memberjunction/ai-provider-bundle@6.3.0-edge.4
  - @memberjunction/cli-core@6.3.0-edge.4
  - @memberjunction/config@6.3.0-edge.4
  - @memberjunction/global@6.3.0-edge.4

## 6.3.0-edge.3

### Minor Changes

- e7a45da: Wave 0.1 Canon Full-Run Schema: adds `GraphPermission`, `SearchScopeGraph`, `AIAgentNoteSource`, `AIAgentLearningCycleProposal`, `AIAgentLearningCycleProposalSource`, `AIAgentContextItem`, additive Canon/learning/graph columns (`Provisional` status, concept effective dates, edge authority tier override, graph stale/non-human publish policies, `AIAgent.AllowInFlightMemorySearch`), SQL Server and PostgreSQL migrations, `spDeleteEntityWithCoreDependencies` updates, CodeGen entity/GraphQL/Angular artifacts, `IAgentContextItemDetails` JSONType, and polymorphic FK metadata bindings.
- ee1eeae: Canon Wave 2 ("reach"):
  - **U2 Derived Edge Providers & Derived Tags (Slice 2.1):** Added derived edge providers across MJ metadata (`EntityMetadataEdgeProvider`, `UserViewMetadataEdgeProvider`, `QueryMetadataEdgeProvider`, `ActionMetadataEdgeProvider`, `AgentMetadataEdgeProvider`, `SkillMetadataEdgeProvider`, `TagMetadataEdgeProvider`, `ProvenanceAccessPolicies`) and `DerivedTagProvider`.
  - **Authority per Concept (Slice 2.2):** Added `AuthoritativeFor` source-to-concept authority resolution (`CanonAuthorityResolver`) and per-concept authority ranking (`CanonGraphEngine.RankSourcesForConcepts`, `Rank Sources for Concepts` action).
  - **Effective Dates in the Engine (Slice 2.3):** Added point-in-time `EffectiveAsOf` filtering across `GraphEngine`, `CanonGraphEngine`, `Find Graph Path`, `Get Concept Context`, and search/content ranking with supersession awareness.
  - **Database Index Metadata & Weighted Path Ranking (Slice 2.4):** Added `MJ: Entity Indices` and `MJ: Entity Index Fields` schema + apply-time catalog seeds on SQL Server and PostgreSQL, lazy `ProviderBase.EnsureEntityIndexesLoaded()` hydration (zero eager boot overhead), `IndexProposalPersister` for DBAutoDoc, `WeightedPathFinder` exact A\* path ranking, D45 active-only entity guard, and the non-Canon `"MJ Schema"` graph.
  - **Graph Links (Slice 2.5):** Added `MJ: Graph Links` polymorphic record-to-graph linking (`EntityIDFieldName: "EntityID"`), D70 read-isolation RLS filter (`UI: Accessible Graph Links`), server-side write gate and target-record readability validation (`MJGraphLinkEntityServer`), and `MJGraphPermissionEntityServer` + `MJUserRoleEntityServer` RLS cache invalidation.

  ### Must-Ship Release Metadata Migration Note

  The release's `Metadata_Sync` migration **must** ship the graph RLS filter rows from `metadata/row-level-security-filters/.graph-rls-filters.json` and the `MJ: Graph Links` permission bindings from `metadata/entity-permissions/.canon-graph-permissions.json`:
  - `UI: Accessible Graph Links` RLS filter AND its three `MJ: Graph Links` `UI` role permission bindings (`ReadRLSFilterID`, `UpdateRLSFilterID`, `DeleteRLSFilterID`) — required for D70 read isolation on fresh installs and upgrades.
  - `UI: Accessible Graphs` RLS filter — seeded in the metadata migration and intentionally kept unbound until Wave 3 binds graph, concept, and edge reads together.

  ### Upgrade Note for Open App Authors

  Running `mj codegen` against a database migrated to this release now captures `EntityIndex` and `EntityIndexField` metadata in CodeGen run logs (`WHERE NOT EXISTS` guarded and host-catalog-resolved for system-named constraints). Open Apps that include CodeGen-generated `EntityIndex` / `EntityIndexField` statements in their migrations **must** raise their `mjVersionRange` to require this release or newer so those tables exist on target installations.

- 77de7d0: Add the `[__mj].[RecordArtifact]` polymorphic join table (SQL Server + deterministic PostgreSQL parity), register `EntityIDFieldName='EntityID'` on `MJ: Record Artifacts.RecordID`, update `spDeleteEntityWithCoreDependencies`, generate `MJRecordArtifactEntity` with synchronized server resolvers, Explorer form registrations, and bootstrap class-registration manifests, add default entity-level Read/Update permission delegation fallback and batched `DelegateEntityID` permission filtering (`FilterArtifactsByPermissionBatch` / `FilterReadableArtifactIDsBatch`) in `ArtifactPermissionEngine`, add `PromoteNoteToArtifact` / `LinkArtifactToRecord` in `@memberjunction/core-entities`, add the `DocRecordLink` ↔ `MessageCitation` / `MJ: Artifact Uses` citation unification bridge (`doc-citation-bridge.ts`) in `@memberjunction/ai-core-plus`, and add reusable `@memberjunction/ng-artifacts` primitives (`MJArtifactSlideoverService`, `<mj-artifact-slideover>`, `<mj-record-docs-list>`, and `<mj-embedded-doc-panel Mode="compact" | "full">`).
- 71817de: Wave S4.1a form chrome runtime upgrades (`DEFAULT_AUTO_LEFT_NAV_AT = 2` on non-More groups, `slot: 'header'` persistent banner slot, `DefaultWidthMode` on `IEntityFormConfiguration` / `BaseFormComponent`, saved Lead Overview vs unsaved Details initial focus) and Font Awesome 6 Free Solid (`fa-solid fa-*`) Angular CodeGen icons.

### Patch Changes

- Updated dependencies [574531f]
- Updated dependencies [a7b17a7]
- Updated dependencies [00cb061]
- Updated dependencies [746f69d]
- Updated dependencies [8cf37fa]
- Updated dependencies [1be3deb]
- Updated dependencies [f1c190c]
- Updated dependencies [bed80a1]
- Updated dependencies [e7a45da]
- Updated dependencies [0dafd1c]
- Updated dependencies [3a1d657]
- Updated dependencies [7a2f253]
- Updated dependencies [66c73a9]
- Updated dependencies [3d45d8d]
- Updated dependencies [c1bcf3e]
- Updated dependencies [27fb947]
- Updated dependencies [082de8a]
- Updated dependencies [c0a0ef2]
- Updated dependencies [ee1eeae]
- Updated dependencies [313d7a2]
- Updated dependencies [8b16556]
- Updated dependencies [0c36252]
- Updated dependencies [290aa17]
- Updated dependencies [a944b44]
- Updated dependencies [bd20bab]
- Updated dependencies [77de7d0]
- Updated dependencies [be86b49]
- Updated dependencies [f386d68]
- Updated dependencies [5f12dcd]
- Updated dependencies [b628e28]
- Updated dependencies [44fb6a6]
- Updated dependencies [71817de]
- Updated dependencies [45773bc]
- Updated dependencies [497b754]
- Updated dependencies [22ed572]
- Updated dependencies [619fbbd]
- Updated dependencies [005b4e6]
- Updated dependencies [20ae080]
- Updated dependencies [09041a8]
  - @memberjunction/core-entities@6.3.0-edge.3
  - @memberjunction/ai-core-plus@6.3.0-edge.3
  - @memberjunction/aiengine@6.3.0-edge.3
  - @memberjunction/core-entities-server@6.3.0-edge.3
  - @memberjunction/server-bootstrap-lite@6.3.0-edge.3
  - @memberjunction/core@6.3.0-edge.3
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/ai@6.3.0-edge.3
  - @memberjunction/actions-base@6.3.0-edge.3
  - @memberjunction/actions@6.3.0-edge.3
  - @memberjunction/generic-database-provider@6.3.0-edge.3
  - @memberjunction/ai-prompts@6.3.0-edge.3
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.3
  - @memberjunction/sql-dialect@6.3.0-edge.3
  - @memberjunction/external-data-sources@6.3.0-edge.3
  - @memberjunction/external-data-source-databricks@6.3.0-edge.3
  - @memberjunction/external-data-source-mongodb@6.3.0-edge.3
  - @memberjunction/external-data-source-mysql@6.3.0-edge.3
  - @memberjunction/external-data-source-oracle@6.3.0-edge.3
  - @memberjunction/external-data-source-postgres@6.3.0-edge.3
  - @memberjunction/external-data-source-sqlserver@6.3.0-edge.3
  - @memberjunction/external-data-source-snowflake@6.3.0-edge.3
  - @memberjunction/query-processor@6.3.0-edge.3
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.3
  - @memberjunction/ai-provider-bundle@6.3.0-edge.3
  - @memberjunction/cli-core@6.3.0-edge.3
  - @memberjunction/sql-parser@6.3.0-edge.3
  - @memberjunction/config@6.3.0-edge.3

## 6.3.0-edge.2

### Minor Changes

- cd98580: Implement MemberJunction Communications V2 (Comms V2): schema, metadata seeds, compliance gate with 9 rule drivers, endpoint resolution, link/pixel tracking, SendGrid webhook/domain auth, public preference center and admin dashboard, templated delivery, and IT188–IT192 integration test suites.

  Key behavior details:
  - V1 `SendSingleMessage` and `CoreActions` remain unchanged by default; opt into V1 compliance gating via `Message.CheckComplianceGate = true` or `MJ_COMMS_V1_COMPLIANCE_GATE=true`.
  - `EntityCommunicationsEngine.RunEntityCommunication` supports V2 routing via `UseV2 = true` and tags V1 bulk sends as `Message.MessageClass = 'Operational'`.
  - `MessageClass = 'Transactional'` sends require Owner privileges or the `Communications: Send Transactional` authorization.
  - A `Marketing` message must be sent under a preference (`Envelope.PreferenceID`); without one it is blocked with `PreferenceRequired` in every enforcement mode.
  - Every `Marketing` email carries the one-click unsubscribe header (`List-Unsubscribe`, `List-Unsubscribe-Post`), whether or not a compliance regime is enabled. The unsubscribe footer still comes only from an enabled regime.
  - A link whose click-tracked form would exceed 2,000 characters is left untracked.
  - The `MJ: Users` principal's email mapping is seeded (`metadata/entity-communication-message-types`), so users are reachable on a new installation.
  - `spDeleteEntityWithCoreDependencies` removes an entity's communication principals, endpoint links, preferences and principal-only suppressions with it, including the consent audit rows that reference them. A suppression that also names an endpoint (a hard bounce or complaint recorded against a principal) is kept with its entity link cleared, so the address stays blocked. Communication logs and sender types keep their rows with the entity link cleared.
  - Delivery guarantee is a setting, not an accident: `DeliveryGuarantee` (`At Most Once` | `At Least Once`) on `MJ: Communication Providers` (default `At Most Once`), `MJ: Communication Senders`, `MJ: Communication Runs` and `Envelope.DeliveryGuarantee`, most specific first. A log stuck `In-Progress` for 15 minutes is never resent under At Most Once (reported `OutcomeUnknown`; the recipient may miss it) and is reclaimed and resent under At Least Once (the recipient may get it twice).
  - Chunked runs are tracked in the new `MJ: Communication Run Chunks` table (one row per chunk, unique per run) and `CommunicationRun.ChunkCount`; the last chunk sets the run's `Status` to `Complete`, or `Failed` if any chunk was refused.
  - `CommunicationLog.IsDryRun` marks dry-run sends, and `CommunicationLog.DeferredPayload` holds a deferred message until it is dispatched; `CorrelationData` holds only the caller's data.
  - The database enforces one active `Admin Block` per address (filtered unique index) and keeps `MJ: Communication Consent Audit Logs` append-only (a trigger refuses updates and deletes, except the entity-delete cleanup in `spDeleteEntityWithCoreDependencies`).
  - The log claim and scheduled-deferral sweep now write `OUTPUT ... INTO` a table variable; the previous bare `OUTPUT` clause is refused by SQL Server on a table with an enabled trigger, which stopped retries and deferred sends from being claimed.
  - GDPR erasure clears a pending deferred message body and fails loudly if any log or activity cannot be scrubbed.

- 9471265: Honest serving for Predictive Studio: models reach production only through one lifecycle gate (`PredictiveStudio.PromoteModel` takes a `transition`), artifacts are stored durably with a verified SHA-256, every scoring call is a recorded `MJ: ML Scoring Runs` row, predictions are effective-dated `MJ: Feature Values` rows served by `MJ: Latest Feature Values` behind a view authorization, and published models are monitored on real outcomes with automatic rollback.

  Deploy impact (one-time, on the first runs after upgrade):
  - The registry job re-verifies each `Published` model trained by the previous release's trainer on its stored gate record; one that does not re-verify becomes `Unevaluated` and stops serving (scoring refused `model-not-published` until a retrain publishes through the gate). Older models without a `Delivery` that are `Draft`, `Validated` or `Published` become `Unevaluated`; the one that served each pipeline keeps serving, flagged, until its pipeline is retrained under a protocol. Expect a burst of training compute: auto-train processes retrain on their next run and the registry job retrains at most 3 other pipelines per run; schedules of non-auto-train Record Processes bound to a non-serving demoted model are disabled until re-evaluation publishes.
  - The registry job copies legacy artifacts into file storage, 50 models per run, until none is `unverified`.
  - Duplicate `(PipelineID, Version)` model rows are renumbered (the old number kept in `Lineage`).
  - Existing scoring bindings are migrated (pipeline from their model, feature name from the pipeline name, their column kept as the optional copy); the "View Model Predictions" authorization (granted to Developer and Integration) is set on the daily prediction sweep's first run — until then their predictions are visible to no one through Feature Values. Grant it to the roles that should see predictions.
  - `MJ: Feature Values` and `MJ: Latest Feature Values` carry a row-level security filter on every role's read permission; pipeline and human values are unaffected.
  - Score Record Set returns `Success = false` for refusals and for runs with any failed record; direct `MJ: ML Models.Status` writes are refused (`status-changed-outside-gate`).
  - `MJ: ML Model Publish Records` is append-only and written only by the sign-off operation and the lifecycle gate: a direct create, update or delete through GraphQL, an Action or any other save is refused, whatever the caller's entity permissions.
  - A `PredictiveStudio.PromoteModel` call made with an API key, and a Promote ML Model Action run inside an agent run, are recorded as non-person initiators: they cannot roll back, and they publish a `KeepBaseline` model only under a protocol with `autoPublishKeepBaseline` (a person publishes it from the model detail). A scoring binding's `Status` changes only through Withdraw, and its view authorization only by a caller who holds the current one.
  - Breaking: the promotion API (`targetStatus`/`signOff` → `transition`/`signOffId`), the "Promote ML Model" Action's inputs and result codes, the binding's `MLModelID`/`MaterializedResultID`/`'Materialized'` mode, and 217 `@deprecated` aliases are removed with no compatibility shim (see the PR description's list).

### Patch Changes

- 765e17f: CodeGen now reports the first cause of a failed SQL pass: SQL Server object-level failures are tied to their entity, the permissions of those entities are skipped with one line naming the first failure, and the SQL_PASS summary quotes it (#3975).
- 1d4a3f0: A related section shown as a join grid on a generated form now loads and can be edited. The generated filter left the parent record's key unquoted, which is a SQL syntax error for a uniqueidentifier or string key, so the grid loaded nothing; CodeGen now quotes the key when its type needs it. The form layout also hid every related section while the record was in edit mode, which is the only time a join grid accepts changes; a section holding a join grid now stays visible. The Communication Provider form, the one generated form that uses a join grid, is regenerated.
- 87f0917: PostgreSQL on managed hosts: one TLS setting for every client, token logins, and one API pool instead of two.
  - **TLS.** MJAPI's pools, the PostgreSQL provider, CodeGen, `mj migrate` (and its connection check), MetadataSync and the pgvector provider all take TLS from one resolver, `BuildPgSslConfig`. It reads `PG_SSL_MODE` (`disable` | `require` | `verify-ca` | `verify-full`), `PG_SSL_CA_FILE` and `PG_SSL_SERVERNAME`; MJAPI also reads `databaseSettings.postgres.ssl` in `mj.config.cjs`. **Behavior change:** with no setting, a host on this machine or a bare service name (`localhost`, `postgres`, `db`) uses plain TCP and any other host uses `verify-full`. Before, MJAPI's own pools never used TLS and CodeGen never did; a remote server without TLS now needs `PG_SSL_MODE=disable`. `PG_VECTOR_SSL=true` now verifies the server certificate (it used to skip the check); `PG_SSL_MODE=require` restores the old behavior.
  - **Token logins.** `PG_AUTH_MODE` (or `databaseSettings.postgres.authMode`) selects a `BasePgCredentialProvider` registered under that key, which supplies a token for each new connection. Two ship with the provider: `azure-entra` (Microsoft Entra ID via `DefaultAzureCredential`, for Azure Database for PostgreSQL and Azure HorizonDB) and `aws-rds-iam` (RDS/Aurora IAM tokens). Their SDKs, `@azure/identity` and `@aws-sdk/rds-signer`, are optional peer dependencies loaded only in that mode. Token modes require a verified TLS connection. `PGConnectionConfig.PasswordSource` carries the callback.
  - **Connections.** MJAPI and MetadataSync configure the PostgreSQL provider on the pool they already opened (`ConfigWithSharedPool`) instead of letting it open a second one, which removes up to `connectionPool.max` connections per MJAPI. At startup MJAPI warns when its pools could open more than 80% of the server's usable `max_connections`; `connectionPool.expectedInstances` multiplies the estimate for a fleet.
  - **Read replicas.** `PG_READ_REPLICA_HOST` / `PG_READ_REPLICA_PORT` (or `databaseSettings.postgres.readReplica`) points the ad-hoc read-only pool (caller-supplied SQL, reports, agents) at a replica; `PG_READ_REPLICA_POOLS=all-read-only` moves the application read-only pool too. Both keep the read-only login. Unset, nothing changes.
  - `mj migrate`'s connection check explains a PostgreSQL certificate it cannot verify (point `PG_SSL_CA_FILE` at the CA) and a server that only accepts TLS.
  - **User search** on PostgreSQL matches case-insensitively (`ILIKE`), as SQL Server does under its default collation. Before, searching "acme" did not find "Acme Corp" on PostgreSQL.

- Updated dependencies [4d51997]
- Updated dependencies [c6b3913]
- Updated dependencies [f41ea95]
- Updated dependencies [0360f3f]
- Updated dependencies [3c70bf7]
- Updated dependencies [2f41586]
- Updated dependencies [03e803d]
- Updated dependencies [30460b0]
- Updated dependencies [4fe5106]
- Updated dependencies [cd98580]
- Updated dependencies [916fe91]
- Updated dependencies [e6b15b9]
- Updated dependencies [d7a630c]
- Updated dependencies [d7a630c]
- Updated dependencies [3c2a521]
- Updated dependencies [dfc0449]
- Updated dependencies [1b3ae5f]
- Updated dependencies [2122c07]
- Updated dependencies [0711e70]
- Updated dependencies [90174df]
- Updated dependencies [29f6a8b]
- Updated dependencies [c799eea]
- Updated dependencies [a1ed57b]
- Updated dependencies [d6c032f]
- Updated dependencies [7df9dfd]
- Updated dependencies [4feb8ad]
- Updated dependencies [d7a630c]
- Updated dependencies [31f66b3]
- Updated dependencies [59afb5f]
- Updated dependencies [9499d4b]
- Updated dependencies [87f0917]
- Updated dependencies [8369c1c]
- Updated dependencies [d635ec5]
- Updated dependencies [5f514f2]
- Updated dependencies [18a02db]
- Updated dependencies [3d5adab]
- Updated dependencies [d74bfbb]
- Updated dependencies [3651ef2]
- Updated dependencies [9471265]
- Updated dependencies [d529e66]
- Updated dependencies [6757289]
- Updated dependencies [942e220]
- Updated dependencies [62f6560]
- Updated dependencies [346795c]
- Updated dependencies [6d26f4f]
- Updated dependencies [a5dbc84]
- Updated dependencies [8b8b278]
- Updated dependencies [c63e493]
- Updated dependencies [447f7fa]
- Updated dependencies [6946765]
- Updated dependencies [96bf010]
- Updated dependencies [b7ee801]
- Updated dependencies [93dbc99]
- Updated dependencies [193d979]
- Updated dependencies [49a5866]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
  - @memberjunction/ai-core-plus@6.3.0-edge.2
  - @memberjunction/aiengine@6.3.0-edge.2
  - @memberjunction/core-entities@6.3.0-edge.2
  - @memberjunction/core-entities-server@6.3.0-edge.2
  - @memberjunction/server-bootstrap-lite@6.3.0-edge.2
  - @memberjunction/core@6.3.0-edge.2
  - @memberjunction/ai@6.3.0-edge.2
  - @memberjunction/ai-provider-bundle@6.3.0-edge.2
  - @memberjunction/actions@6.3.0-edge.2
  - @memberjunction/generic-database-provider@6.3.0-edge.2
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.2
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.2
  - @memberjunction/ai-prompts@6.3.0-edge.2
  - @memberjunction/global@6.3.0-edge.2
  - @memberjunction/sql-parser@6.3.0-edge.2
  - @memberjunction/sql-dialect@6.3.0-edge.2
  - @memberjunction/actions-base@6.3.0-edge.2
  - @memberjunction/external-data-sources@6.3.0-edge.2
  - @memberjunction/external-data-source-databricks@6.3.0-edge.2
  - @memberjunction/external-data-source-mongodb@6.3.0-edge.2
  - @memberjunction/external-data-source-mysql@6.3.0-edge.2
  - @memberjunction/external-data-source-oracle@6.3.0-edge.2
  - @memberjunction/external-data-source-postgres@6.3.0-edge.2
  - @memberjunction/external-data-source-sqlserver@6.3.0-edge.2
  - @memberjunction/external-data-source-snowflake@6.3.0-edge.2
  - @memberjunction/query-processor@6.3.0-edge.2
  - @memberjunction/cli-core@6.3.0-edge.2
  - @memberjunction/config@6.3.0-edge.2

## 6.3.0-edge.1

### Minor Changes

- d4350c0: Integration engine fixes, with two migrations (minor).
  - Connection Configuration `batchSize`, `maxBatchesPerMap` and `watermarkLookbackSeconds`. Reaching the page cap fails the run with `BATCH_CAP_REACHED`; any Critical error fails the run; stale CRUD procedures stop the object after one error (`SchemaNotGeneratedError.Reason = 'Stale'`); monotonic timestamp watermarks re-read a short overlap (300 s for external-data-source connectors).
  - SoftDelete on an entity without tombstone columns is refused with `SOFT_DELETE_UNSUPPORTED` instead of counting a delete that never happened. Entity-map `sourceDeleteField` / `sourceDeleteValue` follow `DeleteBehavior` for sources that flag deletions. New `CompanyIntegrationRecordMap.Origin` (`Created` / `Adopted`); neither the orphan sweep nor a source delete flag under HardDelete hard-deletes an adopted row. A flagged row under HardDelete prunes its record map once deleted, and a matched row already gone counts as skipped, not errored.
  - New index `IX_CompanyIntegrationRun_CompanyIntegrationID_StartedAt`; `vwCompanyIntegrations` finds the latest run with `OUTER APPLY`.
  - Staging columns keep declared integer, decimal, float, boolean and date types for new columns; CodeGen re-selects a created row NULL-safely on nullable key columns.
  - The Integration Connections Create Tables panel shows a listing failure with Retry.

- 5c0fba9: Add `AIPrompt.TimeoutMS`, a per-prompt bound on each model call (#3064, #3133).
  - New nullable `TimeoutMS` column on `MJ: AI Prompts` (migration + CodeGen: entity, GraphQL and form field). It must be positive; NULL means the prompt sets no bound.
  - The runner resolves the timeout as the caller's `AIPromptParams.timeoutMS`, then the prompt's `TimeoutMS`, then the runner's `DefaultPromptTimeoutMS`. A caller passing `0` opts that call out of any bound.
  - The parallel coordinator applies the prompt's `TimeoutMS` to each task in place of its default backstop.
  - `getEffectiveTimeoutMS` now takes the prompt as its first argument; a subclass that calls or overrides it must pass the prompt.

- f49a2e1: A column of a multi-column foreign key now gets a related entity only when the column it references
  is unique on its own: a single-column primary key, or the sole key of an unfiltered unique index.
  CodeGen used to give every component a RelatedEntityID, so a component that references a non-unique
  column (typically a copy of the parent's own key) got a label join that multiplied rows in the base
  view. The SQL Server and PostgreSQL new-field queries and `spUpdateExistingEntityFieldsFromSchema`
  (SQL Server by migration, PostgreSQL in the support objects) drop those components, using the same
  single-column key snapshots that `IsUnique` is computed from. On an existing database the next
  CodeGen run clears the relationship on such fields; soft foreign keys are untouched.
- bc39181: Decision adoption: closed-set calls move onto decision models, each behind one switch.
  - **`RunDecisionUse` (ai-prompts)** answers a closed-set call in one of three modes: `Prompt` (the existing path), `Shadow` (the existing path answers; the decision runs beside it and its run records the agreement) or `Decision` (the decision answers; the existing path runs when it fails, cannot be asked, or is unsure). A use defaults to `Decision` only when it needs no threshold or ships a calibration; otherwise `Shadow`, whose runs are the data for its calibration fit.
  - **Conversation routing is on by default.** The routing fits are shifted to a chat's 90%-continue mix, so routing leaves the last agent only when it is at least 70% likely the person moved on. `EnableDecisionRouting` defaults to `true`; `ConversationAgentService.CheckAgentContinuityIntent` is deprecated.
  - **Rubrics** ask numeric criteria, add a `DecisionThenLLM` evaluator (alias `hybrid`) that sends the LLM only what the decision cannot settle, and calibrate per criterion. `LLM` stays the default.
  - **Agents:** the Memory Manager's note gate is on by default; memory dedupe, contradiction detection and the realtime turn moderator run in `Shadow`; Sage turns on decision discovery.
  - **Server:** the restricted-field classifier (`Shadow`) and `ClassifyFeedback` (`Decision`) use decisions; `decisions.restrictedFieldClassifier` and `decisions.tagMatch` configure them. Search scopes get an opt-in `DecisionReRanker`.
  - **Tags:** a keyword just under the match threshold asks a `tag-match` decision (`Shadow`); `Decision` mode applies the tag at a calibrated 0.8.
  - **CodeGen:** Smart Field Identification gets an opt-in decision mode (`advancedGeneration.smartFieldDecisionMode`, default `Prompt`).

### Patch Changes

- 804537f: Server principal lookups go through one ladder (active system user, else lowest-ID active Owner, else none) instead of "first Owner, else the first cached user" or an untrimmed `Type === 'Owner'` comparison against the padded column. New `GetServerPrincipal` / `ResolveServerPrincipalFrom` in `@memberjunction/generic-database-provider` and `ResolveServerPrincipal` in `@memberjunction/server`; in-process CodeGen and RSU processing skip with an error when there is no principal. MJAPI logs at startup when a provisioning setting resolves to a non-Owner. The `newUserRoles` templates are tested against the shipped default, and an integration check asserts `User.Email` is unique.
- add9e8f: CodeGen output fixes:
  - A stored validator with real line breaks and `\"` escapes is unescaped when only that form parses; one that parses neither way is written unchanged with a warning naming the entity and validator (#6510).
  - Search-flag hygiene filters by `includeSchemas` and the authored `excludeSchemas`, never the compiled exclude list, so an Open App capture no longer touches entities in other schemas (#6384).
  - The auto FK and soft-PK index guards skip the index when another unfiltered index already leads with the column(s), on SQL Server and PostgreSQL. Every entity's index file is rewritten once. Integration check MC4 accepts such an index (#6466).
  - A pinned name field (`AutoUpdateIsNameField = 0`) always wins, so CodeGen no longer flags a second one; the integrity check warns about entities with more than one name field (#6554).
  - `mj codegen --all-schemas` re-emits the generated files of every schema for one run (#5163).

- f671eff: CodeGen's organic-key config pass reads entities and existing rows once instead of up to three queries per (key, related entity) pair, writes only rows that differ from additionalSchemaInfo, drops duplicate related-entity entries (last one wins, with a warning), and logs progress every 250 pairs.
- e9472ef: PostgreSQL CodeGen: the logged base-view SQL (migration log and bake capture) now carries the guarded `spRebindLayeredOuterView` call for each alternate base view, so `vw*Active` views pick up new columns on migrate-only installs (#6539). `vwSQLColumnsAndEntityFields` reports `NULL` as the `DefaultValue` of a generated column; the expression stays in `ComputedColumnDefinition` (#6511).
- f53f828: Saved-query metadata is no longer loaded into the metadata object by default. Providers skip the query items of the `MJ_Metadata` dataset (no SQL runs for them, and their status stays constant), so saving a query no longer refreshes metadata on every server and client. The deprecated `Queries`, `QueryFields`, `QueryCategories`, `QueryPermissions`, `QueryEntities`, `QueryParameters`, `QueryDependencies`, `SQLDialects` and `QuerySQLs` getters return empty arrays and log one warning; set `LoadQueryMetadata: true` on the provider configuration (`databaseSettings.loadQueryMetadata` on MJAPI) to restore them until 7.0. Use the same setting on every server that shares a metadata cache. Every MJ consumer of those getters now reads `QueryEngine`.

  The typed-query API (`DefineTypedQuery`, `TypedQuery`, `ComputeTypedQuerySignature`, `SetTypedQueryDriftMode`, …) moved from `@memberjunction/core` to `@memberjunction/core-entities`, and signature drift is checked against `QueryEngine`. Projects that generated typed queries for their own schema on a 6.3.0 edge build must re-run CodeGen, which now emits the new import.

  The server's metadata build no longer edits the `MJ_Metadata` dataset rows it reads: it assembles from copies, and the dataset cache freezes those rows like every other dataset's. The edited rows were being served to every client, so each cold boot downloaded every entity's fields, permissions and relationships twice (43 MB instead of 23 MB raw on a 455-entity schema). With a Redis cache configured, the two-tier cache froze those rows before the build edited them, so the server started with no metadata.

- cdcbfd1: Unify governed artifact tools and real-time collaborative workspaces across agents and Explorer viewers:
  - Add governed artifact CoreActions and realtime channel / client-tool integrations (`ArtifactWorkspaceChannel`, live Explorer workspace actions, and realtime delegation routing) alongside updated Sage, Query Builder, and Loop agent prompts.
  - Add multi-agent live collaboration presence indicators and cursor/region overlays across Markdown, Slide Deck, Whiteboard, and Spreadsheet viewers plus server Yjs relay awareness (`ArtifactCollaborationServer`).
  - Resolve session-scoped alpha short IDs (e.g. `"D"`) to canonical `MJ: Artifacts` UUIDs in `ResolveEmbeddedArtifactId` and across `ArtifactToolManager`, `DocumentToolLibrary`, `SlideDeckToolLibrary`, and `SpreadsheetToolLibrary`, with frontend UUID guards before SQL `RunView` lookups.
  - Add on-sheet floating charts (`Placement: 'sheet' | 'dock'`), drag/resize handles, comma-separated non-contiguous chart ranges and row/column orientation controls, a full Chart & Range Properties editor modal, and persisted horizontal chart-pane splitter height (`WorkbookSpec.PreferredObjectsPaneHeightPx`) synced across Yjs CRDT, XLSX metadata, and server room checkpoints.
  - Add shared `<mj-context-menu>` overlay component and Docs/Slides/Sheets context-menu helpers with full keyboard navigation, viewport clamping, and mobile long-press support.
  - Fix Explorer conversation chat change-detection (`NG0100`), suppress redundant `"Open Document"` action chips when an artifact is already opened inline, and prevent duplicate prompt emissions.
- fff3a52: Waves 5.4, 5.5, and 5.6 performance & bundle-splitting improvements:
  - **Wave 5.4**: Lazy `EntityInfo.Fields` / `EntityFieldInfo` instantiation on first field access, native structured-clone IndexedDB metadata caching in `ProviderBase` / `BrowserIndexedDBStorageProvider`, and `IT128 PB20` hydration benchmarks.
  - **Wave 5.5**: Added `@memberjunction/ng-bootstrap/types` secondary entry point to decouple `ng-explorer-app` from eager dashboard registrations, switched `MarkdownArtifactViewerComponent` to `ChangeDetectionStrategy.OnPush`, and extended `check-browser-manifest-leakage.mjs` with bundle-splitting regression guards.
  - **Wave 5.6**: Added `@memberjunction/ng-auth-services/preload` lightweight entry point for `MJExplorer/src/main.ts` and decoupled `@memberjunction/core-entities/schemas` Zod schemas from entity classes (with CodeGen support).
- a78d855: Wave 4.3b CodeGen SQL single-write and query plan optimizations:
  - Single-write `[__mj_UpdatedAt] = GETUTCDATE()` in generated `spUpdate*` stored procedures when updatable fields exist, paired with an `IF NOT UPDATE([__mj_UpdatedAt])` guard in `trgUpdate*` triggers to eliminate double clustered-index writes on CRUD updates while maintaining automatic trigger updates for ad-hoc SQL.
  - Collapse SQL Server `fn*GetHierarchyMeta` table-valued function from triple CTE evaluations to a single scan with `OUTER APPLY` for `ChildCount` and `IsLeaf`.
  - Join physical `RecordGeoCode` base table instead of `vwRecordGeoCodes` view in generated views, eliminating 3 transitive joins to `Entity`, `Country`, and `StateProvince`.
  - Automatically index polymorphic foreign-key column pairs (`EntityField.EntityIDFieldName`, such as `RecordID` + `EntityID`) on bounded columns in `GenerateForeignKeyIndexes`.
- c705137: Wave 4.6 build, CodeGen, and class-registration manifest optimizations: include `peerDependencies` in `@RegisterClass` manifest topological sort, prefer live workspace package directories over nested `node_modules`/`.pnpm` copies during dependency walking, cache `@RegisterClass` AST extraction by `(filePath, mtimeMs, size, isCompiledJS)`, eliminate duplicate SQL/DB generation passes on phased CodeGen providers, preload live base-view definitions/column sets in a single catalog read, and schedule PostgreSQL entity CodeGen across conflict-free 2-hop dependency waves with serialized `42P16` fallback recovery.
- Updated dependencies [13a71da]
- Updated dependencies [d4350c0]
- Updated dependencies [ae69eec]
- Updated dependencies [a1d83dc]
- Updated dependencies [49731ee]
- Updated dependencies [b5c4a3c]
- Updated dependencies [2f64a46]
- Updated dependencies [e5a392f]
- Updated dependencies [5c0fba9]
- Updated dependencies [2d938cf]
- Updated dependencies [a1c367b]
- Updated dependencies [2006748]
- Updated dependencies [7a3333e]
- Updated dependencies [0f4d357]
- Updated dependencies [1351528]
- Updated dependencies [3abebb3]
- Updated dependencies [b076358]
- Updated dependencies [4ba5642]
- Updated dependencies [44b885a]
- Updated dependencies [e768fd4]
- Updated dependencies [e912249]
- Updated dependencies [804537f]
- Updated dependencies [acd082e]
- Updated dependencies [e73f729]
- Updated dependencies [7b84db6]
- Updated dependencies [8c2b0d0]
- Updated dependencies [c5a5197]
- Updated dependencies [8c2b0d0]
- Updated dependencies [0fdcb51]
- Updated dependencies [880a114]
- Updated dependencies [fa811cc]
- Updated dependencies [bc39181]
- Updated dependencies [09cdf29]
- Updated dependencies [16a66fc]
- Updated dependencies [1f24d8a]
- Updated dependencies [c51c6f3]
- Updated dependencies [35bffba]
- Updated dependencies [86326f2]
- Updated dependencies [a9e640a]
- Updated dependencies [46173bd]
- Updated dependencies [9d82caa]
- Updated dependencies [4262206]
- Updated dependencies [0aff9f9]
- Updated dependencies [0fcfce3]
- Updated dependencies [f53f828]
- Updated dependencies [eb27e92]
- Updated dependencies [cd8e5e5]
- Updated dependencies [346a8d6]
- Updated dependencies [2b4969f]
- Updated dependencies [dc30912]
- Updated dependencies [1864853]
- Updated dependencies [d1bf1c9]
- Updated dependencies [c17c7be]
- Updated dependencies [0af123e]
- Updated dependencies [cdcbfd1]
- Updated dependencies [05100bd]
- Updated dependencies [fff3a52]
- Updated dependencies [f5ccd44]
- Updated dependencies [38ca94f]
- Updated dependencies [6ea73e6]
- Updated dependencies [7ad8b8a]
- Updated dependencies [9066253]
- Updated dependencies [e781aec]
- Updated dependencies [1197598]
- Updated dependencies [ce32cbf]
- Updated dependencies [64cc6f4]
- Updated dependencies [7747b73]
- Updated dependencies [3e9d745]
- Updated dependencies [687393c]
  - @memberjunction/actions-base@6.3.0-edge.1
  - @memberjunction/actions@6.3.0-edge.1
  - @memberjunction/core-entities-server@6.3.0-edge.1
  - @memberjunction/server-bootstrap-lite@6.3.0-edge.1
  - @memberjunction/ai-core-plus@6.3.0-edge.1
  - @memberjunction/core@6.3.0-edge.1
  - @memberjunction/core-entities@6.3.0-edge.1
  - @memberjunction/ai-prompts@6.3.0-edge.1
  - @memberjunction/global@6.3.0-edge.1
  - @memberjunction/ai@6.3.0-edge.1
  - @memberjunction/generic-database-provider@6.3.0-edge.1
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.1
  - @memberjunction/aiengine@6.3.0-edge.1
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.1
  - @memberjunction/sql-parser@6.3.0-edge.1
  - @memberjunction/external-data-sources@6.3.0-edge.1
  - @memberjunction/external-data-source-databricks@6.3.0-edge.1
  - @memberjunction/external-data-source-mongodb@6.3.0-edge.1
  - @memberjunction/external-data-source-mysql@6.3.0-edge.1
  - @memberjunction/external-data-source-oracle@6.3.0-edge.1
  - @memberjunction/external-data-source-postgres@6.3.0-edge.1
  - @memberjunction/external-data-source-sqlserver@6.3.0-edge.1
  - @memberjunction/external-data-source-snowflake@6.3.0-edge.1
  - @memberjunction/query-processor@6.3.0-edge.1
  - @memberjunction/ai-provider-bundle@6.3.0-edge.1
  - @memberjunction/cli-core@6.3.0-edge.1
  - @memberjunction/sql-dialect@6.3.0-edge.1
  - @memberjunction/config@6.3.0-edge.1

## 6.3.0-edge.0

### Minor Changes

- 0d484c2: CodeGen base views: display-label joins (related-entity name fields) and the embedded-record geo join are always `LEFT OUTER JOIN`, regardless of the foreign key's nullability, so an unmatched related row yields a NULL label instead of removing the row from the view (#4533). IS-A parent joins stay `INNER`. Ships a migration that regenerates the affected core base views. The display-name fields those joins feed are now typed `string | null` in the generated entity classes, and the call sites that read them handle the null.
- 6555a44: Add a `Source` column (`Check` / `Config` / `Manual`) to `EntityFieldValue` and (`Config` / `Manual`) to `EntityOrganicKey`, and have CodeGen stamp it on every row it writes. With the new `retractRemovedSoftKeys` option, CodeGen removes soft foreign keys, value lists and organic keys it created from `additionalSchemaInfo` once the file stops declaring them, on tables the file still lists, including organic-key related entities and bridge views nothing uses any more. Rows from CHECK constraints or entered by hand are never removed. With the option off (the default), each run reports what it would remove (#4535).
- 9eb002d: Record unique keys as column sets and narrow `EntityField.IsUnique` (#4536). A new `EntityUniqueKey` table, kept in step with the catalog by CodeGen, holds every unique index or constraint as its key columns in order; `EntityInfo.UniqueKeySets` and `EntityInfo.IsUniqueFieldSet` expose them. `IsUnique` is now set only when a column alone is the key of an unfiltered unique index or is the sole primary key column; composite members, INCLUDE columns, filtered or partial indexes and composite primary key columns no longer count. Record cloning reads the key sets for collision checks, unique foreign keys and renames.
- 31cc053: Add durable HITL feedback and agent tree budgets, `AgentContextAssembler`, `AgentStepDispatcher`, `DurableEntityA2ATaskStore`, `TaskSecurityEnvelope` least-privilege and taint enforcement, TaskGraph saga compensation with idempotent retries, `GraphEngine` and `CanonGraphEngine` semantic graph runtime with server entity validation, `GetGraphContextAction`, `GraphSearchProvider` RRF search lane, `graphExpand` pipeline stage, and Predictive Studio shadow scoring with PSI drift detection.
- b332459: Implement ORM improvements across three workstreams:
  1. Server-side concurrency and delta-only `spUpdate*` / `fn_update*` bindings (`DeltaUpdates` / `databaseSettings.deltaUpdates`, default `true` with `false` kill-switch), `UPDLOCK, ROWLOCK` (SQL Server) / `FOR UPDATE` (PostgreSQL) row locking, shared `DetectFieldConcurrencyConflicts` detector, `ConcurrencyCheckMode` (`'off' | 'log' | 'enforce'`, default `'off'` server-wide and `'enforce'` on GraphQL `UpdateRecord` mutations supplying `OldValues___`), subclass-setter-routed `@JSONType` `JSONFieldBinding` flushes, and multi-level IS-A chain concurrency rollback & baseline propagation.
  2. First-class structured `CompositeFilter` support in `RunView`, `BaseEngine` (`Where()` and in-memory/local-cache slot maintenance), `FilterOf<T>()` fluent builder, parameterized `CompositeFilterSQLCompiler` (with literal compilation and FLS enforcement for `MJUserViewEntityExtended.GenerateWhereClauseFromFilterState`), and GraphQL `RunView` inputs.
  3. CodeGen-generated `TypedQuerySpec<TParams, TRow>` descriptors (`typed_query_codegen.ts`) and `RunQuery(spec, params, options)` overloads with SHA-256 signature drift detection (`typedQueryDrift: 'off' | 'warn' | 'throw'`).
- 6fd9fb7: Predictive Studio training under a declared unit and protocol: Prediction Units (immutable versions with outcome window, censoring and task type),
  as-of feature assembly over dated history with typed columns, fingerprinted Training Snapshots, Evaluation Protocols
  saved before search, a trainer that reports proper scores, baselines and intervals, and a three-outcome gate
  (model, keep-simple-baseline, no-signal). Adds a Local File System storage driver.

  Predictive Studio decides what a training run ships with a three-outcome gate (the model, a simple baseline, or no
  signal), stores that decision with its reason on the run, and renders the trust verdict from it.

  The seeded-random holdout hashes the unit row's group key (lower-cased; the entity key when the unit declares no group),
  not its row id, so every row of one group lands on the same side of the holdout. No released version stored a
  seeded-random holdout, so nothing deployed re-carves.

  An incumbent-heuristic baseline is refused for multiclass units (the protocol rules and the sidecar both refuse it, and the default protocol leaves it out): it scores one number per row, which a multiclass log loss cannot judge.
  An incumbent rule with no value on a training-snapshot row (a column it reads is missing there) refuses the run before training (`incumbent-score-missing`, naming the count and the first row ids) instead of failing at the holdout stage.
  - `@memberjunction/predictive-studio-core`: `GateRules` (the gate decision table, proven equal to the reference
    pipeline's and to the sidecar's on seeded cases, plus two guards: a holdout minority class below
    `MinMinorityClassRows` and a binary AUC interval that contains 0.5 never ship) and `GateRecords` (the stored gate
    record, the `gate` member of the `ps-run-results/v2` envelope). `TrustVerdicts.DeriveTrustVerdict` takes
    `{ ValidationResults, Lineage }` and renders the stored gate decision; `TrustGrade`, `TrustModelInput`,
    `MajorityBaselineFinding`, `TrustVerdicts.TrustDots` and the free functions `DeriveTrustVerdict`,
    `deriveTrustVerdict`, `TrustEvidenceLine`, `trustEvidenceLine`, `TrustDots`, `trustDots` are removed.
  - `@memberjunction/predictive-studio`: a unit training run refuses a sidecar gate that differs from the TypeScript
    decision (`sidecar-gate-mismatch`), creates the model row from the shipped artifact only (none under `no-signal`),
    and `TrainModelResult.model` is nullable. `IRecordLoader.resolveAlgorithmIDForDriver` and
    `IArtifactStore.AssertWritable` are new required members (see the storage paragraph below for `save` / `delete`). `PredictiveStudioBuildOutcome.trustGrade` / `trustOneLiner` are
    renamed `trustTitle` / `headline`;
    `GenerateMarkdownReport` takes `trustTitle` / `headline`; `SingleModelLeaderboard` takes a `TrustComparison | null`.
    The free functions `ExtractNormalizedScore` / `extractNormalizedScore` are removed; use
    `ExperimentScores.ExtractNormalizedScore(holdoutMetricsJson, successMetric)` (holdout metrics only, null when unmeasured).
  - `@memberjunction/ng-dashboards`: the business catalog opens only predictions the gate shipped;
    `toBusinessPredictionCard` / `buildBusinessCatalog` (and the PascalCase free functions) → `BusinessPredictions.*`;
    `BusinessPredictionInput.modelId` / `name` are renamed `ModelID` / `Name`;
    `ImprovePromptInput.TrustGrade` is renamed `TrustTitle`;
    the deprecated lowercase helpers of the Predictive Studio agent context, models and studio resources and
    `buildImprovePrompt` are removed.
  - `@memberjunction/predictive-studio-sidecar`, `@memberjunction/predictive-studio-truth-suite`: the gate parity tests
    (`test:gate-parity`, `test:gate-parity-refpipe`).
  - `@memberjunction/integration-test-suite`: the Predictive Studio gate checks over the planted-truth datasets, for
    Prediction Units (unit rows and reference keys, censored rows excluded, label versions, task-type refusals, as-of
    values equal to history, training/scoring parity, value provenance, the snapshot manifest and reproducible retrains)
    and for training (date-carved, new-entity and rolling-origin holdouts, proper-score ranking per task family,
    baselines and intervals, calibration, slices, leakage flags, inner-fold selection and optimism, protocols created
    before their runs, determinism, and the gate decision: how often a planted null publishes, the AUC-interval and
    minority-class guards, the kept simple baseline, the incumbent heuristic as a named comparator).
  - `@memberjunction/ng-artifacts`: the ML Experiment Results leaderboard shows each candidate's inner-fold mean with its
    interval and tags the winner's score optimistic, from rows built by the new `LeaderboardRows`
    (`ml-leaderboard-rows.ts`, PascalCase `NormalizedLeaderboardRow` members); the deprecated `formatImportance` /
    `formatScore` aliases of `MLExperimentResultsViewerComponent` are removed.
  - `@memberjunction/core`: listed for the Predictive Studio prompt and agent metadata corrected on this branch.

  Prediction Units and Evaluation Protocols are authored and viewed in Explorer, every existing pipeline migrates to
  version 1 of each, and the training path without them is removed.
  - `@memberjunction/predictive-studio-core`: `ProtocolRows`, `ProtocolEdits`, `UnitEdits` (one owner of the unit and
    protocol row writes, the next-version rules and the label version bump) and `LegacyPipelines` (the migration's
    mapping from a pipeline's columns to a unit and a protocol, or the archive or hold reason). Stored rows whose date is
    not a calendar day fail parse (`UtcDay.IsIsoDay`). `TrainRequest` and the `/train` contract are removed. New refusal
    code `TIME_HOLDOUT_REQUIRED`.
  - `@memberjunction/predictive-studio`: the `Migrate Pipelines to Prediction Units and Evaluation Protocols` Action (dry run by default) binds
    each pipeline to a version-1 unit and protocol, archives one that cannot be expressed, or holds one with its reason
    (an undetermined adverse class, a declared time index, a date column with a value that is not a date). A pipeline without a unit is refused `UNIT_REQUIRED`; the
    legacy training path and `MLSidecar.Train` are deleted. A time-indexed pipeline under a holdout that does not respect
    time is refused (`time-index-needs-time-holdout`). An advancing fixed decision date mints the next unit version only
    after every pre-run refusal passes, and removes it if the run then fails to bind. A model is scored on the unit path
    only when its own Lineage names a unit. The as-of assembler reads a stored value for a row decided on or after the
    assembly day only when no change history covers that day. A parent record hard-deleted after the decision date
    is read from its Record Changes (its stored fields from its Delete row) and is uncovered from its Delete on; a
    missing record with no Delete still refuses `truncated-read`. `PredictiveStudio.TrainModel` refuses `asOf` (including
    `{ Mode: 'none' }`), `labelEventDates`, `maxRows` and `primaryKeyField` by presence; its output carries the stored
    gate decision, the snapshot and the protocol version, `modelId`/`version` are absent when no model ships (status
    `NoSignal` or `KeptExistingRule`), and an unreadable stored result fails. The Train ML Model Action loses its `MaxRows`
    input and gains `GateOutcome`, `GateReason`, `TrainingSnapshotID` and `EvaluationProtocolID` outputs.
  - `@memberjunction/core-entities`: the regenerated TrainModel remote-operation types and the `MJ: ML Prediction Units`,
    `MJ: ML Evaluation Protocols` and `MJ: ML Training Snapshots` entities.
  - `@memberjunction/core-entities-server`: server subclasses that keep a saved Prediction Unit, Evaluation Protocol or
    Training Snapshot row from ever being updated (`VersionedRowGuard`, shared by the three), check a new unit or
    protocol version against version n−1, and check that a pipeline agrees with the unit and protocol it binds.
  - `@memberjunction/storage`: `LocalFileSystemStorage` (`Local File System Storage` driver, root `STORAGE_LOCAL_ROOT`;
    its pre-authorised downloads are `file://` URLs, readable only on the same host). The `Local File System` provider
    row ships inactive; Predictive Studio names it through `PS_STORAGE_PROVIDER` (default `Local File System`), the one
    setting for Training Snapshot files and trained model files alike, and a cloud or multi-host install points that at
    a cloud provider.
  - `@memberjunction/predictive-studio`: trained model files are stored through the `PS_STORAGE_PROVIDER` storage
    provider (`StorageProviderArtifactStore`, keys `predictive-studio/model-artifacts/<uuid>/<name>`) and read through
    the provider their `MJ: Files` row names (`StorageProviderArtifactLoader`); `PredictiveStudioStorage` resolves the
    provider for snapshots and models. Model files trained before 6.3 (`MJ: Files.ProviderKey` empty) are still read
    from `PS_ARTIFACT_DIR`. `IArtifactStore.save` / `delete` are `save(bytes, name)` / `delete(fileId)` (no
    `contextUser`: the store writes as the user of the `PredictiveStudioStorage` it is built over), and
    `IArtifactLoader.load` is `load(fileId, contextUser, provider)` with a required `UserInfo` and `provider`.
    `IArtifactStore.AssertWritable` is a new required member the engine calls before a run is written: it puts and
    deletes a probe object under `predictive-studio/model-artifacts/`, so a provider that is unconfigured or cannot write
    (wrong credentials, an unwritable root) refuses the run before training. A run that fails after storing its
    artifacts deletes its model row and artifacts. `StorageProviderSnapshotFileStore` takes `(entityFactory, storage)`;
    `StorageProviderSnapshotFileStore.ForProviderName(entityFactory, provider, contextUser, providerName?)` builds one
    over its own storage. The local-disk model
    artifact store and loader, and their active-provider lookup, are removed.
  - `@memberjunction/server`, `@memberjunction/server-bootstrap`, `@memberjunction/server-bootstrap-lite`,
    `@memberjunction/ng-bootstrap`, `@memberjunction/ng-bootstrap-lite`, `@memberjunction/ng-core-entity-forms`: the
    generated GraphQL schema, class registrations and record forms for the three new entities.
  - `@memberjunction/ng-explorer-core`: the generated lazy-load keys of the Studio record panels on `MJ: ML Prediction Units` and
    `MJ: ML Evaluation Protocols` forms.
  - `@memberjunction/ng-dashboards`: the Studio's Prediction Units and Evaluation Protocols sections, the unit and
    protocol editors and version lists, the pipeline bindings panel and the model form's protocol results panel; the
    pipeline wizard binds a new pipeline to version 1 of its unit and the default protocol. The deprecated lowercase
    aliases of `PSPipelinesComponent`, `PSPipelineWizardComponent` and the Predictive Studio nav helpers are removed:
    bind `[CurrentUser]`, `[CloneFrom]`, `[InitialAlgorithmId]`, `(Saved)`, `(TrainRequested)`, `(Closed)` and the other
    PascalCase members. `PSPredictionsResourceComponent.applicationId` is `ApplicationID`, inherited with `CurrentUser` and
    `ChatEnvironmentId` from `PSResourceBase`.
  - `@memberjunction/predictive-studio-sidecar`: the `/train` route and its legacy helpers (`build_estimator`, `fit_transform`,
    `serialize_envelope`) are removed; `/predict` still loads legacy envelopes. The `ps-predictor/v2` envelope's payload
    key is `payloadB64`. A snapshot header's `capacityPerPeriod` must be a positive integer or null.
  - `@memberjunction/predictive-studio-truth-suite`, `@memberjunction/integration-test-suite`: the harness trains every
    pipeline through its unit; six containment checks are re-pinned to the unit path; the pipeline-migration rig.
    `RunRecords.PipelineIDs` / `ModelIDs` are `RecordIDSet`s (iteration yields IDs as recorded, not lower-cased).
    `HarnessFileStorage` (and the rigs' `RigStorage`) is removed: training stores files through the provider
    `PS_STORAGE_PROVIDER` names whatever its `IsActive` flag, so the harness and rigs no longer switch a File Storage
    Provider on.
  - `@memberjunction/core`: listed for the Migrate Pipelines Action and the Train ML Model parameter metadata.

  Holds no sign-off overrides: a binary or multiclass model whose holdout calibration slope is outside 0.8–1.2, or could
  not be measured, is held in Draft (Lineage `calibrationHold`, a `CALIBRATION HOLD` run note) and the Promote ML Model
  action refuses it with `CALIBRATION_HOLD`; a forecast's series forecaster, which `/predict` does not serve, is refused
  with `MODEL_NOT_SERVABLE` and never scored. A kept simple baseline carries its run's leakage audit
  (`trainingLeakageAudit`), so it needs the same leakage sign-off as the finalist. The Pipeline Builder agent publishes
  through the promotion gate. Binding a binary or multiclass unit to a protocol whose calibration is `not-applicable` is
  refused.
  - Round 3 (2026-11-07): a Delete in force reads as deleted whatever the record's history start, and a hard-deleted record's Delete row is continuity-checked (`@memberjunction/predictive-studio`); a grouped unit refuses `repeated-stratified-kfold` inner folds (`inner-validation-ungrouped`), a grouped non-forecast unit accepts only `cluster-bootstrap` intervals (`intervals-not-clustered`), and a migrated legacy pipeline bound to a grouped unit gets grouped folds (`@memberjunction/predictive-studio-core`, `@memberjunction/core-entities-server`); the sidecar refuses a snapshot whose reference score is missing on any row (`reference-score-missing`, `@memberjunction/predictive-studio-sidecar`); an undated scenario fixture keeps its group key (`@memberjunction/predictive-studio-truth-suite`); a throwing artifact cleanup no longer masks the `MJ: Files` save error (`@memberjunction/predictive-studio`).
  - Round 4 (2026-11-08): a grouped unit refuses any inner validation without its group key, `blocked-time` without a key included (`@memberjunction/predictive-studio-core`); the as-of history covers only the requested keys, a Delete in force wins on both readers before the created-after check, the not-updatable path included, an unreached history excludes under exclude-and-count on the stored-value reader as it already did on the replay reader, and a stored `__mj_CreatedAt` later than an earlier change row other than the history's opening Create dates a re-creation and is ignored (`@memberjunction/predictive-studio`); two standing matrix tests pin reader agreement on existence and which sidecar fold builders keep a group together (`@memberjunction/predictive-studio`, `@memberjunction/predictive-studio-sidecar`); a member × period unit naming no group key is grouped by its grain record, so it gets grouped folds and clustered intervals by default and refuses stratified folds (`@memberjunction/predictive-studio-core`), and a windowed aggregate counts a child hard-deleted after the decision day as its Delete row recorded it (`@memberjunction/predictive-studio`); change rows of one record at one instant are ordered by whether the record continues after that instant, which the next change row proves unless it is a Create and, at its last instant, a current row (a Delete ends the instant of a record that is gone, and precedes the Create of one that was re-created, so a record re-created at one instant and hard-deleted later reads its second incarnation between the two, and one created and deleted at one instant and re-created later reads deleted between the two), a windowed aggregate's child history is loaded once so coverage counts each child record once, and a child row or a join-key unit row deleted and re-created after the decision day is read from the Delete row that ended the incarnation standing then (`@memberjunction/predictive-studio`).

### Patch Changes

- ed5c6e2: CodeGen awaits each non-core Angular form group before it moves on. The call was not awaited, so its Promise stood in for the result: a group whose generation failed never failed the phase (a Promise is always truthy), and the phase returned while the forms were still being written, so AFTER commands that edit them (such as trimming entries out of `generated-forms.module.ts`) could run first and have their edits overwritten. A failed group now fails the run with `FILE_GENERATION: Error generating Angular code`, and a rejected one fails it before any AFTER command runs.
- c3a1be6: CodeGen's CRUD self-heal no longer hides unrelated SQL-pass failures. The SQL pass now records each failure with the entity it belongs to, and the self-heal clears the pass's failure only when every recorded failure belongs to an entity it re-ran successfully. A failed script, permissions file, file execution or other entity keeps the failure and the run exits non-zero.
- 7bbc72f: CodeGen no longer opens transactions that covered none of its writes. A field's value-list rows are now synced in one atomic batch, and an entity whose value list changed is marked modified, so its generated union and Zod enum are re-emitted when only a CHECK value list changed.
- 1ce1b80: The entity field sequence integrity check now warns when an entity's base view has more columns than the entity has fields, which breaks every create and update on that entity. It is a warning for one release and is planned to become a failure.
- 9cd37bd: Installer: run child processes without building shell command strings. `Run` spawns through `cross-spawn` instead of `shell: true` on Windows, and port and process-tree cleanup pass arguments to `taskkill`, `netstat` and `lsof` as arrays and parse their output in code. SQLGlotTS writes its BIT-column registry into a private `mkdtemp` directory. CodeGen's `WriteFileIfChanged` reads the target directly instead of checking that it exists first.
- 4884a47: Finish the Kendo removal: no Kendo references remain in shipped code, templates, package metadata, or live docs. One stylesheet is deliberately left alone: `explorer-app/src/lib/styles/_common.scss` keeps 12 dead `.k-*` rules because it also defines the legacy `.mj-btn` block, which `check:ui-buttons` grades the moment the file is touched; that block's removal is a separate migration.

  Kendo was already gone from the dependency graph — zero `@progress/kendo*` entries in any `package.json`, zero TypeScript imports. What was left was residue, and some of it was not inert:

  **Dead code and styles removed**
  - 82 `.k-*` CSS rules across 21 files. Nothing has defined those classes since the removal, so every one of them was a no-op.
  - `li.k-drawer-item.k-level-0` was still being queried in `MJExplorerAppComponent` and `InitializationService` to auto-select the first nav item when landing on `/`. The Kendo Drawer is long gone, so `querySelector` returned null and the branch did nothing — removing it is a runtime no-op. **If landing on `/` should select the first nav item, that behaviour needs reimplementing against the current shell nav; it has been silently absent since the removal.**
  - `dialog.service.ts.bak` (dead backup importing `@progress/kendo-angular-dialog`) deleted.
  - `kendo-ui-license.txt` dropped from `DistributionAssembler`'s Angular ignore list, and its now-meaningless assertion retargeted in the test.

  **Broken templates fixed** — three components still applied Kendo utility classes that no longer resolve:
  - `add-item.component` — `k-actions k-actions-end` was supplying the footer's flex row, so `.customBtn button { flex: 1 }` had no flex container. `.popup-actions` now provides it.
  - `delete-item.component` — `k-m-7.5 k-text-center` were Kendo spacing/alignment utilities (30px margin, centered) whose theme CSS left with the removal, so the confirmation copy had been rendering unstyled. Replaced with a real `.confirm-message` class.
  - `add-item` and `ng-data-context-dialog` each carried a `<div class="k-overlay">` backdrop. `mj-window` deliberately has no backdrop, so these are now unstyled empty divs — **deleted, which means both dialogs currently render with no backdrop.** Restoring one is a UX call, not a cleanup.

  **Filter payload is MJ's own type**
  `FilterOperator` / `FilterLogic` / `FilterDescriptor` / `CompositeFilterDescriptor` and their guards were already defined in `@memberjunction/core` (`generic/filters/filter.types.ts`) — `ng-filter-builder` carried a byte-equivalent duplicate set and re-exported it. The duplicate is gone; the builder and `ng-entity-viewer` import the shapes from core, and the builder exports only its own UI types.

  **API surface change (`@memberjunction/ng-filter-builder`)**: `FilterOperator`, `FilterLogic`, `FilterDescriptor`, `CompositeFilterDescriptor`, `IsCompositeFilter` and `IsSimpleFilter` are no longer re-exported. Import them from `@memberjunction/core` instead. This aligns with the repo's no-cross-package-re-exports rule.

  **Docs and comments** — 33 package READMEs listed `@progress/kendo-angular-*` packages as live dependencies (they aren't) and drew Kendo components in their mermaid diagrams; `packages/Angular/CLAUDE.md`, four guides, and ~55 source comments referenced Kendo as though it were still present. All rewritten to describe what the code actually uses.

  Historical records are deliberately untouched: `plans/`, CHANGELOGs, and dated retrospectives (`FINAL_REPORT.md`, `PIXEL_PERFECT_COMPLETE.md`, `USER_MENU_PROPOSAL.md`, timeline `PRD.md` version history) still mention Kendo, because they are records of when it was there.

- d87bb40: Declare the repo-root data (metadata/, migrations/, metadata-optional/ and other repo-root files) that these packages' tests read as a turbo `test` input, so a change to that data re-runs them instead of replaying a cached pass. Adds a package `turbo.json` to each; no runtime change.
- Updated dependencies [62eca59]
- Updated dependencies [4d2c52d]
- Updated dependencies [7ed32af]
- Updated dependencies [567d7b9]
- Updated dependencies [c07f654]
- Updated dependencies [9ec4dce]
- Updated dependencies [0d484c2]
- Updated dependencies [03bb8b6]
- Updated dependencies [2bf6237]
- Updated dependencies [a01e840]
- Updated dependencies [6555a44]
- Updated dependencies [0ebebfe]
- Updated dependencies [16ac431]
- Updated dependencies [9eb002d]
- Updated dependencies [1dd1af1]
- Updated dependencies [87ac205]
- Updated dependencies [18bb8fa]
- Updated dependencies [6049806]
- Updated dependencies [3f95ef5]
- Updated dependencies [63636e0]
- Updated dependencies [abb285b]
- Updated dependencies [4884a47]
- Updated dependencies [5c3d369]
- Updated dependencies [b2789ee]
- Updated dependencies [31cc053]
- Updated dependencies [2641e47]
- Updated dependencies [0693b9b]
- Updated dependencies [b332459]
- Updated dependencies [100b9c2]
- Updated dependencies [6bd8271]
- Updated dependencies [6c6f0dc]
- Updated dependencies [6fd9fb7]
- Updated dependencies [2aa1c10]
- Updated dependencies [70b5e38]
- Updated dependencies [755b210]
- Updated dependencies [7eff627]
- Updated dependencies [b5df80e]
- Updated dependencies [28cec7d]
- Updated dependencies [b9fda3f]
- Updated dependencies [9c4f458]
- Updated dependencies [b68d388]
- Updated dependencies [66fcfde]
- Updated dependencies [5c4fa7c]
- Updated dependencies [8c3c8a4]
- Updated dependencies [fbbc06a]
- Updated dependencies [7ace3ee]
- Updated dependencies [7069bfe]
- Updated dependencies [2b349b9]
- Updated dependencies [07b7840]
- Updated dependencies [d87bb40]
- Updated dependencies [c889b72]
  - @memberjunction/core@6.3.0-edge.0
  - @memberjunction/core-entities@6.3.0-edge.0
  - @memberjunction/global@6.3.0-edge.0
  - @memberjunction/generic-database-provider@6.3.0-edge.0
  - @memberjunction/server-bootstrap-lite@6.3.0-edge.0
  - @memberjunction/cli-core@6.3.0-edge.0
  - @memberjunction/aiengine@6.3.0-edge.0
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.0
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.0
  - @memberjunction/core-entities-server@6.3.0-edge.0
  - @memberjunction/actions@6.3.0-edge.0
  - @memberjunction/ai-core-plus@6.3.0-edge.0
  - @memberjunction/ai@6.3.0-edge.0
  - @memberjunction/sql-dialect@6.3.0-edge.0
  - @memberjunction/query-processor@6.3.0-edge.0
  - @memberjunction/sql-parser@6.3.0-edge.0
  - @memberjunction/ai-prompts@6.3.0-edge.0
  - @memberjunction/actions-base@6.3.0-edge.0
  - @memberjunction/external-data-sources@6.3.0-edge.0
  - @memberjunction/external-data-source-databricks@6.3.0-edge.0
  - @memberjunction/external-data-source-mongodb@6.3.0-edge.0
  - @memberjunction/external-data-source-mysql@6.3.0-edge.0
  - @memberjunction/external-data-source-oracle@6.3.0-edge.0
  - @memberjunction/external-data-source-postgres@6.3.0-edge.0
  - @memberjunction/external-data-source-sqlserver@6.3.0-edge.0
  - @memberjunction/external-data-source-snowflake@6.3.0-edge.0
  - @memberjunction/ai-provider-bundle@6.3.0-edge.0
  - @memberjunction/config@6.3.0-edge.0

## 6.2.0

### Minor Changes

- cc36de5: Add Alternate Base Views (MJ Canon Layer 1): allow entities to register governed SQL views (`MJ: Entity Alternate Base Views`) that maintain 100% column parity with the canonical `BaseView` while returning curated row subsets (such as `Active` members or `Open` orders), with full support across `RunView`, `RunViews`, `BaseEngine`, `LocalCacheManager`, `CodeGen` column-parity validation, `QueryEntity.AlternateBaseViewID` lineage extraction, `QueryGen`, `Lists`, `DataContext`, `GetEntityDetails`, and `MJExplorer` Data Explorer / Entity Viewer.
- dfe40a4: Binary fields work end to end, and persisted embeddings gain a binary float32 copy that loads about 14× faster than the JSON one.

  **Binary fields (varbinary / binary / image on SQL Server, bytea on PostgreSQL).** Previously a binary column reached `BaseEntity` as whatever the driver returned. A Node `Buffer` then serialized over GraphQL as `{"type":"Buffer","data":[…]}`, and saves wrote the base64 text into the column. Now a binary field's value is a **base64 string** everywhere above the database: in `BaseEntity`, every cache, RunView results and the GraphQL wire. Providers convert at the boundary. SQL Server binds a `0x…` hex literal, PostgreSQL binds a `Buffer`, and rows read back become base64, including rows returned from a transaction group save. CodeGen now declares a length-less `varbinary` parameter as `varbinary(MAX)`; it used to emit `varbinary`, which T-SQL truncates to one byte. Generated getters document the encoding, and generated forms skip binary fields.
  - **`RunView` omits binary fields by default.** Set `IncludeBinaryFields: true`, or name a binary field in `Fields`, which sets it for you. The flag is part of the cache fingerprint, so the two shapes never share an entry. A single-record `Load()` always includes binary fields. Engine configs take `IncludeBinaryFields: true | 'DatabaseProviderOnly'`; the second loads binary fields only in server processes.
  - **Validation.** Saving a value that is not canonical base64 into a binary field fails `Validate()` with a message naming base64. A value whose decoded length exceeds a fixed-length column also fails.
  - **`@memberjunction/global` codecs.** `BytesToBase64` / `Base64ToBytes` / `TryBase64ToBytes` pick the fastest host implementation: native `Uint8Array.fromBase64`, then Node `Buffer`, then `atob`. On Node, validation is fused into the decode and is fuzz-tested to accept exactly what `IsValidBase64` accepts. `Float32VectorToBase64` / `Base64ToFloat32Vector` handle little-endian float32 vectors. `ReplaceByteArraysWithBase64` makes any raw query row JSON-safe.

  **Binary vector columns (migration `V202610021716`).** These nullable `varbinary(MAX)` companions of the JSON vector columns are added:
  - `EntityRecordDocument.VectorBinary`
  - `EmbeddingVectorBinary` on `AIAgentNote`, `AIAgentExample`, `Query` and `Tag`
  - `Component.FunctionalRequirementsVectorBinary` and `Component.TechnicalDesignVectorBinary`

  Every writer now fills both columns: `BaseEntity.GenerateEmbedding*` (new optional binary field parameter), the note, example, component, query and tag entity servers, `TagEngine`, and the entity vectorizer (`EntityVectorSyncer`). Readers prefer the binary column through the new `ReadStoredVector` and `DecodeVectorBinary` in `@memberjunction/ai-vectors-memory`, and fall back to JSON for rows written before the column existed or for invalid binary values. The readers are `SimpleVectorServiceProvider`, `SimpleVectorDatabase` (new `binaryVectorField` ProviderConfig key), `AIEngine`, `TagEngine`, `TagHealthJob`, `QueryEngineServer` and clustering. For 20,000 × 1,536 vectors, decoding takes 0.28 s, against 3.9 s to parse the JSON.

  Fixes found along the way:
  - Clustering no longer counts a binary-only row as having no vector.
  - A note, example or tag whose stored JSON vector is malformed is now dropped from the in-memory index instead of throwing.
  - A PostgreSQL transaction group post-processes each row with its entity's own provider rather than the process-global one.

- 91cba84: CodeGen entity class output: generated validators compare UUID fields with `UUIDsEqual` instead of `===`/`!==` (an emit-time rewrite, so cached validators are fixed too, and a new rule in the check-constraint parser prompt) (#3984); one `Validate*` method per CHECK constraint when two stored validator rows share its source, with a warning naming the dropped rows (#5834); value-list values are escaped in the generated TypeScript union, `z.literal`, doc comments and `describe()` text, so a backslash, quote or backtick no longer breaks the build (#5952). `minor` because the prompt template under `metadata/` changes.
- 6770aad: CodeGen keeps EntityField metadata in step with the views and procedures it regenerates, and fails the run when a step fails instead of reporting success.
  - Custom and layered base views are refreshed live, inner view first, before fields are synced; orphaned EntityField rows are pruned across every entity once per run, and the Sequence renumber no longer collides on them (#4050, #4336, #4737, #5976, #6028).
  - Self-referencing keys that still have `Root*` fields or a `GetRootID` function keep their hierarchy after the 6.1 opt-in change (#5976).
  - IS-A child entities keep the foreign-key metadata of inherited fields (#4569).
  - Stale create/update/delete procedures are found by comparing them with what CodeGen generates (#3343); expression column defaults no longer produce procedures that fail to compile (#4000).
  - `spDeleteEntityWithCoreDependencies` handles every reference to an entity from a checked-in policy and runs in one transaction (#3546).
  - The runtime schema update path resolves `additionalSchemaInfo` from the config file's folder and fails when CodeGen creates no entity for a table (#5858).
  - Batch, script and step failures are collected and the run exits non-zero listing all of them.

- 8fd1c46: Moves the seven CodeGen AI prompts to current models, and makes AI model catalog ranks consistent within each model's version lineage. Metadata only, plus a new CI guard. (#4912)
  - **CodeGen prompts** (Check Constraint Parser, Entity Description Generation, Entity Name Generation, Transitive Join Intelligence, Virtual Entity Field Decoration, Form Layout Generation, Smart Field Identification):
    - Gemini 3.5 Flash → **Gemini 3.8 Flash**, on the same Google and Vertex AI routes.
    - Gemini 3.1 Flash-Lite → **Gemini 3.5 Flash-Lite** (Form Layout Generation, Smart Field Identification). Google now comes before Vertex AI, matching Flash.
    - GPT 5.5 Instant → **GPT-6 Luna** on OpenAI. GPT 5.5 Instant only ever called `gpt-5.5`.
    - Claude Haiku 4.5 and GPT-OSS-120B are unchanged; they are still the newest in their families. The failover order is unchanged.
  - **Review regenerated output.** CodeGen commits its AI output into each app: `Validate*()` methods parsed from CHECK constraints, entity and field descriptions, display names and form layouts. Apps that regenerate after upgrading may see different AI-written output and should review it before committing.
  - **Catalog PowerRank fixes.** Within a lineage, a newer model no longer ranks below the model it replaces, and ranks above it where it is the more capable one (rank-based selection does not break ties):
    - The GPT-5 generation (GPT 5, 5-mini, 5-nano) was ranked above its successors and now ranks 10, 9 and 8.
    - GPT 5.5 → 15, GPT 5.5 Instant → 15 (the same `gpt-5.5` API model), GPT 5.5 Pro → 16, GPT 5.6 → 16, o3-mini → 9, o4-mini → 10, Claude Sonnet 5 → 21, MiniMax-M3 → 21 (ties M2.7, which it complements rather than replaces), Grok 4.3 → 23, Qwen3.8-Flash → 16.
    - Prompts and agents that choose models by rank can pick a different model as a result.
  - **`PriorVersionID` lineage.** Two links that pointed across tiers are corrected (Gemini 3.1 Flash-Lite, Qwen3.8-Flash). Three variants with no earlier version in the catalog are cleared (GLM-5.3-Flash, GLM 5V Turbo, Mercury Edit 2). Missing links are added for the GPT 5, GPT mini/nano, o-series mini and Gemini Flash lines.
  - **New guard:** `.github/scripts/check-ai-model-ranks.mjs` (`pnpm run check:ai-model-ranks`, run in the Source guards CI job) fails when a model ranks below the prior version it names, or names a prior version that doesn't exist.

- 0f04590: JSONType accessors are now live views, and JSONTypes can opt in to validation.

  **Bug fix (silent data loss).** The generated `<Field>Object` accessor parsed the JSON once and only re-serialized in its setter, so `rec.ConfigObject.Pct = 5` or `rec.ItemsObject.push(x)` edited a throwaway copy and `Save()` wrote nothing. Accessors now delegate to new `BaseEntity.GetJSONFieldObject` / `SetJSONFieldObject` (backed by `JSONFieldBinding`): in-place edits at any depth dirty the raw field and persist, no-op writes stay clean, references re-parse and detach when the raw text is replaced by `Load`/`Set`/`Revert`, and a pre-`Validate()`/`Save()` flush catches edits made through the caller's own reference after assignment.

  **`ToPlainJSON<T>`** (`@memberjunction/core`) returns a plain deep copy. `structuredClone`, `postMessage` and IndexedDB reject a live value, so `MJComputerUse` `LoadScript` and `BaseAgent.cloneSubAgentPayload` now use it (the latter falls back to a JSON clone instead of returning the original).

  **Opt-in validation (CodeGen).** `@mjValidate [warn]` on a JSONType's root interface emits a structural Zod schema and a generated `Validate()` check; JSON-Schema-style tags (`@minimum`, `@pattern`, `@format`, ...) and `@CHECK ts:(...)` / `@CHECK (SQL)` rules refine it. SQL rules are translated by the new `CodeGen: JSON Check Parser` prompt, compile-checked, and cached in `GeneratedCode` under the new `CodeGen: JSON Validators` category. Untagged JSONTypes generate exactly what they did, apart from the accessor delegation.

  Ships new metadata (prompt, template, GeneratedCode category) and two integration tests (IT99, IT100). See `guides/JSONTYPE_GUIDE.md`.

  **Hardening from local verification.** Opted-in schemas compile in non-strict packages (`z.lazy(...) as z.ZodType<T>`; MJCoreEntities builds without `strictNullChecks`, where the annotation form failed). `@CHECK ts:` expressions are type-checked at CodeGen time and skipped with an error instead of breaking the build. Enum references are prefixed. Shared helper schemas and a definition bound to both an opted-in and an untagged root are emitted once. An invalid `@pattern` is reported at CodeGen time. The test-case sandbox bounds microtasks. The translation cache key includes the value's shape (and the entity for `row.` rules). A newly translated rule is emitted in the same full run.

  **`SQLServerDataProvider.Refresh()` now really reloads.** It was a silent no-op while any save was in flight, so a caller refreshing right after a fire-and-forget save kept stale metadata. Refresh now waits (bounded) for in-flight saves, saves are counted instead of toggling one flag, and `DatabaseProviderBase.Save` resumes exactly once per suspend.

  **Entity viewer:** grid state handed to the grid and config panel is a detached copy, so reordering aggregates no longer dirties the view on Cancel.

- f53d786: Add an opt-in `EntityDisplayNames` advanced-generation feature that uses an LLM to improve `Entity.DisplayName`.

  **The asymmetry this closes.** `EntityField.DisplayName` has had LLM generation since the FormLayout feature shipped — `fieldCategories[].displayName` is written wherever `EntityField.AutoUpdateDisplayName = 1`. `Entity.DisplayName` had no equivalent: it is set once at entity creation by stripping the schema's configured prefix/suffix off the entity name (`createNewEntityDisplayName`), and never revisited. The `EntityNames` feature does call an LLM, but it sets `Entity.Name` — an identifier — and only for brand-new entities.

  **Scoped to where a model actually helps.** The deterministic `createDisplayName()` already splits underscores, normalizes ALL-CAPS, splits compound words and converts camelCase to spaces, so `CustomerOrder` → `Customer Order` needs no model. What it cannot do is vocabulary: `ACCT_STAT_CD` becomes `Acct Stat Cd` — correctly spaced, still unreadable — because expanding `Acct` requires knowing what it means. A new `AssessDisplayNameOpacity()` heuristic spots those cases (vowel-less tokens, digits welded into tokens, short tokens outside a common-word allowlist) so clean names never reach the LLM. Set the feature's `alwaysGenerate` option to bypass the filter.

  The prompt is given the entity's **field list**, which is usually the strongest evidence for what an abbreviated table name means — `ACCT_STAT_CD` alongside `StatusName`/`IsActive`/`SortOrder` is a status lookup, not accounting statistics.

  **Never overwrites a human.** A new `Entity.AutoUpdateDisplayName` column (BIT NOT NULL DEFAULT 1, mirroring `EntityField.AutoUpdateDisplayName`) gates every write, re-checked in the UPDATE's own WHERE clause. Results the model marks `low` confidence are discarded rather than written, as are empty or over-255-character values. The model must report which abbreviations it expanded, so a questionable expansion can be audited from the log rather than only its result.

  Like other entity-level advanced-generation features this runs for new and modified entities, or across all entities when `forceRegeneration` is enabled — which, with `forceRegeneration.entityWhereClause`, is also how an existing schema gets backfilled.

  Ships **disabled**. Enabling it requires both the feature flag in `mj.config.cjs` and a database that has run the new migration.

- 58faa68: Ship the CodeGen validator for `AIAgentRunStep.NativeToolCallCount` as data (#4647).

  The migration that added the column and its CHECK constraint did not ship the `GeneratedCode` row CodeGen reads to emit the field's `Validate...` method. CodeGen only skips the LLM when a stored row's `Source` matches the live constraint definition exactly, so on a fresh database — which is what `CodeGen drift gate` builds, with AI disabled — no validator was emitted, while the committed `__mj.ts` contained one. That is a permanent drift no rerun can clear; it has been red on `next` since 2026-09-18.

  This adds the row, following the same pattern every other field-level validator already uses. No schema change and no runtime behaviour change.

- 60bd774: Form contributions can be metadata rows, not only compiled panels, and users can place, share, hide and remove them from the form itself.

  **Contributions from metadata.** A `MJ: Entity Form Contributions` row (migration `V202610051244__v6.2.x__Entity_Form_Contributions`) mounts a `MJ: Components` row (`Type='Widget'`, spec `componentRole: 'form-panel'`) on an entity's form. It carries the same registration bag as `@RegisterClassEx` plus `Presentation`, `Title`, `Icon`, `Configuration`, `Precedence` and User/Role/Global scope. `CollectFormContributionRegistrations` merges rows with class registrations, and the form collapses the list once per resolve (`ResolveFormContributionWinners`): one winner per `ContributionKey`, the higher rank wins, a compiled panel wins a tie against any row, and between rows `User` beats `Role` beats `Global` (`FormContributionOutranks`). `CollectFormPanelRegistrations` stays as a deprecated wrapper that returns compiled registrations only. Wildcard (`'*'`) registrations take part on every form, but their place claims are ignored: one that claims a grid, a section or a tab replaces nothing, and one that names a section to draw in draws at its slot. `InteractiveFormsEngine` caches the rows and the full custom forms (in the browser, the shared ones and the signed-in user's own) and fetches each panel component by ID once (`GetComponentByID`); `InteractiveFormPanelComponent` renders them, and a panel can change only the fields it claims, in edit mode. On the 11 identity, permission and form-metadata entities in `RESTRICTED_FORM_ENTITIES`, only `User` rows and full custom forms render.

  **One rule set, shared by the browser and the server.** The contribution key is derived once (`ResolveContributionWriteKey` in `@memberjunction/interactive-component-types/forms`). `@memberjunction/core-entities` `custom/FormScope/` holds the spec-to-row mapper (`ApplyContributionSpecToRow`), the claim validator (`ContributionClaimRefusal`), the scope rules (`FormScopeWriteRefusal`, which normalizes Scope and fails closed, `ComponentWriteRefusal`, `FormRowComponentRefusal`, `ComponentNameCollisionRefusal`, `IsCallersOwnComponent`, `IsCanonicalFormScope`, `ContributionScopeRank`, `FormContributionOutranks`, `IsSelectableFormOverride`, `FormScopeAllowedOnEntity`, `UserCanManageFormDefaults`), the hide-setting key helpers, and the retire rule (`ActiveContributionSiblings`, which compares keys ignoring case as the SQL Server unique index does).

  **What a panel can stand in for.** One claim per row, enforced by the database: a related grid, one or several field sections (`ReplacesSectionKey`, `ReplacesSectionKeys`), a group of fields (`ReplacesFieldNames`, rendered once inside that section), or a place inside a section (`InSectionKey` + `SectionPosition`). A compiled panel renders at the slot it registered for, and a panel standing in for something takes its place. The `top-area` slot is accepted by the CHECK constraint but no form emits it, so the placement dialog does not offer it.

  **Authoring.** New actions `Create Form Contribution`, `Modify Form Contribution`, `Activate Form Contribution Version`, `Get Form Contributions For Entity` and `Get Form Composition For Entity`. The write actions, and the existing Modify / Activate / Revert Interactive Form actions, change only the caller's own `User` rows; a `Role` or `Global` row returns `FORBIDDEN` for every caller. A spec with more than one claim returns `INVALID_CLAIM` before any write. The contribution actions write the Component and the row in one transaction, and so do the Modify and Activate Interactive Form paths for a full form's Component and override; Create and Revert Interactive Form do not. Modify and Activate Interactive Form set the prior version aside after that transaction, and Activate returns `PERSIST_FAILED`, with the new form already Active, when it cannot. Activating a target that is already Active also sets aside the caller's other Active personal forms for that entity. `Modify Form Contribution` accepts an optional `Precedence`. `Get Form Composition For Entity` answers for the form the user sees as far as metadata can tell (hidden panels, restricted entities, the same collapse; no compiled panels, and no rows while the kill switch is off) and returns `QUERY_FAILED` when a query fails. The artifact viewer previews a form-panel spec and offers **Add to my form**, which opens a placement dialog: the entity's real form, read-only and scaled, with the panel drawn where it will go, the positions the form actually has, order within a position, what it replaces, and draft or active. The dialog starts from the claims the panel proposes that it offers on the open form, and on a full custom form the panel starts as a draft. New `mj-icon-picker` (`@memberjunction/ng-ui-components`) chooses a Font Awesome solid or regular icon by looking at it.

  **Managing a form.** A "Manage this form" drawer lists the form choice and every panel; Escape closes it and focus stays inside it. Any user can hide a panel shared with them and remove their own. Hide and Show change the open form at once: its slot-mounted panels remount, and a stock grid comes back when the panel that took it over is hidden. Publishing a panel or a full custom form to a role or everyone needs the new `Manage Form Defaults` authorization (Developer and Integration; owners count). `MJEntityFormContributionEntityServer` and `MJEntityFormOverrideEntityServer` enforce it on every save, replayed save and delete. Turning a panel on, or publishing it, retires the Active sibling for the same audience and key in the same transaction and sets the panel component's status. The stock UI role can create and update `MJ: Components` (not delete), so any user can create or change their own panel through the actions and turn it on, off or to a draft in the drawer. Without `Manage Form Defaults` the server requires the component to be the caller's own (`IsCallersOwnComponent`): used only by their own personal rows, or used by no row and created by them, as its Internal `Create` record in `MJ: Record Changes` shows. That applies to any update or delete of the component, whatever columns it changes (`MJComponentEntityServer`, `ComponentWriteRefusal`), to a contribution or override row created or re-pointed at it (`FormRowComponentRefusal`), and to reusing its name (`ComponentNameCollisionRefusal`, names compared trimmed and lower-cased, in any namespace, and sent as a Unicode literal on SQL Server); a form can also load a component by name, so a component no row uses still matters. With the grant, a delete or a change to a component's specification, status, name, namespace or type, and pointing a row at it, are refused only when another user's personal row uses the component. The reads run as the caller in one batch, the changed columns come from the stored row, and a failed read refuses the write. Publishing a draft, an off panel or a set-aside form turns it on, and the chooser says so. A set-aside (`Inactive`) shared form is retracted; a set-aside personal form stays in its owner's picker. The placement preview never saves form state.

  **Form context.** The record container publishes its full composition snapshot to `FormCompositionRegistry` (`@memberjunction/ng-base-forms`), where the apply path reads it. Agents get a compact `FormAgentContext` in `AdditionalContext.Form` (entity, record key, form choice, and each section's key, title, variant, hidden flag and holding contribution), published by the record tab while it is the tab on screen. `RecordPrimaryKey` is a `CompositeKey.ToURLSegment()` string, or null for an unsaved record. The `SkipFormContext` mirror in `@askskip/types` must follow this shape.

  **Kill switch.** On a Node host, `MJ_FORMS_METADATA_CONTRIBUTIONS=false` makes the engine on that process load no row. In Explorer, the `MJ: Instance Configurations` key `Forms.MetadataContributions.Enabled` set to `false` turns rows off on every form; the shell applies it after `InstanceConfigEngine.Config()` and before any form opens, it can only turn the source off, and the source stays on when Instance Config fails to load. `Get Form Contributions For Entity` and `Get Form Composition For Entity` list no row when either setting is off and report `MetadataContributionsEnabled`. The write actions still write rows. The seed row reaches a database through `mj sync push`.

  **Section counts and empty sections.** A saved record fetches every related-section count and the tag, attachment and version badges in one `RunViews` call; an all-`count_only` batch runs as one `UNION ALL` statement in `GenericDatabaseProvider`, with each view's security path intact. New `whenEmpty` (`'show'` default | `'hide'` | `'more'`) and `showCount` on `EntityRelationship.Configuration.UI` and on contributions, with entity defaults `UI.Form.RelatedWhenEmpty` and `UI.Form.ShowRelatedCounts`.

  **Fixes.** Eleven compiled panel registrations named their entity without the `MJ: ` prefix: the five overview cards and the realtime panel mounted only through the slot host's loose name match, which the rail did not apply, and the five header panels also used `slot: 'header'`, which is not a `FormPanelSlot`, so they never rendered. All eleven now use `MJ: ` names and the slot host matches names exactly, so the hero headers render above the overview cards on `MJ: Users`, `MJ: Companies`, `MJ: Employees`, `MJ: Conversations` and `MJ: AI Agent Categories`. The overview cards query `MJ: ` entity names (four of them queried unprefixed names and showed empty states), the overview cards and the realtime panel show a load error instead of an empty state when a query fails, and conversation turn pills and counts use the stored `User`/`AI` roles. CodeGen no longer corrupts generated validators that contain escapes, and a table-level validator's metadata guard includes the validator's `Name`.

  **Behaviour changes to know about.** `BaseFormPanel.Validate()` now runs on Save (through `BaseFormComponent.ValidateAsync()`) and may return a Promise. A React panel whose `Validate` throws does not block the save and shows the failure in the panel, as it does an error from `<mj-react-component>`; a field edit from a panel that the record refuses is logged and dropped. After upgrade, editing or deleting an existing `Role` or `Global` full custom form needs `Manage Form Defaults`, and an `mj sync push` of `Global` rows needs a sync user who holds it or is an Owner. The UI role gains Create and Update on `MJ: Components`. Without `Manage Form Defaults`, whatever role grants component rights, a caller can change or delete a component, on any column, only when it is their own (used only by their own personal rows, or used by none and created by them), and two such users cannot give components the same name. With the grant, a delete or a change to one of the five guarded columns (specification, status, name, namespace or type) is refused only when another user's personal row uses the component, and a change to any other column passes. `MJRecordChangeEntityServer` refuses a caller creating a record change whose `Source` is `Internal` and `Type` is `Create` through the API; other record changes, such as version-label snapshots, are unchanged. `mj sync push` runs as the `System` user, which must hold the Developer role and so holds the grant by default; a sync user that is neither an Owner nor a holder of the grant can push changes only to components of its own. Every `mj-form-field` carries `data-field-name` and `data-field-label`. Collapsible-panel move up/down follows the visual order. New user setting `mj.formPanels.hidden.<entity>`; the existing `mj.formVariant.<entity>` is also read by `Get Form Composition For Entity`. `ng-conversations` gains a type-only dependency on `ng-base-forms`. `Get Active Form For Entity` applies the restricted-entity rule, so a Role or Global form on one of those entities is neither active nor listed. A `form-panel` spec must set `entityName`; the artifact viewer no longer falls back to `dataRequirements` for a panel.

  **PostgreSQL.** `UQ_EntityFormContribution_Key` and `UQ_EntityFormContribution_RelatedClaim` include nullable columns (`UserID`, `RoleID`, `RelatedJoinField`). SQL Server treats NULLs as equal in a unique index; PostgreSQL does not, so the converted indexes need `NULLS NOT DISTINCT` (PostgreSQL 15+) or a `COALESCE` expression index to refuse the same duplicates. PostgreSQL also compares the key case-sensitively, so there the case-insensitive retire rule is stricter than the index.

  **Deploy order:** deploy the server code before pushing the metadata. The UI role's grants ship as metadata only: write access to `MJ: Entity Form Contributions` and `MJ: Entity Form Overrides`, and Create and Update on `MJ: Components`. Only the new server subclasses keep that access to the user's own rows and components, so the component guard must be live before the UI role gains Update: apply the release build's consolidated metadata-sync migration together with the server deploy, never before it. A development database that already ran an earlier copy of the migration needs a Flyway repair or a rebuild.

- ac18db8: `spDeleteEntityWithCoreDependencies` now deletes an entity's `GraphEdge` rows (as source or target) and its `GraphEdgeTypeEndpoint` rows, and clears `Conversation.AnchorType`, `AnchorKey`, and `AnchorMetadata` alongside `LinkedEntityID` / `LinkedRecordID` (satisfying `CK_Conversation_AnchorLinkBinding`), so removing an entity that has semantic graph data or anchored conversations no longer fails. The CodeGenLib delete-policy fixture records the new references and `alsoNull` columns. CI's unit-test shards also now fail when a test task fails, instead of reporting `tee`'s exit code.
- 4b9542c: SQL pipeline redesign. Stored queries are now written in a specified language, the MJ Query language (`guides/MJ_QUERY_LANGUAGE.md`), which is checked when a query is saved and before every render. Queries are rendered, then composed, behind a lexer-based safety gate, with per-request dialects, paging, materialized reads and field-level security applied to the rendered statement. A query's fields, parameters and entities now come from the database server's description of the query and from MJ's template parser, and any saved query can be refreshed on demand with `mj query refresh`, the `Query.RefreshExtraction` remote operation, or "Refresh metadata" in Explorer.

  ### New features

  **SQL parsing and dialects** (`@memberjunction/sql-parser`, `@memberjunction/sql-dialect`). SQL dialects are split into facets, and query-only dialects cover external data sources. `@memberjunction/sql-parser` gains a dialect-aware lexer (`SqlTokens`), `QueryTemplate` (the MJ Query language parser and save-time checks), the tolerant structural parser `SqlDocument` with its analyses, `EditSet` transforms that edit the SQL as written instead of regenerating it, and `StrictFragmentValidator`, the fail-closed screen for caller-supplied SQL fragments. The language includes `<name>.length` (`{% if Codes and Codes.length > 0 %}`) and the inline if (`{{ MaxRows | sqlNumber if MaxRows else 12 }}`), which many stored queries use; any other attribute access is refused.

  **Query metadata in the schema** (`@memberjunction/core-entities`). The schema records what the database server reports about a query's output: `QueryField` gains `SourceEntityFieldID` (linked to the entity field, cleared when that field is deleted), `IsNullable` and `SourceObjectName`, and `DetectionMethod` allows `Database` and `Parser`; `Query` gains `ExtractedSQLHash`, `ExtractionStatus` (`OK`, `Warning`, `Error`, `Skipped`) and `ExtractionMessage`. `MJ: Queries` declares `Parameters`, `Fields` and `Entities` collections, so a query and the child rows it declares save as one graph, and declared rows win over extraction for the same name. Query field nullability and source entity field are part of a query's definition signature.

  **Metadata sync** (`@memberjunction/metadata-sync`). `mj sync push` saves `relatedEntities` groups through a parent's declared collection, in the parent's graph save, and `mj sync pull` writes new records in the `collections` format. The `relatedEntities` file format keeps working.

  **Extraction on save** (`@memberjunction/core-entities-server`, `@memberjunction/server`). Saving a new or edited query extracts its metadata from the database server's description of the query (the base render and one render per `{% if %}` branch) and from MJ's template parser: output fields with exact types, nullability and their source entity field, parameters with composition pass-throughs, the entities it reads (`DetectionMethod` `Parser` on parameters and entity links), and its dependencies. Facts are corrected on every row; authored annotations (descriptions, a `Manual` parameter's type, default, sample and filters) are kept. Doc comments (`{# @param / @field #}`, trailing `--:`) count as authored, and an authored parameter the SQL no longer uses is kept and flagged. `UsesTemplate` comes from the lexer, and `ExtractedSQLHash`, `ExtractionStatus` and `ExtractionMessage` record each run: external-data-source queries are `Skipped`, and a describe failure is an `Error` that keeps the stored rows. The derived rows are written as the system user, and the LLM only fills empty descriptions after the save commits (skipped with `SkipEntityAIActions`). `MJQueryEntityServer.ExtractionOverride` (`Auto` / `Skip` / `Force`) controls extraction per save, and `SkipEmbeddings` is honoured. A query that reads a table named by a template parameter (the External Change Detection queries) keeps its declared fields instead of describing a sample table.

  **Refresh without changing SQL** (`@memberjunction/core-entities-server`, `@memberjunction/cli`, `@memberjunction/codegen-lib`). `QueryExtractionService` (`RefreshQuery`, `RefreshQueries` by ID, name or full path, category path, entity read, or all) runs the same extraction a save runs: one transaction per query, the queries a composition depends on first, a dry run that reports the changes without writing, and an optional LLM description pass. Each query gets a report: its outcome, the child rows added, updated and removed, flagged parameters and the run's diagnostics. The entry points are the `Query.RefreshExtraction` remote operation (long-running with progress; API keys need the new `query:refresh` scope), `mj query refresh [--id|--name|--category|--entity|--all] [--dry-run] [--with-ai] [--format text|json]`, and a CodeGen pass that re-binds the queries reading an entity whose fields were added, dropped or changed type. That pass records a query the change broke as an `Error` with the server's message, and warns when a query authorized by its role list gains a field-restricted column.

  **Explorer** (`@memberjunction/ng-core-entity-forms`, `@memberjunction/ng-query-viewer`, `@memberjunction/ng-dashboards`, `@memberjunction/ng-artifacts`, `@memberjunction/ng-code-editor`). The query form saves the query with its parameters, fields and entity links as one graph save; a refused save lists each finding with its rule code, line, column and fix, and marks it in the SQL editor (`<mj-code-editor>` gains `SetDiagnosticMarkers` and `RevealPosition`). The form shows the extraction status and message, and its field and parameter grids show how each row was detected, nullability and the source entity field (as a link) or server-reported object; facts are read-only and annotations editable. "Refresh metadata" in the form and in the Query Browser (the selected query, a category, or all) always runs a dry run first, shows live progress and a per-query report with change counts and a drill-in, then applies on request; a user setting skips the dry run for single-query refreshes. The save-query dialog, the data artifact's "update query" and the Query Browser editor show the server's findings instead of a generic failure; findings travel as text lines read with `ParseQuerySaveMessage` / `ParseQueryDiagnostics`.

  ### Improvements
  - **Shipped queries declare their metadata** (`metadata/queries`). Every shipped query declares its parameters and output fields, with field facts taken from the database server's description; primary keys reuse the IDs earlier releases gave the rows. `GetAgentRunTree` filters its parameters, the composition demo names its targets by full path, and 17 shipped queries gain PostgreSQL variants.
  - **External Change Detection queries take server-set values** (`@memberjunction/external-change-detection`). Every value is a server-set parameter, identifiers are quoted with `sqlIdentifier`, and `ChangeDetector` passes them as `ServerParameters`.
  - **Extraction reads the database, not the cache** (`@memberjunction/core-entities-server`). A query's stored child rows are read from the database on the save's transaction, so a dialect variant saved in the same push no longer overwrites them, and extraction uses the saving provider's platform.
  - **Materialized reads bind typed, named parameters** (`@memberjunction/generic-database-provider`), typed from the snapshot table's columns, so the database can use its indexes. Rows are unchanged.
  - **Paging and materialization edit the SQL as written** (`@memberjunction/generic-database-provider`, `@memberjunction/materialization`, `@memberjunction/codegen-lib`). Row caps, ORDER BY removal and CTE hoisting no longer regenerate the statement, so `CountSQL`, the persisted materialization `BroadSQL` and `StripTopLevelOrderBy` output keep the author's text; a `WITH`-headed source no longer lands inside a derived table, and a dependency's ORDER BY under TOP is kept.
  - **Engines coalesce remote reloads** (`@memberjunction/core`). When a burst of remote cache invalidations arrives without row data, a `BaseEngine` config reloads at most twice (one reload in flight plus one trailing reload) instead of once per event; invalidations that carry row data are still applied in place.
  - **Engines space out repeated reloads** (`@memberjunction/core`). When a stream of remote or peer changes keeps a `BaseEngine` config reloading, the next reload now starts at least `BaseEngine.ExternalChangeFollowUpDelayMs` (default 1 s) after the previous one ended, and every change that arrives meanwhile shares it. A steady stream costs about one reload per second instead of reloads back to back, each reading the whole table; the first reload after a quiet second still starts at once.
  - **The testing CLI starts engines the same way on PostgreSQL and SQL Server** (`@memberjunction/testing-cli`), so engines bind to the direct provider on both platforms.

  ### Bug fixes
  - **Query child rows past 1,000 are reconciled** (`@memberjunction/core-entities-server`, `@memberjunction/server`). Extraction, refresh, the CodeGen re-bind and the query resolvers read a query's stored rows without the entity's default row cap, so a query with more than 1,000 stale fields is cleaned up in one save and `mj query refresh --all` sees every query.
  - **`CreateQueryExtended` with `AutoResolveCollision` gives every concurrent request its own query** (#6007), and its existence checks read the database uncached. `CreateQueryExtended` / `UpdateQueryExtended` return every column of the child rows.
  - **Composed queries render correctly in cases that failed before**: doubled quotes in composed string arguments, `NaN` from untyped arithmetic, a query starting with `;`, and a caller's `null` reaching a composing query's template (`default(…)` now applies).
  - **Extraction fixes**: a refresh reports and writes a field whose nullability changed between unknown and known; an outer parameter read only by an arithmetic composition argument takes the number type of the parameter it feeds; describe renders give untyped and array parameters numeric samples; describing a statement with a leading or trailing `;` works on PostgreSQL; `MJQueryEntityServer` saved through a network provider leaves extraction to the server; doc-comment continuation lines lose their alignment spaces.
  - **Multiple row-level security filters are grouped in parentheses** (#4078) by `EntityInfo.GetUserRowLevelSecurityWhereClause`, so an `OR` between two filters no longer escapes the surrounding condition.
  - **The legacy extractors stop reporting phantom tables**: `ExtractTableRefs` / `Parse().Tables` no longer return CTE names, read nothing from comments or string literals, and no longer invent a `dbo` schema on PostgreSQL; `ExtractSelectColumns` / `ExtractColumnRefs` return results for SQL node-sql-parser rejects; `ExtractCTEs` returns each CTE's exact source text.

  ### Upgrade Notes

  **Run a query refresh after upgrading.** Two migrations apply on `mj migrate` (`Query_Extraction_Metadata` and `Query_Child_Detection_Methods`). After migrating, refresh every saved query so its fields, parameters, entities and extraction columns are established from its SQL and the database server:

  ```bash
  mj query refresh --all --dry-run   # review: writes nothing
  mj query refresh --all             # apply
  ```

  - The dry run lists each query as would-refresh or unchanged, with the field, parameter and entity rows it would add, update or remove, and its diagnostics. `--verbose` also lists unchanged queries; `--format json` gives a machine-readable report.
  - Expect most queries to show corrected field facts: exact types where a placeholder such as `decimal(18,2)` was stored, nullability, a linked source entity field, missing columns added, and columns collected from inside a CTE removed. Field descriptions and other authored values are kept.
  - The real run writes those rows and sets each query's `ExtractionStatus` (`OK`, `Warning`, `Error` or `Skipped`) and `ExtractionMessage`. It never changes a query's SQL. A dry run afterwards should report every query unchanged.
  - `mj query refresh` runs in process as the system user. A refresh started from Explorer or the `Query.RefreshExtraction` remote operation needs Update on `MJ: Queries`, Create/Update/Delete on `MJ: Query Fields`, `MJ: Query Parameters`, `MJ: Query Entities` and `MJ: Query Dependencies`, and read access to the entities the queries read; queries the caller may not refresh are reported as not permitted and left alone. The command exits non-zero when a query fails, or when a query named with `--id` or `--name` cannot be refreshed.
  - Client query caches miss once after the upgrade, because a query's definition signature now includes its field facts.

  **Saved queries with a template tag inside quotes stop running until they are fixed.** A saved query that writes a value tag inside a SQL string literal, such as `WHERE Region = '{{ Region }}'`, or inside a quoted identifier, such as `SELECT [{{ Col }}]` (`"{{ Col }}"` on PostgreSQL, backticks on MySQL and Databricks), is now refused on every run, not only when its SQL is saved: the value is pasted between the quotes without escaping, so a value containing the closing quote can change the statement. The refusal names the query, each tag's parameter, line and column, and the fix; a query with both kinds gets one message covering both. To find them, run `mj query refresh --all --dry-run`: they are listed as `Error` (`MJQ_TAG_IN_STRING_LITERAL` or `MJQ_TAG_IN_QUOTED_IDENTIFIER`). The fix is one line per tag. For a string literal, replace `'{{ Region }}'` with `{{ Region | sqlString }}` and drop the surrounding quotes (`sqlString` adds the quotes and escapes the value); use `sqlLikeContains` for `'%{{ x }}%'`, and `sqlNumber`, `sqlDate` or `sqlBoolean` when the value is not text. For a quoted identifier, replace `[{{ Col }}]` with `{{ Col | sqlIdentifier }}` and drop the brackets or quotes (`sqlIdentifier` quotes the name for the database and accepts only letters, digits and underscores). A caller who may not run the query still gets the not-found message.

  **Saved queries to review after the refresh.** These kinds of existing queries may report `Warning` or `Error`. Unless noted, they keep running as before, but a save that changes their SQL is refused until it is fixed; the message names the rule and the fix (`guides/MJ_QUERY_LANGUAGE.md` lists every rule, and which ones also stop a run).
  - A query that composes another query and relies on a same-named parameter flowing into it without passing it: `Warning` (`MJQ_COMPOSITION_IMPLICIT_ARGUMENT`), **and its results change** (see below).
  - A template tag inside a string literal (`'{{ x }}'`) or a quoted identifier (`[{{ x }}]`): **refused at run time** (see above).
  - A string, array or date value written into the SQL without an MJ SQL filter (`sqlString`, `sqlIn`, `sqlDate`, …), unless the parameter is server-set.
  - A composition reference whose category path is partial or wrong, or a composition outside a FROM / JOIN table position.
  - Two output columns with the same name (compared case-insensitively).
  - Arithmetic inside `{{ }}`, a non-literal `default(…)`, or a filter that does not match the parameter's type.
  - Template syntax outside the language: macros, includes, function calls, an unknown filter or `Context.*` token, member access other than `.length`, or a composition reference that names no existing query: **refused at run time**, because the template is checked before it is rendered. The dry run shows these as `Error`.
  - A query that writes, runs more than one statement, starts with `SET` / `DECLARE`, or calls a function the dialect forbids: **refused at run time** as well as at save.
  - A query whose SQL no longer runs against the current schema (a dropped or renamed column): `Error`, with the database server's message; its stored rows are kept.
  - A query against an external data source: `Skipped` (it is not described).

  **Behaviour changes.**
  - **Composition arguments must be listed explicitly.** A composed query only receives the arguments written in its reference, as in `{{query:"Path/Name(StartDate=StartDate)"}}`. An inner parameter that is not passed is absent (its `{% if %}` blocks are false), even when the outer query has a parameter of the same name. Before, same-named values could flow in by accident. A query that relied on that now returns the inner query's unfiltered rows; add the arguments to its reference. An unpassed _required_ parameter is an error, and a composed query's required parameters are now checked at run time.
  - **Composition lookup needs the category path.** The name-only fallback is gone. A new or edited query must give the full path; at run time an existing query whose partial path matches exactly one query still runs, and a warning is logged.
  - **New save-time refusals.** A new or edited query that breaks a rule of the MJ Query language, writes, or repeats an output column name is not saved: `Save()` fails, and `CreateQueryExtended` / `UpdateQueryExtended` return `Success: false` with each finding (rule code, line, column, fix). Agents and tools that create queries must handle the refusal. Existing queries keep running unless they use syntax outside the language (listed above); the refresh reports them.
  - **`.length` and the inline if are supported.** `{% if Codes and Codes.length > 0 %}` and `{{ X | sqlNumber if X else 12 }}` keep working; no other member access is allowed.
  - **Field-level security applies to queries.** A query is checked against the running user's field permissions on the rendered statement. When the query names a field the user may not read, the run is refused with the same message as a query that does not exist (`Query 'X' does not exist or you do not have permission to run it.`), so code that matched the old "Denied entities" text must change. A restricted field reached only through `SELECT *` or `alias.*` is dropped from that user's results instead of refusing the query, so result columns can differ per user. Queries authorized through Query Permissions (definer's rights) are unchanged. The Explorer grid builds its columns from the result, so a dropped column never appears.
  - **Extraction no longer overwrites what people wrote.** A parameter's authored type, required flag, default, sample and description are kept, and `DetectionMethod` is no longer forced to `AI`. Field facts (name, order, type, nullability, source, computed flag) follow the database server, and `SourceFieldName` is always the real entity field name, never the output alias. The LLM writes descriptions only, after the save commits, so descriptions are not yet present in the `CreateQueryExtended` result.
  - **`UsesTemplate` is a fact about the SQL.** A failed extraction no longer sets it to `false`, and a query with template syntax is rendered whatever the stored flag says.
  - **Rendering uses the request's dialect.** Template filters follow the provider that runs the query, not a process-wide platform, so one process can serve SQL Server and PostgreSQL providers.
  - **Composed SQL text differs.** `RenderedSQL`, `RenderResult.FinalSQL` and the paging `CountSQL` keep the same columns and rows but may differ in CTE names and whitespace, and a branch not taken emits no CTE. In `RenderResult.Trace`, `AfterComposition` and `AfterTemplates` both hold the assembled SQL, because templates are now rendered before composition. CodeGen may rewrite persisted `BroadSQL` text on its next run.
  - **The query form saves child rows with the query.** In Explorer, adding a parameter or field is saved when the query is saved, not immediately.
  - **Legacy extractor results change** as listed under Bug fixes: callers that subtracted CTE names keep working, code that expected them, or compared `SchemaName` with `'dbo'` to mean "unqualified", should be checked. `ExtractTemplateExpressions`, `ExtractCompositionRefs` and `ExtractParameterInfo` no longer report tags written inside SQL comments; `Tokenize` is unchanged.

  **Deprecations.** These keep working, unchanged, through 6.x and are removed no earlier than 7.0. Each JSDoc names its replacement.
  - `SQLParser` (`@memberjunction/sql-parser`), static and instance members: read SQL with `SqlDocument.Parse(sql, dialect)` (`TableReferences()`, `ColumnReferences()`, `OutputItems()`, `CTEs()`, `TopLevelOrderBy()`, `RowCaps()`, `StatementKinds()`, `HasStackedStatements()`), read templates with `QueryTemplate.Parse(sql, dialect)` (`Parameters()`, `CompositionReferences()`, its nodes), and change SQL with `EditSet` and the transforms (`StripOrderBy`, `SetRowCap`, `ReplaceSelectList`, `AppendTail`, `HoistCTEs`, `RenameCTE`, `WrapAsDerivedTable`). `Astify`, `ParseSQL`, `SqlifyAST`, `WalkAST` and the node-sql-parser AST stay for callers that walk that tree.
  - `SQLParser.HasWriteStatement` must not be used to decide whether SQL is safe to run (it returns false when it cannot parse). Use `IsReadOnlyQuery`, `SqlDocument.IsReadOnly()`, or `StrictFragmentValidator.ValidateReadOnlyStatement` for untrusted SQL.
  - `LexSQL`, `SignificantTokens`, `IsKeyword` → `SqlTokens.Lex(sql, dialect)`; `SplitLeadingCTEs` → `SqlDocument.CTEs()` or `HoistCTEs`; `AnalyzePagingShape` → `SqlDocument` analyses and the transforms; `AnalyzeTopLevelOrderBy`, `HasTopLevelOrderBy`, `ExtractOrderBy`, `FindOrderByStatement`, `IsOrderByLegalInCTE` → `SqlDocument.TopLevelOrderBy()` and `StripOrderBy`; `ParseToIR` / `RenderIR` → `QueryTemplate` and `EditSet`; `CheckAggregateExpression` → `StrictFragmentValidator.ValidateAggregateExpression`. `IsReadOnlyQuery` is not deprecated.
  - `SQLParserDialect` (`@memberjunction/sql-dialect`) → `ParserDialect` or a `QueryDialect`.
  - `RunQuerySQLFilterManager.SetPlatform` (`@memberjunction/core`): a render for a known provider passes its dialect instead.
  - `RunExtractionPipeline` (`@memberjunction/core-entities-server`): saves now extract with `ComputeQueryExtraction` and `WriteExtractedChildRows`.
  - `ClientClauseScreen.AstContainsWriteNode` → `StrictFragmentValidator.ValidateReadOnlyStatement`; `QueryPagingEngine.StripTopClause` → `SqlDocument.RowCaps()` and an `EditSet`; the `isPostgres` option of `buildMaterializedReadQuery` → pass the dialect (`@memberjunction/generic-database-provider`).

  **Security.** This release closes several ways a saved query, a query specification or caller-supplied SQL could get past the read-only check, and makes it fail closed: every query path now runs the same lexer-based check on the rendered statement, and writes and forbidden function calls are refused when a query is saved. Template values that were written into shipped queries without escaping are now filtered or server-set. Field-level security is enforced on query results, and the refresh service and the Explorer query views show nothing about fields or entities a user may not read. Deployments should upgrade; no configuration is needed beyond the refresh above.

### Patch Changes

- 971e7de: CodeGen looks up, and creates when absent, a new entity's schema application on every new entity instead of only the schema's first, so one failed create no longer leaves the schema without an application (#4034). When the application is created late, the schema's entities that are in no application are linked to it.
- 8e10354: CodeGen no longer emits a SQL Server foreign-key index on an unbounded (`NVARCHAR(MAX)`) column or one wider than 1,700 bytes; it writes an "FK INDEX SKIPPED" comment naming the column instead (#5985). PostgreSQL output is unchanged.
- 3db39aa: CodeGen: one default advanced-generation feature list shared by the config schema and `DEFAULT_CODEGEN_CONFIG`, without the feature names no code reads (`DefaultInViewFields`, `EntityFieldDescriptions`, `FormTabs`); a warning for each configured feature name CodeGen does not know (#5822). Smart-field identification now logs when the AI picks an entity's name field or when no field wins, and warns once per run with the number of entities skipped while the AI credential circuit was open (part of #3608).
- 1a091ac: Per-table `Entities` entries in the additionalSchemaInfo config now apply their entity flags (`TrackRecordChanges`, `AllowCaching`, the `Allow*API` flags, `UserViewMaxRows`, …) when CodeGen first creates the entity, not only in a later pass. A table declared `TrackRecordChanges: false` no longer gets `__mj_CreatedAt` / `__mj_UpdatedAt` columns on its first CodeGen run.
- f938b65: CodeGen keeps more of its metadata in step with the database and with what it was told:
  - A layered entity's outer view is refreshed before its CRUD procedures are generated, so they compile against current columns (#4927).
  - IS-A child views select a parent's persisted computed columns, which can then serve as the child's name field (#5899); an out-of-scope IS-A child whose view is missing a parent column gets a warning (#4821).
  - Field category settings are merged instead of replaced, and blank categories are filled on a forced advanced-generation run (#5369, #4831).
  - Relationship metadata: pinned foreign keys are not overwritten by LLM suggestions, the relationship insert guard uses the natural key so replayed SQL is safe, and stale relationships are reported each run and removed when `cleanupStaleRelationships` is on; a relationship that joins on a non-key parent column is never treated as stale (#3160, #4053, #2071).
  - A soft primary key removed from `additionalSchemaInfo` is retracted (#2568).
  - Value lists: long values no longer truncate their code, a value containing an apostrophe no longer breaks the insert, and a list with no values is reported (#2577, #3986).
  - Scope: cleanup no longer deletes or keeps the wrong generated files when schemas are included or excluded, empty core passes are skipped, the CRUD validator uses the run's scope, and an `includeSchemas` entry that matches no schema fails the run (#3384).
  - The SQL output log's EntityField inserts get a regression test (#3158). The stale view binding in #4770 is fixed by the live view refresh that landed in #6067; its extra geo columns come from the app's migrations lagging its metadata, not from CodeGen (#4770).

- ee5c033: Fix a fresh `mj install` that could not boot MJAPI or Explorer (MemberJunction/MJ#4477). Since the schema-scale emit change, CodeGen produced the entity-subclass, GraphQL and Angular outputs by iterating a per-directory partition of the non-core entities. On a fresh database that list is empty, the partition was empty, and the generators were never called, so `packages/GeneratedEntities/src/generated/entity_subclasses.ts` and the Angular generated-forms module were never written while CodeGen still reported "complete". `partitionEntitiesByOutputDirectory` now always includes the default directory with an empty group when one is configured, restoring the pre-change behaviour of emitting an empty barrel. The installer's post-CodeGen artifact check now treats a missing `entity_subclasses.ts` as critical and names the missing file in the failure, instead of trusting the exit code.
- 8443fd2: CodeGen produces correct, lean and observable artefacts for a schema it did not author — and can express a join that is not a declared foreign key.

  **A relationship over a non-primary-key join column is now persisted.** A foreign key does not have to point at a primary key, and `EntityField.RelatedEntityFieldName` has always recorded which column it does point at — but nothing carried that across to `EntityRelationship.EntityKeyField`, which is the only place a consumer can learn it. All three consumers fall back to the parent's first primary key when it is blank, so every relationship over a non-PK join queried the wrong column and returned zero rows for every parent record. The INSERT now emits `EntityKeyField`, and — this is the half that repairs an existing database — a relationship whose join field is already correct, and which therefore takes the "exact match, skip" path, gets its key field healed rather than left blank forever. `AutoUpdateFromSchema = 0` rows are untouched. Nothing is emitted for an ordinary FK-to-primary-key relationship, so generated SQL is byte-identical wherever the fallback was already right.

  **Indexes no longer come only from foreign-key metadata.** `isIndexableForeignKey` looked at `RelatedEntityID` and nothing else, which made "remove the FK metadata that is wrong" and "get an index for the join you actually perform" mutually exclusive: on an imported schema the real joins are on external ids, the inferred FKs onto them are deleted _because_ they are wrong, and the entity is left with a join MJ runs per parent record and no index. It now also indexes columns MJ itself has declared as joins — `EntityRelationship.EntityKeyField`, and the match fields of ACTIVE `ExactMatch` organic keys. Organic keys with any other normalization strategy are deliberately NOT indexed: their predicate is `LOWER(LTRIM(RTRIM(col))) = ?`, which no plain index on `col` can serve, and the generated SQL now says so instead of emitting an index that costs a write per insert and is never used. A verified join column that is already unique gets no second index: a declared FK can only target a column with a unique constraint, so that constraint's index already serves every `EntityKeyField` set from one.

  **Organic-key detection survives a large schema.** `RunStructuralPhase` guarded only "no clusters", and the walk beneath it ran one BFS per hub × _every table in the database_ — including every table with no join edge at all — with each enqueued state allocating a fresh `Set` and a fresh path array, onto an unbounded queue drained with `Array.shift()`, into an uncapped result array. The phase is now gated on the **edge set** (not on declared FKs: `CollectFKEdgesFromState` also pulls inferred soft FKs, so a database that declares none can still build a dense graph), skips hubs and spokes with no edge, drains the queue with an index cursor, bounds the live BFS frontier and both result arrays, and **reports** when a bound fired rather than silently returning a partial answer. `RunStructuralPhase` also takes a `Skip` option, so a run can decline the phase and still emit its semantic-phase keys.

  **Virtual-field drift heals on a normal run.** Pass 2 of `ManageEntityFields` is scoped to entities something changed on during _this_ run, so an entity whose related-entity name field never got its `EntityField` row dropped out of scope permanently — `BaseEntity.InnerLoad` then threw on that column for every record form of that entity, and the only recovery was `forceRegeneration` across the whole database. A catalog probe now finds entities carrying a view-only column with no `EntityField` and adds them to the Pass 2 scope. New _physical_ columns are deliberately not included: Pass 1 already finds those, and pulling them in would widen the scoped pass back out to a full scan.

  **Base views can keep a column out.** New `baseViewExcludedFields` config. A base view is what every read goes through and both providers emitted `SELECT alias.*`, so a column no component reads was still fetched and held on every `RunView`, `Load` and grid — measured on one integration mirror at 52–70% of the table's bytes for a single JSON bookkeeping column. **Empty by default, and an empty list changes nothing**: the star is emitted unless an entity actually has an excluded column, so generated output is byte-identical for every entity nobody names.

  It ships with an interlock, because without one it would destroy metadata. CodeGen's field prune asks "is this column in the base VIEW?" — `vwSQLColumnsAndEntityFields` resolves columns view-first on both dialects — so an excluded column's `EntityField` row looks orphaned and is deleted on the next run, silently taking out every metadata-mediated read and write of it. Verified against live PostgreSQL 16: deleted without protection, retained with it. `spDeleteUnneededEntityFields` therefore takes a new optional `ProtectedFieldNames` list, and CodeGen **declines the exclusion entirely**, with a message naming the prerequisite, on any database whose prune routine does not accept it. The PostgreSQL routine ships with CodeGen so it always does; the SQL Server routine ships in migrations, and the capability is probed rather than dialect-branched so that half activates the moment the parameter lands.

  The measured column that motivated this — `__mj_integration_LastSyncedSnapshot` — is **not** excluded by default, and should not be until one reader is repointed: `IntegrationEngine.computePushCombine` reads it out of `change.Fields`, which is `entity.GetAll()` after an `InnerLoad` off the base view. Without it that method falls back to pushing the full attribute set, silently and by design, so bidirectional field-level merge would quietly stop working. The other `__mj_integration_*` columns are not default-excluded either: `SyncStatus` and `LastSyncedAt` are mapped onto the API surface by `GraphQLDataProvider`'s `FieldMapper`.

  **Enabling full-text search now says what it costs.** The generated objects are charged on every write to the table from then on — PostgreSQL: a row-level `BEFORE INSERT OR UPDATE` trigger recomputing `to_tsvector`, a GIN index maintained on those writes, and a whole-table backfill; SQL Server: continuous change tracking plus a full re-crawl on every apply — and turning the entity's flags back off removes none of it. A case-insensitive sweep of the generator for `warn|cost|overhead|expensive|caution` previously returned nothing.

  **A long run reports where it is.** There was a 100 ms elapsed ticker, but the message it re-rendered was set once before the entity loop, so a run stalled on entity 3 and a run on entity 1,180 looked identical. The loop now emits position, total, phase and elapsed per batch, through `UpdateSpinner` so verbose mode gets the same information as a line per batch.

  **PostgreSQL support objects.** `spUpdateExistingEntitiesFromSchema` was the last routine still joining the catalog-introspection view directly — a function-based scan over `pg_catalog` with no row statistics, estimated at `rows=1`, nested-looped per `Entity` row — and never ANALYZEd its own `_ues_filtered` working table. Both are fixed the way the two sibling routines in that file already were. And `spRecompileAllViews` now exists on PostgreSQL. It cannot do what the SQL Server proc does (PG freezes a view's targetlist at creation, `CREATE OR REPLACE VIEW` may only append columns, and `pg_get_viewdef` returns the already-expanded definition, so there is no in-place refresh and no original source to replay) — what it closes is the silence: a stale base view said nothing until something read it and failed with `column "X" does not exist`, taking `BaseEngine` loads and `mj sync push` with it. It reports every base view whose column list has drifted from its base table, raises a warning per view so a `mj migrate` log carries it, and names `mj codegen` as the repair. `R__RefreshMetadata.pg-only.sql` calls it.

  **In-process CodeGen generates SQL for the entities it just registered.** The pipeline reads entities through `new Metadata()`, the process's global provider, but after `manageMetadata` it refreshed only the provider it was handed. On the CLI they are the same object. In-process (`RunInProcess`, the runtime schema-update path) the host passes a separate CodeGen-credential provider, so SQL generation ran on the host's last timed snapshot, where newly registered entities had no soft primary key yet, and skipped every one of them as "no primary key field in metadata": no base view, no CRUD routines. The global provider is now refreshed too when it is a different object.

  **A value list on a boolean field no longer breaks the generated package.** Value lists become literal unions in the generated property type and Zod schema, quoted only when the field needs quotes. A boolean field never does, so a declared "False"/"True" list came out as the bare identifiers `False | True` and `z.literal(False)` (TS2304), and the build failed. A boolean field now keeps `boolean` / `z.boolean()`, with its values still listed in the doc comment; string and numeric value lists are unchanged.

- CodeGen no longer ticks green when zero system integrity checks ran.

  `runCodeGen` consumes `RunIntegrityChecks`'s results and fails the run on a failure — that landed
  separately. It still had two outcomes where there are three: an **empty** result array satisfies
  "no failures" and so printed the same success tick as a real pass. `RunIntegrityChecks(conn, true)`
  runs only the checks whose `Enabled` is true, so it returns `[]` whenever
  `integrityChecks.enabled` or `integrityChecks.entityFieldsSequenceCheck` is false — which is the
  obvious way to quiet a check that is failing. A green tick over nothing measured is the same defect
  as discarding the results, one line further along.
  - New `SystemIntegrityBase.ClassifyResults()` returns `none-ran` / `passed` / `failed`. It is pure
    and unit-tested, so the distinction is pinned somewhere that does not require booting the
    pipeline — the previous inline version could not be tested at all.
  - `none-ran` warns and writes a `reporter.note` (it is not a failure: disabling the checks is a
    legitimate, deliberate configuration).
  - A failure now names the failing checks in the spinner line instead of counting them, and the
    success line reports how many checks actually ran.

  No `failOnError`-style opt-out is offered: a failing integrity check reports `EntityField` Sequence
  drift, which corrupts the column ordering `spCreate`/`spUpdate` depend on, so there is no state of
  the world in which the finding should be reported and the run still green. A test pins the absence
  of that knob, because adding one in good faith would silently stop every existing repo from failing.

- c0ebd70: CodeGen: the IS-A parent-field sync now marks a child entity as modified whenever it inserts, updates or removes one of the child's virtual `EntityField` rows, so the child's entity subclass, zod schema and GraphQL types are regenerated in the same run instead of staying stale until a `--skipdb` pass (#5961).
- ea1a2fb: CodeGen: the IS-A parent-field sync now honours the compiled `includeSchemas`/`excludeSchemas` scope, so an Open App publisher run no longer processes sibling apps' IS-A children or writes their `EntityField` INSERTs into its own migration capture, and the IS-A `EntityField` INSERT it does emit is wrapped in the same existence guard as the schema-field inserts so a replayed capture is idempotent (#4879).
- ce55864: Stop a working install from reporting itself as failed.

  The CodeGen AFTER commands end with a boot check that runs `npm start` in MJAPI with a 30-second timeout. `npm start` is a server — it cannot exit on its own, so the timeout is the only way it can ever end, and `runCommand` hardcoded `success: false` on that path. `runCodeGen` fails the pipeline on any unsuccessful command, so every distribution install that reached CodeGen printed `Installation failed` and exited 1 on a system where the API had booted fine (verified: 390 tables, 388 entities, 87 migrations, API answering `401 Authentication required`).

  `CommandInfo` gains `isDaemon`, which declares that staying up for the whole timeout is the pass. Exiting before the timeout is still a failure — a service that comes down on its own crashed — and `isDaemon` without a positive `timeout` is rejected up front rather than making CodeGen wait forever. Applied to the MJAPI boot check in both the shipped distribution config and the built-in default.

- 49e0bd8: fix(codegen-lib): the class-registration manifest scanner resolved a package's `types: ./src/index.ts` entry by replacing the first `/src/` in the absolute path. On a checkout that itself lives under a `src` folder that rewrote a parent directory, the scanner fell back to parsing the raw `.ts` entry, and every class reached through `export * from` was silently dropped from the generated manifest — so a locally regenerated manifest disagreed with CI's. The rewrite now applies only to the package-relative `src/` segment.
- 2ed72d8: Detect `Entity.Configuration.SaveReturnMode` changes on existing `spCreate*` and `spUpdate*` routines during `SQLCodeGenBase.loadExistingRoutines` so running `mj codegen` after `mj sync push` automatically logs and executes the updated stored procedures, and ship the `SaveReturnMode = 'datestamps_only'` stored procedures migration in `migrations/v6/`.
- 9ec7306: CodeGen's Flyway conversion now replaces a schema name with its placeholder only where the schema name stands alone (`[__mj].`, `__mj.`, `'sys,__mj'`). Names that merely start with it stay literal: `__mj_` system columns such as `__mj_Latitude_BillToAddressID`, view aliases such as `__mj_rgc`, and Open App schemas such as `__mj_BizAppsCommon`. Before, those were rewritten to `${mjSchema}_…` / `${flyway:defaultSchema}_…` and resolved correctly only on a host whose core schema is `__mj` (#5563). The substitution is now the public `SQLLogging.ApplySchemaPlaceholders()`.
- 662d47e: CodeGen no longer leaves entities flagged searchable with nothing searchable on them.

  `createNewEntityInsertSQL` inserts every new entity with `AllowUserSearchAPI = 1`, but the per-field `IncludeInUserSearchAPI` flags are only ever set by the smart-field pipeline — which runs under `AdvancedGeneration.enabled`, i.e. `enableAdvancedGeneration ?? false`. **Advanced generation is off by default**, so on a default configuration that pipeline never runs and every entity lands flagged searchable with nothing flagged on it.

  That is not a harmless default. `UserSearchString` against such an entity is a documented no-op (#4581/#4582): the data provider ignores the term and returns the **unfiltered** table. Global search fans out to it on every keystroke and discards every row it gets back.

  A new deterministic pass runs after advanced generation and, deliberately, _regardless of whether it is enabled_:
  1. **Seed** — an entity with no searchable field gets its name-like columns flagged (`NAME_LIKE_FIELD_NAMES`: Name, Title, FirstName, LastName, …), capped at the existing per-entity maximum. Only fires when the entity has nothing flagged at all, so it fills a gap rather than overriding the model or a human.
  2. **Clear** — an entity _still_ left with no searchable field has `AllowUserSearchAPI` turned off, so it drops out of the fan-out instead of contributing noise.

  Order matters: seeding first means an entity whose name column was just flagged is no longer a candidate for being disabled. Both honor the `AutoUpdate*` opt-outs, which is how an operator pins a hand-made decision — and how the curated entries in `metadata/entities/.entity-search-exclusions.json` already protect themselves.

  **The seed keys on the field's NAME, not on `IsNameField`.** That flag is the obvious source and the wrong one. Measured against a real database, seeding from it selects 54 fields of which **41 are virtual** — the denormalized FK display columns CodeGen puts on views (`Action`, `Agent`, `Artifact`). Those are computed by JOIN, so a `LIKE` against them cannot seek any index, and flagging them would push 49 junction entities into the fan-out with unindexable predicates: exactly the cost `search-guardrails.ts` exists to prevent. It also selected identifiers (`RecordID`, `Token`, `ExternalSystemRecordID`) and a `Description`, which `isNarrativeFieldName` rejects on the LLM path. And it would not have fixed `MJ: Employees` — the entity behind the original report — whose only `IsNameField` is the virtual `FirstLast`. Keying on the name reaches its real `FirstName` / `LastName` columns.

  Seeded fields also get `UserSearchPredicateAPI = 'BeginsWith'`. `EntityField.UserSearchPredicateAPI` defaults to `'Contains'` in the database — `LIKE '%term%'`, the unindexable scan the guardrails exist to prevent — so flagging a field without setting the predicate would have made every seeded entity a full scan per keystroke.

  The seed also applies the entity-shape guardrails the LLM path uses (`entityLevelEnableBlockedReason`): log / audit / run-history tables and detail / line-item / step / param children are never seeded, whichever columns they carry. And it only touches entities where `AllowUserSearchAPI` is already on, so it cannot write flags into a curated exclusion and thereby disarm the clear.

  **Those shape guardrails match the final WORD, not a bare suffix**, and the distinction is load-bearing. The clear deliberately carries no shape filter — a genuine log table is exactly what should drop out of the fan-out — so the shapes the seed refuses are the shapes the clear disables. That means the list does not merely withhold help; it decides which entities lose search. A raw `LIKE '%Lines'` is a case-insensitive `endsWith` under the default collation, so it also caught `Pipelines`, `Guidelines`, `Timelines`, `Airlines`, `Deadlines` and `Baselines`; `'%Logs'` caught `Catalogs`, `Dialogs` and `Blogs`; `'%Audit%'` caught `Auditors`. MJ's own metadata was not exempt — `MJ: ML Training Pipelines` was caught by `'%Lines'`. Each of those would have been skipped by the seed and then disabled by the clear. Matching the trailing word keeps every intended shape (`Order Details`, `Audit Logs`, `MJ: AI Agent Runs`) while letting those fall through to the seed as ordinary entities.

  **The clear names what it disables.** `AutoUpdateAllowUserSearchAPI` defaults to `1`, so every entity is in scope unless an operator pinned it, and recovery is manual — flag a field by hand _and_ pin the flag, or the next run undoes the repair. The run output therefore lists the entities being turned off rather than reporting a count, because it is the only place that change is visible.

  **A failure of this pass now fails the run.** It compares before it writes, so when the probes cannot run nothing is written — which makes a broken pass indistinguishable from a pass with nothing to do: no SQL, no artifact, every gate green, and search flags silently never reconciled. Advanced generation can degrade quietly because it only ever adds model-suggested metadata; this one turns search off and is the only thing keeping `AllowUserSearchAPI` honest, so a run where it did not execute is not reported as a clean run.

  Full-text-search entities are exempt from both statements: an FTS entity is searchable through its index, and `createViewUserSearchSQL` takes the full-text branch before it ever reads `IncludeInUserSearchAPI`.

  `isNameLikeFieldName` now derives its pattern from the exported `NAME_LIKE_FIELD_NAMES`, so the generated SQL and the LLM-path predicate cannot drift apart.

  Both statements use `UPDATE ... WHERE <key> IN (subquery)` rather than the T-SQL-only `UPDATE ... FROM ... JOIN`, and go through the dialect helpers (`this.coalesce()`, not a literal `ISNULL`), so they run unchanged on PostgreSQL.

  The pass **compares before it writes**, the contract every-run config writers are held to. Each statement is emitted only when its own `COUNT` probe — built from the same candidate `SELECT` the `UPDATE` uses, so the two cannot drift — finds work, and the clear is probed _after_ the seed has run, since seeding changes which entities still have nothing searchable. This matters beyond tidiness: the two `UPDATE`s already converged on their own, but `LogSQLBatchAndExecute` writes whatever it is handed into the run's `CodeGen_Run_*.sql` capture whether or not a row moves. Emitting unconditionally left a capture file behind on every run, which is precisely what the drift gate's warm-twice stage fails on — the data was idempotent, the log was not. CodeGen now writes nothing at all once the database is already hygienic.

  **Known gap:** the clear is unconditional while the seed only repairs name-like columns. An entity whose only plausible search target is identifier-shaped (`Email`, `SKU`, `*Code`, `*Number` — shapes `isIdentifierFieldName` accepts) is disabled with no deterministic path back; an admin can still flag a field by hand and pin it with `AutoUpdateAllowUserSearchAPI = 0`. Measured against a live database this affects zero entities today — the only match, `MJ: Employees`, is already repaired by the name-shape seed.

- 832c63c: CodeGen checks soft foreign keys from `additionalSchemaInfo` before writing them (#4532).
  - **Conflicting declarations are not resolved by file order.** A field declared as a soft FK to more than one target got one `UPDATE` per declaration, so the last one in the file won silently. CodeGen now reports such a field as an error, naming every target, and leaves it as it is; the other fields still apply. Declarations that differ only in letter case count as one.
  - **The target column must exist.** A target column the related entity does not have is skipped with a warning instead of being written into metadata. The name matches case-sensitively on PostgreSQL, where `ID` and `id` are different columns. On SQL Server the column's real name is written.
  - **Non-unique targets are flagged.** A target that is neither a single-column primary key nor unique (for example one column of a composite primary key) is still applied, with a warning that a join on it can return more than one row. A column of a multi-column primary key counts as not unique even when its `IsUnique` flag is set, which it was on a live SQL Server run.
  - **`IsUnique` alone is checked against the unique indexes.** Schema sync sets `IsUnique` on every column of a composite unique constraint, and on the INCLUDE columns of a unique index. A target that only `IsUnique` vouches for is now looked up in the database's unique indexes, on SQL Server and PostgreSQL. It counts as unique only with a unique index of its own; otherwise it gets the same warning. A view, a failed lookup, or a provider without the new `GetUniqueIndexMembershipSQL` keeps the flag's answer.
  - **Soft primary keys are applied first.** Every table's soft primary keys are written before any foreign key is checked, so the uniqueness check sees them whatever the order of the tables in the file.

- 1580f34: CodeGen applies the `PrimaryKey` and `ForeignKeys` declared on `VirtualEntities` entries in `additionalSchemaInfo`, and finishes a config-declared virtual entity in one run.

  Before, only `PrimaryKey[0]` was used (composite keys collapsed to one column), `ForeignKeys` were parsed and dropped, and the entity never joined `NewEntityList`, so its keys, relationships, entity class and GraphQL type appeared only on a second run. Users worked around it with a duplicate schema-key table entry naming the view.
  - New `applyVirtualEntitySoftKeys` applies `VirtualEntities` keys on every run, right after the view-column sync (view name as `TableName`, string `PrimaryKey` normalized). Relationships are rebuilt in the same run when a key changed. `applySoftPKFKConfig` keeps handling table entries only.
  - `processVirtualEntityConfig` creates the entity with logged INSERT statements (fixed CodeGen-generated ID, `Description` kept) instead of the unlogged `spCreateVirtualEntity` call, so the CodeGen_Run capture replays on other databases; it registers the entity in `NewEntityList`; `SchemaName` defaults to `dbo` as documented (was the core schema).
  - An `EntityName` already in use (compared without case) skips the entry with an error before anything is captured; a name derived from the view gets the `__<schema>` suffix, like table-backed entities.
  - The soft key writer skips a configured column that does not exist instead of writing an UPDATE that matches no row, and clears `IsUnique` on the columns of a composite `VirtualEntities` key.
  - `manageSingleVirtualEntity` no longer counts fields it just removed when it checks for a primary key, so a view without an `ID` column and without a configured key no longer aborts SQL generation. It matches view columns without case and sets the field name to the view's casing, so a key named in different case is not deleted and re-added.
  - Docs: Method 2 SQL includes the required `@PrimaryKeyFieldName`; the config template names the schema explicitly.

- 88e6902: `EntityInfo.ConfigurableAtCreationAttributes` (with the `EntityConfigurableAtCreationAttribute` type) lists the entity flags a per-table CodeGen config entry may set when the entity is first created. It is typed against `EntityInfo`, so a misspelled name fails to compile. CodeGenLib now uses it instead of its own copy.
- f7d5ab5: Ten small fixes:
  - Vector indexing treats field names with `pin`, `otp`, `passcode` or `biometric` as sensitive (#5670).
  - `DropboxFileStorage.ListObjects` no longer makes an extra account call or logs the account email on every listing (#4440).
  - The folder dialog's "Everyone" hint says a shared folder can't be made private again (#4817), and a stray indent is fixed (#4818).
  - The entity save inconsistency warning is saved to the error log with a code that fits the column, and a failed save logs why (#6024).
  - The SQL converter's jsonb guard compares an unquoted schema name in lower case, matching how PostgreSQL stores it (#5864).
  - CodeGen's built-in feature defaults enable form-layout generation under the name the code checks (#5827), and the validator count no longer counts duplicates (#4376).
  - `mj sync push` honors `sqlLogging.variableBatchThreshold`, default 200, as watch already did (#5556).

- d6b39c4: Enhance `BaseRemotableOperation` with transport context (`requestOrigin`, `clientIp`, `sessionId`, `apiKeyHash`), 3-arg `Authorize(input, user, context)`, 4-arg CodeGen `InternalExecute`, structured `RemoteOperationError`, end-to-end `ContractFingerprint` validation, and opt-in Agent/MCP tool discovery; extend `ServerExtensionServiceRegistry` and `MagicLinkService` with programmatic invite management (`RedirectUrl` with RS256 binding, `SendEmail` control, `RevokeInvite`, `UpdateInviteExpiry`, `VerifySessionToken`) and host runtime services (`CreateIsolatedProvider`, `GetSystemUser`, `ResolvePrincipal`).
- 0c634ba: Fix Explorer console errors: grant UI role create/update permissions on MJ: User Record Logs and guard RecentAccessService.LogAccess, emit Conversations$ synchronously on optimistic SaveConversation updates and run change detection on conversation rename/creation callbacks to prevent NG0100, fall back to user-settings persistence in EntityViewerComponent when UserCanEdit is false on a loaded UserView, and hide/omit Deprecated and Disabled entity fields in MjFormFieldComponent and AngularClientGeneratorBase.
- fe39606: Memory-leak audit round 17 fixes.
  - **Core entity forms:** twelve custom form components (Lists, Tests, Entities, Templates, AI Agent Runs, Search Scopes, AI Agents, AI Prompt Runs, Queries) overrode `ngOnDestroy` without calling `super.ngOnDestroy()`, so every opened form stayed subscribed to the root-singleton form-state stream. They now call `super`.
  - **Testing engine:** the per-suite rubric version pins and labels grew on every run on a process-lifetime driver. They are now bounded LRU caches with a TTL.
  - **CodeGen:** `RunCommand` now clears its timeout timer when the command finishes first, so it no longer kills a recycled PID later or holds the event loop open.
  - **Code execution:** a sandbox worker that fails to start is now killed instead of orphaned, and `Shutdown()` decides whether a worker has exited from `exitCode`/`signalCode` rather than `killed`.

- 0c8adca: CodeGen no longer treats an entity's own primary key as its hierarchy parent. FK auto-detection can mark a `<prefix>_key` primary key as referencing its own table; the recursive root-id view CodeGen then generated joined the key to itself and failed to compile ("column reference is ambiguous"), taking the base view and its CRUD routines with it.
- 17cc774: Capture a numeric or single-value `IN (...)` CHECK constraint as an entity field value list (#3978).

  SQL Server renders a numeric or `bit` `IN (...)` CHECK with unquoted literals —
  `([Level]=(3) OR [Level]=(2) OR [Level]=(1))` — where a string list comes back quoted.
  `parseCheckConstraintValues` matched only the quoted form, so a numeric IN-list produced no
  `EntityFieldValue` rows and no `ValueListType='List'`: the field lost its validation _and_ its
  dropdown in Explorer, and with AI codegen off the constraint yielded nothing at all. The same
  regexes required at least two values, so a single-value list was never captured for any type.

  CodeGen now matches both literal forms and single-value lists, sorts an all-numeric list
  numerically, and returns no list rather than an empty one. Two field shapes are excluded after
  parsing, each no broader than its reason: a `bit` field (`IN (0,1)` is vacuous and `= 1` is a
  validator, not a dropdown) and a primary key carrying a _single_ value (`CHECK (ID=1)` is a
  single-row-table guard). A multi-value list on a natural-key primary key is still captured, as
  it was before.

  `@memberjunction/core` compares a numeric column's value list by numeric value rather than by
  string form, so `CHECK (Price IN (0.50, 1.00))` accepts the runtime value `1`. Without it the
  CodeGen change would make `Validate()` refuse values the database accepts.

  **If you regenerate against a schema that has one of these constraints, the generated property
  narrows.** A value list emits a literal union, so a numeric list now types the property as
  `1 | 2 | 3` (and its Zod schema as `z.union([z.literal(1), ...])`) instead of `number` — which
  means `entity.Level = someNumber` stops compiling until the value is a literal or the variable is
  typed to the union. This is what string value lists have always done; it is newly reachable for
  numeric and single-value constraints. Nothing in MJ's own generated code changes: across every
  migration MJ ships there are 292 string `IN (...)` CHECKs and no numeric or single-value ones.
  `ValueListType='ListOrUserEntry'` is unaffected — it keeps the widened base type.

  **SQL Server only.** PostgreSQL renders these constraints differently (`ARRAY[1, 2, 3]` for a
  numeric list, and spaced, cast equality such as `((one = 7))` for a single-value one), and
  `parsePgArrayConstraint` still extracts quoted elements only — so on PostgreSQL a numeric or
  single-value `IN (...)` CHECK continues to produce no value list. Tracked as #4713.

- e6c8f53: CodeGen now creates organic-key `TransitiveView` bridge views on PostgreSQL (#4409).

  The DDL was hardcoded as SQL Server's `CREATE OR ALTER VIEW`, which PostgreSQL rejects, so any
  PostgreSQL deployment declaring a `TransitiveView` got neither the view nor the organic key it
  backs — and the run still reported success, because the failure is caught per key and logged.

  The statement now comes from a new provider hook, `CodeGenDatabaseProvider.generateCreateOrReplaceViewSQL`:
  - **SQL Server** — `CREATE OR ALTER VIEW`, unchanged in behavior.
  - **PostgreSQL** — `CREATE OR REPLACE VIEW`, falling back to drop-and-recreate when the body changes
    the column list (SQLSTATE `42P16`). The drop is not `CASCADE`: if a user-owned object depends on
    the view, the run fails with PostgreSQL's dependency error instead of silently destroying it.

  Also fixed: on SQL Server the view was logged to the `CodeGen_Run_*.sql` migration without a `GO`
  after it, so replaying that migration failed on the next statement. The view body is now documented
  as dialect-specific — on PostgreSQL it is not auto-quoted, so mixed-case identifiers must be quoted.

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

- 33bd959: Read PostgreSQL's CHECK-constraint value lists, and stop producing partial ones (#4713).

  #3978 taught CodeGen to read SQL Server's unquoted numeric `IN (...)` renderings. PostgreSQL writes
  the same constraints differently and none of those forms were read: a numeric list produced no
  `EntityFieldValue` rows, and a single-value list produced none for any type, so the field lost its
  dropdown in Explorer and its runtime validation.

  Two shapes were worse than empty. PostgreSQL may quote one element of an array and parenthesize
  another — `ARRAY['100000000000'::bigint, (2)::bigint]`, `ARRAY['-1.50'::numeric, 2.25]` — and the
  old extractor read only the quoted ones. That produced a value list missing a legal value, so
  `EntityField.Validate()` refused a value the database accepts. Element reading is now
  all-or-nothing: an array containing anything it cannot read yields no list at all rather than a
  partial one.

  The PostgreSQL parse is now **anchored on the whole constraint** instead of searching for
  `ARRAY[...]` anywhere in the definition. That matters because `(x <> ALL (ARRAY[1, 2]))` (NOT IN)
  and `((x = ANY (ARRAY[1, 2])) OR (x > 100))` both contain an array whose elements are _not_ the
  field's legal values — the first inverts the meaning, the second is a subset. Both were previously
  safe only because unquoted elements were unreadable, so reading them without anchoring would have
  introduced exactly that bug.

  Shapes now parsed, every one captured from a live PostgreSQL 16 via `pg_get_constraintdef()` — the
  same function the `vwEntityFieldsWithCheckConstraints` PG view feeds CodeGen: multi-value numeric
  (`= ANY (ARRAY[1, 2, 3])`), mixed quoting and nested casts, the nullable `(x IS NULL) OR …` form,
  and single-value lists (`(one = 7)`, `((s)::text = 'OnlyOne'::text)`, uuid, text). Booleans stay
  out, matching the `bit` exclusion on SQL Server: `true`/`false` are neither quoted nor numeric
  literals, and `boolean`/`bool` are also named in the field-level exclusion.

  SQL Server parsing is unchanged.

- 40308bf: A long PostgreSQL CodeGen run survives its own infrastructure. `pg_get_expr()` is wrapped so a relation dropped mid-render no longer aborts the catalog view (`fnSafePGGetExpr`); the metadata-sync routines create their working tables once per session and TRUNCATE them (no DROP + CREATE), so a reused pooled connection never hits a stale cached plan ("could not open relation with OID"); and one idle-socket reset no longer kills the run. Advanced generation's LLM calls get a per-call ceiling, a consecutive-stall circuit that stops asking a failing provider, and an optional per-run USD cap (off by default).
- d4e30c3: PostgreSQL migration conversion fixes found while converting the v6.2.0-edge.2 migrations.
  - sql-converter: BIT literals in `INSERT INTO t (...) SELECT ...` (CodeGen's EntityPermission grants) and in `COALESCE(<boolean column>, 0|1) = 0|1` (CodeGen's search-flag hygiene) are rewritten to TRUE/FALSE.
  - cli: `migrate convert --bake-codegen` and `migrate rebake` disable SQLOutput while baking, so CodeGen's no-artifact guard no longer silently refuses the capture's metadata SQL; forward baking now applies the captured CodeGen to the working database (the generator never executed it), so later migrations bake against the objects earlier ones created.
  - codegen-lib: a layered entity's base-view GRANTs are guarded once, not twice (the nested `DO $if_view_exists$` did not parse on PostgreSQL); the PostgreSQL view-regeneration fallback now restores dependents of dependents and their functions after DROP ... CASCADE.

- a8bda68: PostgreSQL full-text search no longer requires a SQL-Server-only precondition: the primary-key index lookup that only SQL Server's `CREATE FULLTEXT INDEX … KEY INDEX` uses now runs only on providers that declare they need it, so a PostgreSQL entity without a primary-key constraint gets its full-text objects. The full-text write-back's error now names the entity and field, says why the user cache was empty, and guards the cache array rather than its element.
- 74a3420: On PostgreSQL, enabling full-text search for an entity now creates its search objects, and no longer fails the CodeGen run.
  - **The DDL runs.** The PostgreSQL phased executor had no full-text phase, so the generated search
    function and index were written to a file and never created. A full-text phase now runs between
    CRUD and view permissions. It must follow the view, because the search function returns rows of
    the base view.
  - **A missing function no longer fails the run.** The permissions phase granted `EXECUTE` on the
    search function even when it did not exist, and PostgreSQL's `42883` failed the whole run, not
    one entity. Each grant is now guarded by a `pg_proc` existence check and raises a `NOTICE` when
    the function is absent.
  - **The stored name matches the function.** `Entity.FullTextSearchFunction` was written back as
    `fnSearch<CodeName>`, the SQL Server name, while PostgreSQL creates `fn_search_<base_table>`. The
    provider now supplies the name, and a stored name that differs is corrected on the next run.
    SQL Server is unaffected.

- db4e210: - `@memberjunction/ng-base-forms`:
  - Extract declarative `[mjRecordLink]` directive (`MjRecordLinkDirective`), `<mj-record-link>` component (`MjRecordLinkComponent`), and body-mounted singleton `MjRecordPreviewPopoverService` so any custom form header, `BaseFormPanel`, or dashboard widget can attach hover-intent record previews, inline Quick Edit with live propagation to virtual display fields, standard/polymorphic FK resolution, and `FormNavigationEvent` navigation. Refactor `<mj-form-field>` and `<mj-record-links>` to share the same DRY infrastructure.
  - Upgrade `<mj-record-preview-popover>` (`MjRecordPreviewPopoverComponent`) with an Option A header micro-cluster (Copy ID pill, `[✎]` Quick Edit, `[↗]` New Tab), clickable record title (`Record →`), auto-spanning wide fields (`grid-column: 1 / -1`), contextual `Cancel`/`Save` footer only in edit mode, cancellable `BeforeQuickEditSave` / `AfterQuickEditSaved` events, and 3-tier `@RegisterClass(MjRecordPreviewPopoverComponent, ...)` / `ClassFactory` runtime specialization (`ResolveRecordPreviewPopoverType`).
  - Add one-click Quick Unlink for nullable outgoing foreign keys inside `<mj-record-links>`.
  - `@memberjunction/ng-ui-components`:
    - Add general-purpose, zero-domain-knowledge `<mj-burst-cluster-strip>` (`MJBurstClusterStripComponent`) for irregular time-series event streams with generic `[Items]` or raw `[Data]` + `[FieldMap]` binding, configurable grouping & resolution (`Resolution`: `'auto' | 'session' | 'day' | 'week' | 'month' | 'quarter' | 'year'`, `CoalesceStrategy`: `'adaptive-era' | 'merge-closest'`, `SessionGapHours`, `GroupSameCalendarDay`, `MaxClusters`, `EraZoomThreshold`), semantic Click-to-Zoom on multi-year era cards, rich imperative methods, and cancellable `Before*` / `After*` events.
  - `@memberjunction/ng-record-changes`:
    - Consume `<mj-burst-cluster-strip>` from `@memberjunction/ng-ui-components` to replace the linear 12-bucket spark-bar chart with a **Burst-Aware Cluster Strip (Time-Gap Compression)** with multi-year adaptive era zoom and click-to-filter session cards.
    - Add a Cross-Version Diff Comparison workbench (`vA ↔ vB`) to `<mj-record-changes>`, allowing users to compare any two historical snapshots or compare a historical snapshot against the live record state.
  - `@memberjunction/codegen-lib`: Prevent foreign keys, polymorphic `RecordID` columns (`EntityIDFieldName` set or `*RecordID`/`*RecordPrimaryKey` naming), and columns on tables with an `MJ: Entities` FK from being auto-selected as `IsNameField`.
  - `@memberjunction/ng-explorer-core` & `@memberjunction/ng-explorer-app`: Fix infinite loading screen hang when navigating to an invalid or unmatched URL by handling `NavigationError` / `NavigationCancel` in `ShellComponent.ngOnInit` and falling back to the active workspace tab or landing app when a deep link fails to resolve.
- 35da130: Security hardening across the data layer: escape/validate composite-key values before SQL interpolation, enforce CanRead on subquery/ad-hoc query entity targets, SELECT-only validation on GetData, bracket-safe SQL Server identifier quoting, and JSON-safe codegen description emission.
- 7b543fb: Test-only: complete the fs mock in the embedded-record CodeGen suite so it passes under coverage, pin that `--no-ai` CodeGen runs still load persisted CHECK-constraint validators, share one history-recorder mock factory across the Open App orchestrator suites, and cover the field-level-security startup sweep.
- b8a9e5e: Remove nested `UUIDsEqual` scans where both lists grow with the data or the code runs on every render. Fix one cross-database lookup bug.
  - **Rubric publish validation could miss advisory parents.** `ValidateRubricTree` looked a raw `parentId` up in a map with normalized keys. On SQL Server (upper-case IDs) the advisory-ancestor walk silently stopped, so a non-advisory criterion under an advisory group was not reported. The map is now a `UUIDMap`.
  - **Per-render getters no longer rescan the entity list.** The Entity form's `FormChromeCandidates`, the Data Explorer's `RecentEntities` / `FavoriteEntities` and the storage admin's `FilteredAccountRows` now read cached or once-built indexes.
  - **Entity lookups by ID** in the ERD, the get-entity-details and list-entities actions, recent-access and the form builder now use the provider's indexed `EntityByID`. The application dialog uses a once-built index.
  - **Other once-built indexes:** tag lookups, permission grantee names, orphaned-conversation owners and flow-editor node moves.
  - `createFakeProvider` (`ng-test-utils`) now implements `EntityByID`, like a real provider.
  - **New helper:** `GroupByUUID(items, getId?)` in `@memberjunction/global` groups items by a UUID in one pass, each group in input order.
  - **Server sites that matched two growing lists:** the user cache (users × user roles), resource-permission deduplication, user/role sync, default-app user applications, scheduled-job statistics, MCP action discovery, REST connector schema introspection and rubric calibration.
  - **Offline tools:** CodeGen relationship sync and CHECK-constraint value lists, CodeGen's related-entity form lookups, and `mj artifacts reclassify`.
  - **Angular screens that scale with the data:** the AI Agent form's linked prompts and actions, the prompt priority matrix, the Testing explorer, the conversations message cache, the Query Browser tree, the Actions overview and categories, the dashboard browser, list-form bulk remove and credentials bulk actions.

  Behaviour is unchanged otherwise, and each site has a test that also passes against the old code.

- Updated dependencies [3b0e8db]
- Updated dependencies [0d81c53]
- Updated dependencies [abf8778]
- Updated dependencies [ddcd666]
- Updated dependencies [622f166]
- Updated dependencies [f555162]
- Updated dependencies [54f6563]
- Updated dependencies [043f418]
- Updated dependencies [1419ba7]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [96d6ec2]
- Updated dependencies [305c429]
- Updated dependencies [a709bb6]
- Updated dependencies [39b35f1]
- Updated dependencies [d17de94]
- Updated dependencies [7ada797]
- Updated dependencies [e97d95c]
- Updated dependencies [ff3097d]
- Updated dependencies [79279f2]
- Updated dependencies [3fbda62]
- Updated dependencies [eaa9455]
- Updated dependencies [ff00d60]
- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [a50948e]
- Updated dependencies [2552b1e]
- Updated dependencies [25bb295]
- Updated dependencies [432cb73]
- Updated dependencies [3080e83]
- Updated dependencies [4c6a28b]
- Updated dependencies [c93c0f8]
- Updated dependencies [6c36fb6]
- Updated dependencies [293c316]
- Updated dependencies [b518dfa]
- Updated dependencies [0eeb89d]
- Updated dependencies [ecf36eb]
- Updated dependencies [52b9fd5]
- Updated dependencies [cc36de5]
- Updated dependencies [9cb815b]
- Updated dependencies [709de1a]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [37891d3]
- Updated dependencies [6ad6434]
- Updated dependencies [155aa45]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1d6e3e8]
- Updated dependencies [de2dc2f]
- Updated dependencies [15a4333]
- Updated dependencies [d2db108]
- Updated dependencies [48f77ea]
- Updated dependencies [dfe40a4]
- Updated dependencies [1da00cb]
- Updated dependencies [d43d86e]
- Updated dependencies [b699a37]
- Updated dependencies [a3539d2]
- Updated dependencies [dde482c]
- Updated dependencies [e8b240f]
- Updated dependencies [db39145]
- Updated dependencies [41274aa]
- Updated dependencies [a4b23b7]
- Updated dependencies [91cba84]
- Updated dependencies [b14c72f]
- Updated dependencies [cc41d33]
- Updated dependencies [281724a]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [c671f85]
- Updated dependencies [49f26d9]
- Updated dependencies [660ef45]
- Updated dependencies [961d529]
- Updated dependencies [5e4205c]
- Updated dependencies [10c2311]
- Updated dependencies [8fd1c46]
- Updated dependencies [5da3ad2]
- Updated dependencies [8f370b3]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [7be1684]
- Updated dependencies [21f9e15]
- Updated dependencies [1090caa]
- Updated dependencies [c8c48e1]
- Updated dependencies [f2248d5]
- Updated dependencies [81aea34]
- Updated dependencies [7384dd6]
- Updated dependencies [6849b00]
- Updated dependencies [67f6c85]
- Updated dependencies [ac9b00b]
- Updated dependencies [eb3a8d3]
- Updated dependencies [5465489]
- Updated dependencies [3bace5a]
- Updated dependencies [88e6902]
- Updated dependencies [953086f]
- Updated dependencies [a9344ad]
- Updated dependencies [e8e6cd6]
- Updated dependencies [142d524]
- Updated dependencies [bb3028a]
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [f4cd5fb]
- Updated dependencies [e1fd4c1]
- Updated dependencies [28fdf22]
- Updated dependencies [4248fb3]
- Updated dependencies [e1dd673]
- Updated dependencies [f3c6161]
- Updated dependencies [01fafc6]
- Updated dependencies [9b8a84e]
- Updated dependencies [35ffb95]
- Updated dependencies [5148534]
- Updated dependencies [d29b5c2]
- Updated dependencies [c261eb8]
- Updated dependencies [59e32e0]
- Updated dependencies [d122a41]
- Updated dependencies [0a7c255]
- Updated dependencies [0adaf76]
- Updated dependencies [0ff7523]
- Updated dependencies [0ff7523]
- Updated dependencies [520bd09]
- Updated dependencies [520bd09]
- Updated dependencies [ce1a5c3]
- Updated dependencies [64b6fa5]
- Updated dependencies [fcf8e1c]
- Updated dependencies [d86bcbc]
- Updated dependencies [307da67]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [af6f892]
- Updated dependencies [a65dfb8]
- Updated dependencies [7110019]
- Updated dependencies [d6b39c4]
- Updated dependencies [5f0baf7]
- Updated dependencies [f65fec7]
- Updated dependencies [513e608]
- Updated dependencies [ef43cf3]
- Updated dependencies [6e6e3f1]
- Updated dependencies [9b5b489]
- Updated dependencies [cb205de]
- Updated dependencies [b44c7cf]
- Updated dependencies [0ab85d7]
- Updated dependencies [0c634ba]
- Updated dependencies [a6f8c1c]
- Updated dependencies [432fe69]
- Updated dependencies [56d7614]
- Updated dependencies [223669e]
- Updated dependencies [683f652]
- Updated dependencies [26c0178]
- Updated dependencies [594f2e0]
- Updated dependencies [914e6ff]
- Updated dependencies [4889fb2]
- Updated dependencies [a8be410]
- Updated dependencies [b87e4ac]
- Updated dependencies [b2441c3]
- Updated dependencies [69e19c5]
- Updated dependencies [7316ac3]
- Updated dependencies [91be34f]
- Updated dependencies [8ef5e86]
- Updated dependencies [596855c]
- Updated dependencies [fdf6669]
- Updated dependencies [4c682c1]
- Updated dependencies [f325baa]
- Updated dependencies [2274f42]
- Updated dependencies [9ce7cf4]
- Updated dependencies [0fb3649]
- Updated dependencies [131f3c4]
- Updated dependencies [861cbf0]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [705ab4e]
- Updated dependencies [a7da50b]
- Updated dependencies [0f04590]
- Updated dependencies [0c68021]
- Updated dependencies [5fed75a]
- Updated dependencies [e51ce8a]
- Updated dependencies [4c0eaec]
- Updated dependencies [bc0503a]
- Updated dependencies [1cb1d52]
- Updated dependencies [96daca8]
- Updated dependencies [aa912ca]
- Updated dependencies [1d43161]
- Updated dependencies [0a75bb2]
- Updated dependencies [f26084f]
- Updated dependencies [08a4cfc]
- Updated dependencies [b09fe34]
- Updated dependencies [db39145]
- Updated dependencies [f48dffc]
- Updated dependencies [41c2c08]
- Updated dependencies [a0db1fb]
- Updated dependencies [96c44bf]
- Updated dependencies [630bb88]
- Updated dependencies [e69634e]
- Updated dependencies [7658d68]
- Updated dependencies [7110019]
- Updated dependencies [f2a4171]
- Updated dependencies [e482249]
- Updated dependencies [37e2f6b]
- Updated dependencies [6779eed]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [6d5c6ad]
- Updated dependencies [29b6ec3]
- Updated dependencies [0b406e8]
- Updated dependencies [1141164]
- Updated dependencies [44faf83]
- Updated dependencies [230cdad]
- Updated dependencies [8992d9d]
- Updated dependencies [17cc774]
- Updated dependencies [dae1d31]
- Updated dependencies [bfd67c6]
- Updated dependencies [8bac4d6]
- Updated dependencies [575bfae]
- Updated dependencies [c018cb9]
- Updated dependencies [80905a1]
- Updated dependencies [c0ebd97]
- Updated dependencies [4c97994]
- Updated dependencies [397ae9a]
- Updated dependencies [7dc604e]
- Updated dependencies [08b3d7b]
- Updated dependencies [40308bf]
- Updated dependencies [f75f559]
- Updated dependencies [20650af]
- Updated dependencies [cf6aee6]
- Updated dependencies [7e72c86]
- Updated dependencies [b545842]
- Updated dependencies [a17a228]
- Updated dependencies [6b08ebf]
- Updated dependencies [4e4c82d]
- Updated dependencies [5fed75a]
- Updated dependencies [ee1f0d9]
- Updated dependencies [ce758af]
- Updated dependencies [db1528d]
- Updated dependencies [a9614be]
- Updated dependencies [89a5b59]
- Updated dependencies [8ec184d]
- Updated dependencies [5a3de97]
- Updated dependencies [0d0ba18]
- Updated dependencies [b6fcb30]
- Updated dependencies [f73e192]
- Updated dependencies [8704df6]
- Updated dependencies [5345e3d]
- Updated dependencies [1ea4085]
- Updated dependencies [975948b]
- Updated dependencies [22c9074]
- Updated dependencies [88b85fc]
- Updated dependencies [373b180]
- Updated dependencies [6b0de38]
- Updated dependencies [aee2d53]
- Updated dependencies [279b93e]
- Updated dependencies [5dc3752]
- Updated dependencies [8420f36]
- Updated dependencies [6c8798b]
- Updated dependencies [f0c78c3]
- Updated dependencies [4ef13d6]
- Updated dependencies [72dd65c]
- Updated dependencies [25f7b82]
- Updated dependencies [8b90b41]
- Updated dependencies [35ed7b5]
- Updated dependencies [d853bf8]
- Updated dependencies [e293b68]
- Updated dependencies [02bb563]
- Updated dependencies [104125c]
- Updated dependencies [7e57b48]
- Updated dependencies [2ceedb4]
- Updated dependencies [7e57b48]
- Updated dependencies [d296edd]
- Updated dependencies [66fd011]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [509d2aa]
- Updated dependencies [68f5c01]
- Updated dependencies [196160a]
- Updated dependencies [e38710c]
- Updated dependencies [663ff80]
- Updated dependencies [afe9eb4]
- Updated dependencies [5513c2a]
- Updated dependencies [90829e3]
- Updated dependencies [1d29837]
- Updated dependencies [14e2a3a]
- Updated dependencies [006a5e7]
- Updated dependencies [ba61c0b]
- Updated dependencies [5986939]
- Updated dependencies [200e634]
- Updated dependencies [801036d]
- Updated dependencies [7408dbb]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [8c120db]
- Updated dependencies [351ba9f]
- Updated dependencies [57096ab]
- Updated dependencies [bea2386]
- Updated dependencies [9a2d7cc]
- Updated dependencies [3ab85f9]
- Updated dependencies [aac148b]
- Updated dependencies [0cc6b08]
- Updated dependencies [a28ce42]
- Updated dependencies [17a4137]
- Updated dependencies [e1942c7]
- Updated dependencies [b4afc13]
- Updated dependencies [2ca8690]
- Updated dependencies [74d44e1]
- Updated dependencies [c7d1170]
- Updated dependencies [79d4f27]
- Updated dependencies [36a3f9e]
- Updated dependencies [539dfe3]
- Updated dependencies [7e57b48]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [d2cb42e]
- Updated dependencies [cbddadb]
- Updated dependencies [60bd774]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [ac18db8]
- Updated dependencies [35da130]
- Updated dependencies [c4645bc]
- Updated dependencies [5b41d48]
- Updated dependencies [bdea87a]
- Updated dependencies [bd83dec]
- Updated dependencies [81c5f3f]
- Updated dependencies [c4a4eb9]
- Updated dependencies [28395e0]
- Updated dependencies [4b9542c]
- Updated dependencies [28c92e0]
- Updated dependencies [5f707d1]
- Updated dependencies [091e7ea]
- Updated dependencies [369e229]
- Updated dependencies [ba00ac7]
- Updated dependencies [8a5d2c0]
- Updated dependencies [3d633ed]
- Updated dependencies [d13cf6b]
- Updated dependencies [aca4317]
- Updated dependencies [d52f9ba]
- Updated dependencies [3204a32]
- Updated dependencies [ec97ad4]
- Updated dependencies [3cb20c0]
- Updated dependencies [0e5a4cd]
- Updated dependencies [d1b1958]
- Updated dependencies [e962151]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [718b01c]
- Updated dependencies [b653746]
- Updated dependencies [7b543fb]
- Updated dependencies [57fea6a]
- Updated dependencies [374b1a4]
- Updated dependencies [2c590b0]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
- Updated dependencies [ced8414]
- Updated dependencies [8389c99]
- Updated dependencies [2854a2e]
- Updated dependencies [03c085c]
- Updated dependencies [28df136]
- Updated dependencies [6b487b8]
- Updated dependencies [b0b2cc9]
- Updated dependencies [dc38250]
- Updated dependencies [fc3da91]
- Updated dependencies [49e0bd8]
  - @memberjunction/generic-database-provider@6.2.0
  - @memberjunction/sqlserver-dataprovider@6.2.0
  - @memberjunction/postgresql-dataprovider@6.2.0
  - @memberjunction/core-entities@6.2.0
  - @memberjunction/ai-prompts@6.2.0
  - @memberjunction/ai@6.2.0
  - @memberjunction/actions-base@6.2.0
  - @memberjunction/aiengine@6.2.0
  - @memberjunction/ai-core-plus@6.2.0
  - @memberjunction/actions@6.2.0
  - @memberjunction/global@6.2.0
  - @memberjunction/core-entities-server@6.2.0
  - @memberjunction/core@6.2.0
  - @memberjunction/ai-provider-bundle@6.2.0
  - @memberjunction/sql-dialect@6.2.0
  - @memberjunction/server-bootstrap-lite@6.2.0
  - @memberjunction/query-processor@6.2.0
  - @memberjunction/config@6.2.0
  - @memberjunction/external-data-source-mongodb@6.2.0
  - @memberjunction/external-data-sources@6.2.0
  - @memberjunction/sql-parser@6.2.0
  - @memberjunction/external-data-source-databricks@6.2.0
  - @memberjunction/external-data-source-mysql@6.2.0
  - @memberjunction/external-data-source-oracle@6.2.0
  - @memberjunction/external-data-source-postgres@6.2.0
  - @memberjunction/external-data-source-snowflake@6.2.0
  - @memberjunction/external-data-source-sqlserver@6.2.0
  - @memberjunction/cli-core@6.2.0

## 6.2.0-edge.8

### Minor Changes

- ac18db8: `spDeleteEntityWithCoreDependencies` now deletes an entity's `GraphEdge` rows (as source or target) and its `GraphEdgeTypeEndpoint` rows, and clears `Conversation.AnchorType`, `AnchorKey`, and `AnchorMetadata` alongside `LinkedEntityID` / `LinkedRecordID` (satisfying `CK_Conversation_AnchorLinkBinding`), so removing an entity that has semantic graph data or anchored conversations no longer fails. The CodeGenLib delete-policy fixture records the new references and `alsoNull` columns. CI's unit-test shards also now fail when a test task fails, instead of reporting `tee`'s exit code.

### Patch Changes

- Updated dependencies [6c36fb6]
- Updated dependencies [9cb815b]
- Updated dependencies [d2db108]
- Updated dependencies [c671f85]
- Updated dependencies [6849b00]
- Updated dependencies [59e32e0]
- Updated dependencies [5f0baf7]
- Updated dependencies [a6f8c1c]
- Updated dependencies [56d7614]
- Updated dependencies [9ce7cf4]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [e69634e]
- Updated dependencies [db1528d]
- Updated dependencies [373b180]
- Updated dependencies [539dfe3]
- Updated dependencies [ac18db8]
  - @memberjunction/core@6.2.0-edge.8
  - @memberjunction/core-entities@6.2.0-edge.8
  - @memberjunction/core-entities-server@6.2.0-edge.8
  - @memberjunction/aiengine@6.2.0-edge.8
  - @memberjunction/server-bootstrap-lite@6.2.0-edge.8
  - @memberjunction/generic-database-provider@6.2.0-edge.8
  - @memberjunction/global@6.2.0-edge.8
  - @memberjunction/postgresql-dataprovider@6.2.0-edge.8
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.8
  - @memberjunction/actions-base@6.2.0-edge.8
  - @memberjunction/actions@6.2.0-edge.8
  - @memberjunction/ai-core-plus@6.2.0-edge.8
  - @memberjunction/ai-prompts@6.2.0-edge.8
  - @memberjunction/external-data-sources@6.2.0-edge.8
  - @memberjunction/external-data-source-databricks@6.2.0-edge.8
  - @memberjunction/external-data-source-mongodb@6.2.0-edge.8
  - @memberjunction/external-data-source-mysql@6.2.0-edge.8
  - @memberjunction/external-data-source-oracle@6.2.0-edge.8
  - @memberjunction/external-data-source-postgres@6.2.0-edge.8
  - @memberjunction/external-data-source-sqlserver@6.2.0-edge.8
  - @memberjunction/external-data-source-snowflake@6.2.0-edge.8
  - @memberjunction/query-processor@6.2.0-edge.8
  - @memberjunction/ai@6.2.0-edge.8
  - @memberjunction/ai-provider-bundle@6.2.0-edge.8
  - @memberjunction/cli-core@6.2.0-edge.8
  - @memberjunction/sql-dialect@6.2.0-edge.8
  - @memberjunction/sql-parser@6.2.0-edge.8
  - @memberjunction/config@6.2.0-edge.8

## 6.2.0-edge.7

### Minor Changes

- 91cba84: CodeGen entity class output: generated validators compare UUID fields with `UUIDsEqual` instead of `===`/`!==` (an emit-time rewrite, so cached validators are fixed too, and a new rule in the check-constraint parser prompt) (#3984); one `Validate*` method per CHECK constraint when two stored validator rows share its source, with a warning naming the dropped rows (#5834); value-list values are escaped in the generated TypeScript union, `z.literal`, doc comments and `describe()` text, so a backslash, quote or backtick no longer breaks the build (#5952). `minor` because the prompt template under `metadata/` changes.
- f53d786: Add an opt-in `EntityDisplayNames` advanced-generation feature that uses an LLM to improve `Entity.DisplayName`.

  **The asymmetry this closes.** `EntityField.DisplayName` has had LLM generation since the FormLayout feature shipped — `fieldCategories[].displayName` is written wherever `EntityField.AutoUpdateDisplayName = 1`. `Entity.DisplayName` had no equivalent: it is set once at entity creation by stripping the schema's configured prefix/suffix off the entity name (`createNewEntityDisplayName`), and never revisited. The `EntityNames` feature does call an LLM, but it sets `Entity.Name` — an identifier — and only for brand-new entities.

  **Scoped to where a model actually helps.** The deterministic `createDisplayName()` already splits underscores, normalizes ALL-CAPS, splits compound words and converts camelCase to spaces, so `CustomerOrder` → `Customer Order` needs no model. What it cannot do is vocabulary: `ACCT_STAT_CD` becomes `Acct Stat Cd` — correctly spaced, still unreadable — because expanding `Acct` requires knowing what it means. A new `AssessDisplayNameOpacity()` heuristic spots those cases (vowel-less tokens, digits welded into tokens, short tokens outside a common-word allowlist) so clean names never reach the LLM. Set the feature's `alwaysGenerate` option to bypass the filter.

  The prompt is given the entity's **field list**, which is usually the strongest evidence for what an abbreviated table name means — `ACCT_STAT_CD` alongside `StatusName`/`IsActive`/`SortOrder` is a status lookup, not accounting statistics.

  **Never overwrites a human.** A new `Entity.AutoUpdateDisplayName` column (BIT NOT NULL DEFAULT 1, mirroring `EntityField.AutoUpdateDisplayName`) gates every write, re-checked in the UPDATE's own WHERE clause. Results the model marks `low` confidence are discarded rather than written, as are empty or over-255-character values. The model must report which abbreviations it expanded, so a questionable expansion can be audited from the log rather than only its result.

  Like other entity-level advanced-generation features this runs for new and modified entities, or across all entities when `forceRegeneration` is enabled — which, with `forceRegeneration.entityWhereClause`, is also how an existing schema gets backfilled.

  Ships **disabled**. Enabling it requires both the feature flag in `mj.config.cjs` and a database that has run the new migration.

- 4b9542c: SQL pipeline redesign. Stored queries are now written in a specified language, the MJ Query language (`guides/MJ_QUERY_LANGUAGE.md`), which is checked when a query is saved and before every render. Queries are rendered, then composed, behind a lexer-based safety gate, with per-request dialects, paging, materialized reads and field-level security applied to the rendered statement. A query's fields, parameters and entities now come from the database server's description of the query and from MJ's template parser, and any saved query can be refreshed on demand with `mj query refresh`, the `Query.RefreshExtraction` remote operation, or "Refresh metadata" in Explorer.

  ### New features

  **SQL parsing and dialects** (`@memberjunction/sql-parser`, `@memberjunction/sql-dialect`). SQL dialects are split into facets, and query-only dialects cover external data sources. `@memberjunction/sql-parser` gains a dialect-aware lexer (`SqlTokens`), `QueryTemplate` (the MJ Query language parser and save-time checks), the tolerant structural parser `SqlDocument` with its analyses, `EditSet` transforms that edit the SQL as written instead of regenerating it, and `StrictFragmentValidator`, the fail-closed screen for caller-supplied SQL fragments. The language includes `<name>.length` (`{% if Codes and Codes.length > 0 %}`) and the inline if (`{{ MaxRows | sqlNumber if MaxRows else 12 }}`), which many stored queries use; any other attribute access is refused.

  **Query metadata in the schema** (`@memberjunction/core-entities`). The schema records what the database server reports about a query's output: `QueryField` gains `SourceEntityFieldID` (linked to the entity field, cleared when that field is deleted), `IsNullable` and `SourceObjectName`, and `DetectionMethod` allows `Database` and `Parser`; `Query` gains `ExtractedSQLHash`, `ExtractionStatus` (`OK`, `Warning`, `Error`, `Skipped`) and `ExtractionMessage`. `MJ: Queries` declares `Parameters`, `Fields` and `Entities` collections, so a query and the child rows it declares save as one graph, and declared rows win over extraction for the same name. Query field nullability and source entity field are part of a query's definition signature.

  **Metadata sync** (`@memberjunction/metadata-sync`). `mj sync push` saves `relatedEntities` groups through a parent's declared collection, in the parent's graph save, and `mj sync pull` writes new records in the `collections` format. The `relatedEntities` file format keeps working.

  **Extraction on save** (`@memberjunction/core-entities-server`, `@memberjunction/server`). Saving a new or edited query extracts its metadata from the database server's description of the query (the base render and one render per `{% if %}` branch) and from MJ's template parser: output fields with exact types, nullability and their source entity field, parameters with composition pass-throughs, the entities it reads (`DetectionMethod` `Parser` on parameters and entity links), and its dependencies. Facts are corrected on every row; authored annotations (descriptions, a `Manual` parameter's type, default, sample and filters) are kept. Doc comments (`{# @param / @field #}`, trailing `--:`) count as authored, and an authored parameter the SQL no longer uses is kept and flagged. `UsesTemplate` comes from the lexer, and `ExtractedSQLHash`, `ExtractionStatus` and `ExtractionMessage` record each run: external-data-source queries are `Skipped`, and a describe failure is an `Error` that keeps the stored rows. The derived rows are written as the system user, and the LLM only fills empty descriptions after the save commits (skipped with `SkipEntityAIActions`). `MJQueryEntityServer.ExtractionOverride` (`Auto` / `Skip` / `Force`) controls extraction per save, and `SkipEmbeddings` is honoured. A query that reads a table named by a template parameter (the External Change Detection queries) keeps its declared fields instead of describing a sample table.

  **Refresh without changing SQL** (`@memberjunction/core-entities-server`, `@memberjunction/cli`, `@memberjunction/codegen-lib`). `QueryExtractionService` (`RefreshQuery`, `RefreshQueries` by ID, name or full path, category path, entity read, or all) runs the same extraction a save runs: one transaction per query, the queries a composition depends on first, a dry run that reports the changes without writing, and an optional LLM description pass. Each query gets a report: its outcome, the child rows added, updated and removed, flagged parameters and the run's diagnostics. The entry points are the `Query.RefreshExtraction` remote operation (long-running with progress; API keys need the new `query:refresh` scope), `mj query refresh [--id|--name|--category|--entity|--all] [--dry-run] [--with-ai] [--format text|json]`, and a CodeGen pass that re-binds the queries reading an entity whose fields were added, dropped or changed type. That pass records a query the change broke as an `Error` with the server's message, and warns when a query authorized by its role list gains a field-restricted column.

  **Explorer** (`@memberjunction/ng-core-entity-forms`, `@memberjunction/ng-query-viewer`, `@memberjunction/ng-dashboards`, `@memberjunction/ng-artifacts`, `@memberjunction/ng-code-editor`). The query form saves the query with its parameters, fields and entity links as one graph save; a refused save lists each finding with its rule code, line, column and fix, and marks it in the SQL editor (`<mj-code-editor>` gains `SetDiagnosticMarkers` and `RevealPosition`). The form shows the extraction status and message, and its field and parameter grids show how each row was detected, nullability and the source entity field (as a link) or server-reported object; facts are read-only and annotations editable. "Refresh metadata" in the form and in the Query Browser (the selected query, a category, or all) always runs a dry run first, shows live progress and a per-query report with change counts and a drill-in, then applies on request; a user setting skips the dry run for single-query refreshes. The save-query dialog, the data artifact's "update query" and the Query Browser editor show the server's findings instead of a generic failure; findings travel as text lines read with `ParseQuerySaveMessage` / `ParseQueryDiagnostics`.

  ### Improvements
  - **Shipped queries declare their metadata** (`metadata/queries`). Every shipped query declares its parameters and output fields, with field facts taken from the database server's description; primary keys reuse the IDs earlier releases gave the rows. `GetAgentRunTree` filters its parameters, the composition demo names its targets by full path, and 17 shipped queries gain PostgreSQL variants.
  - **External Change Detection queries take server-set values** (`@memberjunction/external-change-detection`). Every value is a server-set parameter, identifiers are quoted with `sqlIdentifier`, and `ChangeDetector` passes them as `ServerParameters`.
  - **Extraction reads the database, not the cache** (`@memberjunction/core-entities-server`). A query's stored child rows are read from the database on the save's transaction, so a dialect variant saved in the same push no longer overwrites them, and extraction uses the saving provider's platform.
  - **Materialized reads bind typed, named parameters** (`@memberjunction/generic-database-provider`), typed from the snapshot table's columns, so the database can use its indexes. Rows are unchanged.
  - **Paging and materialization edit the SQL as written** (`@memberjunction/generic-database-provider`, `@memberjunction/materialization`, `@memberjunction/codegen-lib`). Row caps, ORDER BY removal and CTE hoisting no longer regenerate the statement, so `CountSQL`, the persisted materialization `BroadSQL` and `StripTopLevelOrderBy` output keep the author's text; a `WITH`-headed source no longer lands inside a derived table, and a dependency's ORDER BY under TOP is kept.
  - **Engines coalesce remote reloads** (`@memberjunction/core`). When a burst of remote cache invalidations arrives without row data, a `BaseEngine` config reloads at most twice (one reload in flight plus one trailing reload) instead of once per event; invalidations that carry row data are still applied in place.
  - **Engines space out repeated reloads** (`@memberjunction/core`). When a stream of remote or peer changes keeps a `BaseEngine` config reloading, the next reload now starts at least `BaseEngine.ExternalChangeFollowUpDelayMs` (default 1 s) after the previous one ended, and every change that arrives meanwhile shares it. A steady stream costs about one reload per second instead of reloads back to back, each reading the whole table; the first reload after a quiet second still starts at once.
  - **The testing CLI starts engines the same way on PostgreSQL and SQL Server** (`@memberjunction/testing-cli`), so engines bind to the direct provider on both platforms.

  ### Bug fixes
  - **Query child rows past 1,000 are reconciled** (`@memberjunction/core-entities-server`, `@memberjunction/server`). Extraction, refresh, the CodeGen re-bind and the query resolvers read a query's stored rows without the entity's default row cap, so a query with more than 1,000 stale fields is cleaned up in one save and `mj query refresh --all` sees every query.
  - **`CreateQueryExtended` with `AutoResolveCollision` gives every concurrent request its own query** (#6007), and its existence checks read the database uncached. `CreateQueryExtended` / `UpdateQueryExtended` return every column of the child rows.
  - **Composed queries render correctly in cases that failed before**: doubled quotes in composed string arguments, `NaN` from untyped arithmetic, a query starting with `;`, and a caller's `null` reaching a composing query's template (`default(…)` now applies).
  - **Extraction fixes**: a refresh reports and writes a field whose nullability changed between unknown and known; an outer parameter read only by an arithmetic composition argument takes the number type of the parameter it feeds; describe renders give untyped and array parameters numeric samples; describing a statement with a leading or trailing `;` works on PostgreSQL; `MJQueryEntityServer` saved through a network provider leaves extraction to the server; doc-comment continuation lines lose their alignment spaces.
  - **Multiple row-level security filters are grouped in parentheses** (#4078) by `EntityInfo.GetUserRowLevelSecurityWhereClause`, so an `OR` between two filters no longer escapes the surrounding condition.
  - **The legacy extractors stop reporting phantom tables**: `ExtractTableRefs` / `Parse().Tables` no longer return CTE names, read nothing from comments or string literals, and no longer invent a `dbo` schema on PostgreSQL; `ExtractSelectColumns` / `ExtractColumnRefs` return results for SQL node-sql-parser rejects; `ExtractCTEs` returns each CTE's exact source text.

  ### Upgrade Notes

  **Run a query refresh after upgrading.** Two migrations apply on `mj migrate` (`Query_Extraction_Metadata` and `Query_Child_Detection_Methods`). After migrating, refresh every saved query so its fields, parameters, entities and extraction columns are established from its SQL and the database server:

  ```bash
  mj query refresh --all --dry-run   # review: writes nothing
  mj query refresh --all             # apply
  ```

  - The dry run lists each query as would-refresh or unchanged, with the field, parameter and entity rows it would add, update or remove, and its diagnostics. `--verbose` also lists unchanged queries; `--format json` gives a machine-readable report.
  - Expect most queries to show corrected field facts: exact types where a placeholder such as `decimal(18,2)` was stored, nullability, a linked source entity field, missing columns added, and columns collected from inside a CTE removed. Field descriptions and other authored values are kept.
  - The real run writes those rows and sets each query's `ExtractionStatus` (`OK`, `Warning`, `Error` or `Skipped`) and `ExtractionMessage`. It never changes a query's SQL. A dry run afterwards should report every query unchanged.
  - `mj query refresh` runs in process as the system user. A refresh started from Explorer or the `Query.RefreshExtraction` remote operation needs Update on `MJ: Queries`, Create/Update/Delete on `MJ: Query Fields`, `MJ: Query Parameters`, `MJ: Query Entities` and `MJ: Query Dependencies`, and read access to the entities the queries read; queries the caller may not refresh are reported as not permitted and left alone. The command exits non-zero when a query fails, or when a query named with `--id` or `--name` cannot be refreshed.
  - Client query caches miss once after the upgrade, because a query's definition signature now includes its field facts.

  **Saved queries with a template tag inside quotes stop running until they are fixed.** A saved query that writes a value tag inside a SQL string literal, such as `WHERE Region = '{{ Region }}'`, or inside a quoted identifier, such as `SELECT [{{ Col }}]` (`"{{ Col }}"` on PostgreSQL, backticks on MySQL and Databricks), is now refused on every run, not only when its SQL is saved: the value is pasted between the quotes without escaping, so a value containing the closing quote can change the statement. The refusal names the query, each tag's parameter, line and column, and the fix; a query with both kinds gets one message covering both. To find them, run `mj query refresh --all --dry-run`: they are listed as `Error` (`MJQ_TAG_IN_STRING_LITERAL` or `MJQ_TAG_IN_QUOTED_IDENTIFIER`). The fix is one line per tag. For a string literal, replace `'{{ Region }}'` with `{{ Region | sqlString }}` and drop the surrounding quotes (`sqlString` adds the quotes and escapes the value); use `sqlLikeContains` for `'%{{ x }}%'`, and `sqlNumber`, `sqlDate` or `sqlBoolean` when the value is not text. For a quoted identifier, replace `[{{ Col }}]` with `{{ Col | sqlIdentifier }}` and drop the brackets or quotes (`sqlIdentifier` quotes the name for the database and accepts only letters, digits and underscores). A caller who may not run the query still gets the not-found message.

  **Saved queries to review after the refresh.** These kinds of existing queries may report `Warning` or `Error`. Unless noted, they keep running as before, but a save that changes their SQL is refused until it is fixed; the message names the rule and the fix (`guides/MJ_QUERY_LANGUAGE.md` lists every rule, and which ones also stop a run).
  - A query that composes another query and relies on a same-named parameter flowing into it without passing it: `Warning` (`MJQ_COMPOSITION_IMPLICIT_ARGUMENT`), **and its results change** (see below).
  - A template tag inside a string literal (`'{{ x }}'`) or a quoted identifier (`[{{ x }}]`): **refused at run time** (see above).
  - A string, array or date value written into the SQL without an MJ SQL filter (`sqlString`, `sqlIn`, `sqlDate`, …), unless the parameter is server-set.
  - A composition reference whose category path is partial or wrong, or a composition outside a FROM / JOIN table position.
  - Two output columns with the same name (compared case-insensitively).
  - Arithmetic inside `{{ }}`, a non-literal `default(…)`, or a filter that does not match the parameter's type.
  - Template syntax outside the language: macros, includes, function calls, an unknown filter or `Context.*` token, member access other than `.length`, or a composition reference that names no existing query: **refused at run time**, because the template is checked before it is rendered. The dry run shows these as `Error`.
  - A query that writes, runs more than one statement, starts with `SET` / `DECLARE`, or calls a function the dialect forbids: **refused at run time** as well as at save.
  - A query whose SQL no longer runs against the current schema (a dropped or renamed column): `Error`, with the database server's message; its stored rows are kept.
  - A query against an external data source: `Skipped` (it is not described).

  **Behaviour changes.**
  - **Composition arguments must be listed explicitly.** A composed query only receives the arguments written in its reference, as in `{{query:"Path/Name(StartDate=StartDate)"}}`. An inner parameter that is not passed is absent (its `{% if %}` blocks are false), even when the outer query has a parameter of the same name. Before, same-named values could flow in by accident. A query that relied on that now returns the inner query's unfiltered rows; add the arguments to its reference. An unpassed _required_ parameter is an error, and a composed query's required parameters are now checked at run time.
  - **Composition lookup needs the category path.** The name-only fallback is gone. A new or edited query must give the full path; at run time an existing query whose partial path matches exactly one query still runs, and a warning is logged.
  - **New save-time refusals.** A new or edited query that breaks a rule of the MJ Query language, writes, or repeats an output column name is not saved: `Save()` fails, and `CreateQueryExtended` / `UpdateQueryExtended` return `Success: false` with each finding (rule code, line, column, fix). Agents and tools that create queries must handle the refusal. Existing queries keep running unless they use syntax outside the language (listed above); the refresh reports them.
  - **`.length` and the inline if are supported.** `{% if Codes and Codes.length > 0 %}` and `{{ X | sqlNumber if X else 12 }}` keep working; no other member access is allowed.
  - **Field-level security applies to queries.** A query is checked against the running user's field permissions on the rendered statement. When the query names a field the user may not read, the run is refused with the same message as a query that does not exist (`Query 'X' does not exist or you do not have permission to run it.`), so code that matched the old "Denied entities" text must change. A restricted field reached only through `SELECT *` or `alias.*` is dropped from that user's results instead of refusing the query, so result columns can differ per user. Queries authorized through Query Permissions (definer's rights) are unchanged. The Explorer grid builds its columns from the result, so a dropped column never appears.
  - **Extraction no longer overwrites what people wrote.** A parameter's authored type, required flag, default, sample and description are kept, and `DetectionMethod` is no longer forced to `AI`. Field facts (name, order, type, nullability, source, computed flag) follow the database server, and `SourceFieldName` is always the real entity field name, never the output alias. The LLM writes descriptions only, after the save commits, so descriptions are not yet present in the `CreateQueryExtended` result.
  - **`UsesTemplate` is a fact about the SQL.** A failed extraction no longer sets it to `false`, and a query with template syntax is rendered whatever the stored flag says.
  - **Rendering uses the request's dialect.** Template filters follow the provider that runs the query, not a process-wide platform, so one process can serve SQL Server and PostgreSQL providers.
  - **Composed SQL text differs.** `RenderedSQL`, `RenderResult.FinalSQL` and the paging `CountSQL` keep the same columns and rows but may differ in CTE names and whitespace, and a branch not taken emits no CTE. In `RenderResult.Trace`, `AfterComposition` and `AfterTemplates` both hold the assembled SQL, because templates are now rendered before composition. CodeGen may rewrite persisted `BroadSQL` text on its next run.
  - **The query form saves child rows with the query.** In Explorer, adding a parameter or field is saved when the query is saved, not immediately.
  - **Legacy extractor results change** as listed under Bug fixes: callers that subtracted CTE names keep working, code that expected them, or compared `SchemaName` with `'dbo'` to mean "unqualified", should be checked. `ExtractTemplateExpressions`, `ExtractCompositionRefs` and `ExtractParameterInfo` no longer report tags written inside SQL comments; `Tokenize` is unchanged.

  **Deprecations.** These keep working, unchanged, through 6.x and are removed no earlier than 7.0. Each JSDoc names its replacement.
  - `SQLParser` (`@memberjunction/sql-parser`), static and instance members: read SQL with `SqlDocument.Parse(sql, dialect)` (`TableReferences()`, `ColumnReferences()`, `OutputItems()`, `CTEs()`, `TopLevelOrderBy()`, `RowCaps()`, `StatementKinds()`, `HasStackedStatements()`), read templates with `QueryTemplate.Parse(sql, dialect)` (`Parameters()`, `CompositionReferences()`, its nodes), and change SQL with `EditSet` and the transforms (`StripOrderBy`, `SetRowCap`, `ReplaceSelectList`, `AppendTail`, `HoistCTEs`, `RenameCTE`, `WrapAsDerivedTable`). `Astify`, `ParseSQL`, `SqlifyAST`, `WalkAST` and the node-sql-parser AST stay for callers that walk that tree.
  - `SQLParser.HasWriteStatement` must not be used to decide whether SQL is safe to run (it returns false when it cannot parse). Use `IsReadOnlyQuery`, `SqlDocument.IsReadOnly()`, or `StrictFragmentValidator.ValidateReadOnlyStatement` for untrusted SQL.
  - `LexSQL`, `SignificantTokens`, `IsKeyword` → `SqlTokens.Lex(sql, dialect)`; `SplitLeadingCTEs` → `SqlDocument.CTEs()` or `HoistCTEs`; `AnalyzePagingShape` → `SqlDocument` analyses and the transforms; `AnalyzeTopLevelOrderBy`, `HasTopLevelOrderBy`, `ExtractOrderBy`, `FindOrderByStatement`, `IsOrderByLegalInCTE` → `SqlDocument.TopLevelOrderBy()` and `StripOrderBy`; `ParseToIR` / `RenderIR` → `QueryTemplate` and `EditSet`; `CheckAggregateExpression` → `StrictFragmentValidator.ValidateAggregateExpression`. `IsReadOnlyQuery` is not deprecated.
  - `SQLParserDialect` (`@memberjunction/sql-dialect`) → `ParserDialect` or a `QueryDialect`.
  - `RunQuerySQLFilterManager.SetPlatform` (`@memberjunction/core`): a render for a known provider passes its dialect instead.
  - `RunExtractionPipeline` (`@memberjunction/core-entities-server`): saves now extract with `ComputeQueryExtraction` and `WriteExtractedChildRows`.
  - `ClientClauseScreen.AstContainsWriteNode` → `StrictFragmentValidator.ValidateReadOnlyStatement`; `QueryPagingEngine.StripTopClause` → `SqlDocument.RowCaps()` and an `EditSet`; the `isPostgres` option of `buildMaterializedReadQuery` → pass the dialect (`@memberjunction/generic-database-provider`).

  **Security.** This release closes several ways a saved query, a query specification or caller-supplied SQL could get past the read-only check, and makes it fail closed: every query path now runs the same lexer-based check on the rendered statement, and writes and forbidden function calls are refused when a query is saved. Template values that were written into shipped queries without escaping are now filtered or server-set. Field-level security is enforced on query results, and the refresh service and the Explorer query views show nothing about fields or entities a user may not read. Deployments should upgrade; no configuration is needed beyond the refresh above.

### Patch Changes

- 971e7de: CodeGen looks up, and creates when absent, a new entity's schema application on every new entity instead of only the schema's first, so one failed create no longer leaves the schema without an application (#4034). When the application is created late, the schema's entities that are in no application are linked to it.
- 8e10354: CodeGen no longer emits a SQL Server foreign-key index on an unbounded (`NVARCHAR(MAX)`) column or one wider than 1,700 bytes; it writes an "FK INDEX SKIPPED" comment naming the column instead (#5985). PostgreSQL output is unchanged.
- 3db39aa: CodeGen: one default advanced-generation feature list shared by the config schema and `DEFAULT_CODEGEN_CONFIG`, without the feature names no code reads (`DefaultInViewFields`, `EntityFieldDescriptions`, `FormTabs`); a warning for each configured feature name CodeGen does not know (#5822). Smart-field identification now logs when the AI picks an entity's name field or when no field wins, and warns once per run with the number of entities skipped while the AI credential circuit was open (part of #3608).
- f938b65: CodeGen keeps more of its metadata in step with the database and with what it was told:
  - A layered entity's outer view is refreshed before its CRUD procedures are generated, so they compile against current columns (#4927).
  - IS-A child views select a parent's persisted computed columns, which can then serve as the child's name field (#5899); an out-of-scope IS-A child whose view is missing a parent column gets a warning (#4821).
  - Field category settings are merged instead of replaced, and blank categories are filled on a forced advanced-generation run (#5369, #4831).
  - Relationship metadata: pinned foreign keys are not overwritten by LLM suggestions, the relationship insert guard uses the natural key so replayed SQL is safe, and stale relationships are reported each run and removed when `cleanupStaleRelationships` is on; a relationship that joins on a non-key parent column is never treated as stale (#3160, #4053, #2071).
  - A soft primary key removed from `additionalSchemaInfo` is retracted (#2568).
  - Value lists: long values no longer truncate their code, a value containing an apostrophe no longer breaks the insert, and a list with no values is reported (#2577, #3986).
  - Scope: cleanup no longer deletes or keeps the wrong generated files when schemas are included or excluded, empty core passes are skipped, the CRUD validator uses the run's scope, and an `includeSchemas` entry that matches no schema fails the run (#3384).
  - The SQL output log's EntityField inserts get a regression test (#3158). The stale view binding in #4770 is fixed by the live view refresh that landed in #6067; its extra geo columns come from the app's migrations lagging its metadata, not from CodeGen (#4770).

- 9ec7306: CodeGen's Flyway conversion now replaces a schema name with its placeholder only where the schema name stands alone (`[__mj].`, `__mj.`, `'sys,__mj'`). Names that merely start with it stay literal: `__mj_` system columns such as `__mj_Latitude_BillToAddressID`, view aliases such as `__mj_rgc`, and Open App schemas such as `__mj_BizAppsCommon`. Before, those were rewritten to `${mjSchema}_…` / `${flyway:defaultSchema}_…` and resolved correctly only on a host whose core schema is `__mj` (#5563). The substitution is now the public `SQLLogging.ApplySchemaPlaceholders()`.
- d6b39c4: Enhance `BaseRemotableOperation` with transport context (`requestOrigin`, `clientIp`, `sessionId`, `apiKeyHash`), 3-arg `Authorize(input, user, context)`, 4-arg CodeGen `InternalExecute`, structured `RemoteOperationError`, end-to-end `ContractFingerprint` validation, and opt-in Agent/MCP tool discovery; extend `ServerExtensionServiceRegistry` and `MagicLinkService` with programmatic invite management (`RedirectUrl` with RS256 binding, `SendEmail` control, `RevokeInvite`, `UpdateInviteExpiry`, `VerifySessionToken`) and host runtime services (`CreateIsolatedProvider`, `GetSystemUser`, `ResolvePrincipal`).
- 40308bf: A long PostgreSQL CodeGen run survives its own infrastructure. `pg_get_expr()` is wrapped so a relation dropped mid-render no longer aborts the catalog view (`fnSafePGGetExpr`); the metadata-sync routines create their working tables once per session and TRUNCATE them (no DROP + CREATE), so a reused pooled connection never hits a stale cached plan ("could not open relation with OID"); and one idle-socket reset no longer kills the run. Advanced generation's LLM calls get a per-call ceiling, a consecutive-stall circuit that stops asking a failing provider, and an optional per-run USD cap (off by default).
- 7b543fb: Test-only: complete the fs mock in the embedded-record CodeGen suite so it passes under coverage, pin that `--no-ai` CodeGen runs still load persisted CHECK-constraint validators, share one history-recorder mock factory across the Open App orchestrator suites, and cover the field-level-security startup sweep.
- Updated dependencies [54f6563]
- Updated dependencies [1419ba7]
- Updated dependencies [305c429]
- Updated dependencies [c93c0f8]
- Updated dependencies [ecf36eb]
- Updated dependencies [e8b240f]
- Updated dependencies [91cba84]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [8f370b3]
- Updated dependencies [c8c48e1]
- Updated dependencies [3bace5a]
- Updated dependencies [953086f]
- Updated dependencies [f4cd5fb]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [f65fec7]
- Updated dependencies [0fb3649]
- Updated dependencies [4c0eaec]
- Updated dependencies [bc0503a]
- Updated dependencies [6779eed]
- Updated dependencies [0b406e8]
- Updated dependencies [8992d9d]
- Updated dependencies [c018cb9]
- Updated dependencies [397ae9a]
- Updated dependencies [40308bf]
- Updated dependencies [cf6aee6]
- Updated dependencies [89a5b59]
- Updated dependencies [6b0de38]
- Updated dependencies [4ef13d6]
- Updated dependencies [8b90b41]
- Updated dependencies [509d2aa]
- Updated dependencies [9a2d7cc]
- Updated dependencies [36a3f9e]
- Updated dependencies [bd83dec]
- Updated dependencies [81c5f3f]
- Updated dependencies [c4a4eb9]
- Updated dependencies [28395e0]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [aca4317]
- Updated dependencies [7b543fb]
- Updated dependencies [b0b2cc9]
  - @memberjunction/actions@6.2.0-edge.7
  - @memberjunction/actions-base@6.2.0-edge.7
  - @memberjunction/ai-core-plus@6.2.0-edge.7
  - @memberjunction/global@6.2.0-edge.7
  - @memberjunction/core-entities-server@6.2.0-edge.7
  - @memberjunction/ai@6.2.0-edge.7
  - @memberjunction/aiengine@6.2.0-edge.7
  - @memberjunction/core-entities@6.2.0-edge.7
  - @memberjunction/generic-database-provider@6.2.0-edge.7
  - @memberjunction/core@6.2.0-edge.7
  - @memberjunction/ai-prompts@6.2.0-edge.7
  - @memberjunction/server-bootstrap-lite@6.2.0-edge.7
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.7
  - @memberjunction/postgresql-dataprovider@6.2.0-edge.7
  - @memberjunction/ai-provider-bundle@6.2.0-edge.7
  - @memberjunction/sql-parser@6.2.0-edge.7
  - @memberjunction/external-data-source-databricks@6.2.0-edge.7
  - @memberjunction/external-data-source-mysql@6.2.0-edge.7
  - @memberjunction/external-data-source-oracle@6.2.0-edge.7
  - @memberjunction/external-data-source-postgres@6.2.0-edge.7
  - @memberjunction/external-data-source-snowflake@6.2.0-edge.7
  - @memberjunction/external-data-source-sqlserver@6.2.0-edge.7
  - @memberjunction/external-data-sources@6.2.0-edge.7
  - @memberjunction/query-processor@6.2.0-edge.7
  - @memberjunction/sql-dialect@6.2.0-edge.7
  - @memberjunction/cli-core@6.2.0-edge.7
  - @memberjunction/external-data-source-mongodb@6.2.0-edge.7
  - @memberjunction/config@6.2.0-edge.7

## 6.2.0-edge.6

### Minor Changes

- cc36de5: Add Alternate Base Views (MJ Canon Layer 1): allow entities to register governed SQL views (`MJ: Entity Alternate Base Views`) that maintain 100% column parity with the canonical `BaseView` while returning curated row subsets (such as `Active` members or `Open` orders), with full support across `RunView`, `RunViews`, `BaseEngine`, `LocalCacheManager`, `CodeGen` column-parity validation, `QueryEntity.AlternateBaseViewID` lineage extraction, `QueryGen`, `Lists`, `DataContext`, `GetEntityDetails`, and `MJExplorer` Data Explorer / Entity Viewer.
- 6770aad: CodeGen keeps EntityField metadata in step with the views and procedures it regenerates, and fails the run when a step fails instead of reporting success.
  - Custom and layered base views are refreshed live, inner view first, before fields are synced; orphaned EntityField rows are pruned across every entity once per run, and the Sequence renumber no longer collides on them (#4050, #4336, #4737, #5976, #6028).
  - Self-referencing keys that still have `Root*` fields or a `GetRootID` function keep their hierarchy after the 6.1 opt-in change (#5976).
  - IS-A child entities keep the foreign-key metadata of inherited fields (#4569).
  - Stale create/update/delete procedures are found by comparing them with what CodeGen generates (#3343); expression column defaults no longer produce procedures that fail to compile (#4000).
  - `spDeleteEntityWithCoreDependencies` handles every reference to an entity from a checked-in policy and runs in one transaction (#3546).
  - The runtime schema update path resolves `additionalSchemaInfo` from the config file's folder and fails when CodeGen creates no entity for a table (#5858).
  - Batch, script and step failures are collected and the run exits non-zero listing all of them.

### Patch Changes

- c0ebd70: CodeGen: the IS-A parent-field sync now marks a child entity as modified whenever it inserts, updates or removes one of the child's virtual `EntityField` rows, so the child's entity subclass, zod schema and GraphQL types are regenerated in the same run instead of staying stale until a `--skipdb` pass (#5961).
- ea1a2fb: CodeGen: the IS-A parent-field sync now honours the compiled `includeSchemas`/`excludeSchemas` scope, so an Open App publisher run no longer processes sibling apps' IS-A children or writes their `EntityField` INSERTs into its own migration capture, and the IS-A `EntityField` INSERT it does emit is wrapped in the same existence guard as the schema-field inserts so a replayed capture is idempotent (#4879).
- f7d5ab5: Ten small fixes:
  - Vector indexing treats field names with `pin`, `otp`, `passcode` or `biometric` as sensitive (#5670).
  - `DropboxFileStorage.ListObjects` no longer makes an extra account call or logs the account email on every listing (#4440).
  - The folder dialog's "Everyone" hint says a shared folder can't be made private again (#4817), and a stray indent is fixed (#4818).
  - The entity save inconsistency warning is saved to the error log with a code that fits the column, and a failed save logs why (#6024).
  - The SQL converter's jsonb guard compares an unquoted schema name in lower case, matching how PostgreSQL stores it (#5864).
  - CodeGen's built-in feature defaults enable form-layout generation under the name the code checks (#5827), and the validator count no longer counts duplicates (#4376).
  - `mj sync push` honors `sqlLogging.variableBatchThreshold`, default 200, as watch already did (#5556).

- 0c8adca: CodeGen no longer treats an entity's own primary key as its hierarchy parent. FK auto-detection can mark a `<prefix>_key` primary key as referencing its own table; the recursive root-id view CodeGen then generated joined the key to itself and failed to compile ("column reference is ambiguous"), taking the base view and its CRUD routines with it.
- a8bda68: PostgreSQL full-text search no longer requires a SQL-Server-only precondition: the primary-key index lookup that only SQL Server's `CREATE FULLTEXT INDEX … KEY INDEX` uses now runs only on providers that declare they need it, so a PostgreSQL entity without a primary-key constraint gets its full-text objects. The full-text write-back's error now names the entity and field, says why the user cache was empty, and guards the cache array rather than its element.
- 74a3420: On PostgreSQL, enabling full-text search for an entity now creates its search objects, and no longer fails the CodeGen run.
  - **The DDL runs.** The PostgreSQL phased executor had no full-text phase, so the generated search
    function and index were written to a file and never created. A full-text phase now runs between
    CRUD and view permissions. It must follow the view, because the search function returns rows of
    the base view.
  - **A missing function no longer fails the run.** The permissions phase granted `EXECUTE` on the
    search function even when it did not exist, and PostgreSQL's `42883` failed the whole run, not
    one entity. Each grant is now guarded by a `pg_proc` existence check and raises a `NOTICE` when
    the function is absent.
  - **The stored name matches the function.** `Entity.FullTextSearchFunction` was written back as
    `fnSearch<CodeName>`, the SQL Server name, while PostgreSQL creates `fn_search_<base_table>`. The
    provider now supplies the name, and a stored name that differs is corrected on the next run.
    SQL Server is unaffected.

- db4e210: - `@memberjunction/ng-base-forms`:
  - Extract declarative `[mjRecordLink]` directive (`MjRecordLinkDirective`), `<mj-record-link>` component (`MjRecordLinkComponent`), and body-mounted singleton `MjRecordPreviewPopoverService` so any custom form header, `BaseFormPanel`, or dashboard widget can attach hover-intent record previews, inline Quick Edit with live propagation to virtual display fields, standard/polymorphic FK resolution, and `FormNavigationEvent` navigation. Refactor `<mj-form-field>` and `<mj-record-links>` to share the same DRY infrastructure.
  - Upgrade `<mj-record-preview-popover>` (`MjRecordPreviewPopoverComponent`) with an Option A header micro-cluster (Copy ID pill, `[✎]` Quick Edit, `[↗]` New Tab), clickable record title (`Record →`), auto-spanning wide fields (`grid-column: 1 / -1`), contextual `Cancel`/`Save` footer only in edit mode, cancellable `BeforeQuickEditSave` / `AfterQuickEditSaved` events, and 3-tier `@RegisterClass(MjRecordPreviewPopoverComponent, ...)` / `ClassFactory` runtime specialization (`ResolveRecordPreviewPopoverType`).
  - Add one-click Quick Unlink for nullable outgoing foreign keys inside `<mj-record-links>`.
  - `@memberjunction/ng-ui-components`:
    - Add general-purpose, zero-domain-knowledge `<mj-burst-cluster-strip>` (`MJBurstClusterStripComponent`) for irregular time-series event streams with generic `[Items]` or raw `[Data]` + `[FieldMap]` binding, configurable grouping & resolution (`Resolution`: `'auto' | 'session' | 'day' | 'week' | 'month' | 'quarter' | 'year'`, `CoalesceStrategy`: `'adaptive-era' | 'merge-closest'`, `SessionGapHours`, `GroupSameCalendarDay`, `MaxClusters`, `EraZoomThreshold`), semantic Click-to-Zoom on multi-year era cards, rich imperative methods, and cancellable `Before*` / `After*` events.
  - `@memberjunction/ng-record-changes`:
    - Consume `<mj-burst-cluster-strip>` from `@memberjunction/ng-ui-components` to replace the linear 12-bucket spark-bar chart with a **Burst-Aware Cluster Strip (Time-Gap Compression)** with multi-year adaptive era zoom and click-to-filter session cards.
    - Add a Cross-Version Diff Comparison workbench (`vA ↔ vB`) to `<mj-record-changes>`, allowing users to compare any two historical snapshots or compare a historical snapshot against the live record state.
  - `@memberjunction/codegen-lib`: Prevent foreign keys, polymorphic `RecordID` columns (`EntityIDFieldName` set or `*RecordID`/`*RecordPrimaryKey` naming), and columns on tables with an `MJ: Entities` FK from being auto-selected as `IsNameField`.
  - `@memberjunction/ng-explorer-core` & `@memberjunction/ng-explorer-app`: Fix infinite loading screen hang when navigating to an invalid or unmatched URL by handling `NavigationError` / `NavigationCancel` in `ShellComponent.ngOnInit` and falling back to the active workspace tab or landing app when a deep link fails to resolve.
- Updated dependencies [622f166]
- Updated dependencies [4c6a28b]
- Updated dependencies [cc36de5]
- Updated dependencies [709de1a]
- Updated dependencies [d43d86e]
- Updated dependencies [cc41d33]
- Updated dependencies [281724a]
- Updated dependencies [1090caa]
- Updated dependencies [f2248d5]
- Updated dependencies [e8e6cd6]
- Updated dependencies [142d524]
- Updated dependencies [0ff7523]
- Updated dependencies [0ff7523]
- Updated dependencies [a65dfb8]
- Updated dependencies [cb205de]
- Updated dependencies [914e6ff]
- Updated dependencies [f26084f]
- Updated dependencies [96c44bf]
- Updated dependencies [1141164]
- Updated dependencies [dae1d31]
- Updated dependencies [4c97994]
- Updated dependencies [f75f559]
- Updated dependencies [8ec184d]
- Updated dependencies [d296edd]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [68f5c01]
- Updated dependencies [663ff80]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [c4645bc]
- Updated dependencies [5b41d48]
- Updated dependencies [718b01c]
- Updated dependencies [374b1a4]
- Updated dependencies [ced8414]
  - @memberjunction/ai-core-plus@6.2.0-edge.6
  - @memberjunction/actions-base@6.2.0-edge.6
  - @memberjunction/ai@6.2.0-edge.6
  - @memberjunction/aiengine@6.2.0-edge.6
  - @memberjunction/core-entities@6.2.0-edge.6
  - @memberjunction/core@6.2.0-edge.6
  - @memberjunction/core-entities-server@6.2.0-edge.6
  - @memberjunction/generic-database-provider@6.2.0-edge.6
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.6
  - @memberjunction/sql-dialect@6.2.0-edge.6
  - @memberjunction/global@6.2.0-edge.6
  - @memberjunction/server-bootstrap-lite@6.2.0-edge.6
  - @memberjunction/ai-prompts@6.2.0-edge.6
  - @memberjunction/actions@6.2.0-edge.6
  - @memberjunction/postgresql-dataprovider@6.2.0-edge.6
  - @memberjunction/query-processor@6.2.0-edge.6
  - @memberjunction/external-data-sources@6.2.0-edge.6
  - @memberjunction/external-data-source-databricks@6.2.0-edge.6
  - @memberjunction/external-data-source-mongodb@6.2.0-edge.6
  - @memberjunction/external-data-source-mysql@6.2.0-edge.6
  - @memberjunction/external-data-source-oracle@6.2.0-edge.6
  - @memberjunction/external-data-source-postgres@6.2.0-edge.6
  - @memberjunction/external-data-source-sqlserver@6.2.0-edge.6
  - @memberjunction/external-data-source-snowflake@6.2.0-edge.6
  - @memberjunction/sql-parser@6.2.0-edge.6
  - @memberjunction/cli-core@6.2.0-edge.6
  - @memberjunction/ai-provider-bundle@6.2.0-edge.6
  - @memberjunction/config@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- 8443fd2: CodeGen produces correct, lean and observable artefacts for a schema it did not author — and can express a join that is not a declared foreign key.

  **A relationship over a non-primary-key join column is now persisted.** A foreign key does not have to point at a primary key, and `EntityField.RelatedEntityFieldName` has always recorded which column it does point at — but nothing carried that across to `EntityRelationship.EntityKeyField`, which is the only place a consumer can learn it. All three consumers fall back to the parent's first primary key when it is blank, so every relationship over a non-PK join queried the wrong column and returned zero rows for every parent record. The INSERT now emits `EntityKeyField`, and — this is the half that repairs an existing database — a relationship whose join field is already correct, and which therefore takes the "exact match, skip" path, gets its key field healed rather than left blank forever. `AutoUpdateFromSchema = 0` rows are untouched. Nothing is emitted for an ordinary FK-to-primary-key relationship, so generated SQL is byte-identical wherever the fallback was already right.

  **Indexes no longer come only from foreign-key metadata.** `isIndexableForeignKey` looked at `RelatedEntityID` and nothing else, which made "remove the FK metadata that is wrong" and "get an index for the join you actually perform" mutually exclusive: on an imported schema the real joins are on external ids, the inferred FKs onto them are deleted _because_ they are wrong, and the entity is left with a join MJ runs per parent record and no index. It now also indexes columns MJ itself has declared as joins — `EntityRelationship.EntityKeyField`, and the match fields of ACTIVE `ExactMatch` organic keys. Organic keys with any other normalization strategy are deliberately NOT indexed: their predicate is `LOWER(LTRIM(RTRIM(col))) = ?`, which no plain index on `col` can serve, and the generated SQL now says so instead of emitting an index that costs a write per insert and is never used. A verified join column that is already unique gets no second index: a declared FK can only target a column with a unique constraint, so that constraint's index already serves every `EntityKeyField` set from one.

  **Organic-key detection survives a large schema.** `RunStructuralPhase` guarded only "no clusters", and the walk beneath it ran one BFS per hub × _every table in the database_ — including every table with no join edge at all — with each enqueued state allocating a fresh `Set` and a fresh path array, onto an unbounded queue drained with `Array.shift()`, into an uncapped result array. The phase is now gated on the **edge set** (not on declared FKs: `CollectFKEdgesFromState` also pulls inferred soft FKs, so a database that declares none can still build a dense graph), skips hubs and spokes with no edge, drains the queue with an index cursor, bounds the live BFS frontier and both result arrays, and **reports** when a bound fired rather than silently returning a partial answer. `RunStructuralPhase` also takes a `Skip` option, so a run can decline the phase and still emit its semantic-phase keys.

  **Virtual-field drift heals on a normal run.** Pass 2 of `ManageEntityFields` is scoped to entities something changed on during _this_ run, so an entity whose related-entity name field never got its `EntityField` row dropped out of scope permanently — `BaseEntity.InnerLoad` then threw on that column for every record form of that entity, and the only recovery was `forceRegeneration` across the whole database. A catalog probe now finds entities carrying a view-only column with no `EntityField` and adds them to the Pass 2 scope. New _physical_ columns are deliberately not included: Pass 1 already finds those, and pulling them in would widen the scoped pass back out to a full scan.

  **Base views can keep a column out.** New `baseViewExcludedFields` config. A base view is what every read goes through and both providers emitted `SELECT alias.*`, so a column no component reads was still fetched and held on every `RunView`, `Load` and grid — measured on one integration mirror at 52–70% of the table's bytes for a single JSON bookkeeping column. **Empty by default, and an empty list changes nothing**: the star is emitted unless an entity actually has an excluded column, so generated output is byte-identical for every entity nobody names.

  It ships with an interlock, because without one it would destroy metadata. CodeGen's field prune asks "is this column in the base VIEW?" — `vwSQLColumnsAndEntityFields` resolves columns view-first on both dialects — so an excluded column's `EntityField` row looks orphaned and is deleted on the next run, silently taking out every metadata-mediated read and write of it. Verified against live PostgreSQL 16: deleted without protection, retained with it. `spDeleteUnneededEntityFields` therefore takes a new optional `ProtectedFieldNames` list, and CodeGen **declines the exclusion entirely**, with a message naming the prerequisite, on any database whose prune routine does not accept it. The PostgreSQL routine ships with CodeGen so it always does; the SQL Server routine ships in migrations, and the capability is probed rather than dialect-branched so that half activates the moment the parameter lands.

  The measured column that motivated this — `__mj_integration_LastSyncedSnapshot` — is **not** excluded by default, and should not be until one reader is repointed: `IntegrationEngine.computePushCombine` reads it out of `change.Fields`, which is `entity.GetAll()` after an `InnerLoad` off the base view. Without it that method falls back to pushing the full attribute set, silently and by design, so bidirectional field-level merge would quietly stop working. The other `__mj_integration_*` columns are not default-excluded either: `SyncStatus` and `LastSyncedAt` are mapped onto the API surface by `GraphQLDataProvider`'s `FieldMapper`.

  **Enabling full-text search now says what it costs.** The generated objects are charged on every write to the table from then on — PostgreSQL: a row-level `BEFORE INSERT OR UPDATE` trigger recomputing `to_tsvector`, a GIN index maintained on those writes, and a whole-table backfill; SQL Server: continuous change tracking plus a full re-crawl on every apply — and turning the entity's flags back off removes none of it. A case-insensitive sweep of the generator for `warn|cost|overhead|expensive|caution` previously returned nothing.

  **A long run reports where it is.** There was a 100 ms elapsed ticker, but the message it re-rendered was set once before the entity loop, so a run stalled on entity 3 and a run on entity 1,180 looked identical. The loop now emits position, total, phase and elapsed per batch, through `UpdateSpinner` so verbose mode gets the same information as a line per batch.

  **PostgreSQL support objects.** `spUpdateExistingEntitiesFromSchema` was the last routine still joining the catalog-introspection view directly — a function-based scan over `pg_catalog` with no row statistics, estimated at `rows=1`, nested-looped per `Entity` row — and never ANALYZEd its own `_ues_filtered` working table. Both are fixed the way the two sibling routines in that file already were. And `spRecompileAllViews` now exists on PostgreSQL. It cannot do what the SQL Server proc does (PG freezes a view's targetlist at creation, `CREATE OR REPLACE VIEW` may only append columns, and `pg_get_viewdef` returns the already-expanded definition, so there is no in-place refresh and no original source to replay) — what it closes is the silence: a stale base view said nothing until something read it and failed with `column "X" does not exist`, taking `BaseEngine` loads and `mj sync push` with it. It reports every base view whose column list has drifted from its base table, raises a warning per view so a `mj migrate` log carries it, and names `mj codegen` as the repair. `R__RefreshMetadata.pg-only.sql` calls it.

  **In-process CodeGen generates SQL for the entities it just registered.** The pipeline reads entities through `new Metadata()`, the process's global provider, but after `manageMetadata` it refreshed only the provider it was handed. On the CLI they are the same object. In-process (`RunInProcess`, the runtime schema-update path) the host passes a separate CodeGen-credential provider, so SQL generation ran on the host's last timed snapshot, where newly registered entities had no soft primary key yet, and skipped every one of them as "no primary key field in metadata": no base view, no CRUD routines. The global provider is now refreshed too when it is a different object.

  **A value list on a boolean field no longer breaks the generated package.** Value lists become literal unions in the generated property type and Zod schema, quoted only when the field needs quotes. A boolean field never does, so a declared "False"/"True" list came out as the bare identifiers `False | True` and `z.literal(False)` (TS2304), and the build failed. A boolean field now keeps `boolean` / `z.boolean()`, with its values still listed in the doc comment; string and numeric value lists are unchanged.

- 2ed72d8: Detect `Entity.Configuration.SaveReturnMode` changes on existing `spCreate*` and `spUpdate*` routines during `SQLCodeGenBase.loadExistingRoutines` so running `mj codegen` after `mj sync push` automatically logs and executes the updated stored procedures, and ship the `SaveReturnMode = 'datestamps_only'` stored procedures migration in `migrations/v6/`.
- 832c63c: CodeGen checks soft foreign keys from `additionalSchemaInfo` before writing them (#4532).
  - **Conflicting declarations are not resolved by file order.** A field declared as a soft FK to more than one target got one `UPDATE` per declaration, so the last one in the file won silently. CodeGen now reports such a field as an error, naming every target, and leaves it as it is; the other fields still apply. Declarations that differ only in letter case count as one.
  - **The target column must exist.** A target column the related entity does not have is skipped with a warning instead of being written into metadata. The name matches case-sensitively on PostgreSQL, where `ID` and `id` are different columns. On SQL Server the column's real name is written.
  - **Non-unique targets are flagged.** A target that is neither a single-column primary key nor unique (for example one column of a composite primary key) is still applied, with a warning that a join on it can return more than one row. A column of a multi-column primary key counts as not unique even when its `IsUnique` flag is set, which it was on a live SQL Server run.
  - **`IsUnique` alone is checked against the unique indexes.** Schema sync sets `IsUnique` on every column of a composite unique constraint, and on the INCLUDE columns of a unique index. A target that only `IsUnique` vouches for is now looked up in the database's unique indexes, on SQL Server and PostgreSQL. It counts as unique only with a unique index of its own; otherwise it gets the same warning. A view, a failed lookup, or a provider without the new `GetUniqueIndexMembershipSQL` keeps the flag's answer.
  - **Soft primary keys are applied first.** Every table's soft primary keys are written before any foreign key is checked, so the uniqueness check sees them whatever the order of the tables in the file.

- 0c634ba: Fix Explorer console errors: grant UI role create/update permissions on MJ: User Record Logs and guard RecentAccessService.LogAccess, emit Conversations$ synchronously on optimistic SaveConversation updates and run change detection on conversation rename/creation callbacks to prevent NG0100, fall back to user-settings persistence in EntityViewerComponent when UserCanEdit is false on a loaded UserView, and hide/omit Deprecated and Disabled entity fields in MjFormFieldComponent and AngularClientGeneratorBase.
- Updated dependencies [3b0e8db]
- Updated dependencies [0d81c53]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [39b35f1]
- Updated dependencies [3080e83]
- Updated dependencies [52b9fd5]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [db39145]
- Updated dependencies [b14c72f]
- Updated dependencies [5e4205c]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [81aea34]
- Updated dependencies [ac9b00b]
- Updated dependencies [5465489]
- Updated dependencies [a9344ad]
- Updated dependencies [d29b5c2]
- Updated dependencies [0ab85d7]
- Updated dependencies [0c634ba]
- Updated dependencies [223669e]
- Updated dependencies [2274f42]
- Updated dependencies [5fed75a]
- Updated dependencies [1cb1d52]
- Updated dependencies [db39145]
- Updated dependencies [a0db1fb]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [230cdad]
- Updated dependencies [7e72c86]
- Updated dependencies [4e4c82d]
- Updated dependencies [5fed75a]
- Updated dependencies [ce758af]
- Updated dependencies [a9614be]
- Updated dependencies [8420f36]
- Updated dependencies [72dd65c]
- Updated dependencies [e38710c]
- Updated dependencies [1d29837]
- Updated dependencies [006a5e7]
- Updated dependencies [ba61c0b]
- Updated dependencies [8c120db]
- Updated dependencies [3ab85f9]
- Updated dependencies [0cc6b08]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [2ca8690]
- Updated dependencies [74d44e1]
- Updated dependencies [c7d1170]
- Updated dependencies [79d4f27]
- Updated dependencies [5f707d1]
- Updated dependencies [091e7ea]
- Updated dependencies [3cb20c0]
- Updated dependencies [d1b1958]
- Updated dependencies [8389c99]
- Updated dependencies [03c085c]
- Updated dependencies [dc38250]
  - @memberjunction/generic-database-provider@6.2.0-edge.5
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.5
  - @memberjunction/postgresql-dataprovider@6.2.0-edge.5
  - @memberjunction/core-entities@6.2.0-edge.5
  - @memberjunction/ai-prompts@6.2.0-edge.5
  - @memberjunction/ai@6.2.0-edge.5
  - @memberjunction/ai-core-plus@6.2.0-edge.5
  - @memberjunction/actions-base@6.2.0-edge.5
  - @memberjunction/actions@6.2.0-edge.5
  - @memberjunction/aiengine@6.2.0-edge.5
  - @memberjunction/core@6.2.0-edge.5
  - @memberjunction/core-entities-server@6.2.0-edge.5
  - @memberjunction/server-bootstrap-lite@6.2.0-edge.5
  - @memberjunction/global@6.2.0-edge.5
  - @memberjunction/sql-parser@6.2.0-edge.5
  - @memberjunction/sql-dialect@6.2.0-edge.5
  - @memberjunction/external-data-sources@6.2.0-edge.5
  - @memberjunction/external-data-source-databricks@6.2.0-edge.5
  - @memberjunction/external-data-source-mongodb@6.2.0-edge.5
  - @memberjunction/external-data-source-mysql@6.2.0-edge.5
  - @memberjunction/external-data-source-oracle@6.2.0-edge.5
  - @memberjunction/external-data-source-postgres@6.2.0-edge.5
  - @memberjunction/external-data-source-sqlserver@6.2.0-edge.5
  - @memberjunction/external-data-source-snowflake@6.2.0-edge.5
  - @memberjunction/query-processor@6.2.0-edge.5
  - @memberjunction/cli-core@6.2.0-edge.5
  - @memberjunction/ai-provider-bundle@6.2.0-edge.5
  - @memberjunction/config@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- 1a091ac: Per-table `Entities` entries in the additionalSchemaInfo config now apply their entity flags (`TrackRecordChanges`, `AllowCaching`, the `Allow*API` flags, `UserViewMaxRows`, …) when CodeGen first creates the entity, not only in a later pass. A table declared `TrackRecordChanges: false` no longer gets `__mj_CreatedAt` / `__mj_UpdatedAt` columns on its first CodeGen run.
- 88e6902: `EntityInfo.ConfigurableAtCreationAttributes` (with the `EntityConfigurableAtCreationAttribute` type) lists the entity flags a per-table CodeGen config entry may set when the entity is first created. It is typed against `EntityInfo`, so a misspelled name fails to compile. CodeGenLib now uses it instead of its own copy.
- 33bd959: Read PostgreSQL's CHECK-constraint value lists, and stop producing partial ones (#4713).

  #3978 taught CodeGen to read SQL Server's unquoted numeric `IN (...)` renderings. PostgreSQL writes
  the same constraints differently and none of those forms were read: a numeric list produced no
  `EntityFieldValue` rows, and a single-value list produced none for any type, so the field lost its
  dropdown in Explorer and its runtime validation.

  Two shapes were worse than empty. PostgreSQL may quote one element of an array and parenthesize
  another — `ARRAY['100000000000'::bigint, (2)::bigint]`, `ARRAY['-1.50'::numeric, 2.25]` — and the
  old extractor read only the quoted ones. That produced a value list missing a legal value, so
  `EntityField.Validate()` refused a value the database accepts. Element reading is now
  all-or-nothing: an array containing anything it cannot read yields no list at all rather than a
  partial one.

  The PostgreSQL parse is now **anchored on the whole constraint** instead of searching for
  `ARRAY[...]` anywhere in the definition. That matters because `(x <> ALL (ARRAY[1, 2]))` (NOT IN)
  and `((x = ANY (ARRAY[1, 2])) OR (x > 100))` both contain an array whose elements are _not_ the
  field's legal values — the first inverts the meaning, the second is a subset. Both were previously
  safe only because unquoted elements were unreadable, so reading them without anchoring would have
  introduced exactly that bug.

  Shapes now parsed, every one captured from a live PostgreSQL 16 via `pg_get_constraintdef()` — the
  same function the `vwEntityFieldsWithCheckConstraints` PG view feeds CodeGen: multi-value numeric
  (`= ANY (ARRAY[1, 2, 3])`), mixed quoting and nested casts, the nullable `(x IS NULL) OR …` form,
  and single-value lists (`(one = 7)`, `((s)::text = 'OnlyOne'::text)`, uuid, text). Booleans stay
  out, matching the `bit` exclusion on SQL Server: `true`/`false` are neither quoted nor numeric
  literals, and `boolean`/`bool` are also named in the field-level exclusion.

  SQL Server parsing is unchanged.

- b8a9e5e: Remove nested `UUIDsEqual` scans where both lists grow with the data or the code runs on every render. Fix one cross-database lookup bug.
  - **Rubric publish validation could miss advisory parents.** `ValidateRubricTree` looked a raw `parentId` up in a map with normalized keys. On SQL Server (upper-case IDs) the advisory-ancestor walk silently stopped, so a non-advisory criterion under an advisory group was not reported. The map is now a `UUIDMap`.
  - **Per-render getters no longer rescan the entity list.** The Entity form's `FormChromeCandidates`, the Data Explorer's `RecentEntities` / `FavoriteEntities` and the storage admin's `FilteredAccountRows` now read cached or once-built indexes.
  - **Entity lookups by ID** in the ERD, the get-entity-details and list-entities actions, recent-access and the form builder now use the provider's indexed `EntityByID`. The application dialog uses a once-built index.
  - **Other once-built indexes:** tag lookups, permission grantee names, orphaned-conversation owners and flow-editor node moves.
  - `createFakeProvider` (`ng-test-utils`) now implements `EntityByID`, like a real provider.
  - **New helper:** `GroupByUUID(items, getId?)` in `@memberjunction/global` groups items by a UUID in one pass, each group in input order.
  - **Server sites that matched two growing lists:** the user cache (users × user roles), resource-permission deduplication, user/role sync, default-app user applications, scheduled-job statistics, MCP action discovery, REST connector schema introspection and rubric calibration.
  - **Offline tools:** CodeGen relationship sync and CHECK-constraint value lists, CodeGen's related-entity form lookups, and `mj artifacts reclassify`.
  - **Angular screens that scale with the data:** the AI Agent form's linked prompts and actions, the prompt priority matrix, the Testing explorer, the conversations message cache, the Query Browser tree, the Actions overview and categories, the dashboard browser, list-form bulk remove and credentials bulk actions.

  Behaviour is unchanged otherwise, and each site has a test that also passes against the old code.

- Updated dependencies [96d6ec2]
- Updated dependencies [a709bb6]
- Updated dependencies [d17de94]
- Updated dependencies [7ada797]
- Updated dependencies [432cb73]
- Updated dependencies [293c316]
- Updated dependencies [155aa45]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1d6e3e8]
- Updated dependencies [de2dc2f]
- Updated dependencies [1da00cb]
- Updated dependencies [b699a37]
- Updated dependencies [dde482c]
- Updated dependencies [a4b23b7]
- Updated dependencies [49f26d9]
- Updated dependencies [961d529]
- Updated dependencies [10c2311]
- Updated dependencies [7384dd6]
- Updated dependencies [88e6902]
- Updated dependencies [bb3028a]
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [0a7c255]
- Updated dependencies [64b6fa5]
- Updated dependencies [fcf8e1c]
- Updated dependencies [d86bcbc]
- Updated dependencies [af6f892]
- Updated dependencies [432fe69]
- Updated dependencies [4889fb2]
- Updated dependencies [b2441c3]
- Updated dependencies [69e19c5]
- Updated dependencies [7316ac3]
- Updated dependencies [91be34f]
- Updated dependencies [8ef5e86]
- Updated dependencies [596855c]
- Updated dependencies [fdf6669]
- Updated dependencies [4c682c1]
- Updated dependencies [f325baa]
- Updated dependencies [0c68021]
- Updated dependencies [08a4cfc]
- Updated dependencies [b09fe34]
- Updated dependencies [6d5c6ad]
- Updated dependencies [8bac4d6]
- Updated dependencies [c0ebd97]
- Updated dependencies [7dc604e]
- Updated dependencies [08b3d7b]
- Updated dependencies [20650af]
- Updated dependencies [5a3de97]
- Updated dependencies [0d0ba18]
- Updated dependencies [b6fcb30]
- Updated dependencies [f73e192]
- Updated dependencies [8704df6]
- Updated dependencies [5345e3d]
- Updated dependencies [1ea4085]
- Updated dependencies [975948b]
- Updated dependencies [22c9074]
- Updated dependencies [88b85fc]
- Updated dependencies [aee2d53]
- Updated dependencies [5dc3752]
- Updated dependencies [6c8798b]
- Updated dependencies [f0c78c3]
- Updated dependencies [25f7b82]
- Updated dependencies [35ed7b5]
- Updated dependencies [d853bf8]
- Updated dependencies [e293b68]
- Updated dependencies [02bb563]
- Updated dependencies [afe9eb4]
- Updated dependencies [90829e3]
- Updated dependencies [57096ab]
- Updated dependencies [aac148b]
- Updated dependencies [a28ce42]
- Updated dependencies [e1942c7]
- Updated dependencies [d2cb42e]
- Updated dependencies [cbddadb]
- Updated dependencies [bdea87a]
- Updated dependencies [d52f9ba]
- Updated dependencies [0e5a4cd]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [b653746]
- Updated dependencies [57fea6a]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
- Updated dependencies [6b487b8]
  - @memberjunction/ai-core-plus@6.2.0-edge.4
  - @memberjunction/core-entities@6.2.0-edge.4
  - @memberjunction/aiengine@6.2.0-edge.4
  - @memberjunction/ai@6.2.0-edge.4
  - @memberjunction/core-entities-server@6.2.0-edge.4
  - @memberjunction/generic-database-provider@6.2.0-edge.4
  - @memberjunction/core@6.2.0-edge.4
  - @memberjunction/ai-prompts@6.2.0-edge.4
  - @memberjunction/ai-provider-bundle@6.2.0-edge.4
  - @memberjunction/server-bootstrap-lite@6.2.0-edge.4
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.4
  - @memberjunction/sql-dialect@6.2.0-edge.4
  - @memberjunction/global@6.2.0-edge.4
  - @memberjunction/actions@6.2.0-edge.4
  - @memberjunction/sql-parser@6.2.0-edge.4
  - @memberjunction/postgresql-dataprovider@6.2.0-edge.4
  - @memberjunction/actions-base@6.2.0-edge.4
  - @memberjunction/external-data-sources@6.2.0-edge.4
  - @memberjunction/external-data-source-databricks@6.2.0-edge.4
  - @memberjunction/external-data-source-mongodb@6.2.0-edge.4
  - @memberjunction/external-data-source-mysql@6.2.0-edge.4
  - @memberjunction/external-data-source-oracle@6.2.0-edge.4
  - @memberjunction/external-data-source-postgres@6.2.0-edge.4
  - @memberjunction/external-data-source-sqlserver@6.2.0-edge.4
  - @memberjunction/external-data-source-snowflake@6.2.0-edge.4
  - @memberjunction/query-processor@6.2.0-edge.4
  - @memberjunction/cli-core@6.2.0-edge.4
  - @memberjunction/config@6.2.0-edge.4

## 6.2.0-edge.3

### Minor Changes

- dfe40a4: Binary fields work end to end, and persisted embeddings gain a binary float32 copy that loads about 14× faster than the JSON one.

  **Binary fields (varbinary / binary / image on SQL Server, bytea on PostgreSQL).** Previously a binary column reached `BaseEntity` as whatever the driver returned. A Node `Buffer` then serialized over GraphQL as `{"type":"Buffer","data":[…]}`, and saves wrote the base64 text into the column. Now a binary field's value is a **base64 string** everywhere above the database: in `BaseEntity`, every cache, RunView results and the GraphQL wire. Providers convert at the boundary. SQL Server binds a `0x…` hex literal, PostgreSQL binds a `Buffer`, and rows read back become base64, including rows returned from a transaction group save. CodeGen now declares a length-less `varbinary` parameter as `varbinary(MAX)`; it used to emit `varbinary`, which T-SQL truncates to one byte. Generated getters document the encoding, and generated forms skip binary fields.
  - **`RunView` omits binary fields by default.** Set `IncludeBinaryFields: true`, or name a binary field in `Fields`, which sets it for you. The flag is part of the cache fingerprint, so the two shapes never share an entry. A single-record `Load()` always includes binary fields. Engine configs take `IncludeBinaryFields: true | 'DatabaseProviderOnly'`; the second loads binary fields only in server processes.
  - **Validation.** Saving a value that is not canonical base64 into a binary field fails `Validate()` with a message naming base64. A value whose decoded length exceeds a fixed-length column also fails.
  - **`@memberjunction/global` codecs.** `BytesToBase64` / `Base64ToBytes` / `TryBase64ToBytes` pick the fastest host implementation: native `Uint8Array.fromBase64`, then Node `Buffer`, then `atob`. On Node, validation is fused into the decode and is fuzz-tested to accept exactly what `IsValidBase64` accepts. `Float32VectorToBase64` / `Base64ToFloat32Vector` handle little-endian float32 vectors. `ReplaceByteArraysWithBase64` makes any raw query row JSON-safe.

  **Binary vector columns (migration `V202610021716`).** These nullable `varbinary(MAX)` companions of the JSON vector columns are added:
  - `EntityRecordDocument.VectorBinary`
  - `EmbeddingVectorBinary` on `AIAgentNote`, `AIAgentExample`, `Query` and `Tag`
  - `Component.FunctionalRequirementsVectorBinary` and `Component.TechnicalDesignVectorBinary`

  Every writer now fills both columns: `BaseEntity.GenerateEmbedding*` (new optional binary field parameter), the note, example, component, query and tag entity servers, `TagEngine`, and the entity vectorizer (`EntityVectorSyncer`). Readers prefer the binary column through the new `ReadStoredVector` and `DecodeVectorBinary` in `@memberjunction/ai-vectors-memory`, and fall back to JSON for rows written before the column existed or for invalid binary values. The readers are `SimpleVectorServiceProvider`, `SimpleVectorDatabase` (new `binaryVectorField` ProviderConfig key), `AIEngine`, `TagEngine`, `TagHealthJob`, `QueryEngineServer` and clustering. For 20,000 × 1,536 vectors, decoding takes 0.28 s, against 3.9 s to parse the JSON.

  Fixes found along the way:
  - Clustering no longer counts a binary-only row as having no vector.
  - A note, example or tag whose stored JSON vector is malformed is now dropped from the in-memory index instead of throwing.
  - A PostgreSQL transaction group post-processes each row with its entity's own provider rather than the process-global one.

- 0f04590: JSONType accessors are now live views, and JSONTypes can opt in to validation.

  **Bug fix (silent data loss).** The generated `<Field>Object` accessor parsed the JSON once and only re-serialized in its setter, so `rec.ConfigObject.Pct = 5` or `rec.ItemsObject.push(x)` edited a throwaway copy and `Save()` wrote nothing. Accessors now delegate to new `BaseEntity.GetJSONFieldObject` / `SetJSONFieldObject` (backed by `JSONFieldBinding`): in-place edits at any depth dirty the raw field and persist, no-op writes stay clean, references re-parse and detach when the raw text is replaced by `Load`/`Set`/`Revert`, and a pre-`Validate()`/`Save()` flush catches edits made through the caller's own reference after assignment.

  **`ToPlainJSON<T>`** (`@memberjunction/core`) returns a plain deep copy. `structuredClone`, `postMessage` and IndexedDB reject a live value, so `MJComputerUse` `LoadScript` and `BaseAgent.cloneSubAgentPayload` now use it (the latter falls back to a JSON clone instead of returning the original).

  **Opt-in validation (CodeGen).** `@mjValidate [warn]` on a JSONType's root interface emits a structural Zod schema and a generated `Validate()` check; JSON-Schema-style tags (`@minimum`, `@pattern`, `@format`, ...) and `@CHECK ts:(...)` / `@CHECK (SQL)` rules refine it. SQL rules are translated by the new `CodeGen: JSON Check Parser` prompt, compile-checked, and cached in `GeneratedCode` under the new `CodeGen: JSON Validators` category. Untagged JSONTypes generate exactly what they did, apart from the accessor delegation.

  Ships new metadata (prompt, template, GeneratedCode category) and two integration tests (IT99, IT100). See `guides/JSONTYPE_GUIDE.md`.

  **Hardening from local verification.** Opted-in schemas compile in non-strict packages (`z.lazy(...) as z.ZodType<T>`; MJCoreEntities builds without `strictNullChecks`, where the annotation form failed). `@CHECK ts:` expressions are type-checked at CodeGen time and skipped with an error instead of breaking the build. Enum references are prefixed. Shared helper schemas and a definition bound to both an opted-in and an untagged root are emitted once. An invalid `@pattern` is reported at CodeGen time. The test-case sandbox bounds microtasks. The translation cache key includes the value's shape (and the entity for `row.` rules). A newly translated rule is emitted in the same full run.

  **`SQLServerDataProvider.Refresh()` now really reloads.** It was a silent no-op while any save was in flight, so a caller refreshing right after a fire-and-forget save kept stale metadata. Refresh now waits (bounded) for in-flight saves, saves are counted instead of toggling one flag, and `DatabaseProviderBase.Save` resumes exactly once per suspend.

  **Entity viewer:** grid state handed to the grid and config panel is a detached copy, so reordering aggregates no longer dirties the view on Cancel.

- 60bd774: Form contributions can be metadata rows, not only compiled panels, and users can place, share, hide and remove them from the form itself.

  **Contributions from metadata.** A `MJ: Entity Form Contributions` row (migration `V202610051244__v6.2.x__Entity_Form_Contributions`) mounts a `MJ: Components` row (`Type='Widget'`, spec `componentRole: 'form-panel'`) on an entity's form. It carries the same registration bag as `@RegisterClassEx` plus `Presentation`, `Title`, `Icon`, `Configuration`, `Precedence` and User/Role/Global scope. `CollectFormContributionRegistrations` merges rows with class registrations, and the form collapses the list once per resolve (`ResolveFormContributionWinners`): one winner per `ContributionKey`, the higher rank wins, a compiled panel wins a tie against any row, and between rows `User` beats `Role` beats `Global` (`FormContributionOutranks`). `CollectFormPanelRegistrations` stays as a deprecated wrapper that returns compiled registrations only. Wildcard (`'*'`) registrations take part on every form, but their place claims are ignored: one that claims a grid, a section or a tab replaces nothing, and one that names a section to draw in draws at its slot. `InteractiveFormsEngine` caches the rows and the full custom forms (in the browser, the shared ones and the signed-in user's own) and fetches each panel component by ID once (`GetComponentByID`); `InteractiveFormPanelComponent` renders them, and a panel can change only the fields it claims, in edit mode. On the 11 identity, permission and form-metadata entities in `RESTRICTED_FORM_ENTITIES`, only `User` rows and full custom forms render.

  **One rule set, shared by the browser and the server.** The contribution key is derived once (`ResolveContributionWriteKey` in `@memberjunction/interactive-component-types/forms`). `@memberjunction/core-entities` `custom/FormScope/` holds the spec-to-row mapper (`ApplyContributionSpecToRow`), the claim validator (`ContributionClaimRefusal`), the scope rules (`FormScopeWriteRefusal`, which normalizes Scope and fails closed, `ComponentWriteRefusal`, `FormRowComponentRefusal`, `ComponentNameCollisionRefusal`, `IsCallersOwnComponent`, `IsCanonicalFormScope`, `ContributionScopeRank`, `FormContributionOutranks`, `IsSelectableFormOverride`, `FormScopeAllowedOnEntity`, `UserCanManageFormDefaults`), the hide-setting key helpers, and the retire rule (`ActiveContributionSiblings`, which compares keys ignoring case as the SQL Server unique index does).

  **What a panel can stand in for.** One claim per row, enforced by the database: a related grid, one or several field sections (`ReplacesSectionKey`, `ReplacesSectionKeys`), a group of fields (`ReplacesFieldNames`, rendered once inside that section), or a place inside a section (`InSectionKey` + `SectionPosition`). A compiled panel renders at the slot it registered for, and a panel standing in for something takes its place. The `top-area` slot is accepted by the CHECK constraint but no form emits it, so the placement dialog does not offer it.

  **Authoring.** New actions `Create Form Contribution`, `Modify Form Contribution`, `Activate Form Contribution Version`, `Get Form Contributions For Entity` and `Get Form Composition For Entity`. The write actions, and the existing Modify / Activate / Revert Interactive Form actions, change only the caller's own `User` rows; a `Role` or `Global` row returns `FORBIDDEN` for every caller. A spec with more than one claim returns `INVALID_CLAIM` before any write. The contribution actions write the Component and the row in one transaction, and so do the Modify and Activate Interactive Form paths for a full form's Component and override; Create and Revert Interactive Form do not. Modify and Activate Interactive Form set the prior version aside after that transaction, and Activate returns `PERSIST_FAILED`, with the new form already Active, when it cannot. Activating a target that is already Active also sets aside the caller's other Active personal forms for that entity. `Modify Form Contribution` accepts an optional `Precedence`. `Get Form Composition For Entity` answers for the form the user sees as far as metadata can tell (hidden panels, restricted entities, the same collapse; no compiled panels, and no rows while the kill switch is off) and returns `QUERY_FAILED` when a query fails. The artifact viewer previews a form-panel spec and offers **Add to my form**, which opens a placement dialog: the entity's real form, read-only and scaled, with the panel drawn where it will go, the positions the form actually has, order within a position, what it replaces, and draft or active. The dialog starts from the claims the panel proposes that it offers on the open form, and on a full custom form the panel starts as a draft. New `mj-icon-picker` (`@memberjunction/ng-ui-components`) chooses a Font Awesome solid or regular icon by looking at it.

  **Managing a form.** A "Manage this form" drawer lists the form choice and every panel; Escape closes it and focus stays inside it. Any user can hide a panel shared with them and remove their own. Hide and Show change the open form at once: its slot-mounted panels remount, and a stock grid comes back when the panel that took it over is hidden. Publishing a panel or a full custom form to a role or everyone needs the new `Manage Form Defaults` authorization (Developer and Integration; owners count). `MJEntityFormContributionEntityServer` and `MJEntityFormOverrideEntityServer` enforce it on every save, replayed save and delete. Turning a panel on, or publishing it, retires the Active sibling for the same audience and key in the same transaction and sets the panel component's status. The stock UI role can create and update `MJ: Components` (not delete), so any user can create or change their own panel through the actions and turn it on, off or to a draft in the drawer. Without `Manage Form Defaults` the server requires the component to be the caller's own (`IsCallersOwnComponent`): used only by their own personal rows, or used by no row and created by them, as its Internal `Create` record in `MJ: Record Changes` shows. That applies to any update or delete of the component, whatever columns it changes (`MJComponentEntityServer`, `ComponentWriteRefusal`), to a contribution or override row created or re-pointed at it (`FormRowComponentRefusal`), and to reusing its name (`ComponentNameCollisionRefusal`, names compared trimmed and lower-cased, in any namespace, and sent as a Unicode literal on SQL Server); a form can also load a component by name, so a component no row uses still matters. With the grant, a delete or a change to a component's specification, status, name, namespace or type, and pointing a row at it, are refused only when another user's personal row uses the component. The reads run as the caller in one batch, the changed columns come from the stored row, and a failed read refuses the write. Publishing a draft, an off panel or a set-aside form turns it on, and the chooser says so. A set-aside (`Inactive`) shared form is retracted; a set-aside personal form stays in its owner's picker. The placement preview never saves form state.

  **Form context.** The record container publishes its full composition snapshot to `FormCompositionRegistry` (`@memberjunction/ng-base-forms`), where the apply path reads it. Agents get a compact `FormAgentContext` in `AdditionalContext.Form` (entity, record key, form choice, and each section's key, title, variant, hidden flag and holding contribution), published by the record tab while it is the tab on screen. `RecordPrimaryKey` is a `CompositeKey.ToURLSegment()` string, or null for an unsaved record. The `SkipFormContext` mirror in `@askskip/types` must follow this shape.

  **Kill switch.** On a Node host, `MJ_FORMS_METADATA_CONTRIBUTIONS=false` makes the engine on that process load no row. In Explorer, the `MJ: Instance Configurations` key `Forms.MetadataContributions.Enabled` set to `false` turns rows off on every form; the shell applies it after `InstanceConfigEngine.Config()` and before any form opens, it can only turn the source off, and the source stays on when Instance Config fails to load. `Get Form Contributions For Entity` and `Get Form Composition For Entity` list no row when either setting is off and report `MetadataContributionsEnabled`. The write actions still write rows. The seed row reaches a database through `mj sync push`.

  **Section counts and empty sections.** A saved record fetches every related-section count and the tag, attachment and version badges in one `RunViews` call; an all-`count_only` batch runs as one `UNION ALL` statement in `GenericDatabaseProvider`, with each view's security path intact. New `whenEmpty` (`'show'` default | `'hide'` | `'more'`) and `showCount` on `EntityRelationship.Configuration.UI` and on contributions, with entity defaults `UI.Form.RelatedWhenEmpty` and `UI.Form.ShowRelatedCounts`.

  **Fixes.** Eleven compiled panel registrations named their entity without the `MJ: ` prefix: the five overview cards and the realtime panel mounted only through the slot host's loose name match, which the rail did not apply, and the five header panels also used `slot: 'header'`, which is not a `FormPanelSlot`, so they never rendered. All eleven now use `MJ: ` names and the slot host matches names exactly, so the hero headers render above the overview cards on `MJ: Users`, `MJ: Companies`, `MJ: Employees`, `MJ: Conversations` and `MJ: AI Agent Categories`. The overview cards query `MJ: ` entity names (four of them queried unprefixed names and showed empty states), the overview cards and the realtime panel show a load error instead of an empty state when a query fails, and conversation turn pills and counts use the stored `User`/`AI` roles. CodeGen no longer corrupts generated validators that contain escapes, and a table-level validator's metadata guard includes the validator's `Name`.

  **Behaviour changes to know about.** `BaseFormPanel.Validate()` now runs on Save (through `BaseFormComponent.ValidateAsync()`) and may return a Promise. A React panel whose `Validate` throws does not block the save and shows the failure in the panel, as it does an error from `<mj-react-component>`; a field edit from a panel that the record refuses is logged and dropped. After upgrade, editing or deleting an existing `Role` or `Global` full custom form needs `Manage Form Defaults`, and an `mj sync push` of `Global` rows needs a sync user who holds it or is an Owner. The UI role gains Create and Update on `MJ: Components`. Without `Manage Form Defaults`, whatever role grants component rights, a caller can change or delete a component, on any column, only when it is their own (used only by their own personal rows, or used by none and created by them), and two such users cannot give components the same name. With the grant, a delete or a change to one of the five guarded columns (specification, status, name, namespace or type) is refused only when another user's personal row uses the component, and a change to any other column passes. `MJRecordChangeEntityServer` refuses a caller creating a record change whose `Source` is `Internal` and `Type` is `Create` through the API; other record changes, such as version-label snapshots, are unchanged. `mj sync push` runs as the `System` user, which must hold the Developer role and so holds the grant by default; a sync user that is neither an Owner nor a holder of the grant can push changes only to components of its own. Every `mj-form-field` carries `data-field-name` and `data-field-label`. Collapsible-panel move up/down follows the visual order. New user setting `mj.formPanels.hidden.<entity>`; the existing `mj.formVariant.<entity>` is also read by `Get Form Composition For Entity`. `ng-conversations` gains a type-only dependency on `ng-base-forms`. `Get Active Form For Entity` applies the restricted-entity rule, so a Role or Global form on one of those entities is neither active nor listed. A `form-panel` spec must set `entityName`; the artifact viewer no longer falls back to `dataRequirements` for a panel.

  **PostgreSQL.** `UQ_EntityFormContribution_Key` and `UQ_EntityFormContribution_RelatedClaim` include nullable columns (`UserID`, `RoleID`, `RelatedJoinField`). SQL Server treats NULLs as equal in a unique index; PostgreSQL does not, so the converted indexes need `NULLS NOT DISTINCT` (PostgreSQL 15+) or a `COALESCE` expression index to refuse the same duplicates. PostgreSQL also compares the key case-sensitively, so there the case-insensitive retire rule is stricter than the index.

  **Deploy order:** deploy the server code before pushing the metadata. The UI role's grants ship as metadata only: write access to `MJ: Entity Form Contributions` and `MJ: Entity Form Overrides`, and Create and Update on `MJ: Components`. Only the new server subclasses keep that access to the user's own rows and components, so the component guard must be live before the UI role gains Update: apply the release build's consolidated metadata-sync migration together with the server deploy, never before it. A development database that already ran an earlier copy of the migration needs a Flyway repair or a rebuild.

### Patch Changes

- CodeGen no longer ticks green when zero system integrity checks ran.

  `runCodeGen` consumes `RunIntegrityChecks`'s results and fails the run on a failure — that landed
  separately. It still had two outcomes where there are three: an **empty** result array satisfies
  "no failures" and so printed the same success tick as a real pass. `RunIntegrityChecks(conn, true)`
  runs only the checks whose `Enabled` is true, so it returns `[]` whenever
  `integrityChecks.enabled` or `integrityChecks.entityFieldsSequenceCheck` is false — which is the
  obvious way to quiet a check that is failing. A green tick over nothing measured is the same defect
  as discarding the results, one line further along.
  - New `SystemIntegrityBase.ClassifyResults()` returns `none-ran` / `passed` / `failed`. It is pure
    and unit-tested, so the distinction is pinned somewhere that does not require booting the
    pipeline — the previous inline version could not be tested at all.
  - `none-ran` warns and writes a `reporter.note` (it is not a failure: disabling the checks is a
    legitimate, deliberate configuration).
  - A failure now names the failing checks in the spinner line instead of counting them, and the
    success line reports how many checks actually ran.

  No `failOnError`-style opt-out is offered: a failing integrity check reports `EntityField` Sequence
  drift, which corrupts the column ordering `spCreate`/`spUpdate` depend on, so there is no state of
  the world in which the finding should be reported and the run still green. A test pins the absence
  of that knob, because adding one in good faith would silently stop every existing repo from failing.

- 49e0bd8: fix(codegen-lib): the class-registration manifest scanner resolved a package's `types: ./src/index.ts` entry by replacing the first `/src/` in the absolute path. On a checkout that itself lives under a `src` folder that rewrote a parent directory, the scanner fell back to parsing the raw `.ts` entry, and every class reached through `export * from` was silently dropped from the generated manifest — so a locally regenerated manifest disagreed with CI's. The rewrite now applies only to the package-relative `src/` segment.
- fe39606: Memory-leak audit round 17 fixes.
  - **Core entity forms:** twelve custom form components (Lists, Tests, Entities, Templates, AI Agent Runs, Search Scopes, AI Agents, AI Prompt Runs, Queries) overrode `ngOnDestroy` without calling `super.ngOnDestroy()`, so every opened form stayed subscribed to the root-singleton form-state stream. They now call `super`.
  - **Testing engine:** the per-suite rubric version pins and labels grew on every run on a process-lifetime driver. They are now bounded LRU caches with a TTL.
  - **CodeGen:** `RunCommand` now clears its timeout timer when the command finishes first, so it no longer kills a recycled PID later or holds the event loop open.
  - **Code execution:** a sandbox worker that fails to start is now killed instead of orphaned, and `Shutdown()` decides whether a worker has exited from `exitCode`/`signalCode` rather than `killed`.

- 35da130: Security hardening across the data layer: escape/validate composite-key values before SQL interpolation, enforce CanRead on subquery/ad-hoc query entity targets, SELECT-only validation on GetData, bracket-safe SQL Server identifier quoting, and JSON-safe codegen description emission.
- Updated dependencies [25bb295]
- Updated dependencies [dfe40a4]
- Updated dependencies [131f3c4]
- Updated dependencies [0f04590]
- Updated dependencies [0a75bb2]
- Updated dependencies [41c2c08]
- Updated dependencies [29b6ec3]
- Updated dependencies [b545842]
- Updated dependencies [279b93e]
- Updated dependencies [66fd011]
- Updated dependencies [196160a]
- Updated dependencies [801036d]
- Updated dependencies [bea2386]
- Updated dependencies [60bd774]
- Updated dependencies [35da130]
- Updated dependencies [28c92e0]
- Updated dependencies [3204a32]
- Updated dependencies [ec97ad4]
- Updated dependencies [28df136]
- Updated dependencies [49e0bd8]
  - @memberjunction/ai@6.2.0-edge.3
  - @memberjunction/aiengine@6.2.0-edge.3
  - @memberjunction/core-entities@6.2.0-edge.3
  - @memberjunction/global@6.2.0-edge.3
  - @memberjunction/core@6.2.0-edge.3
  - @memberjunction/core-entities-server@6.2.0-edge.3
  - @memberjunction/generic-database-provider@6.2.0-edge.3
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.3
  - @memberjunction/postgresql-dataprovider@6.2.0-edge.3
  - @memberjunction/ai-prompts@6.2.0-edge.3
  - @memberjunction/ai-core-plus@6.2.0-edge.3
  - @memberjunction/actions-base@6.2.0-edge.3
  - @memberjunction/server-bootstrap-lite@6.2.0-edge.3
  - @memberjunction/sql-dialect@6.2.0-edge.3
  - @memberjunction/sql-parser@6.2.0-edge.3
  - @memberjunction/query-processor@6.2.0-edge.3
  - @memberjunction/actions@6.2.0-edge.3
  - @memberjunction/external-data-sources@6.2.0-edge.3
  - @memberjunction/external-data-source-databricks@6.2.0-edge.3
  - @memberjunction/external-data-source-mongodb@6.2.0-edge.3
  - @memberjunction/external-data-source-mysql@6.2.0-edge.3
  - @memberjunction/external-data-source-oracle@6.2.0-edge.3
  - @memberjunction/external-data-source-postgres@6.2.0-edge.3
  - @memberjunction/external-data-source-sqlserver@6.2.0-edge.3
  - @memberjunction/external-data-source-snowflake@6.2.0-edge.3
  - @memberjunction/cli-core@6.2.0-edge.3
  - @memberjunction/ai-provider-bundle@6.2.0-edge.3
  - @memberjunction/config@6.2.0-edge.3

## 6.2.0-edge.2

### Minor Changes

- 8fd1c46: Moves the seven CodeGen AI prompts to current models, and makes AI model catalog ranks consistent within each model's version lineage. Metadata only, plus a new CI guard. (#4912)
  - **CodeGen prompts** (Check Constraint Parser, Entity Description Generation, Entity Name Generation, Transitive Join Intelligence, Virtual Entity Field Decoration, Form Layout Generation, Smart Field Identification):
    - Gemini 3.5 Flash → **Gemini 3.8 Flash**, on the same Google and Vertex AI routes.
    - Gemini 3.1 Flash-Lite → **Gemini 3.5 Flash-Lite** (Form Layout Generation, Smart Field Identification). Google now comes before Vertex AI, matching Flash.
    - GPT 5.5 Instant → **GPT-6 Luna** on OpenAI. GPT 5.5 Instant only ever called `gpt-5.5`.
    - Claude Haiku 4.5 and GPT-OSS-120B are unchanged; they are still the newest in their families. The failover order is unchanged.
  - **Review regenerated output.** CodeGen commits its AI output into each app: `Validate*()` methods parsed from CHECK constraints, entity and field descriptions, display names and form layouts. Apps that regenerate after upgrading may see different AI-written output and should review it before committing.
  - **Catalog PowerRank fixes.** Within a lineage, a newer model no longer ranks below the model it replaces, and ranks above it where it is the more capable one (rank-based selection does not break ties):
    - The GPT-5 generation (GPT 5, 5-mini, 5-nano) was ranked above its successors and now ranks 10, 9 and 8.
    - GPT 5.5 → 15, GPT 5.5 Instant → 15 (the same `gpt-5.5` API model), GPT 5.5 Pro → 16, GPT 5.6 → 16, o3-mini → 9, o4-mini → 10, Claude Sonnet 5 → 21, MiniMax-M3 → 21 (ties M2.7, which it complements rather than replaces), Grok 4.3 → 23, Qwen3.8-Flash → 16.
    - Prompts and agents that choose models by rank can pick a different model as a result.
  - **`PriorVersionID` lineage.** Two links that pointed across tiers are corrected (Gemini 3.1 Flash-Lite, Qwen3.8-Flash). Three variants with no earlier version in the catalog are cleared (GLM-5.3-Flash, GLM 5V Turbo, Mercury Edit 2). Missing links are added for the GPT 5, GPT mini/nano, o-series mini and Gemini Flash lines.
  - **New guard:** `.github/scripts/check-ai-model-ranks.mjs` (`pnpm run check:ai-model-ranks`, run in the Source guards CI job) fails when a model ranks below the prior version it names, or names a prior version that doesn't exist.

### Patch Changes

- 1580f34: CodeGen applies the `PrimaryKey` and `ForeignKeys` declared on `VirtualEntities` entries in `additionalSchemaInfo`, and finishes a config-declared virtual entity in one run.

  Before, only `PrimaryKey[0]` was used (composite keys collapsed to one column), `ForeignKeys` were parsed and dropped, and the entity never joined `NewEntityList`, so its keys, relationships, entity class and GraphQL type appeared only on a second run. Users worked around it with a duplicate schema-key table entry naming the view.
  - New `applyVirtualEntitySoftKeys` applies `VirtualEntities` keys on every run, right after the view-column sync (view name as `TableName`, string `PrimaryKey` normalized). Relationships are rebuilt in the same run when a key changed. `applySoftPKFKConfig` keeps handling table entries only.
  - `processVirtualEntityConfig` creates the entity with logged INSERT statements (fixed CodeGen-generated ID, `Description` kept) instead of the unlogged `spCreateVirtualEntity` call, so the CodeGen_Run capture replays on other databases; it registers the entity in `NewEntityList`; `SchemaName` defaults to `dbo` as documented (was the core schema).
  - An `EntityName` already in use (compared without case) skips the entry with an error before anything is captured; a name derived from the view gets the `__<schema>` suffix, like table-backed entities.
  - The soft key writer skips a configured column that does not exist instead of writing an UPDATE that matches no row, and clears `IsUnique` on the columns of a composite `VirtualEntities` key.
  - `manageSingleVirtualEntity` no longer counts fields it just removed when it checks for a primary key, so a view without an `ID` column and without a configured key no longer aborts SQL generation. It matches view columns without case and sets the field name to the view's casing, so a key named in different case is not deleted and re-added.
  - Docs: Method 2 SQL includes the required `@PrimaryKeyFieldName`; the config template names the schema explicitly.

- d4e30c3: PostgreSQL migration conversion fixes found while converting the v6.2.0-edge.2 migrations.
  - sql-converter: BIT literals in `INSERT INTO t (...) SELECT ...` (CodeGen's EntityPermission grants) and in `COALESCE(<boolean column>, 0|1) = 0|1` (CodeGen's search-flag hygiene) are rewritten to TRUE/FALSE.
  - cli: `migrate convert --bake-codegen` and `migrate rebake` disable SQLOutput while baking, so CodeGen's no-artifact guard no longer silently refuses the capture's metadata SQL; forward baking now applies the captured CodeGen to the working database (the generator never executed it), so later migrations bake against the objects earlier ones created.
  - codegen-lib: a layered entity's base-view GRANTs are guarded once, not twice (the nested `DO $if_view_exists$` did not parse on PostgreSQL); the PostgreSQL view-regeneration fallback now restores dependents of dependents and their functions after DROP ... CASCADE.

- Updated dependencies [f555162]
- Updated dependencies [043f418]
- Updated dependencies [e97d95c]
- Updated dependencies [ff3097d]
- Updated dependencies [79279f2]
- Updated dependencies [3fbda62]
- Updated dependencies [eaa9455]
- Updated dependencies [ff00d60]
- Updated dependencies [2552b1e]
- Updated dependencies [660ef45]
- Updated dependencies [8fd1c46]
- Updated dependencies [21f9e15]
- Updated dependencies [28fdf22]
- Updated dependencies [4248fb3]
- Updated dependencies [f3c6161]
- Updated dependencies [01fafc6]
- Updated dependencies [35ffb95]
- Updated dependencies [5148534]
- Updated dependencies [0adaf76]
- Updated dependencies [ce1a5c3]
- Updated dependencies [513e608]
- Updated dependencies [ef43cf3]
- Updated dependencies [b44c7cf]
- Updated dependencies [26c0178]
- Updated dependencies [594f2e0]
- Updated dependencies [861cbf0]
- Updated dependencies [705ab4e]
- Updated dependencies [e51ce8a]
- Updated dependencies [96daca8]
- Updated dependencies [aa912ca]
- Updated dependencies [7e57b48]
- Updated dependencies [2ceedb4]
- Updated dependencies [7e57b48]
- Updated dependencies [14e2a3a]
- Updated dependencies [5986939]
- Updated dependencies [200e634]
- Updated dependencies [7408dbb]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [7e57b48]
- Updated dependencies [369e229]
- Updated dependencies [d13cf6b]
- Updated dependencies [2854a2e]
  - @memberjunction/ai-core-plus@6.2.0-edge.2
  - @memberjunction/core@6.2.0-edge.2
  - @memberjunction/ai@6.2.0-edge.2
  - @memberjunction/ai-prompts@6.2.0-edge.2
  - @memberjunction/aiengine@6.2.0-edge.2
  - @memberjunction/core-entities@6.2.0-edge.2
  - @memberjunction/core-entities-server@6.2.0-edge.2
  - @memberjunction/server-bootstrap-lite@6.2.0-edge.2
  - @memberjunction/generic-database-provider@6.2.0-edge.2
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.2
  - @memberjunction/postgresql-dataprovider@6.2.0-edge.2
  - @memberjunction/actions@6.2.0-edge.2
  - @memberjunction/global@6.2.0-edge.2
  - @memberjunction/actions-base@6.2.0-edge.2
  - @memberjunction/external-data-sources@6.2.0-edge.2
  - @memberjunction/external-data-source-databricks@6.2.0-edge.2
  - @memberjunction/external-data-source-mongodb@6.2.0-edge.2
  - @memberjunction/external-data-source-mysql@6.2.0-edge.2
  - @memberjunction/external-data-source-oracle@6.2.0-edge.2
  - @memberjunction/external-data-source-postgres@6.2.0-edge.2
  - @memberjunction/external-data-source-sqlserver@6.2.0-edge.2
  - @memberjunction/external-data-source-snowflake@6.2.0-edge.2
  - @memberjunction/query-processor@6.2.0-edge.2
  - @memberjunction/ai-provider-bundle@6.2.0-edge.2
  - @memberjunction/cli-core@6.2.0-edge.2
  - @memberjunction/config@6.2.0-edge.2
  - @memberjunction/sql-dialect@6.2.0-edge.2
  - @memberjunction/sql-parser@6.2.0-edge.2

## 6.2.0-edge.1

### Patch Changes

- 17cc774: Capture a numeric or single-value `IN (...)` CHECK constraint as an entity field value list (#3978).

  SQL Server renders a numeric or `bit` `IN (...)` CHECK with unquoted literals —
  `([Level]=(3) OR [Level]=(2) OR [Level]=(1))` — where a string list comes back quoted.
  `parseCheckConstraintValues` matched only the quoted form, so a numeric IN-list produced no
  `EntityFieldValue` rows and no `ValueListType='List'`: the field lost its validation _and_ its
  dropdown in Explorer, and with AI codegen off the constraint yielded nothing at all. The same
  regexes required at least two values, so a single-value list was never captured for any type.

  CodeGen now matches both literal forms and single-value lists, sorts an all-numeric list
  numerically, and returns no list rather than an empty one. Two field shapes are excluded after
  parsing, each no broader than its reason: a `bit` field (`IN (0,1)` is vacuous and `= 1` is a
  validator, not a dropdown) and a primary key carrying a _single_ value (`CHECK (ID=1)` is a
  single-row-table guard). A multi-value list on a natural-key primary key is still captured, as
  it was before.

  `@memberjunction/core` compares a numeric column's value list by numeric value rather than by
  string form, so `CHECK (Price IN (0.50, 1.00))` accepts the runtime value `1`. Without it the
  CodeGen change would make `Validate()` refuse values the database accepts.

  **If you regenerate against a schema that has one of these constraints, the generated property
  narrows.** A value list emits a literal union, so a numeric list now types the property as
  `1 | 2 | 3` (and its Zod schema as `z.union([z.literal(1), ...])`) instead of `number` — which
  means `entity.Level = someNumber` stops compiling until the value is a literal or the variable is
  typed to the union. This is what string value lists have always done; it is newly reachable for
  numeric and single-value constraints. Nothing in MJ's own generated code changes: across every
  migration MJ ships there are 292 string `IN (...)` CHECKs and no numeric or single-value ones.
  `ValueListType='ListOrUserEntry'` is unaffected — it keeps the widened base type.

  **SQL Server only.** PostgreSQL renders these constraints differently (`ARRAY[1, 2, 3]` for a
  numeric list, and spaced, cast equality such as `((one = 7))` for a single-value one), and
  `parsePgArrayConstraint` still extracts quoted elements only — so on PostgreSQL a numeric or
  single-value `IN (...)` CHECK continues to produce no value list. Tracked as #4713.

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

- Updated dependencies [ddcd666]
- Updated dependencies [a50948e]
- Updated dependencies [0eeb89d]
- Updated dependencies [15a4333]
- Updated dependencies [48f77ea]
- Updated dependencies [a3539d2]
- Updated dependencies [41274aa]
- Updated dependencies [5da3ad2]
- Updated dependencies [67f6c85]
- Updated dependencies [eb3a8d3]
- Updated dependencies [e1dd673]
- Updated dependencies [9b8a84e]
- Updated dependencies [c261eb8]
- Updated dependencies [520bd09]
- Updated dependencies [520bd09]
- Updated dependencies [307da67]
- Updated dependencies [7110019]
- Updated dependencies [a7da50b]
- Updated dependencies [1d43161]
- Updated dependencies [7110019]
- Updated dependencies [f2a4171]
- Updated dependencies [e482249]
- Updated dependencies [37e2f6b]
- Updated dependencies [17cc774]
- Updated dependencies [80905a1]
- Updated dependencies [6b08ebf]
- Updated dependencies [351ba9f]
  - @memberjunction/aiengine@6.2.0-edge.1
  - @memberjunction/ai@6.2.0-edge.1
  - @memberjunction/core-entities@6.2.0-edge.1
  - @memberjunction/ai-provider-bundle@6.2.0-edge.1
  - @memberjunction/ai-core-plus@6.2.0-edge.1
  - @memberjunction/ai-prompts@6.2.0-edge.1
  - @memberjunction/core-entities-server@6.2.0-edge.1
  - @memberjunction/server-bootstrap-lite@6.2.0-edge.1
  - @memberjunction/core@6.2.0-edge.1
  - @memberjunction/actions-base@6.2.0-edge.1
  - @memberjunction/actions@6.2.0-edge.1
  - @memberjunction/config@6.2.0-edge.1
  - @memberjunction/external-data-source-mongodb@6.2.0-edge.1
  - @memberjunction/external-data-sources@6.2.0-edge.1
  - @memberjunction/generic-database-provider@6.2.0-edge.1
  - @memberjunction/global@6.2.0-edge.1
  - @memberjunction/postgresql-dataprovider@6.2.0-edge.1
  - @memberjunction/query-processor@6.2.0-edge.1
  - @memberjunction/sql-dialect@6.2.0-edge.1
  - @memberjunction/sql-parser@6.2.0-edge.1
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.1
  - @memberjunction/external-data-source-databricks@6.2.0-edge.1
  - @memberjunction/external-data-source-mysql@6.2.0-edge.1
  - @memberjunction/external-data-source-oracle@6.2.0-edge.1
  - @memberjunction/external-data-source-postgres@6.2.0-edge.1
  - @memberjunction/external-data-source-sqlserver@6.2.0-edge.1
  - @memberjunction/external-data-source-snowflake@6.2.0-edge.1
  - @memberjunction/cli-core@6.2.0-edge.1

## 6.2.0-edge.0

### Minor Changes

- 58faa68: Ship the CodeGen validator for `AIAgentRunStep.NativeToolCallCount` as data (#4647).

  The migration that added the column and its CHECK constraint did not ship the `GeneratedCode` row CodeGen reads to emit the field's `Validate...` method. CodeGen only skips the LLM when a stored row's `Source` matches the live constraint definition exactly, so on a fresh database — which is what `CodeGen drift gate` builds, with AI disabled — no validator was emitted, while the committed `__mj.ts` contained one. That is a permanent drift no rerun can clear; it has been red on `next` since 2026-09-18.

  This adds the row, following the same pattern every other field-level validator already uses. No schema change and no runtime behaviour change.

### Patch Changes

- ee5c033: Fix a fresh `mj install` that could not boot MJAPI or Explorer (MemberJunction/MJ#4477). Since the schema-scale emit change, CodeGen produced the entity-subclass, GraphQL and Angular outputs by iterating a per-directory partition of the non-core entities. On a fresh database that list is empty, the partition was empty, and the generators were never called, so `packages/GeneratedEntities/src/generated/entity_subclasses.ts` and the Angular generated-forms module were never written while CodeGen still reported "complete". `partitionEntitiesByOutputDirectory` now always includes the default directory with an empty group when one is configured, restoring the pre-change behaviour of emitting an empty barrel. The installer's post-CodeGen artifact check now treats a missing `entity_subclasses.ts` as critical and names the missing file in the failure, instead of trusting the exit code.
- ce55864: Stop a working install from reporting itself as failed.

  The CodeGen AFTER commands end with a boot check that runs `npm start` in MJAPI with a 30-second timeout. `npm start` is a server — it cannot exit on its own, so the timeout is the only way it can ever end, and `runCommand` hardcoded `success: false` on that path. `runCodeGen` fails the pipeline on any unsuccessful command, so every distribution install that reached CodeGen printed `Installation failed` and exited 1 on a system where the API had booted fine (verified: 390 tables, 388 entities, 87 migrations, API answering `401 Authentication required`).

  `CommandInfo` gains `isDaemon`, which declares that staying up for the whole timeout is the pass. Exiting before the timeout is still a failure — a service that comes down on its own crashed — and `isDaemon` without a positive `timeout` is rejected up front rather than making CodeGen wait forever. Applied to the MJAPI boot check in both the shipped distribution config and the built-in default.

- 662d47e: CodeGen no longer leaves entities flagged searchable with nothing searchable on them.

  `createNewEntityInsertSQL` inserts every new entity with `AllowUserSearchAPI = 1`, but the per-field `IncludeInUserSearchAPI` flags are only ever set by the smart-field pipeline — which runs under `AdvancedGeneration.enabled`, i.e. `enableAdvancedGeneration ?? false`. **Advanced generation is off by default**, so on a default configuration that pipeline never runs and every entity lands flagged searchable with nothing flagged on it.

  That is not a harmless default. `UserSearchString` against such an entity is a documented no-op (#4581/#4582): the data provider ignores the term and returns the **unfiltered** table. Global search fans out to it on every keystroke and discards every row it gets back.

  A new deterministic pass runs after advanced generation and, deliberately, _regardless of whether it is enabled_:
  1. **Seed** — an entity with no searchable field gets its name-like columns flagged (`NAME_LIKE_FIELD_NAMES`: Name, Title, FirstName, LastName, …), capped at the existing per-entity maximum. Only fires when the entity has nothing flagged at all, so it fills a gap rather than overriding the model or a human.
  2. **Clear** — an entity _still_ left with no searchable field has `AllowUserSearchAPI` turned off, so it drops out of the fan-out instead of contributing noise.

  Order matters: seeding first means an entity whose name column was just flagged is no longer a candidate for being disabled. Both honor the `AutoUpdate*` opt-outs, which is how an operator pins a hand-made decision — and how the curated entries in `metadata/entities/.entity-search-exclusions.json` already protect themselves.

  **The seed keys on the field's NAME, not on `IsNameField`.** That flag is the obvious source and the wrong one. Measured against a real database, seeding from it selects 54 fields of which **41 are virtual** — the denormalized FK display columns CodeGen puts on views (`Action`, `Agent`, `Artifact`). Those are computed by JOIN, so a `LIKE` against them cannot seek any index, and flagging them would push 49 junction entities into the fan-out with unindexable predicates: exactly the cost `search-guardrails.ts` exists to prevent. It also selected identifiers (`RecordID`, `Token`, `ExternalSystemRecordID`) and a `Description`, which `isNarrativeFieldName` rejects on the LLM path. And it would not have fixed `MJ: Employees` — the entity behind the original report — whose only `IsNameField` is the virtual `FirstLast`. Keying on the name reaches its real `FirstName` / `LastName` columns.

  Seeded fields also get `UserSearchPredicateAPI = 'BeginsWith'`. `EntityField.UserSearchPredicateAPI` defaults to `'Contains'` in the database — `LIKE '%term%'`, the unindexable scan the guardrails exist to prevent — so flagging a field without setting the predicate would have made every seeded entity a full scan per keystroke.

  The seed also applies the entity-shape guardrails the LLM path uses (`entityLevelEnableBlockedReason`): log / audit / run-history tables and detail / line-item / step / param children are never seeded, whichever columns they carry. And it only touches entities where `AllowUserSearchAPI` is already on, so it cannot write flags into a curated exclusion and thereby disarm the clear.

  **Those shape guardrails match the final WORD, not a bare suffix**, and the distinction is load-bearing. The clear deliberately carries no shape filter — a genuine log table is exactly what should drop out of the fan-out — so the shapes the seed refuses are the shapes the clear disables. That means the list does not merely withhold help; it decides which entities lose search. A raw `LIKE '%Lines'` is a case-insensitive `endsWith` under the default collation, so it also caught `Pipelines`, `Guidelines`, `Timelines`, `Airlines`, `Deadlines` and `Baselines`; `'%Logs'` caught `Catalogs`, `Dialogs` and `Blogs`; `'%Audit%'` caught `Auditors`. MJ's own metadata was not exempt — `MJ: ML Training Pipelines` was caught by `'%Lines'`. Each of those would have been skipped by the seed and then disabled by the clear. Matching the trailing word keeps every intended shape (`Order Details`, `Audit Logs`, `MJ: AI Agent Runs`) while letting those fall through to the seed as ordinary entities.

  **The clear names what it disables.** `AutoUpdateAllowUserSearchAPI` defaults to `1`, so every entity is in scope unless an operator pinned it, and recovery is manual — flag a field by hand _and_ pin the flag, or the next run undoes the repair. The run output therefore lists the entities being turned off rather than reporting a count, because it is the only place that change is visible.

  **A failure of this pass now fails the run.** It compares before it writes, so when the probes cannot run nothing is written — which makes a broken pass indistinguishable from a pass with nothing to do: no SQL, no artifact, every gate green, and search flags silently never reconciled. Advanced generation can degrade quietly because it only ever adds model-suggested metadata; this one turns search off and is the only thing keeping `AllowUserSearchAPI` honest, so a run where it did not execute is not reported as a clean run.

  Full-text-search entities are exempt from both statements: an FTS entity is searchable through its index, and `createViewUserSearchSQL` takes the full-text branch before it ever reads `IncludeInUserSearchAPI`.

  `isNameLikeFieldName` now derives its pattern from the exported `NAME_LIKE_FIELD_NAMES`, so the generated SQL and the LLM-path predicate cannot drift apart.

  Both statements use `UPDATE ... WHERE <key> IN (subquery)` rather than the T-SQL-only `UPDATE ... FROM ... JOIN`, and go through the dialect helpers (`this.coalesce()`, not a literal `ISNULL`), so they run unchanged on PostgreSQL.

  The pass **compares before it writes**, the contract every-run config writers are held to. Each statement is emitted only when its own `COUNT` probe — built from the same candidate `SELECT` the `UPDATE` uses, so the two cannot drift — finds work, and the clear is probed _after_ the seed has run, since seeding changes which entities still have nothing searchable. This matters beyond tidiness: the two `UPDATE`s already converged on their own, but `LogSQLBatchAndExecute` writes whatever it is handed into the run's `CodeGen_Run_*.sql` capture whether or not a row moves. Emitting unconditionally left a capture file behind on every run, which is precisely what the drift gate's warm-twice stage fails on — the data was idempotent, the log was not. CodeGen now writes nothing at all once the database is already hygienic.

  **Known gap:** the clear is unconditional while the seed only repairs name-like columns. An entity whose only plausible search target is identifier-shaped (`Email`, `SKU`, `*Code`, `*Number` — shapes `isIdentifierFieldName` accepts) is disabled with no deterministic path back; an admin can still flag a field by hand and pin it with `AutoUpdateAllowUserSearchAPI = 0`. Measured against a live database this affects zero entities today — the only match, `MJ: Employees`, is already repaired by the name-shape seed.

- e6c8f53: CodeGen now creates organic-key `TransitiveView` bridge views on PostgreSQL (#4409).

  The DDL was hardcoded as SQL Server's `CREATE OR ALTER VIEW`, which PostgreSQL rejects, so any
  PostgreSQL deployment declaring a `TransitiveView` got neither the view nor the organic key it
  backs — and the run still reported success, because the failure is caught per key and logged.

  The statement now comes from a new provider hook, `CodeGenDatabaseProvider.generateCreateOrReplaceViewSQL`:
  - **SQL Server** — `CREATE OR ALTER VIEW`, unchanged in behavior.
  - **PostgreSQL** — `CREATE OR REPLACE VIEW`, falling back to drop-and-recreate when the body changes
    the column list (SQLSTATE `42P16`). The drop is not `CASCADE`: if a user-owned object depends on
    the view, the run fails with PostgreSQL's dependency error instead of silently destroying it.

  Also fixed: on SQL Server the view was logged to the `CodeGen_Run_*.sql` migration without a `GO`
  after it, so replaying that migration failed on the next statement. The view body is now documented
  as dialect-specific — on PostgreSQL it is not auto-quoted, so mixed-case identifiers must be quoted.

- Updated dependencies [abf8778]
- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [b518dfa]
- Updated dependencies [37891d3]
- Updated dependencies [6ad6434]
- Updated dependencies [7be1684]
- Updated dependencies [e1fd4c1]
- Updated dependencies [d122a41]
- Updated dependencies [6e6e3f1]
- Updated dependencies [9b5b489]
- Updated dependencies [683f652]
- Updated dependencies [a8be410]
- Updated dependencies [b87e4ac]
- Updated dependencies [f48dffc]
- Updated dependencies [630bb88]
- Updated dependencies [7658d68]
- Updated dependencies [44faf83]
- Updated dependencies [bfd67c6]
- Updated dependencies [575bfae]
- Updated dependencies [a17a228]
- Updated dependencies [ee1f0d9]
- Updated dependencies [104125c]
- Updated dependencies [5513c2a]
- Updated dependencies [8a5d2c0]
- Updated dependencies [3d633ed]
- Updated dependencies [e962151]
- Updated dependencies [2c590b0]
- Updated dependencies [fc3da91]
  - @memberjunction/actions-base@6.2.0-edge.0
  - @memberjunction/ai@6.2.0-edge.0
  - @memberjunction/aiengine@6.2.0-edge.0
  - @memberjunction/core-entities@6.2.0-edge.0
  - @memberjunction/ai-prompts@6.2.0-edge.0
  - @memberjunction/ai-core-plus@6.2.0-edge.0
  - @memberjunction/core@6.2.0-edge.0
  - @memberjunction/generic-database-provider@6.2.0-edge.0
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.0
  - @memberjunction/postgresql-dataprovider@6.2.0-edge.0
  - @memberjunction/server-bootstrap-lite@6.2.0-edge.0
  - @memberjunction/actions@6.2.0-edge.0
  - @memberjunction/sql-parser@6.2.0-edge.0
  - @memberjunction/core-entities-server@6.2.0-edge.0
  - @memberjunction/external-data-sources@6.2.0-edge.0
  - @memberjunction/external-data-source-databricks@6.2.0-edge.0
  - @memberjunction/external-data-source-mongodb@6.2.0-edge.0
  - @memberjunction/external-data-source-mysql@6.2.0-edge.0
  - @memberjunction/external-data-source-oracle@6.2.0-edge.0
  - @memberjunction/external-data-source-postgres@6.2.0-edge.0
  - @memberjunction/external-data-source-sqlserver@6.2.0-edge.0
  - @memberjunction/external-data-source-snowflake@6.2.0-edge.0
  - @memberjunction/query-processor@6.2.0-edge.0
  - @memberjunction/ai-provider-bundle@6.2.0-edge.0
  - @memberjunction/cli-core@6.2.0-edge.0
  - @memberjunction/config@6.2.0-edge.0
  - @memberjunction/global@6.2.0-edge.0
  - @memberjunction/sql-dialect@6.2.0-edge.0

## 6.1.0

### Minor Changes

- ee15cf7: Add AI Persona foundation schema (`AIPersona`, `AIPersonaVendor`, `AIModelPersona`, `AIAgentPersona`) and strongly typed JSONType interfaces (`IAIPersonaStyleDescriptors`, `IAIPersonaVendorSettings`, `IAIAgentPersonaStyleOverride`).
  - Introduce `AIPersona` catalog table with deterministic global name uniqueness for cross-modality catalog curation.
  - Introduce `AIPersonaVendor` for concrete vendor and modality bindings with typed `VendorSettingsObject` (`IAIPersonaVendorSettings` with native ElevenLabs settings).
  - Introduce `AIModelPersona` for model availability and priority sequences.
  - Introduce `AIAgentPersona` for agent persona assignments with filtered unique index `UQ_AIAgentPersona_OneDefaultPerAgent` and typed `StyleOverrideObject` (`IAIAgentPersonaStyleOverride`).
  - Add strongly-typed `<Field>Object` accessors in `MJAIPersonaEntity`, `MJAIPersonaVendorEntity`, and `MJAIAgentPersonaEntity`.
  - Scope CodeGen remote operations emission to `includeSchemas` and partition core vs non-core operations.

- 319a7ed: CodeGen: the SQL log is replayable again when default constraints are rewritten (#4187).

  The drop-default-constraint block CodeGen runs when a `__mj_CreatedAt` / `__mj_UpdatedAt` default does not match `GETUTCDATE()` opens with `DECLARE @constraintName`. CodeGen executes each block as its own query, so nothing fails at CodeGen time — but the SQL log writes the blocks back to back with no `GO`, and a migration built from that log (the documented `cat CodeGen_Run_*.sql >>` step) fails on a clean database with "The variable name '@constraintName' has already been declared". Reported against v6.1.0-edge.4 and edge.5, where `IdentityClaim` and `IdentityClaimType` ship `SYSUTCDATETIME()` defaults and trip the rewrite on every run.
  - `dropExistingDefaultConstraint` now emits the provider's batch separator after the block, matching the add-column path.
  - `SQLLogging.appendToSQLLogFile` forces a separator after any logged unit that declares a batch-scoped T-SQL variable (`DECLARE @…` at the start of a line, outside a routine body), so a caller that forgets the separator does not reintroduce the bug. An empty separator (PostgreSQL) no longer produces a stray blank line, and the four materialization emitters now pass the provider's separator instead of a hard-coded `GO`, so a PostgreSQL capture with a materialization no longer contains `GO` lines.
  - New migration `V202609071727__v6.1.x__IdentityClaim_UTC_Default_Normalization.sql` rewrites the four `IdentityClaim` / `IdentityClaimType` defaults to `GETUTCDATE()` so CodeGen stops churning them. Idempotent on databases where CodeGen already did so.

- 197fdf8: Achieve 100% CodeGen idempotency relative to database state and eliminate metadata churn across SQL Server and PostgreSQL:
  - **Idempotency (No-Change Runs)**: Running CodeGen against an unchanged schema produces zero diffs and zero surviving migration artifacts. The run report confirms `fieldsNew = 0`, `fieldsChanged = 0`. Empty capture files are cleaned up automatically.
  - **Minimal Blast Radius (Single-Column Changes)**: Adding a column to an entity modifies only that entity's artifacts (`__mj.ts`, specific entity zod/schema files, `generated.ts` type block, and `mjentity.form.component.*`). Sibling fields and other entities are strictly untouched.
  - **Field Metadata Lock & Migration Single Source of Truth**: Field categorization and metadata decisions are locked in the database via the field-metadata lock (`field-metadata-lock.ts`) and committed via the migration's CodeGen capture SQL, making migration SQL the authoritative single source of truth.
  - **Stable Form Submodule Partitioning**: Replaced array index-chunking in Angular form submodule generation with stable hash buckets of entity names, preventing unrelated form files from shifting when an entity is added or removed.
  - **Deterministic Ordering**: Unified entity, field, and relationship sorting around `OrdinalCompare` across TypeScript and SQL, eliminating locale and database collation discrepancies.
  - **MetadataSync Preservation**: Preserved runtime and CodeGen-managed fields during push synchronization while maintaining deterministic lookup index caching.
  - **Description Lock Protection**: Corrected inverted `AutoUpdateDescription` logic in `MJEntityFieldEntityExtended` and `MJEntityEntityExtended` so that user edits to `Description` flip `AutoUpdateDescription` to `false`, preventing subsequent CodeGen runs from overwriting customized descriptions.

- cd520e2: perf(codegen): narrow the `vwSQLColumnsAndEntityFields` introspection view to user objects.

  The view that drives CodeGen's per-field metadata sync scanned `sys.all_columns` / `sys.all_objects`, which include every system and internal-table column (~10× the rows actually needed). It now reads the user-object catalog views `sys.columns` / `sys.objects` instead — three catalog references swapped, no columns, joins, or predicates changed.

  On a 500-table synthetic schema a full cold CodeGen run dropped **190.7s → 105.9s (−44.5%)**, almost entirely from the "update existing fields" phase (~53s → ~5s); the gain scales with schema size. Generated output (SQL objects, entity classes, Angular forms) is byte-for-byte identical, verified against a golden-diff gate.

  The swap is behaviorally identical for every entity-bearing row CodeGen consumes. The only rows it drops are `sys`-internal objects (e.g. `sys.trace_xe_*`) that carry no `EntityID` and were already discarded downstream — so it is not a blanket "identical results" for arbitrary catalog introspection, only for the rows CodeGen uses.

  Ships as migration `V202608041347__v6.1.x__CodeGen_Introspection_View_Perf.sql`.

- d79fe39: Add Embedded Records: an opt-in 1:1 owner-held companion on BaseEntity so a record and the peer its FK points at (Deal.OrderID → Order) load, validate and persist as one unit — inverted save order, recursive companion serialization, CodeGen emission from EntityField.EmbeddedRecord.
- c996a56: Field-Level Security: per-field Read/Update/Create control by role.

  Field security is switched **on or off per entity**, explicitly, via a new
  `Entity.EnableFieldLevelSecurity` flag. Nothing is inferred from whether permission rows happen to
  exist, so adding a rule can never change access on an entity that has not opted in.

  A new `EntityFieldPermission` table holds one row per (field, role) with three independent
  verbs — `ReadAccess`, `UpdateAccess`, `CreateAccess` — each `Allow`, `Deny`, or `No Access`:
  - **`No Access`** is neutral, and the default. It grants nothing and blocks nothing; another
    role's Allow still wins.
  - **`Allow`** grants the action for that role.
  - **`Deny`** wins over everything. One Deny anywhere across the user's roles beats any number of
    Allows.

  **Read is required for Update and Create.** A field a user cannot see is one they cannot change,
  so this is enforced twice: a CHECK constraint refuses the combination within a row, and the
  aggregation clamps it again across roles — because two individually legal rows held by one user
  (role A grants Read+Update, role B denies Read) would otherwise aggregate to write-only access
  that no constraint could see.

  **Turning the flag on is safe.** It snapshots the entity's existing entity-level permissions into
  per-field rows, so enabling changes nothing until an administrator tightens a specific field.
  Turning it off keeps the rows, inactive, so re-enabling does not lose the configuration. Those rows
  maintain themselves: adding a column, granting a role entity access, or dropping either one is
  reconciled automatically, and an administrator's tightening is never overwritten by that process.

  **Nobody is exempt** — no admin bypass, no Owner carve-out, and no exempt account anywhere in
  permission evaluation. That includes the **MJ system user**, the account the server runs its own
  work as: it is not special-cased at runtime, and gets its access from ordinary `Allow` rows
  written for the standard roles it holds. What is protected instead is the CONFIGURATION — a rule
  that _denies_ anything to a role the system user holds is refused, and so is giving that account a
  role which already denies a field. Grants save normally, since they are what the server's own
  access depends on. Restricting that account would matter because its engine caches are
  process-wide, so a partially loaded cache would reach every user; a configuration rule stops that
  somewhere an administrator can see it, rather than behind a bypass that has to be trusted.
  Primary keys, `__mj_` columns, and the security/identity entities can never be restricted.

  Enforcement (server-side and authoritative):
  - **Reads.** Denied columns are stripped from RunView results on both the cache-hit and cache-miss
    paths, and from single-record GraphQL responses.
  - **The audit trail.** `MJ: Record Changes` rows carry another entity's old and new values, and the
    audit entity's own field security is off — so without a dedicated control, anyone with entity read
    on it could read a denied field straight out of the payload, in the default configuration. Each
    row is now projected against **the entity it is about**, resolved per row from its `EntityID`:
    denied keys are dropped from `ChangesJSON` and `FullRecordJSON`, and `ChangesDescription` is
    withheld entirely. Prose cannot be safely redacted — it would leak on the first value that
    appears in an unexpected form — so it is dropped rather than edited, and callers degrade to a
    generic label. Rows are never hidden: a user denied one field still sees that a record changed,
    when, by whom, and which of the fields they may read. It fails closed when the subject entity
    cannot be resolved, including when a query narrows `Fields` such that no `EntityID` reaches the
    projection — otherwise `Fields: ['ChangesJSON']` would be a one-parameter bypass. Payload queries
    in the platform now select `EntityID` alongside; a saved query reading Record Changes directly is
    not projected, for the same reason no `RunQuery` is. On the write side, an update to a Record
    Change from a caller carrying any denial ignores every payload column the client sends and
    reloads the stored values first — a narrowed payload hydrates as an ordinary loaded value and
    save-SQL generation writes every field, so without this a restricted user editing `Comments`
    would silently overwrite the audit payload with the narrowed copy they were shown. Nothing is
    manufactured anywhere in this path: a reader gets the stored value or a strict subset of it, and
    only the stored value is ever persisted.
  - **Caller-written SQL.** A request is rejected if `ExtraFilter`, `OrderBy`, or an `Aggregates`
    expression names a denied field. Without this, `MIN(Salary)` or `Salary > 200000` reads the
    values back without the column ever appearing in a result. `UserSearchString` is not rejected;
    denied fields are simply excluded from the search.
  - **Writes.** A save that changes a field the user cannot update is rejected. Values a client
    sends for fields it cannot read are ignored — such a field was absent from every payload that
    client received, so any value coming back is fabricated by the transport.
  - **Creates.** A value supplied for a field the user may not create is dropped and the column
    takes its default. This never rejects: an error naming the field would confirm it exists and is
    restricted, and silently defaulting is what an unrestricted user gets by leaving it blank.
  - **Typed accessors.** `BaseEntity.Get()` and `.Set()` throw for a field the user cannot read, so
    a restricted field surfaces as a clear failure rather than a silent blank. Entity forms check
    access before rendering, so a denied field is simply not shown.
  - **Direct database connections (SQL Server only).** CodeGen emits column-level `DENY SELECT` on
    base views for roles with an explicit `ReadAccess = 'Deny'` rule on an enabled entity, restricted
    to custom DBA-created roles, and skips any role a service login belongs to. PostgreSQL emits
    nothing — it has no DENY, so Deny-wins cannot be expressed there. See the guide.

  RunView caching is unchanged for everyone else: the server keeps full-width slots shared across
  users and narrows each response at read time, so a permission change takes effect on the next
  metadata refresh without invalidating cached results. Browsers key their own cache on the fields
  the user may see, so tightening access does not leave a stale column on screen.

  Also in this release:
  - **Permission removal now reaches the database.** CodeGen reads live permission state and
    re-asserts it each run, so deleting a permission row actually revokes the grant or deny.
    Previously CodeGen only ever added grants, so a deleted `EntityPermission` row left its `GRANT`
    in place until the view happened to be rebuilt.
  - **Partial entity objects are now safe.** `EntityField` gains a not-loaded marker, set when the
    data an entity was loaded from left a field out. Such fields are skipped on save, are never
    dirty, and are exempt from the required-field check, so the stored value is kept instead of
    being overwritten with a default. This fixes silent data loss when a user edits an unrelated
    field on a record containing columns they cannot read.
  - **`entity_object` requests always fetch every column the user may see**, whether or not the
    query is cacheable. This was already true on the server but not for clients, so a client could
    build a partial entity and write defaults over real data on the next save.
  - **Server-side `BaseEngine` loads now run as the MJ system user**, regardless of which caller
    reached `Config()` first. Engine data is infrastructure: the cache is process-wide and shared by
    every user of the process, so its contents must not depend on the first caller's permissions — one
    carrying entity denials, RLS row scoping, or field denials would otherwise seal a partial cache
    that then serves everyone until restart. The identity is sticky once applied, so a later
    `Config(forceRefresh, someUser)` cannot pull the shared cache back under that user's permissions.
    Restricting what a given user may SEE stays where it belongs, at the point data is served to them.
    Client-side (`ProviderType.Network`) behavior is unchanged. Resolution goes through a new
    ClassFactory seam, `WellKnownUserSource` in `@memberjunction/core`, whose server-side
    implementation answers from `UserCache`; when nothing is registered — a browser, a test, a
    database with no such row — the engine degrades to acting as the caller exactly as before, with a
    once-per-engine-class warning. This is a pre-existing `BaseEngine` defect fixed alongside field
    security rather than because of it: neither depends on the other, though it is what lets the guide
    say engine caches cannot be narrowed by a restricted caller.

  New guide: `guides/FIELD_LEVEL_SECURITY_GUIDE.md`. Read the configuration limits before
  restricting anything. Saved queries are not field-filtered; run access to a query is the grant.

- c996a56: Field-Level Security: NOT NULL columns can now be restricted.

  **BREAKING (GraphQL schema).** Generated object types lose non-nullability on roughly **2,150 of
  4,650 restrictable fields, across all 384 generated object types** — `String!` becomes `String`, and
  likewise for the other scalars. Any external consumer holding GraphQL types generated against the
  previous schema will fail to compile against this one until those types are regenerated; a consumer
  that reads the fields without regenerating sees no runtime change. Input types are **not** affected,
  so no write contract changes. Non-nullability is retained only where field security is structurally
  incapable of stripping a value: primary keys and `__mj_` system columns.

  The guide previously said not to restrict a NOT NULL column, because the generated GraphQL object
  types marked those fields non-nullable and an FLS-omitted value then failed response serialization.
  That constraint is gone, and with it the largest gap in what the feature could actually protect —
  roughly 2,150 of 4,650 restrictable fields were off-limits, including the ~400 foreign-key display
  columns that inherit non-nullability from the key they display ("hide which client this contract
  belongs to" is a common ask, and it did not work).

  The underlying error was one wrong inference. A column's NOT NULL constraint and a GraphQL `!` say
  different things — "no ROW stores an empty value here" versus "every RESPONSE, to every caller,
  carries a value here" — and the second does not follow from the first. They coincided only while
  every caller saw every column of every row they could read, which is exactly what field security
  ends. Generated output types are now non-nullable only where FLS is structurally incapable of
  stripping a field: primary keys and `__mj_` system columns. **Input types are unchanged** — they
  carry the write contract, which the database constraint does still govern.

  Symptoms this removes, all of which required a denied NOT NULL column: single-record loads nulling
  the entire record, typed list queries nulling the entire query, and — the worst — a mutation whose
  write landed in the database while its response failed to serialize, so the client reported a
  failed save for an edit that had actually succeeded.

  **`ReadableFields___`** is added to every generated object type. Deleting a denied key server-side
  is not sufficient on its own: GraphQL emits every field the client _selected_, so a denied field
  that was asked for arrives as an explicit `null` indistinguishable from a genuine one. The client
  cannot settle that from its own metadata — that copy is stale in the window after a permission
  change, and may be filtered away entirely once metadata tiering lands. The server now states it
  in-band for the request that actually ran. It lists **readable** fields rather than denied ones
  deliberately: naming denied fields would hand back precisely what metadata filtering exists to
  withhold.

  Also in this release:
  - **Read-only fields no longer receive write permissions.** A joined display column or computed
    field cannot be written through the API by anyone, so Update and Create verbs on one decide
    nothing. Reconciliation was authoring `Allow` on both across ~1,000 such fields per qualifying
    role — rows that read as granted permissions and were inert. They are now `No Access`, the
    save-time guard refuses a rule that sets them, and the system-user access guard no longer reads
    their absence as lost access. Read is untouched.
  - **Two paths that returned a record's NAME without checking field security are closed.** The
    `GetEntityRecordName` query took no user context at all, so a caller denied read on an entity's
    name field could still obtain it — and the foreign-key control in forms falls through to that
    query _precisely when_ the joined display column is denied, so the fallback that exists to handle
    a denial was the thing that defeated it. Separately, `BaseEntity.GetRecordName()` read through
    `Get()`, which throws for a denied field, and it runs automatically after every load and save —
    so denying an entity's name field made every record on it fail to open. Both now degrade to the
    primary key.
  - **A write refusal on a field you can read now names the missing permission** rather than using
    the ambiguous "does not exist on entity … or you do not have access to it". That wording exists
    to stop a caller probing which columns a deployment treats as sensitive, which is a question
    about fields they cannot _read_; when they can see the field and its value, it only tells them a
    field they are looking at might not exist. Read denials keep the ambiguous wording.
  - **The view-configuration panel no longer offers denied fields as columns.**

- 1d88e00: Layered base views: an entity can now have BOTH a generated base view and a custom one over it

  `BaseViewGenerated = 0` was all-or-nothing. To add one computed column an application inherited the
  entire generated view — every related-entity display join, the geo join, the recursive root-ID
  `OUTER APPLY`, the soft-delete predicate — and had to hand-maintain it from then on. Add a foreign
  key later and its display field simply never appeared, because nothing regenerated the join: the
  column was absent rather than wrong, so nothing errored and no test noticed. It also froze the entity
  at whatever CodeGen produced the day the view was copied.

  New `Entity.GeneratedBaseViewName`: when set, CodeGen writes its full generated view under THAT name
  and the application owns `BaseView`, wrapping it —

  ```sql
  CREATE VIEW vwOrderHeaders AS
  SELECT g.*, CASE WHEN ... END AS IsOverdue
  FROM   vwOrderHeadersGenerated g;
  ```

  Everything underneath keeps regenerating, so a new foreign key appears on its own, and the custom
  layer stays a few reviewable lines. Columns it adds become first-class virtual `EntityField` rows and
  are returned by `spCreate`/`spUpdate`/`spDelete`, which read `BaseView`.

  Additive: `NULL` — every existing entity — reproduces the previous behaviour exactly. No install
  changes unless it opts in.

  SQL Server only. CodeGen throws on a layered entity under PostgreSQL, which expands `SELECT *` at
  view creation and freezes it, has no `sp_refreshview` equivalent, and never recreates the
  application-owned outer view — so a late-added column would silently never reach it, the exact
  failure this feature exists to prevent. Fully custom base views are unaffected on both dialects.

  Also adds `EntityInfo.GeneratedViewName` (the single resolution of "which view does CodeGen write",
  derived from `HasLayeredBaseView` so the two cannot disagree) and `EntityInfo.HasLayeredBaseView`;
  orders `sp_refreshview` inner-before-outer, since the custom layer's `SELECT g.*` caches its column
  list and refreshing the outer against a stale inner leaves new columns missing; guards the refresh
  and grants aimed at the application-owned outer view on its existence, so the first CodeGen pass —
  which necessarily runs before that view can exist — bootstraps instead of failing; lets a layered
  entity's inner view self-heal through the failed-refresh regeneration path; and refuses a
  self-referencing name via a CHECK constraint and a case-insensitive comparison.

- 7300953: Query & Entity Materialization — snapshot a stored Query's result (or an entity's base view) into a physical table that IS its own read-only entity, refreshed on a schedule with an atomic wrapper-view swap. Base-view (entity) materialization is cross-engine (SQL Server + PostgreSQL); query materialization runs on SQL Server today and becomes cross-engine once the pre-existing `spCreateVirtualEntity` support proc is ported to PostgreSQL (tracked with the broader PG parity effort). The refresh SQL and read path are cross-engine on both.
  - **New `@memberjunction/materialization`** package: the refresh engine (`MaterializationRefresher`) — full-rebuild (shadow table + atomic view swap), `DirtyGroupRecompute` and MERGE-upsert `Incremental` strategies for keyed aggregations, combined-key `SHA2_256` surrogate hashing, and the advisory `MaterializationFreshness` mixed-freshness inspector.
  - **CodeGen** (`codegen-lib`): materializes flagged stored Queries + entity base views (cross-engine DDL, wrapper view, read-only Virtual Entity minting, migration-reuse detection); parameterization (row-filter → materialize-broad + read-time predicate); aggregation-key auto-detection; RLS-downgrade gate; and `DriftHold` flag-and-hold drift detection.
  - **Read path**: `RunViewParams.DataSource: 'Live' | 'Materialized'` (`core`) routed by `GenericDatabaseProvider.GetEffectiveBaseView`, plumbed through the GraphQL layer (`server`, `graphql-dataprovider`).
  - **Scheduling** (`scheduling-engine`): `MaterializationRefreshScheduledJobDriver` sweeps due materializations (skips `Disabled`/`DriftHold`).
  - **`core-entities` / `ng-core-entity-forms`**: generated `MJ: Materialized Results` + `MJ: Materialized Result Queries` (join) entities + `Query.IsMaterialized` + forms. The MR↔Query link lives in the `MaterializedResultQuery` join table — there is no `MaterializedResult.SourceQueryID` / `Query.MaterializedResultID` FK — avoiding the circular dependency of the direct-FK design.

  See `plans/query-entity-materialization.md` for the full design.

- 7300953: Query Materialization — Phase 2: parameterized RowFilterBroad read-time injection. A caller can now run a materialized parameterized stored Query with `RunQueryParams.DataSource: 'Materialized'` and the provider serves it from the broad materialized table with the query's row-filter parameters injected as **bound** read-time predicates, falling back to the live query on any uncertainty (serving live is always correct).
  - **`codegen-lib`**: the render-and-diff verifier now captures each row-filter predicate's operator + value shape (normalized to `column <op> value`, flipping `value < column`); `qualifyParameterizedQuery` builds a structured `ReadFilterSpec` and gates it to a safe operator whitelist (`=, !=, <>, <, >, <=, >=, IN, NOT IN` — `LIKE`/`IS`/`BETWEEN` stay live-only); `manage-metadata` persists the spec and enables Bucket-1 materialization. New migration adds `MaterializedResult.ReadFilterSpec` (+ the CodeGen-regenerated view/procs/EntityField).
  - **`core`**: `RunQueryParams.DataSource: 'Live' | 'Materialized'` (mirrors `RunViewParams`).
  - **`generic-database-provider`**: `InternalRunQuery` redirects a `DataSource:'Materialized'` read to `SELECT … FROM <materialized view> WHERE <spec predicates>` with values **bound** (never interpolated), and falls back to live on any doubt — not opted in, not fresh/Active, a parameter absent from the spec, an unsafe operator, or an execution error.
  - **`server` / `graphql-dataprovider`**: `DataSource` threaded through the RunQuery GraphQL surface (singular, batch, cache-check, and SystemUser paths).

  Proven by a differential reconstruction proof (13/13, real SQL Server) and a full provider-level `RunQuery` E2E (16/16). See `plans/query-entity-materialization-phase2.md`. Stacks on the Phase 1 materialization PR (merges after it).

- b46330e: feat(codegen,core): full-stack recursive foreign key support with automated TVF suites, base view projections, and hierarchy traversal APIs
  - **Database / TVF Suite**: CodeGen automatically emits 4 table-valued functions per recursive self-referencing foreign key on both SQL Server (T-SQL) and PostgreSQL (PL/pgSQL):
    - `fn<Table><Field>_GetHierarchyMeta` (computes `RootID`, `Depth`, materialized `Path`, `IsLeaf`, and `ChildCount`)
    - `fn<Table><Field>_GetDescendants` (full subtree retrieval with cycle detection)
    - `fn<Table><Field>_GetAncestors` (materialized path-based ancestor retrieval)
    - `fn<Table><Field>_GetRootID` (top-level root resolver)
  - **Base View Projections**: Every base view (`vw<Entities>`) automatically joins the hierarchy metadata via lateral joins (`OUTER APPLY` in SQL Server, `LEFT JOIN LATERAL` in PostgreSQL), projecting `[Root<Field>]`, `[<Field>Depth]`, `[<Field>Path]`, `[<Field>IsLeaf]`, and `[<Field>ChildCount]`.
  - **`BaseEntity` & Generated Subclasses**:
    - `BaseEntity` in `@memberjunction/core` provides generic hierarchy traversal methods `GetDescendants<T>()`, `GetAncestors<T>()`, and `GetChildren<T>()` with automated `ParentID` and recursive FK resolution.
    - CodeGen generates strongly-typed convenience methods (`entity.GetDescendants()`, `entity.GetAncestors()`, `entity.GetChildren()`) on all generated entity subclasses with self-referencing foreign keys.
  - **Documentation**: Added comprehensive architectural documentation in [`guides/RECURSIVE_FOREIGN_KEYS_AND_HIERARCHIES_GUIDE.md`](guides/RECURSIVE_FOREIGN_KEYS_AND_HIERARCHIES_GUIDE.md) and cross-referenced in package READMEs.

- bae672c: CodeGen now emits a composite index over an entity's **soft** primary key, closing a gap where nothing in the stack ever indexed one.

  A soft PK exists only in metadata — `IsPrimaryKey` and `IsSoftPrimaryKey` both set, with no `PRIMARY KEY` constraint and no unique index on the table. Integration tables are built that way deliberately, because their keys are _inferred_ and a constraint would reject valid rows whenever an inference is wrong.

  The cost of that choice landed on MJ's own write path. A create calls `InnerLoad` on the key to check for an existing row; a genuinely new record matches nothing; and a not-found lookup cannot short-circuit, so it scans the entire heap before concluding the row is absent. Every create scans the whole table, the table grows, and the scan grows with it — so a sync decays as it runs. Measured live at 345 → 574 → 864 ms per record across consecutive batches of one connector, with nothing saturated (DB CPU 57%, log write 13%, sessions 0, app CPU 5.7%, memory flat).

  Three mechanisms each declined to cover it: the integration DDL generator emits no index on the key columns; `generateForeignKeyIndexes` skips primary keys on the reasoning that "a primary key is already covered by its own index" (true for a real PK, false by definition for a soft one); and the missing-index probe reads `sys.foreign_keys`, which these tables have none of.
  - One **non-unique composite** index in ordinal order, since the lookup is an equality match on the whole key and uniqueness is exactly what the soft-PK design refuses to assert.
  - Idempotent (`IF NOT EXISTS` / `sys.indexes` check), so it **backfills existing tables** on the next codegen pass rather than only covering newly created ones.
  - A key column the dialect cannot index (an unbounded string — `Length: -1`) produces an explanatory comment in the generated file naming the offending column, never a silently absent index.
  - New `auto_index_soft_primary_keys` setting, defaulting to `true`. Deliberately separate from `auto_index_foreign_keys`: an opinion about indexing foreign keys for joins and filters is not an opinion about the engine's own per-record existence check.

  No effect on entities with a real primary key, which is nearly all of them.

### Patch Changes

- f5e91a7: A new schema gets its Application on PostgreSQL

  `createNewApplication` named the `Application` columns unquoted, and `conditionalInsert` wraps that statement in PG's `DO $$ ... $$` block — which the identifier auto-quoter skips wholesale, since it cannot know whether a dollar-quoted block holds SQL or literal text. `ID` therefore reached PostgreSQL folded to `id`, and the INSERT failed on every run. It failed silently: the method catches, logs and returns null, and its caller logs and carries on, so CodeGen finished green while the schema got no Application and every one of its entities rendered in the UI's "System & Other" bucket. SQL Server resolves the unquoted identifiers case-insensitively, which is why this survived unnoticed since before 5.49.

  The columns are now quoted through `qi()`, matching the sibling `ApplicationRole` insert a few lines below. `conditionalInsertSQL` now documents the pre-quoting contract that makes it the one exception to this file's usual "write identifiers bare, the auto-quoter handles it" convention.

- d735407: Class-registration manifests are emitted in chunks, so the array stops being one union away from not compiling.

  `mj codegen manifest` wrote every discovered `@RegisterClass` class into a single array literal. TypeScript computes the best common type of an array literal's elements **even when the declaration is annotated `any[]`**, so that literal produces a union with one member per distinct constructor. Past roughly a thousand members the checker refuses to represent it and the file fails with `TS2590: Expression produces a union type that is too complex to represent`, reported at the `[` with nothing else wrong.

  It is a cliff, not a slope. The manifest compiles fine until the day one package registers one more class, and then every consumer of the bootstrap package stops building at once — with an error that points at generated code and names nothing that changed. `@memberjunction/server-bootstrap` was at 1,009 registrations; five new classes in one branch was enough to cross it.

  The emitter now writes `CLASS_REGISTRATIONS_0…N` at 200 entries each and exports their concatenation, so each inferred union is bounded by the chunk size no matter how large the dependency tree grows. Consumers are unaffected: `CLASS_REGISTRATIONS` is the same `any[]` with the same contents in the same order, and every class reference is still a static code path the bundler cannot tree-shake. Verified against a 1,300-class reproduction: the flat literal fails with TS2590, the chunked form compiles.

- d430fa5: Auto-created schema "bucket" Applications are now hidden from new users. `createNewApplication`'s
  INSERT omitted `DefaultForNewUser`, so the DB default of `1` won — every schema-named bucket app
  (`__mj_MySchema`, "Generated for schema") landed visible in each new user's app switcher, while a
  UI app's human-authored metadata Application often ships hidden. The bucket exists to carry entity
  links, role grants, and `SchemaAutoAddNewEntities`; it is plumbing, not a product, and is now
  emitted with `DefaultForNewUser = 0`. Affects newly emitted captures only — existing captured
  baselines keep their old INSERT until recaptured.
- 2f305df: CodeGen: every `EntityField` insert carries an apply-time `Sequence`, and the CI gate catches any literal (#4202).

  #4048 (v6.1.0-edge.4) changed `getPendingEntityFieldINSERTSQL` to write the catalog ordinal as a literal, preceded by a `+100000` "park" `UPDATE` of the entity's existing rows. That is safe within one CodeGen run, where `spUpdateExistingEntityFieldsFromSchema` renumbers everything moments later, but not across two migrations replayed on a fresh database: Flyway runs every versioned migration before the repeatable renumber, so the second migration's park has nothing reliable to move and its INSERT collides on `UQ_EntityField_EntityID_Sequence`. The failure then reports itself as an unrelated FK error against `EntityFieldValue`. Two further emitters (virtual-entity fields and IS-A parent fields) resolved their `Sequence` at run time and wrote it as a literal too.
  - All three emitters use one helper, `applyTimeEntityFieldSequenceSQL`: `(SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [EntityField] WHERE [EntityID] = '…')`. Unique on any database in any order; the renumber makes the value disposable. The park and the run-time `nextAvailableEntityFieldSequence` lookup are gone. `IncludeFirstNFieldsAsDefaultInView` is honored by schema ordinal again (it compared against the placeholder and could never match).
  - `.github/scripts/check-migration-entityfield-sequence.mjs` is a positional parser: it finds the `Sequence` column in the INSERT's column list and flags any bare integer in that position of every `VALUES` tuple, either quoting dialect, comments and string literals masked. It reports only lines a PR adds to Flyway versioned migrations (baselines and `tests/` fixtures are out of scope) and works from any directory, on the working tree and untracked files locally. The previous detector matched only the six-digit `100000` band and was never wired into CI; the "Check migrations" workflow now runs its self-test on every PR and the scan, blocking, on PRs that touch `migrations/`.

- 099b4d9: An AI-generated entity name is validated before it is used, a failed entity INSERT propagates instead of being swallowed (so the surrounding transaction can roll back rather than commit a partial set of new entities), a rolled-back batch no longer leaves its names in the process-static new-entity list, and in-process CodeGen runs with advanced generation off unless `RSU_CODEGEN_ADVANCED_GENERATION=1`.
- 5ef97ff: Fix two PostgreSQL-only defects that made IS-A (Table-Per-Type) inheritance silently do nothing on PostgreSQL. Both were caught-and-logged, so CodeGen ran to completion with a zero exit code while every declared IS-A relationship was skipped — the end state was an entity that registered and queried normally but had `Entity.ParentID` NULL, no mirrored parent fields, no parent JOIN in its base view, and a `Save()` that never wrote the parent row.
  1. **`processISARelationshipConfig` could not look up entities at all.** The lookup used `(@SchemaName IS NULL OR SchemaName = @SchemaName)`; the parameter's only unambiguous use is `IS NULL`, so PostgreSQL had no type to infer and failed to prepare the statement — `could not determine data type of parameter $2`. Every `ISARelationships` entry in `additionalSchemaInfo` was therefore skipped with a logged error. The predicate is now composed conditionally (emitted, with its parameter, only when a schema is declared), which is portable to both dialects without a cast.
  2. **`manageSingleEntityParentFields` threw before mirroring any field.** Its `EntityField` read and update referenced mixed-case columns unquoted — `SELECT ID, IsVirtual, Type, Length, …` — which PostgreSQL folds to lower case: `column "length" does not exist`. All identifiers now go through `qi()`.

  SQL Server was unaffected by both (it infers the parameter type from the other side of the `OR`, and resolves identifiers case-insensitively), which is why this survived: the only shipping consumer of IS-A authors T-SQL first and had exercised it exclusively on SQL Server.

  Adds `isa-postgres-portability.test.ts`, which composes the SQL through real `PostgreSQLDialect` and `SQLServerDialect` instances and asserts the contracts directly: no parameter is ever emitted whose only use is `@p IS NULL`, every placeholder in the composed SQL is bound, the Name-then-BaseTable match order is preserved, each dialect's row limit is honoured, and every mixed-case `EntityField` identifier survives quoting with its case intact.

- 62e0707: CodeGen no longer deletes committed `Validate()` overrides when it runs without AI.

  `ManageMetadataBase.generatedValidators` — the list `GenerateValidateFunction` reads to emit each entity's `Validate()` override — was populated in only one of `runCodeGen`'s two branches. On the skip-database path `loadGeneratedCode` read the persisted `GeneratedCode` records; on the database-generation path the sole source was `runValidationGeneration`, which requires AI. File generation runs on both paths, so a full `mj codegen --no-ai` emitted the entity subclasses as though no validators existed and removed every committed override — not "declined to add new ones", deleted the existing ones.

  That is how v6.1.0-edge.5's 56 overrides disappeared in `197fdf8376`, a full regeneration whose commit message and changeset mention validation nowhere. The `codegen-drift` CI gate then held the loss in place, because it runs `codegen --no-ai` and requires the committed artifacts to match that output.

  Persisted validators are now loaded on every path, before file generation. Safe on the AI path too: `GenerateValidateFunction` already deduplicates by `functionName` over a deterministic sort, so a validator both freshly generated and read back from `GeneratedCode` yields one emission rather than two.

- 6673f51: Scope createNewEntityFieldsFromSchema to excludeSchemas (the compiled includeSchemas allow-list) so an Open App CodeGen run does not INSERT EntityField rows for sibling schemas.
- c49a34a: Smart Field Identification could clear `IsNameField` and nominate nothing in its place, leaving an
  entity with **zero** name fields — and it did that by overriding a correct deterministic answer,
  not by failing to produce one. The pending-fields SQL emits `IIF(sf.FieldName = 'Name', 1, 0)`, so
  the flag was already right before the AI pass ran; the AI pass then removed it.

  The trigger is an IS-A (Table-Per-Type) child. Its `Name` is virtual by construction — the column
  lives on the parent table and reaches the child through the view's IS-A join — and
  `isFieldEligibleForNameField` blanket-rejected virtual fields. With nothing eligible,
  `selectNameFieldWinner` returned `null` and `applyNameFieldUpdates`' clear-loop wiped the flag it
  found. Downstream, everything that resolves a record's display value loses it: FK lookups to that
  entity render the raw UUID, and `getIsNameFieldForSingleEntity` has no field to denormalize into
  referencing base views. Silent, and it _removes_ correct metadata rather than merely failing to add
  any.

  Two independent guards, either of which would have prevented it:

  **Virtual fields are no longer rejected wholesale.** An IS-A inherited field is eligible, identified
  by `IsVirtual = 1 AND AllowUpdateAPI = 1` — the pair `syncISAParentFields` and
  `buildParentChainContext` already use, and unambiguous here: every virtual column discovered from a
  base view is inserted with `AllowUpdateAPI = 0`, and the IS-A sync is the only thing that sets it
  back. A borrowed FK-name column therefore cannot qualify, so the reasons virtual fields were
  rejected in the first place — the unbuildable self-FK view join, and a name that is itself a
  borrowed FK-name resolving circularly — still hold everywhere they applied.

  **Never clear without replacing.** Eligibility splits along the line that was being conflated:
  `isNameFieldTypeSafe` (a primary key, a non-text type or unbounded MAX text is _wrong_, and
  corrupts the SQL type of every FK-name virtual field that joins to this entity) versus virtuality (a
  _worse_ choice than a base-table column, not an invalid one). Winner selection gains a fourth tier
  that preserves an existing type-safe flag rather than clearing it with nothing to put in its place;
  an actively-wrong flag is still cleared with no replacement, so the v5.40 uniqueidentifier-PK
  guardrail behaves exactly as before.

  The sibling writers were checked while in the area — `applyDefaultInViewUpdates`,
  `applySearchableFieldUpdates` and the field-level full-text path are all SET-only and never clear,
  so this failure mode was unique to `IsNameField`.

- d1d74c2: Open App CodeGen writes `CodeGen_Run_*.sql` (EntityField INSERTs) to the app's `migrations/codegen` when cwd has `mj-app.json`. Running from the MJ repo with `includeSchemas` set to an app schema fails instead of dumping metadata SQL into `MJ/migrations/v*`. If SQLOutput is enabled but no log file is open, metadata SQL is not applied. `--sql-output-dir` overrides the folder.
- 0312b22: CodeGen: reading persisted validators is a database read, not an AI call — stop gating it on the AI feature flag.

  `mj codegen --no-ai` emitted every entity subclass as though it had no `Validate()` override, silently
  DELETING the ones already committed. `loadGeneratedCode` reached
  `manageEntityFieldValuesAndValidatorFunctions`, but both call sites that queue a validator sat behind
  `ag.featureEnabled('ParseCheckConstraints')` — and `--no-ai` sets `enableAdvancedGeneration = false`, so
  that predicate is false. The method still returned `true` and the spinner still reported success, having
  loaded nothing.

  The read never needed AI: it is called with `generateNewCode = false`, and
  `generateValidatorFunctionFromCheckConstraint` only reaches an LLM when that flag is true. The load pass
  is now unconditional; generation stays gated exactly as before.

  This is the second half of the `v6.1.0-edge.5` regression. The first half (loading only on the `--skipdb`
  branch) was fixed separately; with the load reachable but inert under `--no-ai`, a full run still dropped
  all 56 overrides — and the `codegen-drift` gate, which runs `--no-ai`, required that lossy output, so
  restoring the validators failed CI while deleting them passed.

  Also: the success line now reports how many validators were loaded, so a zero-load run is visible in CI
  output rather than indistinguishable from a healthy one.

- 407f2f7: Remove the dead `innerTabStripHTML` generator path.

  It was deprecated in favour of `innerCollapsiblePanelsHTML` and has had **zero call sites** since `6f88c60dee` — both HTML entry points call the collapsible path, and no config option selects a tabstrip layout. It was also internally incoherent: every `TabCode` producer now emits `<mj-collapsible-panel>`, while `MJTabStripComponent` finds its children via `@ContentChildren(MJTabComponent)`, so calling it would have produced an empty strip. Left in place it was a live trap — a downstream subclass could still reach it, and the markup it emitted now sizes to content after `ng-tabstrip` stopped hardcoding viewport height. No generated form has contained `<mj-tabstrip>` since that switch, so deleting it changes no output.

- 9fe3019: Keep disambiguating a colliding entity name until it is actually free

  Entity names are generated from the table name with trailing discriminators stripped, so
  distinct tables routinely generate the same name. When that happened, CodeGen appended the
  schema name once and assumed the result was unique — but it is not, and nothing re-checked it.

  With a NetSuite catalog, `customlist72`, `customlist74`, `customlist160`, `customlist436`,
  `customlist534` and `customlist873` all generate "Custom Lists". The first took the plain name,
  the second took `Custom Lists__netsuite`, and every one after that produced the identical
  `Custom Lists__netsuite` — a duplicate-key failure on `UQ_Entity_Name`, so those entities were
  never created. CodeGen carried on and emitted only a repeated identical INSERT error, leaving
  the install short several entities with no indication of which or why.

  The disambiguation now continues past the schema suffix with a counter until the name is free,
  bounded so a schema where everything collapses to one name still fails loudly rather than
  hanging. Name comparison is also now case-insensitive on both sides, matching the collation
  `UQ_Entity_Name` is enforced under — the in-run check used an exact `===` while the metadata
  check beside it lowercased, so names differing only in case read as free and then collided on
  insert.

  The logic is extracted as `ManageMetadataBase.resolveUniqueEntityName` and unit-tested.

- c581b4f: Close the #3874 adversarial review. SkipRelatedCollections persists embeds while collections stay with the caller. The graph-node recursion guard is private on BaseEntity (IsGraphNodeSave is gone from EntitySaveOptions). Result serialize adopts saved peers; a rolled-back graph reverts in-memory saved/dirty so retry works. Two same-entity embeds no longer false-cycle. Ensure, Load, NewRecord FK, CodeName emission, core-schema imports, IT85/EE5, graph-view UUID links, focal-node dblclick, and default excludeSchemas no longer dropping core form tabs.
- 047a80f: Escape single quotes in generated entity descriptions before interpolating them into SQL. The AI-generated description is free text and routinely contains apostrophes; one unescaped quote aborted the entire CodeGen run with "Unclosed quotation mark" at the end of an otherwise-complete pass. The entity-name literals in the same function are escaped as well. '' doubling is correct on both supported dialects.
- 887ba9c: Catch entity fields the base view cannot produce

  `validateEntityFieldsResolve()` cross-checks every entity's declared fields against the columns its base view actually produces. It is the read-side counterpart to `validateExpectedCRUDFunctions`: that one asks whether the runtime can write an entity, this asks the prior question of whether it can read it at all. Deliberately not filtered by `excludeSchemas`, because excluded schemas are exactly where nothing else is watching and where the drift is permanent. Reported but non-fatal by default; `MJ_CODEGEN_STRICT_FIELD_RESOLUTION=true` makes it a hard gate.

  The condition it catches has been live on PostgreSQL: the PG port of the v5.45 External Data Sources migration registered `EntityField` rows for `ExternalDataSourceID` and `ExternalObjectName` without rebuilding `__mj.vwEntities`, so the metadata promised two columns the view could not produce and every read of `MJ: Entities` failed — rendered by a grid as "no data" rather than as an error, which is why an install could sit like that for months. That specific drift is repaired by `V202608202230__v6.1.x__PG_CodeGen_Regen.pg-only.sql`, which rebuilds the four affected core views. What was missing was anything that _notices_; this is that.

- ddf8621: Flip `omitRecurringScriptsFromLog` Zod default to `true`, aligning the schema default with the fallback config. When omitted, `SQLOutput` now safely suppresses recurring reconciler statements (`spDeleteUnneededEntityFields`, `spUpdateExistingEntityFieldsFromSchema`, etc.) from emitted migration scripts so they remain live-CodeGen-only operations and do not prune valid fields on historical migration replays. Added a blocking CI gate (`check-migration-no-prune.mjs`) rejecting versioned migrations containing `spDeleteUnneededEntityFields`.
- The EntityField sequence park is idempotent across CodeGen passes.

  `parkEntityFieldSequencesSQL` lifts an entity's existing `EntityField.Sequence` values into a `+100000` band so a following INSERT can use the real BaseView column ordinal without colliding on `UQ_EntityField_EntityID_Sequence`. It was guarded by `Sequence < 100000`, which does not make it safe to emit twice.

  After the first park, the only rows left below the band are precisely the ones that pass just INSERTED at their catalog ordinals. A second park therefore lifts _those_ into the band — landing on the row the first park moved from the same ordinal — and the migration dies with a duplicate key at `100000 + ordinal`.

  Any entity that gains fields in **both** CodeGen passes reaches that state: the real columns in pass 1, and in pass 2 the denormalized name column that a new foreign key introduces. `AIPromptRun` does exactly that, and a from-scratch `mj migrate` caught it.

  The park now runs only when nothing on the entity is parked yet, so a second emission is a no-op. A regression test pins the guard, because the previous condition looked correct in isolation and only failed on the second pass.

  **Superseded by #4292**: `parkEntityFieldSequencesSQL` was removed. The park could be made idempotent within one run but not across two migrations replayed on a fresh database; CodeGen now emits an apply-time `MAX(Sequence)` expression instead.

- 2d14c62: Add Image, Color, and JSON to EntityField.ExtendedType. Forms render an image thumbnail (including inline base64 / data URIs) with an edit-mode upload capped at the field's MaxLength, a color swatch + hex editor, and a pretty-printed JSON textarea. Entity-viewer grid/cards/timeline key image cells off ExtendedType rather than field-name heuristics. PhotoURL, LogoURL, and ImageURL are reclassified to Image with AutoUpdateExtendedType locked so CodeGen cannot overwrite them.
- 8d880cc: Split geo **read** (`SupportsGeoCoding`, maps, distance, virtual PrimaryAddress / `__mj_Latitude_{FK}`) from geo **write** (GeoCodeSyncService only when 1+ writable Geo\* fields exist; skip provider when native lat/lng already set). mj-sync `push.skipGeoCoding` per entity. Parallel push default 10 uses `CreateIndependentInstance()` (shared pool, own TX) instead of defaulting to 1. Durable AfterCreate without a queue submitter defers until transaction depth is 0 (fire-and-forget), not nested in the save.
- 647bd71: Enable layered base views on PostgreSQL. CodeGen writes the inner view and restars the application-owned outer wrapper so `g.*` re-expands after inner regeneration (no more throw). New pg-only migration ships `spRebindLayeredOuterView` plus core MJ inner/outer views. Open App `mj migrate` rebinds layered outers in the app schema before field heal.
- b42c125: Two silent failures made loud: the manifest generator's unbuilt-package fallback, and UR13's race with the live routine dispatcher.

  **The manifest generator no longer guesses when a lazy package hasn't been built.** `resolveSubpathExportsDetailed()` resolves a package's lazy-loading subpaths by reading the `.d.ts` each `exports` entry's `types` field names, and skips any it cannot find. On an unbuilt workspace it finds none, returns an empty map, and the package falls through to the whole-package branch of `groupClassesIntoChunks()` — which replaces its per-subpath lazy chunks with one eager chunk. The result is valid TypeScript that compiles and passes review with its code splitting quietly removed. Running `mj codegen manifest` against an unbuilt tree collapsed `ng-dashboards`' twelve per-dashboard chunks into a single import and deleted 254 lines from `lazy-feature-config.ts` without a single warning.

  `resolveLazySubpathExports()` now throws instead, naming the package and the directory it searched.

  The guard is deliberately narrow, because "declares subpaths that didn't resolve" is a much weaker signal than it first appears — two innocent cases produce it:
  - Every ng-packagr output publishes `"./package.json": { "default": "./package.json" }`, an entry with no `types` field that resolution skips by design. Only entries carrying `types` are counted.
  - A subpath whose `.d.ts` declares no classes is skipped exactly like a missing one. `BootstrapLite`'s `./mj-class-registrations` is a real example — a generated manifest of const arrays, built and present, with nothing to reach.

  So the check fires only for a package that actually **contributes lazy classes**, since that is the only case where an empty map mis-groups anything. A package contributing no classes has nothing to lose to the fallback.

  **UR13 no longer races the product it is testing.** The check asserted an exact global run-row count for a routine that the shipped `User Routine Dispatcher` scheduled job — `Status=Active`, per-minute cron — is equally entitled to claim. `ConcurrencyMode=Skip` cannot prevent the overlap: it serialises _scheduled_ runs against each other, while the check constructs a driver in-process against a fabricated `MJScheduledJobEntity` that is never saved, so the engine cannot see it. The scheduler polls on a timer anchored to MJAPI's boot rather than to the wall clock, so whether a sweep lands inside the bundle's ~3-second window varies run to run — which is why this failed on `next` after a slow boot with no relevant code change.

  It now snapshots the run rows before the pass and asserts on the delta, which is strictly stronger than what it replaced:
  - `Details.RoutinesRun === 1` states the no-double-run property directly against _our_ sweep, where it is deterministic, rather than inferring it from a row count anyone may write to.
  - Every new run row must satisfy the OnChange contract, not just the one at index 1 — all of them replay the same expression, so the property has to hold for each regardless of which dispatcher produced it.

  `UR11` and `UR14` share the same exposure and are left alone here; they are not currently failing, and the durable fix for them is a fixture-level decision (pausing the live dispatcher for the bundle) that belongs to the suite's owner.

- f4fedab: `mj codegen manifest`: recognize `@RegisterClassEx` alongside `@RegisterClass`. Both AST scan paths (TypeScript source and compiled `__decorate` output) matched the decorator identifier literally, so every options-bag registration was silently absent from the generated manifest — and from the coverage audit built on the same scan, which therefore could not report the gap either (#3944). Both paths now test set membership and share one key extractor handling either argument shape (positional string literal, or the options bag's `key`). `EntityNameScanner.classifyParentContext` gets the same treatment, plus a case for the options bag's `key` property, scoped to a register decorator's own options object. Regenerating MJ's manifests adds 25 previously invisible `BaseFormPanel` contributions from `@memberjunction/ng-core-entity-forms` and removes none.
- be0bdb2: Follow-up hardening for Query & Entity Materialization (#3735). Each item below fails toward doing the
  wrong thing rather than doing nothing, so none of them surface as an error in normal operation.

  **Row-restriction gates read both fence layers.** MJ enforces row restrictions in two AND-composed
  layers — role RLS and API-key row filters — and the mint, drift and runtime Leak-1 gates each re-derived
  a role-only predicate inline. An entity fenced _only_ by an API-key row filter therefore read as
  unrestricted; because the mint gives the materialized entity a NEW EntityID, the key's EntityID-keyed
  binding stops matching it, and the principal is served a full unscoped snapshot of rows it cannot read
  live. All gates now compose both layers, and an unproven layer counts as restricted.

  **Lost provenance is now drift.** Deleting a source query cascade-deletes the `MaterializedResultQuery`
  join row while the snapshot, the minted entity and its read grants all survive — which silently disarmed
  both the RLS re-check and the read-grant re-narrow, leaving the unscoped snapshot serving indefinitely.
  It now revokes read and holds.

  **A zero-row external query no longer destroys the snapshot.** Columns are derived from the returned
  rows, so an empty result built a surrogate-only shadow, dropped the canonical table and renamed that
  shell into its place — every subsequent read failing on a missing column while the refresh reported
  success. An empty result now refuses the rebuild and leaves the existing snapshot serving.

  **The refresher snapshots the statement the read path executes.** Reads resolve SQL through
  `GetPlatformSQL(PlatformKey)`; the refresher snapshotted the base `SQL`, so a query carrying a
  per-platform variant was materialized from a different statement than live serves.

  **`XACT_ABORT` no longer escapes onto the pooled connection.** The swap, recompute and dirty-group
  batches each set it ON and never restored it. SET options persist for the session, so unrelated requests
  handed the same physical connection inherited it — turning their recoverable statement-level errors into
  full transaction aborts, far from anything to do with materialization.

  **The DDL identifier guard no longer opens on its own failure.** `assertSafeObjectNames` throws on a
  tampered `SchemaName`, but the failure path then passed that same rejected name to the best-effort shadow
  cleanup, which interpolated it raw into `DROP TABLE`/`OBJECT_ID`. The cleanup now re-checks and declines.

  **Two analyzers that produced silently wrong rows.** A `UNION`/`EXCEPT`/`INTERSECT` parses to a single
  `select` root whose `groupby` and `columns` describe only the first branch, so a set operation yielded an
  aggregation key covering one branch and the incremental MERGE collided both branches on the same hash.
  And a row-filter predicate was bound to an output column by bare name, which cannot tell `o.Status` from
  `c.Status` across a join, nor an alias from the column it rebinds.

  **Missing manifest registrations.** Neither new `@RegisterClass` class was in the pre-built manifests, so
  a bundled MJAPI tree-shook both away: the refresh driver never resolved, nothing was ever refreshed, and
  `Status` stayed `Active` while the read paths served mint-time data forever.

  **Read-routing distinguishes a failed lookup from "not materialized".** Only three roles hold `CanRead`
  on `MJ: Materialized Results`, so a restricted user silently got live data for every materialized request
  while an admin got the snapshot. The live fallback is correct and unchanged; the silence was the defect.

  **Note on coverage.** The predicate-binding proof and the join-qualifier requirement are deliberately
  conservative and will refuse shapes that previously qualified: a row-filter query whose predicate or
  projection is unqualified across a join now stays live-only, and an aggregation over a join with an
  unqualified `GROUP BY` loses its incremental key and falls back to `FullRebuild`. Both refusals are
  logged with the specific reason. Falling back to live is always correct — but a query that silently gets
  slower is easier to diagnose knowing this changed.

- d90a3ea: After each Open App migrate (`mj migrate --schema` and `mj app install`), run the core metadata-heal steps (SQL Server: R\_\_RefreshMetadata members with dependency-ordered view refresh; PostgreSQL: AllowsNull, orphan prune, catalog Sequence). CodeGen inserts new EntityFields at the live BaseView ordinal after parking existing sequences, then `spUpdateExistingEntityFieldsFromSchema` rewrites the entity — Pass 2 after views are current.

  **Superseded in part by #4292**: the "insert at the live BaseView ordinal after parking existing sequences" step was reverted. CodeGen inserts carry an apply-time `MAX(Sequence)` expression and there is no park; the post-migrate heal steps described above are unchanged.

- 1fdd5d0: Fix PostgreSQL identifier quoting for column names that collide with SQL keywords, and consolidate the two divergent tokenizers into one shared implementation.

  **The defect.** PostgreSQL identifier auto-quoting used a keyword denylist matched case-INsensitively: a PascalCase word was quoted unless it appeared in a hardcoded keyword set. The set of SQL keywords and the set of MJ column names overlap, so every name in the intersection was emitted unquoted, folded to lowercase on PostgreSQL, and failed with `column "..." does not exist`. Eleven such columns ship in the baseline schema — `Name` (on 175 tables), `Values` (the field-level-encrypted column on `__mj."Credential"`), `Length`, `Precision`, `Log`, `Rank`, `Action`, `Columns`, `Language`, `Month`, and `Text`. SQL Server resolves identifiers case-insensitively, so T-SQL-first authoring never surfaced any of it; the failures only appeared on live PostgreSQL deployments. Addresses MJ #3604, #3590, #3691.

  **The fix.** Keywords are now matched **case-sensitively, in their ALL-CAPS form only**. This generalizes a mechanism that already existed for exactly two words (`TYPE` and `DATA`, which were special-cased by hand for the same reason) to the whole keyword set. Dialects always emit keywords upper-case, so the keyword spelling and the column spelling are textually distinct: `TEXT` is the type, `Text` is the column. Critically, an ALL-CAPS word that is _not_ a keyword is still an identifier — `ID` and `URL` are all-caps by nature, so the rule is `!(isAllUpper && isKeyword)`, not a pure case rule. `SELECT Length, LENGTH(Name)` now correctly yields `SELECT "Length", LENGTH("Name")`.

  **Structural change.** There were two copies of the tokenizer — one in `PostgreSQLCodeGenProvider.quoteSQLForExecution` (all codegen-time SQL, via `ManageMetadataBase.qsql()`) and one in `PostgreSQLDataProvider.autoQuoteIdentifiers` (every runtime raw-SQL statement, via `ExecuteSQL`) — with a comment instructing that they be kept in sync by hand. They had already diverged: 289 keywords versus 312, plus a case-sensitive tier and a dot-qualified-identifier rule present only at runtime. Both now delegate to `AutoQuotePostgreSQLIdentifiers` in `@memberjunction/sql-dialect`, which carries the union of both keyword sets. Two consequences worth noting: codegen-time SQL gains the dot-qualification rule, so `__mj.vwFoo` no longer folds to lowercase during codegen; and runtime gains the transaction-control keywords (`CONSTRAINTS`, `IMMEDIATE`, `DEFERRED`, `SAVEPOINT`, `RELEASE`) that previously existed only in the codegen copy.

  **Compatibility.** A word immediately followed by `(` is treated as a function call and left unquoted, unless it is dot-qualified. Without this, mixed-case function spellings that used to work (`Coalesce(`, `IsNull(`) would have broken under case-sensitive matching; it additionally fixes ALL-CAPS functions that were simply missing from the keyword set (`JSONB_BUILD_OBJECT(` was previously quoted, and failed). The dot exception preserves quoting for MJ's own stored procedures, which are created with quoted mixed-case names.

  Separately, a small tier of structural words stays case-insensitive so SQL authored **outside** this repository keeps parsing — a stored `MJ: Queries` body, a saved `UserView.WhereClause`, a GraphQL `ExtraFilter`, none of which this change can reach and fix. It is the predicate vocabulary only: `AND OR NOT IS NULL LIKE ILIKE IN BETWEEN EXISTS ASC DESC NULLS FIRST LAST`.

  The reverse lookup that recognizes the _follower_ of a contextual pair declines to pair with a key that is dot-qualified or already quoted, and refuses to read backwards across a `--` comment. Both make it the true mirror of the forward lookup: without the first, `t.Order By Name` produced a different result on a second pass, violating the module's stated `f(f(x)) === f(x)`; without the second, a comment line ending in the word `order` left a real column named `By` on the next line unquoted.

  A second, **contextual** tier covers the two-word clause forms without giving up column names: `Order`/`Group` are structural only before `By`, and `Left`/`Right`/`Full`/`Inner`/`Cross`/`Outer` only before `Join`/`Outer`. Both halves of a matched pair are recognized, and it chains through `Full Outer Join`. Everywhere else they are ordinary identifiers, so `SELECT Order FROM …` and `Left(Name, 3)` both still work.

  **A dot-qualified word is an identifier**, checked before the structural and contextual tiers. No SQL dialect has a _structural_ keyword after a `.`, so this makes it impossible for a word added to those sets to fold a legitimate `alias.Column`.

  The ALL-CAPS keyword tier is the one exception, and it is deliberately evaluated first. Several entries exist _specifically_ for their dot-qualified form — `INFORMATION_SCHEMA.COLUMNS`, `.TABLES`, `.ROUTINES` — and the catalog's real relation names are lower case, so quoting the right-hand half yields `INFORMATION_SCHEMA."COLUMNS"`, which does not resolve. CodeGen executes that exact SQL through `qsql()` on every PostgreSQL run (`manage-metadata.ts`, three call sites, two of them unconditional), so an unconditional dot rule turns a working CodeGen run into a hard failure. Because tier 1 is case-SENSITIVE it cannot swallow a real column: `Case` is not `CASE`, so `e.Case` still falls through to the dot rule and quotes. Verified against the newest PostgreSQL baseline — the only ALL-CAPS columns in the shipped schema are `ID, URL, URI, ISO2, ISO3, SQL, BCMID, ISO3166_2`, none of them keywords.

  **Known limitation, deliberately not fixed.** Mixed-case clause keywords beyond the predicate vocabulary do not survive: a stored query body written `Select … From … Where …` fails on PostgreSQL. Widening the case-insensitive tier to the full clause skeleton was tried and reverted. That tier is evaluated case-insensitively, so adding `CASE`/`END`/`LIMIT`/`OFFSET` made those unquotable as column names — reintroducing, for 20 words, exactly the defect class this change eliminates. And it did not even work: `Cast(Amount As Decimal)`, `Insert Into Target (Name)` and `Select Top 10` all still failed, because mixed-case SQL needs a parser rather than a bigger denylist. The failure is a loud syntax error, not silently wrong rows, and rewriting the keywords in upper case fixes it.

  A CI test derives every column name from the newest shipped PostgreSQL baseline's `CREATE TABLE __mj."…"` blocks and fails the build if one collides with the case-insensitive tier. Its scope is exactly that — core-schema columns as of the last baseline; columns added by later migrations, and non-`__mj` schemas, are not covered by it. That scope is adequate for a tier this small (no predicate-vocabulary word can be a column name in any schema) and would not have been for the reverted widening.

  **Comments, template tags and literal prefixes.** The tokenizer is a parity machine, and three regions it did not recognize could invert that parity for the rest of a statement. `--` and (nesting) `/* */` comments are now skipped — an apostrophe inside a comment used to open a string-literal scan that ran to the _opening_ quote of the next real literal, after which literals and code swapped roles. Against this repository's own shipped query SQL that rewrote literal **values**: `WHERE ars."StepType" = 'Prompt'` became `= '"Prompt"'` (no rows), and the `jsonb_build_object` keys in `get-conversation-complete.pg.sql` became `'"ID"'` (JSON whose keys are `"\"ID\""`, so every consumer reading `.ID` got undefined) — all because line 10 of `calculate-ai-agent-run-cost.pg.sql` contains the word `doesn't` in a comment. Nunjucks tags (`{{ … }}`, `{% … %}`, `{# … #}`) are now skipped too, since the names inside them are query PARAMETER names matched exactly at render time and `{{ "ConversationID" | sqlString }}` never substitutes. `E'…'` / `N'…'` / `U&'…'` literal prefixes are recognized as part of the literal rather than tokenized as a word (previously `"E"'…'`), with backslash escapes honoured for the `E` form only. An unterminated `{{`/`{%` now emits its delimiters and resumes scanning rather than consuming the rest of the statement, matching what the dollar-quote branch already did for a missing close tag.

  `""` inside an already-quoted identifier is now consumed explicitly as an escape. This one is **defensive, not a bug fix**: the previous code stopped at the first `"` and then immediately re-entered the same branch at the second, pushing each span verbatim, so the two partitions concatenated identically. Brute-forcing 600,000 inputs over an alphabet built from that construct produced zero differences in output. The explicit form is easier to reason about; nothing observable changed, and the "known limitation" note it replaces was describing a failure that never occurred.

  A test runs the tokenizer over every shipped `metadata/queries/SQL/*.pg.sql` and asserts that string literals and template tags come back byte-identical and that the pass is idempotent, using a literal scanner written independently of the implementation. A second suite covers the quoting-policy tiers directly — dot-qualified words, both halves of each contextual pair, the words that must still quote when their partner is absent, literal prefixes, and the unterminated-delimiter cases — because those decide keyword-vs-identifier and are the only ones whose mistakes can make a real column unreachable.

  **Behavior changes to be aware of.** Both `autoQuoteIdentifiers` and `quoteSQLForExecution` are public methods whose output changes: identifiers that were previously emitted bare are now quoted. Two specific cases are worth calling out. A mixed-case cast type now quotes — write `x::text` or `x::TEXT` rather than `x::Text`, since `Text` is a real column name and must quote. And `INSERT INTO Target(Cols)` with no space before the paren leaves the table name unquoted, because a bare word before `(` is indistinguishable from a call; the spaced form `INSERT INTO Target (Cols)` quotes correctly. A third case, added after review: a **column alias** that collides with a keyword now quotes, which changes the KEY a driver returns. `SELECT COUNT(*) AS Count` previously emitted `Count` bare and PostgreSQL folded the result key to `count`; it now emits `AS "Count"` and the key is `Count`. The same applies to `AS Name`, `AS Type`, `AS Rank` and `AS Value`. The new behaviour is the correct one — it matches the declared `QueryField` name — but a consumer reading the folded lowercase key will break. The only in-repo occurrence is `SQLServerCodeGenProvider.ts:1235`, which is not on this path; stored `Query.SQL` rows in consumer databases can carry such aliases.

  Note also that the compatibility claim below is about **fragments**, not full statements: a stored `UserView.OrderBy` / `ExtraFilter` fragment keeps working, but a complete statement written in Title Case (`Select Name From … Where …`) does not — its keywords quote and it fails. That form previously worked. It does not occur in this repository, and the fix would be worse than the problem, so it is documented rather than changed.

  Neither of the first two patterns occurs in this repository. Note the scope of that check: `autoQuoteIdentifiers` runs inside `ExecuteSQL`, so it also processes hand-written SQL originating in CONSUMER repositories (bizapps and client apps), which were not surveyed. Consumers carrying either spelling will see their output change. SQL Server output is unchanged — `SQLServerCodeGenProvider.quoteSQLForExecution` remains the identity function and shares no code with this path.

  **Coverage.** 404 tests across the package (87 on the shared tokenizer directly), plus delegation suites through both providers' real entry points (the codegen tokenizer had no test coverage at all before this). A CI test extracts all 4,616 column definitions from the shipped PostgreSQL baseline and asserts each one survives quoting, so a newly added colliding column fails the build instead of shipping. Both entry points are additionally proven end-to-end against a live PostgreSQL server, including a control assertion that the same SQL unquoted still fails.

- aa4fbe9: CodeGen can prune entity metadata on PostgreSQL again

  `PostgreSQLCodeGenProvider.callRoutineSQL` invoked every routine as `SELECT * FROM routine(...)`.
  PostgreSQL rejects that form outright for a function declared `RETURNS SETOF record` —
  `spDeleteEntityWithCoreDependencies` is one — with "a column definition list is required for
  functions returning record", and a routine that only performs work has no column list to supply.

  The entity-pruning pass therefore threw once per entity, logged `Error removing metadata for entity
undefined`, and carried on. CodeGen exited non-zero having pruned nothing, so orphaned `EntityField`
  rows survived; the engine then built base-view SELECTs for columns the regenerated views no longer
  had (`column "EntityAction" does not exist`), which broke `mj sync push` and the next CodeGen run.
  Nothing in that chain pointed back at the call shape.

  `callRoutineSQL` now takes `discardResult`, and emits `DO $$ BEGIN PERFORM routine(...); END $$` when
  set — PERFORM runs the function and discards whatever it returns. Passed at the one call site whose
  rows are never read. SQL Server's `EXEC` is unaffected and ignores the flag.

- 2741d46: Make the deterministic integration tier runnable against PostgreSQL, and fix the runtime and conversion defects that running it exposed.

  **Why.** MJ #3257 records that the integration suite is meant to run twice per build — once per backend — and that this was never implemented. PostgreSQL therefore shipped with migration parity verified and _runtime_ parity unverified. This change makes the tier run on PostgreSQL for the first time and fixes what that surfaced: **49 of 61 deterministic bundles now pass on PostgreSQL** (measured, MJAPI live; 61/61 executed, none skipped).

  **Harness (closes the #3257 blocker list).** `testing-cli` now branches on platform instead of unconditionally building an `mssql` pool: `mj-provider.ts` gains a PostgreSQL path (dynamic import, declared as an optionalDependency so SQL-Server-only consumers never resolve `pg`) with a PG-native user-cache load, `MJConfig` gains `dbPlatform`, and `getContextUser()` resolves the same user on both backends — System by name, then the well-known System ID, then the first active Owner, with `.trim()` because `Type` is space-padded in both ledgers. `mj.config.cjs` gains `dbPlatform` and a platform-aware `dbPort` default; with `DB_PLATFORM` unset both are exactly the previous SQL Server behaviour.

  **Runtime dialect leaks.**
  - `SQLDialect` gains `AffectedRowCountSQL()`. `TaskClaimStore` was emitting `SELECT @@ROWCOUNT`, which is T-SQL only — on PostgreSQL the `@@` is consumed as a parameter marker and the bare `ROWCOUNT` folds to lowercase, so _every_ guarded write failed with `column "rowcount" does not exist` (7,168 occurrences in one tier run, now zero). SQL Server keeps `@@ROWCOUNT`; PostgreSQL uses a data-modifying CTE.
  - `MJDashboardEntityExtended` no longer denies the owner. `Validate()` is synchronous and reads `DashboardEngine`'s cache directly, so in any process using the default `task` startup mode — where engine pre-warm is deferred — an unloaded cache was indistinguishable from "you have no permission", and `mj sync push` failed on a dashboard whose `UserID` _was_ the pushing user. Ownership is now answered from the row itself, which needs no cache; a non-owner still falls through to the engine and is refused when it is cold. `Delete()`, being async, loads the engine for the non-owner case and short-circuits for the owner, so a merely _stale_ cache — a dashboard created since the last `Config()` is absent from the backing array — cannot refuse its own owner either.

    Ownership is read from the **persisted** `UserID` (`GetFieldByName('UserID').OldValue`), never the in-memory one. `UserID` is a settable field on `UpdateMJDashboardInput`, and `ResolverBase.UpdateRecord` loads the row and then applies the client's values _before_ `Save()` runs `Validate()` — so an owner check written against `this.UserID` would be satisfied by a value the caller supplied in the same request. Since this class **is** the permission gate for dashboards, that would let any user who can load one send `UpdateMJDashboard(ID: <someone else's>, UserID: <self>)` and take the record. Transferring ownership is separately gated to the owner, so a user holding `CanEdit` through a share can edit but not appropriate. `MJDashboardEntityExtended.ownership.test.ts` covers both directions, including that the engine is still consulted for the attacker case.

  **Conversion (T-SQL → PostgreSQL).** Five defects, each caught only by applying the output to a fresh database — the converter reported `0 errors` every time:
  - CASE-expression keywords were quoted as identifiers inside `CHECK` bodies (`"CASE" "WHEN" …`), so the migration would not parse. The missing keyword set was derived by intersecting 2,084 `CHECK` bodies across 67 shipped migrations against the dialect keyword list: exactly `CASE`, `WHEN`, `THEN`, `ELSE`, `END`.
  - Every `IF EXISTS (…)` batch was classified `SKIP_SQLSERVER` and silently discarded. A guarded `DROP CONSTRAINT` therefore vanished — with exit code 0 — and the paired `ADD CONSTRAINT` later in the same migration failed with "already exists". The rewrite discards the guard, so it fires **only when the guard is a catalog probe** (`sys.check_constraints` / `key_constraints` / `foreign_keys` / `default_constraints` / `objects`) — the form that exists purely because SQL Server has no `DROP CONSTRAINT IF EXISTS`. A guard on data (`IF EXISTS (SELECT 1 FROM Payment WHERE Status = 'Legacy')`) is a real condition; dropping it would make PostgreSQL drop unconditionally while SQL Server does not. Those keep falling through to the generic path, which comments out what it cannot express. This mirrors the `sys.indexes` gate the conditional-index rule already had.
  - `CREATE SCHEMA` is folded to lowercase to match its unquoted references — `convertIdentifiers` emits the schema half of `[X].[Y]` bare, so a quoted `CREATE` and a bare reference name two different schemas. **`__mj_UDT` is exempt**, because it is the one schema with a producer outside the migration set: the Database Designer creates it, and every table in it, through `UDT_SCHEMA_NAME` — quoted and case-preserved, as do `CreateSchemaDDL`, `QuoteSchema` and the schema-builder's `QuotePostgres`. Folding it would leave the runtime writing into a schema no migration made, and would orphan every UDT entity from its table in `vwSQLTablesAndEntities`, which joins `nspname = e."SchemaName"` case-sensitively. Nothing wants the folded spelling: across `migrations-pg/` there is not one unquoted `__mj_udt` reference, and all 272 other occurrences of the name are prose or JSON string content. No reconciliation DDL is emitted for any schema — a guard at that point would land in the converted output of the migration that CREATES the schema, the one file every affected database has already applied and Flyway will never re-run, so it could only ever fire on a database that does not need it.
  - T-SQL table variables became the invalid declaration `v_X TABLE;`; they now become `CREATE TEMP TABLE … ON COMMIT DROP`.
  - `DELETE alias FROM … JOIN …` passed through as T-SQL; it now becomes PostgreSQL's `DELETE … USING` (the UPDATE analogue already existed).
  - `WITH CHECK ADD CONSTRAINT` survived on non-FK constraints, and `END ELSE BEGIN` left stray tokens. A subtler one: the `DECLARE` indent capture also matched a preceding blank line, which pushed the declaration out of the `DECLARE` section and into the block body.

  **Also fixed.** `spDeleteEntityWithCoreDependencies` could not be invoked on PostgreSQL — `callRoutineSQL` always emitted `SELECT * FROM fn(...)`, which PostgreSQL rejects for a `RETURNS SETOF record` routine with no OUT parameters, so entity pruning silently died and cascaded into 22 missing CRUD routines. `callRoutineSQL` gains an optional `expectsResultSet`; SQL Server ignores it. CodeGen's PostgreSQL audit-SQL folder swap was pinned to `v5` by exact match, so on v6 it wrote into the SQL Server tree. `applyLLMPrimaryKeys` validated primary-key names case-insensitively but then used the model's spelling in the `UPDATE`, matching zero rows on PostgreSQL while reporting success — it now uses the matched column's actual name.

  **Repeatable metadata refresh.** `R__RefreshMetadata` on PostgreSQL now also clears orphaned `EntityField` rows, as the SQL Server file has always done. Without it a from-scratch PostgreSQL database ends up with metadata describing columns its own base views do not have, and every read of those views fails.

  **Two test-authoring fixes, not product changes.** The aggregates bundle passed `MAX(__mj_UpdatedAt)` unquoted and the open-app-teardown fixture called `SYSDATETIMEOFFSET()`; both are SQL-Server-only spellings and are now dialect-quoted.

  **On the `migrations-pg/v6/**`files in this PR.**`CLAUDE.md`says a feature PR ships the T-SQL migration only and that PG counterparts are regenerated by the build engineer at release time. The five files here are`mj migrate convert`output, not hand-authored, and they exist because the tier cannot run on PostgreSQL without them — that is the whole subject of the change. They need the build engineer's sign-off before merge, and should be regenerated rather than merged if the release conversion runs first. Existing`migrations-pg`output is deliberately **not** regenerated against the converter changes above: the v5 files are frozen baselines, and the`\_\_mj_UDT` exemption above means the converter's new output agrees with what they already installed.

  SQL Server is unaffected: every changed path is either PostgreSQL-only or a same-output refactor. Unit tests across the touched packages pass — SQLDialect 404, SQLConverter 1139, MJCoreEntities 597, CodeGenLib 808, TaskGraph 60, testing-cli 23 — zero failures in any of them.

- 8d0d45a: build: declare dependencies that npm's hoisting was silently supplying, as part of the monorepo's cutover to pnpm.

  Under npm, a package could import a module it never declared and still resolve it, because npm flattens everything into the workspace-root `node_modules`. pnpm's strict, isolated linking gives a package only what it declares — so each of these was a latent bug that happened to work. They are fixed here independently of the package manager; nothing about the published API changes.

  Added declarations: `@types/mssql` (codegen-lib, sqlserver-dataprovider, testing-cli, testing-integration, react-test-harness), `@types/pg` (codegen-lib), `@types/express` (messaging-adapters, server-extensions-core), `@types/fs-extra` (codegen-lib), `@types/babel__traverse` (react-linter), `ora` (ai-cli), `glob` (react-test-harness), `tslib` (ng-bootstrap, which compiles with `importHelpers`), `@auth0/auth0-spa-js` (ng-auth-services), `@memberjunction/core-entities` + `@memberjunction/global` + `@memberjunction/aiengine` (cli), and `@memberjunction/ng-react` (ng-explorer-core, reached from a generated file).

  Two changes are more than a declaration:
  - **`@memberjunction/server`**: `@types/express` moves `^4.17.25` → `^5.0.6`. The package declares `express@^5.2.1` at runtime, so it was only compiling because hoisting supplied the v5 types that six sibling packages declare. The types now match the express it actually runs.
  - **`@memberjunction/ng-auth-services`**: `angularProviderFactory` gains an explicit `Provider[]` return type. Declaring `@auth0/auth0-spa-js` alone does not resolve TS2742 — the emitted declaration file still needed a nameable type rather than one inferred through a transitive package path.

  (A third change in this set applied to `@memberjunction/scheduled-actions-server` — dropping `@types/axios`, a deprecated stub carrying no type definitions. That package has since been removed from the workspace, so its entry is no longer part of this changeset.)

- 92f2ac9: Repo-wide sweep of code that assumed an entity's primary key is a single column named `ID`, plus a `PrimaryKeyCompliance` gate in `@memberjunction/core` so the pattern cannot come back.

  MJ supports primary keys with any column name(s) and type(s). Every MJ core entity happens to use `ID`, so hardcoding it works across the whole core product and silently breaks on customer entities mapped from external schemas — `Load()` rejects the invented field name, or a composite key is truncated to its first column. #4179 (search result click-through) was one instance; this sweep found the same shape in ~90 files and fixes all of it on top of the `CompositeKey.FromURLSegment` / `FromEntityRecord` / `ToCompactURLSegment` primitives introduced with that fix.

  **What changed, by kind**
  - **Literal `ID` key construction** (`{ FieldName: 'ID', Value: x }`, `LoadFromSingleKeyValuePair('ID', …)`, `FromKeyValuePair('ID', …)`) — ~135 sites. Where the entity is a literal MJ core entity the key is now `CompositeKey.FromID(x)`, the one sanctioned way to say "this entity's key is `ID`". Where the entity is a variable (an event's `EntityName`, an `entityInfo`, a configured entity) the key is `CompositeKey.FromURLSegment(entityInfo, recordId)`, which reads a bare value or a `F1|v1||F2|v2` segment against the entity's real primary key(s).
  - **`PrimaryKeys[0]` → `FirstPrimaryKey`** — 39 sites. Same semantics, a named accessor the gate can track. IS-A shared-key and keyset uses are annotated `// first-pk-ok`.
  - **Real defects fixed** (arbitrary entity keyed as `ID`): Mobile app record load/edit/offline sync; the generic form overlay; the ERD "open record" path; version-history label/diff/micro-view links (which stripped `ID|` off a stored key and re-wrapped the value as `ID`); `RestoreEngine` and `buildPrimaryKeyForLoad`; the Apollo enrichment connector (six `GetEntityObject(configuredEntity, FromID(record.ID))` calls); geocoding record reload; List Detail record-open (composite keys now open instead of showing a notice); `EmbeddedRecord`; `DatabaseReferenceScanner`; hardcoded `ID` filters on a variable entity in Data Explorer's record load, Predictive Studio's label lookup, the realtime-widget visitor identity lookup, `DuplicateRecordDetector.LoadRecordsByListID`, and MetadataSync's `@lookup` GUID conversion.
  - **REST API**: `EntityCRUDHandler` / `RESTEndpointHandler` built the key from the `:id` segment for single-column keys only and threw "Composite primary keys are not supported". Both now accept a bare value or a URL-encoded `Field1|Value1||Field2|Value2` segment. Single-column behavior is unchanged.
  - **One serializer instead of eight**: `ListOperations.serializeRecordId`, `list-set-operations.serializeRecordId`, RecordSetProcessor's `serializeRecordId`, `GetListRecordsAction`'s inline copy, `MJListDetailEntityExtended.BuildRecordID` / `GetCompositeKey`, `record.util.buildCompositeKey`, `VersionHistory.buildCompositeKeyFromRecord` and `ChangeDetector.buildDeleteItem` all delegate to `CompositeKey.FromEntityRecord(...).ToCompactURLSegment()` / `FromURLSegment(...)`. Output is byte-identical for single-column keys.

  **`FirstPrimaryKey` triage** — every one of the ~390 `FirstPrimaryKey` / `FromID` uses in the repo was read in context and either rewritten or annotated with a reason (154 annotations). Real defects found and fixed along the way, all of the shape "first key column used as the whole key" on an entity that can be composite-keyed:
  - **Data providers**: the deterministic `ORDER BY` fallback for row-limited queries ordered by the first key column only, leaving composite-key pages in undefined order; it now orders by every key column. Saved-view run logging / exclusion and the `{%UserView%}` template subquery, whose persisted `RecordID` cannot hold a composite key, now refuse loudly instead of excluding wrong rows. The dependency-link subquery now predicates on the full key. Single-column SQL is byte-identical.
  - **CodeGen**: generated cascade delete/update procs bound the child FK to `@<firstPK>` regardless of which parent key column the FK references; a composite key containing an identity column dropped the other key columns from the generated INSERT (both providers); the PostgreSQL JSON-arg `spCreate` inserted only the first key column; the generated join-grid/timeline filters and the GraphQL audit-log `RecordID` truncated composite keys. Single-key generator output verified byte-identical against `HEAD` (168 shapes).
  - **Smart cache** (`ProviderBase` differential merge): keyed rows on the first PK, so composite-key deletes never applied and rows sharing the first column collapsed.
  - **Integration push sync**: composed record identity from the first key column while the record map stores all columns joined, so every already-synced composite-key row was re-created externally as a duplicate on each full push; the changed-record path silently dropped rows.
  - **Scheduled geocoding orphan cleanup** (destructive): compared a cast of the first key column to a `RecordID` holding all columns, so every geocode row for a composite-key entity was deleted on each run.
  - **Lists**: list membership, export and add-record paths filtered on the first key column and wrote only its value into `ListDetail.RecordID`; Explorer "open record" paths on user-selected entities, duplicate detection, omnibar record search, Data Explorer deep links, the sharing center revoke, recent-access, tree dropdowns, the mobile app's record ids and offline queue.
  - **AI**: duplicate detection, vector sync record ids, Predictive Studio list scope and write-back; the Recommendations engine also wrote a record id into `SourceEntityID` (an FK to Entities) and never set `SourceEntityRecordID`.
  - **Apollo enrichment**: `Accounts` (a customer entity) loaded by literal `ID`; the contacts path read its key off an entity that had never been loaded.
  - Every `entityInfo.FirstPrimaryKey?.Name ?? 'ID'` fallback is gone; where the entity can be missing the code now fails loudly instead of inventing `ID`.

  **The gate** — `packages/MJCore/src/__tests__/PrimaryKeyCompliance.test.ts`, modelled on `MultiProviderCompliance` / `UUIDCompliance`:
  1. _Strict_: a key built with a literal `ID` field name. Marker `// pk-literal-ok: <reason>`.
  2. _Strict_: `PrimaryKeys[0]` / `PrimaryKeys.at(0)`.
  3. _Strict_: `FirstPrimaryKey` and `CompositeKey.FromID(`. These are legitimate only where MJ is single-column by design (foreign-key targets, keyset `ORDER BY` / `AfterKey`, IS-A shared keys, core entities), so every use must be self-evidently on a core entity or say why: `FromID` is exempt when a `'MJ: …'` entity literal is on the same line or within 8 lines above (the `GetEntityObject` / `OpenEntityRecord` naming the core entity); everything else carries `// first-pk-ok: <reason>` on the same line, reason mandatory.
  4. _Strict_: an `ID = …` / `ID IN (…)` `ExtraFilter` or `Fields: ['ID']` within eight lines of an `EntityName:` that is a variable rather than a string literal or ALL_CAPS constant. Marker `// pk-filter-ok: <reason>`.

  Generated code, tests, `dist/`, and the `TestingFramework` / `UnitTesting` packages are not scanned. The rule is written up in `.claude/rules/data-access.md` § "Primary keys: never assume a column named ID". There is no baseline file: all four gates are strict.

  No public signatures change; every edit is additive or a same-shape substitution, so this is `patch` throughout.

- 53c341c: Add optional `@IncludedSchemaNames` to CodeGen metadata-heal stored procedures so Open App migrations can positively scope heals without photographing sibling apps. Cascade-delete SQL is intra-schema only unless `allowCrossSchemaCascadeDeletes` is set. Custom-view `sp_refreshview` in the migration log honors `excludeSchemas` and, when set, `includeSchemas`.
- 2e2879e: Stop emitting GraphQL child-array FieldResolvers (`Foo_BarIDArray`). Load children via RunView or a hand-written mutation result type. CurrentUser now returns a first-class Roles field; query create/update return Fields/Parameters/Entities/Permissions on the mutation result.

  CurrentUser is an intentional schema break for the first 6.x LTS (no deprecated MJUserRoles_UserIDArray alias). Role load now throws on a missing user or a failed RunView instead of presenting an empty role set.

- 6b971ab: Stop generating and applying GRANT files for excludeSchemas entities. Open App CodeGen was failing with "Cannot find the object 'vw…'" on sibling-schema permission files, and the entity-field sequence integrity check was querying those same out-of-scope base views.
- 84f276e: Related-entity grids prefill every join field on a new child record and persist those defaults on the new-record URL (`/record/:entity/new?NewRecordValues=...`) so the link survives refresh and deeplink.

  Left-nav related grids (including slot-mounted contributions) fill leftover column height and report their row-count badge: SetSectionRowCount upserts unknown section keys, contribution hosts are display:contents so they participate in the flex column, and accordion pixel heights are not applied while the rail is showing the panel.

  Section search matches contribution titles (Orders) in both accordion and left-nav, keeps the rail visible when only one group hits, and does not treat chrome-hidden panels as non-matches.

- cf2484c: Review follow-ups to #4358 and #4366.
  - `EntityPermissionInfo.IsDeny` — one predicate for "this is a Deny row" (case- and whitespace-insensitive; blank Type is Allow), used by `GetUserPermisions` and now by both RLS readers: `UserExemptFromRowLevelSecurity` and `GetUserRowLevelSecurityInfo` skip Deny rows, so a set `Can*` flag on a Deny row is never read as a grant. Unreachable in practice (a user carrying a Deny row fails the permission gate first), but the methods now implement the invariant their docs state. Tests cover the Deny axis with typed builders.
  - The materialization leak gate's comments no longer claim parity with the runtime RLS reader; they say the gate is deliberately wider.
  - Input dialog: `box-sizing: border-box` parity with the rating dialog. The dialog container documents its contract — component bodies pad themselves.

- 5fc861f: CodeGen treats schema as the incremental unit at 2,000+ entities: per-schema emit with write-if-changed and dirty-schema regen, `'schema.table'` exclude strings, schema-parallel file generation, incremental `tsc` on core-entities and server, hydrate-by-schema catalog projections, and `schemaOutput` routing so brownfield/demo schemas do not land in published packages. BigSchemaDemo is the droppable test bed.
- a1a8989: Add `entityImportPackages` so CodeGen imports peer entity classes (embeds and related-record collections) from the npm package that owns them, instead of self-importing string `entityPackageName`. Unmapped foreign schemas fail the run.
- e76b195: Tighten CodeGen smart-field-identification: prompt template defaults search OFF with a narrow whitelist, anti-pattern list for filter/narrative fields, and FTS-only Contains predicate. New search-guardrails module enforces the rules in code (narrative-field block, per-entity cap, predicate normalization, default-off entity-level enable) so flag drift can't sneak back in regardless of LLM output.
- d8adda1: **BREAKING — `UserCache` moved packages. Update the import, not just the call.**

  `UserCache` now lives in `@memberjunction/generic-database-provider`. It is no longer exported
  from `@memberjunction/sqlserver-dataprovider`, and there is deliberately **no re-export shim**,
  so every import of the symbol must be repointed or it will fail to resolve:

  ```diff
  - import { UserCache } from '@memberjunction/sqlserver-dataprovider';
  + import { UserCache } from '@memberjunction/generic-database-provider';
  ```

  `Refresh` is now dialect-neutral and takes the configured provider rather than an
  `mssql.ConnectionPool`:

  ```diff
  - await UserCache.Instance.Refresh(pool, intervalMs);
  + await UserCache.Instance.Refresh(provider, intervalMs);
  ```

  **These are two separate breaks, and the first is much wider than the second.** The import path
  affects _every_ consumer of the symbol — reads included. The signature affects only the handful
  of callers of `Refresh`. Anything that imports `UserCache` merely to call `Users`,
  `GetSystemUser()` or `UserByName()` still has to change its import, so a consumer who reads only
  "the signature changed" will treat this as a no-op and fail to build. In this repo the split was
  56 files versus 9 call sites.

  Packages that import `UserCache` must also declare `@memberjunction/generic-database-provider`
  as a dependency — pnpm resolves strictly, so an undeclared import fails rather than falling
  through to a hoisted copy.

  **Check for dynamic imports too**, not just static ones. `await import('@memberjunction/sqlserver-dataprovider')`
  destructuring `UserCache` breaks the same way, and a grep for `import { … } from` will not find it.

  **Unchanged:** the read surface (`Users`, `GetSystemUser`, `UserByName`, `SYSTEM_USER_ID`), and
  the class name. The name is load-bearing — `BaseSingleton` keys its global store on the
  constructor name, so keeping it `UserCache` preserves singleton identity across the move.

  **Also fixed:** `_users` now initializes to `[]`. It previously stayed `undefined` after a
  `Refresh` that never ran or that failed (failures are swallowed into `LogError`), so
  `GetSystemUser()` threw a `TypeError` off `.find()` instead of returning `undefined` as its
  callers already assume.

  **Why:** the cache was dialect-neutral except for that one `mssql` type, which left PostgreSQL
  with no user cache at all and produced four separate hand-rolled "read `vwUsers` + `vwUserRoles`,
  build `UserInfo[]`" implementations — one of which reached into the singleton's private field
  through a cast from another package. Those are all removed, and a PostgreSQL process that never
  goes through the server bootstrap now has a system user.

- Updated dependencies [394d276]
- Updated dependencies [634aa8c]
- Updated dependencies [834f8d7]
- Updated dependencies [574008d]
- Updated dependencies [a987913]
- Updated dependencies [e533ce5]
- Updated dependencies [b1b24d7]
- Updated dependencies [2c826f7]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [b7819d2]
- Updated dependencies [394d276]
- Updated dependencies [afd6fd6]
- Updated dependencies [c42c0e8]
- Updated dependencies [4586215]
- Updated dependencies [22ec804]
- Updated dependencies [197fdf8]
- Updated dependencies [f6a4341]
- Updated dependencies [d4a5b4c]
- Updated dependencies [67e4c9e]
- Updated dependencies [f5ec13b]
- Updated dependencies [1a2ce13]
- Updated dependencies [0d3094c]
- Updated dependencies [255d506]
- Updated dependencies [0ec1980]
- Updated dependencies [394d276]
- Updated dependencies [199eb2b]
- Updated dependencies [1940a4d]
- Updated dependencies [489aecd]
- Updated dependencies [64bc5dc]
- Updated dependencies [e7f1f88]
- Updated dependencies [07cb22e]
- Updated dependencies [1d2ffd4]
- Updated dependencies [711c208]
- Updated dependencies [e2ad3c0]
- Updated dependencies [5ecfdb4]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [59def38]
- Updated dependencies [2412415]
- Updated dependencies [06ccfb2]
- Updated dependencies [9699d0e]
- Updated dependencies [394d276]
- Updated dependencies [43f9133]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [2cc08e1]
- Updated dependencies [a5f92d2]
- Updated dependencies [2d14c62]
- Updated dependencies [394d276]
- Updated dependencies [c996a56]
- Updated dependencies [de6eb14]
- Updated dependencies [b9de989]
- Updated dependencies [38d4482]
- Updated dependencies [052b4c7]
- Updated dependencies [fe7bd9d]
- Updated dependencies [ada8784]
- Updated dependencies [8ec1515]
- Updated dependencies [eb962a1]
- Updated dependencies [9a905e8]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [c996a56]
- Updated dependencies [d907a1b]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [8d880cc]
- Updated dependencies [1fa6f6b]
- Updated dependencies [806e7f2]
- Updated dependencies [11de1a3]
- Updated dependencies [cefc302]
- Updated dependencies [841e6ea]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [516f4fb]
- Updated dependencies [9cd81ca]
- Updated dependencies [2875f6f]
- Updated dependencies [080f4cd]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [d66a26a]
- Updated dependencies [c643ba3]
- Updated dependencies [e9e9873]
- Updated dependencies [1d88e00]
- Updated dependencies [647bd71]
- Updated dependencies [8288711]
- Updated dependencies [6cbed1d]
- Updated dependencies [be0bdb2]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [48ff99f]
- Updated dependencies [076fa5d]
- Updated dependencies [9f73528]
- Updated dependencies [68b9cf0]
- Updated dependencies [27e4d09]
- Updated dependencies [d90a3ea]
- Updated dependencies [23c2521]
- Updated dependencies [1fdd5d0]
- Updated dependencies [44fca09]
- Updated dependencies [44fca09]
- Updated dependencies [2741d46]
- Updated dependencies [4eb87c5]
- Updated dependencies [048c5ce]
- Updated dependencies [8d0d45a]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [8ad04e8]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [98841bb]
- Updated dependencies [53c341c]
- Updated dependencies [97cbf5f]
- Updated dependencies [b46330e]
- Updated dependencies [8b78695]
- Updated dependencies [cdd25c0]
- Updated dependencies [fccd0b2]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [0db4f4f]
- Updated dependencies [53d256f]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [9a29da4]
- Updated dependencies [cf2484c]
- Updated dependencies [7f3c60c]
- Updated dependencies [97aefcc]
- Updated dependencies [512bb53]
- Updated dependencies [e26c866]
- Updated dependencies [0967ba7]
- Updated dependencies [f5ec13b]
- Updated dependencies [7a630ba]
- Updated dependencies [de343b5]
- Updated dependencies [5fc861f]
- Updated dependencies [1748491]
- Updated dependencies [1100077]
- Updated dependencies [4cdfdcf]
- Updated dependencies [0db6105]
- Updated dependencies [d7feeae]
- Updated dependencies [7fefca2]
- Updated dependencies [cda0187]
- Updated dependencies [f2f1491]
- Updated dependencies [a1a8989]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [905820a]
- Updated dependencies [ca3657d]
- Updated dependencies [394d276]
- Updated dependencies [1bd9674]
- Updated dependencies [9f6a53b]
- Updated dependencies [6d7d3da]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [ac96bb6]
- Updated dependencies [d8adda1]
- Updated dependencies [d0eab88]
- Updated dependencies [88f8898]
- Updated dependencies [d078c54]
- Updated dependencies [7fcdc2d]
- Updated dependencies [15319b4]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
- Updated dependencies [ca4feb4]
- Updated dependencies [394d276]
- Updated dependencies [1c0d586]
  - @memberjunction/actions@6.1.0
  - @memberjunction/ai-core-plus@6.1.0
  - @memberjunction/global@6.1.0
  - @memberjunction/core@6.1.0
  - @memberjunction/core-entities@6.1.0
  - @memberjunction/aiengine@6.1.0
  - @memberjunction/cli-core@6.1.0
  - @memberjunction/ai@6.1.0
  - @memberjunction/server-bootstrap-lite@6.1.0
  - @memberjunction/sqlserver-dataprovider@6.1.0
  - @memberjunction/generic-database-provider@6.1.0
  - @memberjunction/postgresql-dataprovider@6.1.0
  - @memberjunction/core-entities-server@6.1.0
  - @memberjunction/external-data-source-databricks@6.1.0
  - @memberjunction/ai-prompts@6.1.0
  - @memberjunction/sql-parser@6.1.0
  - @memberjunction/actions-base@6.1.0
  - @memberjunction/sql-dialect@6.1.0
  - @memberjunction/external-data-sources@6.1.0
  - @memberjunction/external-data-source-mongodb@6.1.0
  - @memberjunction/external-data-source-mysql@6.1.0
  - @memberjunction/external-data-source-oracle@6.1.0
  - @memberjunction/external-data-source-postgres@6.1.0
  - @memberjunction/external-data-source-sqlserver@6.1.0
  - @memberjunction/external-data-source-snowflake@6.1.0
  - @memberjunction/query-processor@6.1.0
  - @memberjunction/ai-provider-bundle@6.1.0
  - @memberjunction/config@6.1.0

## 6.1.0-edge.7

### Minor Changes

- ee15cf7: Add AI Persona foundation schema (`AIPersona`, `AIPersonaVendor`, `AIModelPersona`, `AIAgentPersona`) and strongly typed JSONType interfaces (`IAIPersonaStyleDescriptors`, `IAIPersonaVendorSettings`, `IAIAgentPersonaStyleOverride`).
  - Introduce `AIPersona` catalog table with deterministic global name uniqueness for cross-modality catalog curation.
  - Introduce `AIPersonaVendor` for concrete vendor and modality bindings with typed `VendorSettingsObject` (`IAIPersonaVendorSettings` with native ElevenLabs settings).
  - Introduce `AIModelPersona` for model availability and priority sequences.
  - Introduce `AIAgentPersona` for agent persona assignments with filtered unique index `UQ_AIAgentPersona_OneDefaultPerAgent` and typed `StyleOverrideObject` (`IAIAgentPersonaStyleOverride`).
  - Add strongly-typed `<Field>Object` accessors in `MJAIPersonaEntity`, `MJAIPersonaVendorEntity`, and `MJAIAgentPersonaEntity`.
  - Scope CodeGen remote operations emission to `includeSchemas` and partition core vs non-core operations.

- c996a56: Field-Level Security: per-field Read/Update/Create control by role.

  Field security is switched **on or off per entity**, explicitly, via a new
  `Entity.EnableFieldLevelSecurity` flag. Nothing is inferred from whether permission rows happen to
  exist, so adding a rule can never change access on an entity that has not opted in.

  A new `EntityFieldPermission` table holds one row per (field, role) with three independent
  verbs — `ReadAccess`, `UpdateAccess`, `CreateAccess` — each `Allow`, `Deny`, or `No Access`:
  - **`No Access`** is neutral, and the default. It grants nothing and blocks nothing; another
    role's Allow still wins.
  - **`Allow`** grants the action for that role.
  - **`Deny`** wins over everything. One Deny anywhere across the user's roles beats any number of
    Allows.

  **Read is required for Update and Create.** A field a user cannot see is one they cannot change,
  so this is enforced twice: a CHECK constraint refuses the combination within a row, and the
  aggregation clamps it again across roles — because two individually legal rows held by one user
  (role A grants Read+Update, role B denies Read) would otherwise aggregate to write-only access
  that no constraint could see.

  **Turning the flag on is safe.** It snapshots the entity's existing entity-level permissions into
  per-field rows, so enabling changes nothing until an administrator tightens a specific field.
  Turning it off keeps the rows, inactive, so re-enabling does not lose the configuration. Those rows
  maintain themselves: adding a column, granting a role entity access, or dropping either one is
  reconciled automatically, and an administrator's tightening is never overwritten by that process.

  **Nobody is exempt** — no admin bypass, no Owner carve-out, and no exempt account anywhere in
  permission evaluation. That includes the **MJ system user**, the account the server runs its own
  work as: it is not special-cased at runtime, and gets its access from ordinary `Allow` rows
  written for the standard roles it holds. What is protected instead is the CONFIGURATION — a rule
  that _denies_ anything to a role the system user holds is refused, and so is giving that account a
  role which already denies a field. Grants save normally, since they are what the server's own
  access depends on. Restricting that account would matter because its engine caches are
  process-wide, so a partially loaded cache would reach every user; a configuration rule stops that
  somewhere an administrator can see it, rather than behind a bypass that has to be trusted.
  Primary keys, `__mj_` columns, and the security/identity entities can never be restricted.

  Enforcement (server-side and authoritative):
  - **Reads.** Denied columns are stripped from RunView results on both the cache-hit and cache-miss
    paths, and from single-record GraphQL responses.
  - **The audit trail.** `MJ: Record Changes` rows carry another entity's old and new values, and the
    audit entity's own field security is off — so without a dedicated control, anyone with entity read
    on it could read a denied field straight out of the payload, in the default configuration. Each
    row is now projected against **the entity it is about**, resolved per row from its `EntityID`:
    denied keys are dropped from `ChangesJSON` and `FullRecordJSON`, and `ChangesDescription` is
    withheld entirely. Prose cannot be safely redacted — it would leak on the first value that
    appears in an unexpected form — so it is dropped rather than edited, and callers degrade to a
    generic label. Rows are never hidden: a user denied one field still sees that a record changed,
    when, by whom, and which of the fields they may read. It fails closed when the subject entity
    cannot be resolved, including when a query narrows `Fields` such that no `EntityID` reaches the
    projection — otherwise `Fields: ['ChangesJSON']` would be a one-parameter bypass. Payload queries
    in the platform now select `EntityID` alongside; a saved query reading Record Changes directly is
    not projected, for the same reason no `RunQuery` is. On the write side, an update to a Record
    Change from a caller carrying any denial ignores every payload column the client sends and
    reloads the stored values first — a narrowed payload hydrates as an ordinary loaded value and
    save-SQL generation writes every field, so without this a restricted user editing `Comments`
    would silently overwrite the audit payload with the narrowed copy they were shown. Nothing is
    manufactured anywhere in this path: a reader gets the stored value or a strict subset of it, and
    only the stored value is ever persisted.
  - **Caller-written SQL.** A request is rejected if `ExtraFilter`, `OrderBy`, or an `Aggregates`
    expression names a denied field. Without this, `MIN(Salary)` or `Salary > 200000` reads the
    values back without the column ever appearing in a result. `UserSearchString` is not rejected;
    denied fields are simply excluded from the search.
  - **Writes.** A save that changes a field the user cannot update is rejected. Values a client
    sends for fields it cannot read are ignored — such a field was absent from every payload that
    client received, so any value coming back is fabricated by the transport.
  - **Creates.** A value supplied for a field the user may not create is dropped and the column
    takes its default. This never rejects: an error naming the field would confirm it exists and is
    restricted, and silently defaulting is what an unrestricted user gets by leaving it blank.
  - **Typed accessors.** `BaseEntity.Get()` and `.Set()` throw for a field the user cannot read, so
    a restricted field surfaces as a clear failure rather than a silent blank. Entity forms check
    access before rendering, so a denied field is simply not shown.
  - **Direct database connections (SQL Server only).** CodeGen emits column-level `DENY SELECT` on
    base views for roles with an explicit `ReadAccess = 'Deny'` rule on an enabled entity, restricted
    to custom DBA-created roles, and skips any role a service login belongs to. PostgreSQL emits
    nothing — it has no DENY, so Deny-wins cannot be expressed there. See the guide.

  RunView caching is unchanged for everyone else: the server keeps full-width slots shared across
  users and narrows each response at read time, so a permission change takes effect on the next
  metadata refresh without invalidating cached results. Browsers key their own cache on the fields
  the user may see, so tightening access does not leave a stale column on screen.

  Also in this release:
  - **Permission removal now reaches the database.** CodeGen reads live permission state and
    re-asserts it each run, so deleting a permission row actually revokes the grant or deny.
    Previously CodeGen only ever added grants, so a deleted `EntityPermission` row left its `GRANT`
    in place until the view happened to be rebuilt.
  - **Partial entity objects are now safe.** `EntityField` gains a not-loaded marker, set when the
    data an entity was loaded from left a field out. Such fields are skipped on save, are never
    dirty, and are exempt from the required-field check, so the stored value is kept instead of
    being overwritten with a default. This fixes silent data loss when a user edits an unrelated
    field on a record containing columns they cannot read.
  - **`entity_object` requests always fetch every column the user may see**, whether or not the
    query is cacheable. This was already true on the server but not for clients, so a client could
    build a partial entity and write defaults over real data on the next save.
  - **Server-side `BaseEngine` loads now run as the MJ system user**, regardless of which caller
    reached `Config()` first. Engine data is infrastructure: the cache is process-wide and shared by
    every user of the process, so its contents must not depend on the first caller's permissions — one
    carrying entity denials, RLS row scoping, or field denials would otherwise seal a partial cache
    that then serves everyone until restart. The identity is sticky once applied, so a later
    `Config(forceRefresh, someUser)` cannot pull the shared cache back under that user's permissions.
    Restricting what a given user may SEE stays where it belongs, at the point data is served to them.
    Client-side (`ProviderType.Network`) behavior is unchanged. Resolution goes through a new
    ClassFactory seam, `WellKnownUserSource` in `@memberjunction/core`, whose server-side
    implementation answers from `UserCache`; when nothing is registered — a browser, a test, a
    database with no such row — the engine degrades to acting as the caller exactly as before, with a
    once-per-engine-class warning. This is a pre-existing `BaseEngine` defect fixed alongside field
    security rather than because of it: neither depends on the other, though it is what lets the guide
    say engine caches cannot be narrowed by a restricted caller.

  New guide: `guides/FIELD_LEVEL_SECURITY_GUIDE.md`. Read the configuration limits before
  restricting anything. Saved queries are not field-filtered; run access to a query is the grant.

- c996a56: Field-Level Security: NOT NULL columns can now be restricted.

  **BREAKING (GraphQL schema).** Generated object types lose non-nullability on roughly **2,150 of
  4,650 restrictable fields, across all 384 generated object types** — `String!` becomes `String`, and
  likewise for the other scalars. Any external consumer holding GraphQL types generated against the
  previous schema will fail to compile against this one until those types are regenerated; a consumer
  that reads the fields without regenerating sees no runtime change. Input types are **not** affected,
  so no write contract changes. Non-nullability is retained only where field security is structurally
  incapable of stripping a value: primary keys and `__mj_` system columns.

  The guide previously said not to restrict a NOT NULL column, because the generated GraphQL object
  types marked those fields non-nullable and an FLS-omitted value then failed response serialization.
  That constraint is gone, and with it the largest gap in what the feature could actually protect —
  roughly 2,150 of 4,650 restrictable fields were off-limits, including the ~400 foreign-key display
  columns that inherit non-nullability from the key they display ("hide which client this contract
  belongs to" is a common ask, and it did not work).

  The underlying error was one wrong inference. A column's NOT NULL constraint and a GraphQL `!` say
  different things — "no ROW stores an empty value here" versus "every RESPONSE, to every caller,
  carries a value here" — and the second does not follow from the first. They coincided only while
  every caller saw every column of every row they could read, which is exactly what field security
  ends. Generated output types are now non-nullable only where FLS is structurally incapable of
  stripping a field: primary keys and `__mj_` system columns. **Input types are unchanged** — they
  carry the write contract, which the database constraint does still govern.

  Symptoms this removes, all of which required a denied NOT NULL column: single-record loads nulling
  the entire record, typed list queries nulling the entire query, and — the worst — a mutation whose
  write landed in the database while its response failed to serialize, so the client reported a
  failed save for an edit that had actually succeeded.

  **`ReadableFields___`** is added to every generated object type. Deleting a denied key server-side
  is not sufficient on its own: GraphQL emits every field the client _selected_, so a denied field
  that was asked for arrives as an explicit `null` indistinguishable from a genuine one. The client
  cannot settle that from its own metadata — that copy is stale in the window after a permission
  change, and may be filtered away entirely once metadata tiering lands. The server now states it
  in-band for the request that actually ran. It lists **readable** fields rather than denied ones
  deliberately: naming denied fields would hand back precisely what metadata filtering exists to
  withhold.

  Also in this release:
  - **Read-only fields no longer receive write permissions.** A joined display column or computed
    field cannot be written through the API by anyone, so Update and Create verbs on one decide
    nothing. Reconciliation was authoring `Allow` on both across ~1,000 such fields per qualifying
    role — rows that read as granted permissions and were inert. They are now `No Access`, the
    save-time guard refuses a rule that sets them, and the system-user access guard no longer reads
    their absence as lost access. Read is untouched.
  - **Two paths that returned a record's NAME without checking field security are closed.** The
    `GetEntityRecordName` query took no user context at all, so a caller denied read on an entity's
    name field could still obtain it — and the foreign-key control in forms falls through to that
    query _precisely when_ the joined display column is denied, so the fallback that exists to handle
    a denial was the thing that defeated it. Separately, `BaseEntity.GetRecordName()` read through
    `Get()`, which throws for a denied field, and it runs automatically after every load and save —
    so denying an entity's name field made every record on it fail to open. Both now degrade to the
    primary key.
  - **A write refusal on a field you can read now names the missing permission** rather than using
    the ambiguous "does not exist on entity … or you do not have access to it". That wording exists
    to stop a caller probing which columns a deployment treats as sensitive, which is a question
    about fields they cannot _read_; when they can see the field and its value, it only tells them a
    field they are looking at might not exist. Read denials keep the ambiguous wording.
  - **The view-configuration panel no longer offers denied fields as columns.**

### Patch Changes

- 099b4d9: An AI-generated entity name is validated before it is used, a failed entity INSERT propagates instead of being swallowed (so the surrounding transaction can roll back rather than commit a partial set of new entities), a rolled-back batch no longer leaves its names in the process-static new-entity list, and in-process CodeGen runs with advanced generation off unless `RSU_CODEGEN_ADVANCED_GENERATION=1`.
- cf2484c: Review follow-ups to #4358 and #4366.
  - `EntityPermissionInfo.IsDeny` — one predicate for "this is a Deny row" (case- and whitespace-insensitive; blank Type is Allow), used by `GetUserPermisions` and now by both RLS readers: `UserExemptFromRowLevelSecurity` and `GetUserRowLevelSecurityInfo` skip Deny rows, so a set `Can*` flag on a Deny row is never read as a grant. Unreachable in practice (a user carrying a Deny row fails the permission gate first), but the methods now implement the invariant their docs state. Tests cover the Deny axis with typed builders.
  - The materialization leak gate's comments no longer claim parity with the runtime RLS reader; they say the gate is deliberately wider.
  - Input dialog: `box-sizing: border-box` parity with the rating dialog. The dialog container documents its contract — component bodies pad themselves.

- Updated dependencies [a987913]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [c996a56]
- Updated dependencies [c996a56]
- Updated dependencies [076fa5d]
- Updated dependencies [44fca09]
- Updated dependencies [44fca09]
- Updated dependencies [cf2484c]
- Updated dependencies [97aefcc]
- Updated dependencies [4cdfdcf]
- Updated dependencies [88f8898]
- Updated dependencies [7fcdc2d]
  - @memberjunction/core-entities@6.1.0-edge.7
  - @memberjunction/aiengine@6.1.0-edge.7
  - @memberjunction/ai@6.1.0-edge.7
  - @memberjunction/server-bootstrap-lite@6.1.0-edge.7
  - @memberjunction/core@6.1.0-edge.7
  - @memberjunction/generic-database-provider@6.1.0-edge.7
  - @memberjunction/core-entities-server@6.1.0-edge.7
  - @memberjunction/sql-dialect@6.1.0-edge.7
  - @memberjunction/ai-prompts@6.1.0-edge.7
  - @memberjunction/ai-core-plus@6.1.0-edge.7
  - @memberjunction/global@6.1.0-edge.7
  - @memberjunction/actions-base@6.1.0-edge.7
  - @memberjunction/actions@6.1.0-edge.7
  - @memberjunction/external-data-sources@6.1.0-edge.7
  - @memberjunction/external-data-source-databricks@6.1.0-edge.7
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.7
  - @memberjunction/external-data-source-mysql@6.1.0-edge.7
  - @memberjunction/external-data-source-oracle@6.1.0-edge.7
  - @memberjunction/external-data-source-postgres@6.1.0-edge.7
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.7
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.7
  - @memberjunction/query-processor@6.1.0-edge.7
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.7
  - @memberjunction/postgresql-dataprovider@6.1.0-edge.7
  - @memberjunction/sql-parser@6.1.0-edge.7
  - @memberjunction/ai-provider-bundle@6.1.0-edge.7
  - @memberjunction/cli-core@6.1.0-edge.7
  - @memberjunction/config@6.1.0-edge.7

## 6.1.0-edge.6

### Minor Changes

- 319a7ed: CodeGen: the SQL log is replayable again when default constraints are rewritten (#4187).

  The drop-default-constraint block CodeGen runs when a `__mj_CreatedAt` / `__mj_UpdatedAt` default does not match `GETUTCDATE()` opens with `DECLARE @constraintName`. CodeGen executes each block as its own query, so nothing fails at CodeGen time — but the SQL log writes the blocks back to back with no `GO`, and a migration built from that log (the documented `cat CodeGen_Run_*.sql >>` step) fails on a clean database with "The variable name '@constraintName' has already been declared". Reported against v6.1.0-edge.4 and edge.5, where `IdentityClaim` and `IdentityClaimType` ship `SYSUTCDATETIME()` defaults and trip the rewrite on every run.
  - `dropExistingDefaultConstraint` now emits the provider's batch separator after the block, matching the add-column path.
  - `SQLLogging.appendToSQLLogFile` forces a separator after any logged unit that declares a batch-scoped T-SQL variable (`DECLARE @…` at the start of a line, outside a routine body), so a caller that forgets the separator does not reintroduce the bug. An empty separator (PostgreSQL) no longer produces a stray blank line, and the four materialization emitters now pass the provider's separator instead of a hard-coded `GO`, so a PostgreSQL capture with a materialization no longer contains `GO` lines.
  - New migration `V202609071727__v6.1.x__IdentityClaim_UTC_Default_Normalization.sql` rewrites the four `IdentityClaim` / `IdentityClaimType` defaults to `GETUTCDATE()` so CodeGen stops churning them. Idempotent on databases where CodeGen already did so.

- 197fdf8: Achieve 100% CodeGen idempotency relative to database state and eliminate metadata churn across SQL Server and PostgreSQL:
  - **Idempotency (No-Change Runs)**: Running CodeGen against an unchanged schema produces zero diffs and zero surviving migration artifacts. The run report confirms `fieldsNew = 0`, `fieldsChanged = 0`, and `decisionRecordsWritten = 0`. Empty capture files are cleaned up automatically.
  - **Minimal Blast Radius (Single-Column Changes)**: Adding a column to an entity modifies only that entity's artifacts (`__mj.ts`, specific entity zod/schema files, `generated.ts` type block, and `mjentity.form.component.*`). Sibling fields and other entities are strictly untouched.
  - **Decision Metadata Persistence**: Categorization, display name, and form layout decisions are persisted to `metadata/entities/decisions/` and committed to version control, ensuring clean-room runs match warm runs.
  - **Stable Form Submodule Partitioning**: Replaced array index-chunking in Angular form submodule generation with stable hash buckets of entity names, preventing unrelated form files from shifting when an entity is added or removed.
  - **Deterministic Ordering**: Unified entity, field, and relationship sorting around `OrdinalCompare` across TypeScript and SQL, eliminating locale and database collation discrepancies.
  - **MetadataSync Preservation**: Preserved runtime and CodeGen-managed fields during push synchronization while maintaining deterministic lookup index caching.
  - **Description Lock Protection**: Corrected inverted `AutoUpdateDescription` logic in `MJEntityFieldEntityExtended` and `MJEntityEntityExtended` so that user edits to `Description` flip `AutoUpdateDescription` to `false`, preventing subsequent CodeGen runs from overwriting customized descriptions.

### Patch Changes

- 2f305df: CodeGen: every `EntityField` insert carries an apply-time `Sequence`, and the CI gate catches any literal (#4202).

  #4048 (v6.1.0-edge.4) changed `getPendingEntityFieldINSERTSQL` to write the catalog ordinal as a literal, preceded by a `+100000` "park" `UPDATE` of the entity's existing rows. That is safe within one CodeGen run, where `spUpdateExistingEntityFieldsFromSchema` renumbers everything moments later, but not across two migrations replayed on a fresh database: Flyway runs every versioned migration before the repeatable renumber, so the second migration's park has nothing reliable to move and its INSERT collides on `UQ_EntityField_EntityID_Sequence`. The failure then reports itself as an unrelated FK error against `EntityFieldValue`. Two further emitters (virtual-entity fields and IS-A parent fields) resolved their `Sequence` at run time and wrote it as a literal too.
  - All three emitters use one helper, `applyTimeEntityFieldSequenceSQL`: `(SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [EntityField] WHERE [EntityID] = '…')`. Unique on any database in any order; the renumber makes the value disposable. The park and the run-time `nextAvailableEntityFieldSequence` lookup are gone. `IncludeFirstNFieldsAsDefaultInView` is honored by schema ordinal again (it compared against the placeholder and could never match).
  - `.github/scripts/check-migration-entityfield-sequence.mjs` is a positional parser: it finds the `Sequence` column in the INSERT's column list and flags any bare integer in that position of every `VALUES` tuple, either quoting dialect, comments and string literals masked. It reports only lines a PR adds to Flyway versioned migrations (baselines and `tests/` fixtures are out of scope) and works from any directory, on the working tree and untracked files locally. The previous detector matched only the six-digit `100000` band and was never wired into CI; the "Check migrations" workflow now runs its self-test on every PR and the scan, blocking, on PRs that touch `migrations/`.

- 62e0707: CodeGen no longer deletes committed `Validate()` overrides when it runs without AI.

  `ManageMetadataBase.generatedValidators` — the list `GenerateValidateFunction` reads to emit each entity's `Validate()` override — was populated in only one of `runCodeGen`'s two branches. On the skip-database path `loadGeneratedCode` read the persisted `GeneratedCode` records; on the database-generation path the sole source was `runValidationGeneration`, which requires AI. File generation runs on both paths, so a full `mj codegen --no-ai` emitted the entity subclasses as though no validators existed and removed every committed override — not "declined to add new ones", deleted the existing ones.

  That is how v6.1.0-edge.5's 56 overrides disappeared in `197fdf8376`, a full regeneration whose commit message and changeset mention validation nowhere. The `codegen-drift` CI gate then held the loss in place, because it runs `codegen --no-ai` and requires the committed artifacts to match that output.

  Persisted validators are now loaded on every path, before file generation. Safe on the AI path too: `GenerateValidateFunction` already deduplicates by `functionName` over a deterministic sort, so a validator both freshly generated and read back from `GeneratedCode` yields one emission rather than two.

- 6673f51: Scope createNewEntityFieldsFromSchema to excludeSchemas (the compiled includeSchemas allow-list) so an Open App CodeGen run does not INSERT EntityField rows for sibling schemas.
- d1d74c2: Open App CodeGen writes `CodeGen_Run_*.sql` (EntityField INSERTs) to the app's `migrations/codegen` when cwd has `mj-app.json`. Running from the MJ repo with `includeSchemas` set to an app schema fails instead of dumping metadata SQL into `MJ/migrations/v*`. If SQLOutput is enabled but no log file is open, metadata SQL is not applied. `--sql-output-dir` overrides the folder.
- 0312b22: CodeGen: reading persisted validators is a database read, not an AI call — stop gating it on the AI feature flag.

  `mj codegen --no-ai` emitted every entity subclass as though it had no `Validate()` override, silently
  DELETING the ones already committed. `loadGeneratedCode` reached
  `manageEntityFieldValuesAndValidatorFunctions`, but both call sites that queue a validator sat behind
  `ag.featureEnabled('ParseCheckConstraints')` — and `--no-ai` sets `enableAdvancedGeneration = false`, so
  that predicate is false. The method still returned `true` and the spinner still reported success, having
  loaded nothing.

  The read never needed AI: it is called with `generateNewCode = false`, and
  `generateValidatorFunctionFromCheckConstraint` only reaches an LLM when that flag is true. The load pass
  is now unconditional; generation stays gated exactly as before.

  This is the second half of the `v6.1.0-edge.5` regression. The first half (loading only on the `--skipdb`
  branch) was fixed separately; with the load reachable but inert under `--no-ai`, a full run still dropped
  all 56 overrides — and the `codegen-drift` gate, which runs `--no-ai`, required that lossy output, so
  restoring the validators failed CI while deleting them passed.

  Also: the success line now reports how many validators were loaded, so a zero-load run is visible in CI
  output rather than indistinguishable from a healthy one.

- ddf8621: Flip `omitRecurringScriptsFromLog` Zod default to `true`, aligning the schema default with the fallback config. When omitted, `SQLOutput` now safely suppresses recurring reconciler statements (`spDeleteUnneededEntityFields`, `spUpdateExistingEntityFieldsFromSchema`, etc.) from emitted migration scripts so they remain live-CodeGen-only operations and do not prune valid fields on historical migration replays. Added a blocking CI gate (`check-migration-no-prune.mjs`) rejecting versioned migrations containing `spDeleteUnneededEntityFields`.
- 2d14c62: Add Image, Color, and JSON to EntityField.ExtendedType. Forms render an image thumbnail (including inline base64 / data URIs) with an edit-mode upload capped at the field's MaxLength, a color swatch + hex editor, and a pretty-printed JSON textarea. Entity-viewer grid/cards/timeline key image cells off ExtendedType rather than field-name heuristics. PhotoURL, LogoURL, and ImageURL are reclassified to Image with AutoUpdateExtendedType locked so CodeGen cannot overwrite them.
- 8d880cc: Split geo **read** (`SupportsGeoCoding`, maps, distance, virtual PrimaryAddress / `__mj_Latitude_{FK}`) from geo **write** (GeoCodeSyncService only when 1+ writable Geo\* fields exist; skip provider when native lat/lng already set). mj-sync `push.skipGeoCoding` per entity. Parallel push default 10 uses `CreateIndependentInstance()` (shared pool, own TX) instead of defaulting to 1. Durable AfterCreate without a queue submitter defers until transaction depth is 0 (fire-and-forget), not nested in the save.
- 92f2ac9: Repo-wide sweep of code that assumed an entity's primary key is a single column named `ID`, plus a `PrimaryKeyCompliance` gate in `@memberjunction/core` so the pattern cannot come back.

  MJ supports primary keys with any column name(s) and type(s). Every MJ core entity happens to use `ID`, so hardcoding it works across the whole core product and silently breaks on customer entities mapped from external schemas — `Load()` rejects the invented field name, or a composite key is truncated to its first column. #4179 (search result click-through) was one instance; this sweep found the same shape in ~90 files and fixes all of it on top of the `CompositeKey.FromURLSegment` / `FromEntityRecord` / `ToCompactURLSegment` primitives introduced with that fix.

  **What changed, by kind**
  - **Literal `ID` key construction** (`{ FieldName: 'ID', Value: x }`, `LoadFromSingleKeyValuePair('ID', …)`, `FromKeyValuePair('ID', …)`) — ~135 sites. Where the entity is a literal MJ core entity the key is now `CompositeKey.FromID(x)`, the one sanctioned way to say "this entity's key is `ID`". Where the entity is a variable (an event's `EntityName`, an `entityInfo`, a configured entity) the key is `CompositeKey.FromURLSegment(entityInfo, recordId)`, which reads a bare value or a `F1|v1||F2|v2` segment against the entity's real primary key(s).
  - **`PrimaryKeys[0]` → `FirstPrimaryKey`** — 39 sites. Same semantics, a named accessor the gate can track. IS-A shared-key and keyset uses are annotated `// first-pk-ok`.
  - **Real defects fixed** (arbitrary entity keyed as `ID`): Mobile app record load/edit/offline sync; the generic form overlay; the ERD "open record" path; version-history label/diff/micro-view links (which stripped `ID|` off a stored key and re-wrapped the value as `ID`); `RestoreEngine` and `buildPrimaryKeyForLoad`; the Apollo enrichment connector (six `GetEntityObject(configuredEntity, FromID(record.ID))` calls); geocoding record reload; List Detail record-open (composite keys now open instead of showing a notice); `EmbeddedRecord`; `DatabaseReferenceScanner`; hardcoded `ID` filters on a variable entity in Data Explorer's record load, Predictive Studio's label lookup, the realtime-widget visitor identity lookup, `DuplicateRecordDetector.LoadRecordsByListID`, and MetadataSync's `@lookup` GUID conversion.
  - **REST API**: `EntityCRUDHandler` / `RESTEndpointHandler` built the key from the `:id` segment for single-column keys only and threw "Composite primary keys are not supported". Both now accept a bare value or a URL-encoded `Field1|Value1||Field2|Value2` segment. Single-column behavior is unchanged.
  - **One serializer instead of eight**: `ListOperations.serializeRecordId`, `list-set-operations.serializeRecordId`, RecordSetProcessor's `serializeRecordId`, `GetListRecordsAction`'s inline copy, `MJListDetailEntityExtended.BuildRecordID` / `GetCompositeKey`, `record.util.buildCompositeKey`, `VersionHistory.buildCompositeKeyFromRecord` and `ChangeDetector.buildDeleteItem` all delegate to `CompositeKey.FromEntityRecord(...).ToCompactURLSegment()` / `FromURLSegment(...)`. Output is byte-identical for single-column keys.

  **`FirstPrimaryKey` triage** — every one of the ~390 `FirstPrimaryKey` / `FromID` uses in the repo was read in context and either rewritten or annotated with a reason (154 annotations). Real defects found and fixed along the way, all of the shape "first key column used as the whole key" on an entity that can be composite-keyed:
  - **Data providers**: the deterministic `ORDER BY` fallback for row-limited queries ordered by the first key column only, leaving composite-key pages in undefined order; it now orders by every key column. Saved-view run logging / exclusion and the `{%UserView%}` template subquery, whose persisted `RecordID` cannot hold a composite key, now refuse loudly instead of excluding wrong rows. The dependency-link subquery now predicates on the full key. Single-column SQL is byte-identical.
  - **CodeGen**: generated cascade delete/update procs bound the child FK to `@<firstPK>` regardless of which parent key column the FK references; a composite key containing an identity column dropped the other key columns from the generated INSERT (both providers); the PostgreSQL JSON-arg `spCreate` inserted only the first key column; the generated join-grid/timeline filters and the GraphQL audit-log `RecordID` truncated composite keys. Single-key generator output verified byte-identical against `HEAD` (168 shapes).
  - **Smart cache** (`ProviderBase` differential merge): keyed rows on the first PK, so composite-key deletes never applied and rows sharing the first column collapsed.
  - **Integration push sync**: composed record identity from the first key column while the record map stores all columns joined, so every already-synced composite-key row was re-created externally as a duplicate on each full push; the changed-record path silently dropped rows.
  - **Scheduled geocoding orphan cleanup** (destructive): compared a cast of the first key column to a `RecordID` holding all columns, so every geocode row for a composite-key entity was deleted on each run.
  - **Lists**: list membership, export and add-record paths filtered on the first key column and wrote only its value into `ListDetail.RecordID`; Explorer "open record" paths on user-selected entities, duplicate detection, omnibar record search, Data Explorer deep links, the sharing center revoke, recent-access, tree dropdowns, the mobile app's record ids and offline queue.
  - **AI**: duplicate detection, vector sync record ids, Predictive Studio list scope and write-back; the Recommendations engine also wrote a record id into `SourceEntityID` (an FK to Entities) and never set `SourceEntityRecordID`.
  - **Apollo enrichment**: `Accounts` (a customer entity) loaded by literal `ID`; the contacts path read its key off an entity that had never been loaded.
  - Every `entityInfo.FirstPrimaryKey?.Name ?? 'ID'` fallback is gone; where the entity can be missing the code now fails loudly instead of inventing `ID`.

  **The gate** — `packages/MJCore/src/__tests__/PrimaryKeyCompliance.test.ts`, modelled on `MultiProviderCompliance` / `UUIDCompliance`:
  1. _Strict_: a key built with a literal `ID` field name. Marker `// pk-literal-ok: <reason>`.
  2. _Strict_: `PrimaryKeys[0]` / `PrimaryKeys.at(0)`.
  3. _Strict_: `FirstPrimaryKey` and `CompositeKey.FromID(`. These are legitimate only where MJ is single-column by design (foreign-key targets, keyset `ORDER BY` / `AfterKey`, IS-A shared keys, core entities), so every use must be self-evidently on a core entity or say why: `FromID` is exempt when a `'MJ: …'` entity literal is on the same line or within 8 lines above (the `GetEntityObject` / `OpenEntityRecord` naming the core entity); everything else carries `// first-pk-ok: <reason>` on the same line, reason mandatory.
  4. _Strict_: an `ID = …` / `ID IN (…)` `ExtraFilter` or `Fields: ['ID']` within eight lines of an `EntityName:` that is a variable rather than a string literal or ALL_CAPS constant. Marker `// pk-filter-ok: <reason>`.

  Generated code, tests, `dist/`, and the `TestingFramework` / `UnitTesting` packages are not scanned. The rule is written up in `.claude/rules/data-access.md` § "Primary keys: never assume a column named ID". There is no baseline file: all four gates are strict.

  No public signatures change; every edit is additive or a same-shape substitution, so this is `patch` throughout.

- Updated dependencies [634aa8c]
- Updated dependencies [2c826f7]
- Updated dependencies [b7819d2]
- Updated dependencies [197fdf8]
- Updated dependencies [f6a4341]
- Updated dependencies [67e4c9e]
- Updated dependencies [0d3094c]
- Updated dependencies [0ec1980]
- Updated dependencies [489aecd]
- Updated dependencies [43f9133]
- Updated dependencies [2cc08e1]
- Updated dependencies [2d14c62]
- Updated dependencies [b9de989]
- Updated dependencies [38d4482]
- Updated dependencies [eb962a1]
- Updated dependencies [8d880cc]
- Updated dependencies [806e7f2]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [e9e9873]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [9f73528]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [98841bb]
- Updated dependencies [cdd25c0]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [7f3c60c]
- Updated dependencies [512bb53]
- Updated dependencies [1748491]
- Updated dependencies [0db6105]
- Updated dependencies [7fefca2]
- Updated dependencies [cda0187]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [ac96bb6]
- Updated dependencies [d0eab88]
  - @memberjunction/ai-core-plus@6.1.0-edge.6
  - @memberjunction/ai@6.1.0-edge.6
  - @memberjunction/aiengine@6.1.0-edge.6
  - @memberjunction/core-entities@6.1.0-edge.6
  - @memberjunction/core@6.1.0-edge.6
  - @memberjunction/global@6.1.0-edge.6
  - @memberjunction/actions@6.1.0-edge.6
  - @memberjunction/server-bootstrap-lite@6.1.0-edge.6
  - @memberjunction/generic-database-provider@6.1.0-edge.6
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.6
  - @memberjunction/postgresql-dataprovider@6.1.0-edge.6
  - @memberjunction/sql-parser@6.1.0-edge.6
  - @memberjunction/sql-dialect@6.1.0-edge.6
  - @memberjunction/core-entities-server@6.1.0-edge.6
  - @memberjunction/ai-prompts@6.1.0-edge.6
  - @memberjunction/actions-base@6.1.0-edge.6
  - @memberjunction/external-data-sources@6.1.0-edge.6
  - @memberjunction/external-data-source-databricks@6.1.0-edge.6
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.6
  - @memberjunction/external-data-source-mysql@6.1.0-edge.6
  - @memberjunction/external-data-source-oracle@6.1.0-edge.6
  - @memberjunction/external-data-source-postgres@6.1.0-edge.6
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.6
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.6
  - @memberjunction/query-processor@6.1.0-edge.6
  - @memberjunction/ai-provider-bundle@6.1.0-edge.6
  - @memberjunction/cli-core@6.1.0-edge.6
  - @memberjunction/config@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- d735407: Class-registration manifests are emitted in chunks, so the array stops being one union away from not compiling.

  `mj codegen manifest` wrote every discovered `@RegisterClass` class into a single array literal. TypeScript computes the best common type of an array literal's elements **even when the declaration is annotated `any[]`**, so that literal produces a union with one member per distinct constructor. Past roughly a thousand members the checker refuses to represent it and the file fails with `TS2590: Expression produces a union type that is too complex to represent`, reported at the `[` with nothing else wrong.

  It is a cliff, not a slope. The manifest compiles fine until the day one package registers one more class, and then every consumer of the bootstrap package stops building at once — with an error that points at generated code and names nothing that changed. `@memberjunction/server-bootstrap` was at 1,009 registrations; five new classes in one branch was enough to cross it.

  The emitter now writes `CLASS_REGISTRATIONS_0…N` at 200 entries each and exports their concatenation, so each inferred union is bounded by the chunk size no matter how large the dependency tree grows. Consumers are unaffected: `CLASS_REGISTRATIONS` is the same `any[]` with the same contents in the same order, and every class reference is still a static code path the bundler cannot tree-shake. Verified against a 1,300-class reproduction: the flat literal fails with TS2590, the chunked form compiles.

- 9fe3019: Keep disambiguating a colliding entity name until it is actually free

  Entity names are generated from the table name with trailing discriminators stripped, so
  distinct tables routinely generate the same name. When that happened, CodeGen appended the
  schema name once and assumed the result was unique — but it is not, and nothing re-checked it.

  With a NetSuite catalog, `customlist72`, `customlist74`, `customlist160`, `customlist436`,
  `customlist534` and `customlist873` all generate "Custom Lists". The first took the plain name,
  the second took `Custom Lists__netsuite`, and every one after that produced the identical
  `Custom Lists__netsuite` — a duplicate-key failure on `UQ_Entity_Name`, so those entities were
  never created. CodeGen carried on and emitted only a repeated identical INSERT error, leaving
  the install short several entities with no indication of which or why.

  The disambiguation now continues past the schema suffix with a counter until the name is free,
  bounded so a schema where everything collapses to one name still fails loudly rather than
  hanging. Name comparison is also now case-insensitive on both sides, matching the collation
  `UQ_Entity_Name` is enforced under — the in-run check used an exact `===` while the metadata
  check beside it lowercased, so names differing only in case read as free and then collided on
  insert.

  The logic is extracted as `ManageMetadataBase.resolveUniqueEntityName` and unit-tested.

- 047a80f: Escape single quotes in generated entity descriptions before interpolating them into SQL. The AI-generated description is free text and routinely contains apostrophes; one unescaped quote aborted the entire CodeGen run with "Unclosed quotation mark" at the end of an otherwise-complete pass. The entity-name literals in the same function are escaped as well. '' doubling is correct on both supported dialects.
- 887ba9c: Catch entity fields the base view cannot produce

  `validateEntityFieldsResolve()` cross-checks every entity's declared fields against the columns its base view actually produces. It is the read-side counterpart to `validateExpectedCRUDFunctions`: that one asks whether the runtime can write an entity, this asks the prior question of whether it can read it at all. Deliberately not filtered by `excludeSchemas`, because excluded schemas are exactly where nothing else is watching and where the drift is permanent. Reported but non-fatal by default; `MJ_CODEGEN_STRICT_FIELD_RESOLUTION=true` makes it a hard gate.

  The condition it catches has been live on PostgreSQL: the PG port of the v5.45 External Data Sources migration registered `EntityField` rows for `ExternalDataSourceID` and `ExternalObjectName` without rebuilding `__mj.vwEntities`, so the metadata promised two columns the view could not produce and every read of `MJ: Entities` failed — rendered by a grid as "no data" rather than as an error, which is why an install could sit like that for months. That specific drift is repaired by `V202608202230__v6.1.x__PG_CodeGen_Regen.pg-only.sql`, which rebuilds the four affected core views. What was missing was anything that _notices_; this is that.

- The EntityField sequence park is idempotent across CodeGen passes.

  `parkEntityFieldSequencesSQL` lifts an entity's existing `EntityField.Sequence` values into a `+100000` band so a following INSERT can use the real BaseView column ordinal without colliding on `UQ_EntityField_EntityID_Sequence`. It was guarded by `Sequence < 100000`, which does not make it safe to emit twice.

  After the first park, the only rows left below the band are precisely the ones that pass just INSERTED at their catalog ordinals. A second park therefore lifts _those_ into the band — landing on the row the first park moved from the same ordinal — and the migration dies with a duplicate key at `100000 + ordinal`.

  Any entity that gains fields in **both** CodeGen passes reaches that state: the real columns in pass 1, and in pass 2 the denormalized name column that a new foreign key introduces. `AIPromptRun` does exactly that, and a from-scratch `mj migrate` caught it.

  The park now runs only when nothing on the entity is parked yet, so a second emission is a no-op. A regression test pins the guard, because the previous condition looked correct in isolation and only failed on the second pass.

- b42c125: Two silent failures made loud: the manifest generator's unbuilt-package fallback, and UR13's race with the live routine dispatcher.

  **The manifest generator no longer guesses when a lazy package hasn't been built.** `resolveSubpathExportsDetailed()` resolves a package's lazy-loading subpaths by reading the `.d.ts` each `exports` entry's `types` field names, and skips any it cannot find. On an unbuilt workspace it finds none, returns an empty map, and the package falls through to the whole-package branch of `groupClassesIntoChunks()` — which replaces its per-subpath lazy chunks with one eager chunk. The result is valid TypeScript that compiles and passes review with its code splitting quietly removed. Running `mj codegen manifest` against an unbuilt tree collapsed `ng-dashboards`' twelve per-dashboard chunks into a single import and deleted 254 lines from `lazy-feature-config.ts` without a single warning.

  `resolveLazySubpathExports()` now throws instead, naming the package and the directory it searched.

  The guard is deliberately narrow, because "declares subpaths that didn't resolve" is a much weaker signal than it first appears — two innocent cases produce it:
  - Every ng-packagr output publishes `"./package.json": { "default": "./package.json" }`, an entry with no `types` field that resolution skips by design. Only entries carrying `types` are counted.
  - A subpath whose `.d.ts` declares no classes is skipped exactly like a missing one. `BootstrapLite`'s `./mj-class-registrations` is a real example — a generated manifest of const arrays, built and present, with nothing to reach.

  So the check fires only for a package that actually **contributes lazy classes**, since that is the only case where an empty map mis-groups anything. A package contributing no classes has nothing to lose to the fallback.

  **UR13 no longer races the product it is testing.** The check asserted an exact global run-row count for a routine that the shipped `User Routine Dispatcher` scheduled job — `Status=Active`, per-minute cron — is equally entitled to claim. `ConcurrencyMode=Skip` cannot prevent the overlap: it serialises _scheduled_ runs against each other, while the check constructs a driver in-process against a fabricated `MJScheduledJobEntity` that is never saved, so the engine cannot see it. The scheduler polls on a timer anchored to MJAPI's boot rather than to the wall clock, so whether a sweep lands inside the bundle's ~3-second window varies run to run — which is why this failed on `next` after a slow boot with no relevant code change.

  It now snapshots the run rows before the pass and asserts on the delta, which is strictly stronger than what it replaced:
  - `Details.RoutinesRun === 1` states the no-double-run property directly against _our_ sweep, where it is deterministic, rather than inferring it from a row count anyone may write to.
  - Every new run row must satisfy the OnChange contract, not just the one at index 1 — all of them replay the same expression, so the property has to hold for each regardless of which dispatcher produced it.

  `UR11` and `UR14` share the same exposure and are left alone here; they are not currently failing, and the durable fix for them is a fixture-level decision (pausing the live dispatcher for the bundle) that belongs to the suite's owner.

- 5fc861f: CodeGen treats schema as the incremental unit at 2,000+ entities: per-schema emit with write-if-changed and dirty-schema regen, `'schema.table'` exclude strings, schema-parallel file generation, incremental `tsc` on core-entities and server, hydrate-by-schema catalog projections, and `schemaOutput` routing so brownfield/demo schemas do not land in published packages. BigSchemaDemo is the droppable test bed.
- Updated dependencies [574008d]
- Updated dependencies [b1b24d7]
- Updated dependencies [afd6fd6]
- Updated dependencies [c42c0e8]
- Updated dependencies [22ec804]
- Updated dependencies [1a2ce13]
- Updated dependencies [1940a4d]
- Updated dependencies [1d2ffd4]
- Updated dependencies [ada8784]
- Updated dependencies [d66a26a]
- Updated dependencies [23c2521]
- Updated dependencies [4eb87c5]
- Updated dependencies [8b78695]
- Updated dependencies [5fc861f]
- Updated dependencies [d7feeae]
- Updated dependencies [905820a]
  - @memberjunction/cli-core@6.1.0-edge.5
  - @memberjunction/ai@6.1.0-edge.5
  - @memberjunction/aiengine@6.1.0-edge.5
  - @memberjunction/core-entities@6.1.0-edge.5
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.5
  - @memberjunction/core@6.1.0-edge.5
  - @memberjunction/postgresql-dataprovider@6.1.0-edge.5
  - @memberjunction/ai-core-plus@6.1.0-edge.5
  - @memberjunction/core-entities-server@6.1.0-edge.5
  - @memberjunction/global@6.1.0-edge.5
  - @memberjunction/ai-prompts@6.1.0-edge.5
  - @memberjunction/sql-dialect@6.1.0-edge.5
  - @memberjunction/server-bootstrap-lite@6.1.0-edge.5
  - @memberjunction/generic-database-provider@6.1.0-edge.5
  - @memberjunction/actions@6.1.0-edge.5
  - @memberjunction/actions-base@6.1.0-edge.5
  - @memberjunction/external-data-sources@6.1.0-edge.5
  - @memberjunction/external-data-source-databricks@6.1.0-edge.5
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.5
  - @memberjunction/external-data-source-mysql@6.1.0-edge.5
  - @memberjunction/external-data-source-oracle@6.1.0-edge.5
  - @memberjunction/external-data-source-postgres@6.1.0-edge.5
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.5
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.5
  - @memberjunction/query-processor@6.1.0-edge.5
  - @memberjunction/ai-provider-bundle@6.1.0-edge.5
  - @memberjunction/sql-parser@6.1.0-edge.5
  - @memberjunction/config@6.1.0-edge.5

## 6.1.0-edge.4

### Minor Changes

- bae672c: CodeGen now emits a composite index over an entity's **soft** primary key, closing a gap where nothing in the stack ever indexed one.

  A soft PK exists only in metadata — `IsPrimaryKey` and `IsSoftPrimaryKey` both set, with no `PRIMARY KEY` constraint and no unique index on the table. Integration tables are built that way deliberately, because their keys are _inferred_ and a constraint would reject valid rows whenever an inference is wrong.

  The cost of that choice landed on MJ's own write path. A create calls `InnerLoad` on the key to check for an existing row; a genuinely new record matches nothing; and a not-found lookup cannot short-circuit, so it scans the entire heap before concluding the row is absent. Every create scans the whole table, the table grows, and the scan grows with it — so a sync decays as it runs. Measured live at 345 → 574 → 864 ms per record across consecutive batches of one connector, with nothing saturated (DB CPU 57%, log write 13%, sessions 0, app CPU 5.7%, memory flat).

  Three mechanisms each declined to cover it: the integration DDL generator emits no index on the key columns; `generateForeignKeyIndexes` skips primary keys on the reasoning that "a primary key is already covered by its own index" (true for a real PK, false by definition for a soft one); and the missing-index probe reads `sys.foreign_keys`, which these tables have none of.
  - One **non-unique composite** index in ordinal order, since the lookup is an equality match on the whole key and uniqueness is exactly what the soft-PK design refuses to assert.
  - Idempotent (`IF NOT EXISTS` / `sys.indexes` check), so it **backfills existing tables** on the next codegen pass rather than only covering newly created ones.
  - A key column the dialect cannot index (an unbounded string — `Length: -1`) produces an explanatory comment in the generated file naming the offending column, never a silently absent index.
  - New `auto_index_soft_primary_keys` setting, defaulting to `true`. Deliberately separate from `auto_index_foreign_keys`: an opinion about indexing foreign keys for joins and filters is not an opinion about the engine's own per-record existence check.

  No effect on entities with a real primary key, which is nearly all of them.

### Patch Changes

- f5e91a7: A new schema gets its Application on PostgreSQL

  `createNewApplication` named the `Application` columns unquoted, and `conditionalInsert` wraps that statement in PG's `DO $$ ... $$` block — which the identifier auto-quoter skips wholesale, since it cannot know whether a dollar-quoted block holds SQL or literal text. `ID` therefore reached PostgreSQL folded to `id`, and the INSERT failed on every run. It failed silently: the method catches, logs and returns null, and its caller logs and carries on, so CodeGen finished green while the schema got no Application and every one of its entities rendered in the UI's "System & Other" bucket. SQL Server resolves the unquoted identifiers case-insensitively, which is why this survived unnoticed since before 5.49.

  The columns are now quoted through `qi()`, matching the sibling `ApplicationRole` insert a few lines below. `conditionalInsertSQL` now documents the pre-quoting contract that makes it the one exception to this file's usual "write identifiers bare, the auto-quoter handles it" convention.

- 647bd71: Enable layered base views on PostgreSQL. CodeGen writes the inner view and restars the application-owned outer wrapper so `g.*` re-expands after inner regeneration (no more throw). New pg-only migration ships `spRebindLayeredOuterView` plus core MJ inner/outer views. Open App `mj migrate` rebinds layered outers in the app schema before field heal.
- f4fedab: `mj codegen manifest`: recognize `@RegisterClassEx` alongside `@RegisterClass`. Both AST scan paths (TypeScript source and compiled `__decorate` output) matched the decorator identifier literally, so every options-bag registration was silently absent from the generated manifest — and from the coverage audit built on the same scan, which therefore could not report the gap either (#3944). Both paths now test set membership and share one key extractor handling either argument shape (positional string literal, or the options bag's `key`). `EntityNameScanner.classifyParentContext` gets the same treatment, plus a case for the options bag's `key` property, scoped to a register decorator's own options object. Regenerating MJ's manifests adds 25 previously invisible `BaseFormPanel` contributions from `@memberjunction/ng-core-entity-forms` and removes none.
- d90a3ea: After each Open App migrate (`mj migrate --schema` and `mj app install`), run the core metadata-heal steps (SQL Server: R\_\_RefreshMetadata members with dependency-ordered view refresh; PostgreSQL: AllowsNull, orphan prune, catalog Sequence). CodeGen inserts new EntityFields at the live BaseView ordinal after parking existing sequences, then `spUpdateExistingEntityFieldsFromSchema` rewrites the entity — Pass 2 after views are current.
- 53c341c: Add optional `@IncludedSchemaNames` to CodeGen metadata-heal stored procedures so Open App migrations can positively scope heals without photographing sibling apps. Cascade-delete SQL is intra-schema only unless `allowCrossSchemaCascadeDeletes` is set. Custom-view `sp_refreshview` in the migration log honors `excludeSchemas` and, when set, `includeSchemas`.
- 6b971ab: Stop generating and applying GRANT files for excludeSchemas entities. Open App CodeGen was failing with "Cannot find the object 'vw…'" on sibling-schema permission files, and the entity-field sequence integrity check was querying those same out-of-scope base views.
- a1a8989: Add `entityImportPackages` so CodeGen imports peer entity classes (embeds and related-record collections) from the npm package that owns them, instead of self-importing string `entityPackageName`. Unmapped foreign schemas fail the run.
- Updated dependencies [e533ce5]
- Updated dependencies [4586215]
- Updated dependencies [e2ad3c0]
- Updated dependencies [a5f92d2]
- Updated dependencies [de6eb14]
- Updated dependencies [1fa6f6b]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [516f4fb]
- Updated dependencies [647bd71]
- Updated dependencies [6cbed1d]
- Updated dependencies [d90a3ea]
- Updated dependencies [8ad04e8]
- Updated dependencies [53c341c]
- Updated dependencies [0db4f4f]
- Updated dependencies [a1a8989]
- Updated dependencies [d078c54]
  - @memberjunction/ai@6.1.0-edge.4
  - @memberjunction/aiengine@6.1.0-edge.4
  - @memberjunction/core-entities@6.1.0-edge.4
  - @memberjunction/global@6.1.0-edge.4
  - @memberjunction/core@6.1.0-edge.4
  - @memberjunction/core-entities-server@6.1.0-edge.4
  - @memberjunction/server-bootstrap-lite@6.1.0-edge.4
  - @memberjunction/sql-dialect@6.1.0-edge.4
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.4
  - @memberjunction/ai-core-plus@6.1.0-edge.4
  - @memberjunction/ai-prompts@6.1.0-edge.4
  - @memberjunction/actions@6.1.0-edge.4
  - @memberjunction/generic-database-provider@6.1.0-edge.4
  - @memberjunction/actions-base@6.1.0-edge.4
  - @memberjunction/external-data-sources@6.1.0-edge.4
  - @memberjunction/external-data-source-databricks@6.1.0-edge.4
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.4
  - @memberjunction/external-data-source-mysql@6.1.0-edge.4
  - @memberjunction/external-data-source-oracle@6.1.0-edge.4
  - @memberjunction/external-data-source-postgres@6.1.0-edge.4
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.4
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.4
  - @memberjunction/query-processor@6.1.0-edge.4
  - @memberjunction/cli-core@6.1.0-edge.4
  - @memberjunction/postgresql-dataprovider@6.1.0-edge.4
  - @memberjunction/sql-parser@6.1.0-edge.4
  - @memberjunction/ai-provider-bundle@6.1.0-edge.4
  - @memberjunction/config@6.1.0-edge.4

## 6.1.0-edge.3

### Minor Changes

- d79fe39: Add Embedded Records: an opt-in 1:1 owner-held companion on BaseEntity so a record and the peer its FK points at (Deal.OrderID → Order) load, validate and persist as one unit — inverted save order, recursive companion serialization, CodeGen emission from EntityField.EmbeddedRecord.
- 7300953: Query & Entity Materialization — snapshot a stored Query's result (or an entity's base view) into a physical table that IS its own read-only entity, refreshed on a schedule with an atomic wrapper-view swap. Base-view (entity) materialization is cross-engine (SQL Server + PostgreSQL); query materialization runs on SQL Server today and becomes cross-engine once the pre-existing `spCreateVirtualEntity` support proc is ported to PostgreSQL (tracked with the broader PG parity effort). The refresh SQL and read path are cross-engine on both.
  - **New `@memberjunction/materialization`** package: the refresh engine (`MaterializationRefresher`) — full-rebuild (shadow table + atomic view swap), `DirtyGroupRecompute` and MERGE-upsert `Incremental` strategies for keyed aggregations, combined-key `SHA2_256` surrogate hashing, and the advisory `MaterializationFreshness` mixed-freshness inspector.
  - **CodeGen** (`codegen-lib`): materializes flagged stored Queries + entity base views (cross-engine DDL, wrapper view, read-only Virtual Entity minting, migration-reuse detection); parameterization (row-filter → materialize-broad + read-time predicate); aggregation-key auto-detection; RLS-downgrade gate; and `DriftHold` flag-and-hold drift detection.
  - **Read path**: `RunViewParams.DataSource: 'Live' | 'Materialized'` (`core`) routed by `GenericDatabaseProvider.GetEffectiveBaseView`, plumbed through the GraphQL layer (`server`, `graphql-dataprovider`).
  - **Scheduling** (`scheduling-engine`): `MaterializationRefreshScheduledJobDriver` sweeps due materializations (skips `Disabled`/`DriftHold`).
  - **`core-entities` / `ng-core-entity-forms`**: generated `MJ: Materialized Results` + `MJ: Materialized Result Queries` (join) entities + `Query.IsMaterialized` + forms. The MR↔Query link lives in the `MaterializedResultQuery` join table — there is no `MaterializedResult.SourceQueryID` / `Query.MaterializedResultID` FK — avoiding the circular dependency of the direct-FK design.

  See `plans/query-entity-materialization.md` for the full design.

- 7300953: Query Materialization — Phase 2: parameterized RowFilterBroad read-time injection. A caller can now run a materialized parameterized stored Query with `RunQueryParams.DataSource: 'Materialized'` and the provider serves it from the broad materialized table with the query's row-filter parameters injected as **bound** read-time predicates, falling back to the live query on any uncertainty (serving live is always correct).
  - **`codegen-lib`**: the render-and-diff verifier now captures each row-filter predicate's operator + value shape (normalized to `column <op> value`, flipping `value < column`); `qualifyParameterizedQuery` builds a structured `ReadFilterSpec` and gates it to a safe operator whitelist (`=, !=, <>, <, >, <=, >=, IN, NOT IN` — `LIKE`/`IS`/`BETWEEN` stay live-only); `manage-metadata` persists the spec and enables Bucket-1 materialization. New migration adds `MaterializedResult.ReadFilterSpec` (+ the CodeGen-regenerated view/procs/EntityField).
  - **`core`**: `RunQueryParams.DataSource: 'Live' | 'Materialized'` (mirrors `RunViewParams`).
  - **`generic-database-provider`**: `InternalRunQuery` redirects a `DataSource:'Materialized'` read to `SELECT … FROM <materialized view> WHERE <spec predicates>` with values **bound** (never interpolated), and falls back to live on any doubt — not opted in, not fresh/Active, a parameter absent from the spec, an unsafe operator, or an execution error.
  - **`server` / `graphql-dataprovider`**: `DataSource` threaded through the RunQuery GraphQL surface (singular, batch, cache-check, and SystemUser paths).

  Proven by a differential reconstruction proof (13/13, real SQL Server) and a full provider-level `RunQuery` E2E (16/16). See `plans/query-entity-materialization-phase2.md`. Stacks on the Phase 1 materialization PR (merges after it).

- b46330e: feat(codegen,core): full-stack recursive foreign key support with automated TVF suites, base view projections, and hierarchy traversal APIs
  - **Database / TVF Suite**: CodeGen automatically emits 4 table-valued functions per recursive self-referencing foreign key on both SQL Server (T-SQL) and PostgreSQL (PL/pgSQL):
    - `fn<Table><Field>_GetHierarchyMeta` (computes `RootID`, `Depth`, materialized `Path`, `IsLeaf`, and `ChildCount`)
    - `fn<Table><Field>_GetDescendants` (full subtree retrieval with cycle detection)
    - `fn<Table><Field>_GetAncestors` (materialized path-based ancestor retrieval)
    - `fn<Table><Field>_GetRootID` (top-level root resolver)
  - **Base View Projections**: Every base view (`vw<Entities>`) automatically joins the hierarchy metadata via lateral joins (`OUTER APPLY` in SQL Server, `LEFT JOIN LATERAL` in PostgreSQL), projecting `[Root<Field>]`, `[<Field>Depth]`, `[<Field>Path]`, `[<Field>IsLeaf]`, and `[<Field>ChildCount]`.
  - **`BaseEntity` & Generated Subclasses**:
    - `BaseEntity` in `@memberjunction/core` provides generic hierarchy traversal methods `GetDescendants<T>()`, `GetAncestors<T>()`, and `GetChildren<T>()` with automated `ParentID` and recursive FK resolution.
    - CodeGen generates strongly-typed convenience methods (`entity.GetDescendants()`, `entity.GetAncestors()`, `entity.GetChildren()`) on all generated entity subclasses with self-referencing foreign keys.
  - **Documentation**: Added comprehensive architectural documentation in [`guides/RECURSIVE_FOREIGN_KEYS_AND_HIERARCHIES_GUIDE.md`](guides/RECURSIVE_FOREIGN_KEYS_AND_HIERARCHIES_GUIDE.md) and cross-referenced in package READMEs.

### Patch Changes

- 5ef97ff: Fix two PostgreSQL-only defects that made IS-A (Table-Per-Type) inheritance silently do nothing on PostgreSQL. Both were caught-and-logged, so CodeGen ran to completion with a zero exit code while every declared IS-A relationship was skipped — the end state was an entity that registered and queried normally but had `Entity.ParentID` NULL, no mirrored parent fields, no parent JOIN in its base view, and a `Save()` that never wrote the parent row.
  1. **`processISARelationshipConfig` could not look up entities at all.** The lookup used `(@SchemaName IS NULL OR SchemaName = @SchemaName)`; the parameter's only unambiguous use is `IS NULL`, so PostgreSQL had no type to infer and failed to prepare the statement — `could not determine data type of parameter $2`. Every `ISARelationships` entry in `additionalSchemaInfo` was therefore skipped with a logged error. The predicate is now composed conditionally (emitted, with its parameter, only when a schema is declared), which is portable to both dialects without a cast.
  2. **`manageSingleEntityParentFields` threw before mirroring any field.** Its `EntityField` read and update referenced mixed-case columns unquoted — `SELECT ID, IsVirtual, Type, Length, …` — which PostgreSQL folds to lower case: `column "length" does not exist`. All identifiers now go through `qi()`.

  SQL Server was unaffected by both (it infers the parameter type from the other side of the `OR`, and resolves identifiers case-insensitively), which is why this survived: the only shipping consumer of IS-A authors T-SQL first and had exercised it exclusively on SQL Server.

  Adds `isa-postgres-portability.test.ts`, which composes the SQL through real `PostgreSQLDialect` and `SQLServerDialect` instances and asserts the contracts directly: no parameter is ever emitted whose only use is `@p IS NULL`, every placeholder in the composed SQL is bound, the Name-then-BaseTable match order is preserved, each dialect's row limit is honoured, and every mixed-case `EntityField` identifier survives quoting with its case intact.

- 407f2f7: Remove the dead `innerTabStripHTML` generator path.

  It was deprecated in favour of `innerCollapsiblePanelsHTML` and has had **zero call sites** since `6f88c60dee` — both HTML entry points call the collapsible path, and no config option selects a tabstrip layout. It was also internally incoherent: every `TabCode` producer now emits `<mj-collapsible-panel>`, while `MJTabStripComponent` finds its children via `@ContentChildren(MJTabComponent)`, so calling it would have produced an empty strip. Left in place it was a live trap — a downstream subclass could still reach it, and the markup it emitted now sizes to content after `ng-tabstrip` stopped hardcoding viewport height. No generated form has contained `<mj-tabstrip>` since that switch, so deleting it changes no output.

- c581b4f: Close the #3874 adversarial review. SkipRelatedCollections persists embeds while collections stay with the caller. The graph-node recursion guard is private on BaseEntity (IsGraphNodeSave is gone from EntitySaveOptions). Result serialize adopts saved peers; a rolled-back graph reverts in-memory saved/dirty so retry works. Two same-entity embeds no longer false-cycle. Ensure, Load, NewRecord FK, CodeName emission, core-schema imports, IT85/EE5, graph-view UUID links, focal-node dblclick, and default excludeSchemas no longer dropping core form tabs.
- be0bdb2: Follow-up hardening for Query & Entity Materialization (#3735). Each item below fails toward doing the
  wrong thing rather than doing nothing, so none of them surface as an error in normal operation.

  **Row-restriction gates read both fence layers.** MJ enforces row restrictions in two AND-composed
  layers — role RLS and API-key row filters — and the mint, drift and runtime Leak-1 gates each re-derived
  a role-only predicate inline. An entity fenced _only_ by an API-key row filter therefore read as
  unrestricted; because the mint gives the materialized entity a NEW EntityID, the key's EntityID-keyed
  binding stops matching it, and the principal is served a full unscoped snapshot of rows it cannot read
  live. All gates now compose both layers, and an unproven layer counts as restricted.

  **Lost provenance is now drift.** Deleting a source query cascade-deletes the `MaterializedResultQuery`
  join row while the snapshot, the minted entity and its read grants all survive — which silently disarmed
  both the RLS re-check and the read-grant re-narrow, leaving the unscoped snapshot serving indefinitely.
  It now revokes read and holds.

  **A zero-row external query no longer destroys the snapshot.** Columns are derived from the returned
  rows, so an empty result built a surrogate-only shadow, dropped the canonical table and renamed that
  shell into its place — every subsequent read failing on a missing column while the refresh reported
  success. An empty result now refuses the rebuild and leaves the existing snapshot serving.

  **The refresher snapshots the statement the read path executes.** Reads resolve SQL through
  `GetPlatformSQL(PlatformKey)`; the refresher snapshotted the base `SQL`, so a query carrying a
  per-platform variant was materialized from a different statement than live serves.

  **`XACT_ABORT` no longer escapes onto the pooled connection.** The swap, recompute and dirty-group
  batches each set it ON and never restored it. SET options persist for the session, so unrelated requests
  handed the same physical connection inherited it — turning their recoverable statement-level errors into
  full transaction aborts, far from anything to do with materialization.

  **The DDL identifier guard no longer opens on its own failure.** `assertSafeObjectNames` throws on a
  tampered `SchemaName`, but the failure path then passed that same rejected name to the best-effort shadow
  cleanup, which interpolated it raw into `DROP TABLE`/`OBJECT_ID`. The cleanup now re-checks and declines.

  **Two analyzers that produced silently wrong rows.** A `UNION`/`EXCEPT`/`INTERSECT` parses to a single
  `select` root whose `groupby` and `columns` describe only the first branch, so a set operation yielded an
  aggregation key covering one branch and the incremental MERGE collided both branches on the same hash.
  And a row-filter predicate was bound to an output column by bare name, which cannot tell `o.Status` from
  `c.Status` across a join, nor an alias from the column it rebinds.

  **Missing manifest registrations.** Neither new `@RegisterClass` class was in the pre-built manifests, so
  a bundled MJAPI tree-shook both away: the refresh driver never resolved, nothing was ever refreshed, and
  `Status` stayed `Active` while the read paths served mint-time data forever.

  **Read-routing distinguishes a failed lookup from "not materialized".** Only three roles hold `CanRead`
  on `MJ: Materialized Results`, so a restricted user silently got live data for every materialized request
  while an admin got the snapshot. The live fallback is correct and unchanged; the silence was the defect.

  **Note on coverage.** The predicate-binding proof and the join-qualifier requirement are deliberately
  conservative and will refuse shapes that previously qualified: a row-filter query whose predicate or
  projection is unqualified across a join now stays live-only, and an aggregation over a join with an
  unqualified `GROUP BY` loses its incremental key and falls back to `FullRebuild`. Both refusals are
  logged with the specific reason. Falling back to live is always correct — but a query that silently gets
  slower is easier to diagnose knowing this changed.

- 1fdd5d0: Fix PostgreSQL identifier quoting for column names that collide with SQL keywords, and consolidate the two divergent tokenizers into one shared implementation.

  **The defect.** PostgreSQL identifier auto-quoting used a keyword denylist matched case-INsensitively: a PascalCase word was quoted unless it appeared in a hardcoded keyword set. The set of SQL keywords and the set of MJ column names overlap, so every name in the intersection was emitted unquoted, folded to lowercase on PostgreSQL, and failed with `column "..." does not exist`. Eleven such columns ship in the baseline schema — `Name` (on 175 tables), `Values` (the field-level-encrypted column on `__mj."Credential"`), `Length`, `Precision`, `Log`, `Rank`, `Action`, `Columns`, `Language`, `Month`, and `Text`. SQL Server resolves identifiers case-insensitively, so T-SQL-first authoring never surfaced any of it; the failures only appeared on live PostgreSQL deployments. Addresses MJ #3604, #3590, #3691.

  **The fix.** Keywords are now matched **case-sensitively, in their ALL-CAPS form only**. This generalizes a mechanism that already existed for exactly two words (`TYPE` and `DATA`, which were special-cased by hand for the same reason) to the whole keyword set. Dialects always emit keywords upper-case, so the keyword spelling and the column spelling are textually distinct: `TEXT` is the type, `Text` is the column. Critically, an ALL-CAPS word that is _not_ a keyword is still an identifier — `ID` and `URL` are all-caps by nature, so the rule is `!(isAllUpper && isKeyword)`, not a pure case rule. `SELECT Length, LENGTH(Name)` now correctly yields `SELECT "Length", LENGTH("Name")`.

  **Structural change.** There were two copies of the tokenizer — one in `PostgreSQLCodeGenProvider.quoteSQLForExecution` (all codegen-time SQL, via `ManageMetadataBase.qsql()`) and one in `PostgreSQLDataProvider.autoQuoteIdentifiers` (every runtime raw-SQL statement, via `ExecuteSQL`) — with a comment instructing that they be kept in sync by hand. They had already diverged: 289 keywords versus 312, plus a case-sensitive tier and a dot-qualified-identifier rule present only at runtime. Both now delegate to `AutoQuotePostgreSQLIdentifiers` in `@memberjunction/sql-dialect`, which carries the union of both keyword sets. Two consequences worth noting: codegen-time SQL gains the dot-qualification rule, so `__mj.vwFoo` no longer folds to lowercase during codegen; and runtime gains the transaction-control keywords (`CONSTRAINTS`, `IMMEDIATE`, `DEFERRED`, `SAVEPOINT`, `RELEASE`) that previously existed only in the codegen copy.

  **Compatibility.** A word immediately followed by `(` is treated as a function call and left unquoted, unless it is dot-qualified. Without this, mixed-case function spellings that used to work (`Coalesce(`, `IsNull(`) would have broken under case-sensitive matching; it additionally fixes ALL-CAPS functions that were simply missing from the keyword set (`JSONB_BUILD_OBJECT(` was previously quoted, and failed). The dot exception preserves quoting for MJ's own stored procedures, which are created with quoted mixed-case names.

  Separately, a small tier of structural words stays case-insensitive so SQL authored **outside** this repository keeps parsing — a stored `MJ: Queries` body, a saved `UserView.WhereClause`, a GraphQL `ExtraFilter`, none of which this change can reach and fix. It is the predicate vocabulary only: `AND OR NOT IS NULL LIKE ILIKE IN BETWEEN EXISTS ASC DESC NULLS FIRST LAST`.

  The reverse lookup that recognizes the _follower_ of a contextual pair declines to pair with a key that is dot-qualified or already quoted, and refuses to read backwards across a `--` comment. Both make it the true mirror of the forward lookup: without the first, `t.Order By Name` produced a different result on a second pass, violating the module's stated `f(f(x)) === f(x)`; without the second, a comment line ending in the word `order` left a real column named `By` on the next line unquoted.

  A second, **contextual** tier covers the two-word clause forms without giving up column names: `Order`/`Group` are structural only before `By`, and `Left`/`Right`/`Full`/`Inner`/`Cross`/`Outer` only before `Join`/`Outer`. Both halves of a matched pair are recognized, and it chains through `Full Outer Join`. Everywhere else they are ordinary identifiers, so `SELECT Order FROM …` and `Left(Name, 3)` both still work.

  **A dot-qualified word is an identifier**, checked before the structural and contextual tiers. No SQL dialect has a _structural_ keyword after a `.`, so this makes it impossible for a word added to those sets to fold a legitimate `alias.Column`.

  The ALL-CAPS keyword tier is the one exception, and it is deliberately evaluated first. Several entries exist _specifically_ for their dot-qualified form — `INFORMATION_SCHEMA.COLUMNS`, `.TABLES`, `.ROUTINES` — and the catalog's real relation names are lower case, so quoting the right-hand half yields `INFORMATION_SCHEMA."COLUMNS"`, which does not resolve. CodeGen executes that exact SQL through `qsql()` on every PostgreSQL run (`manage-metadata.ts`, three call sites, two of them unconditional), so an unconditional dot rule turns a working CodeGen run into a hard failure. Because tier 1 is case-SENSITIVE it cannot swallow a real column: `Case` is not `CASE`, so `e.Case` still falls through to the dot rule and quotes. Verified against the newest PostgreSQL baseline — the only ALL-CAPS columns in the shipped schema are `ID, URL, URI, ISO2, ISO3, SQL, BCMID, ISO3166_2`, none of them keywords.

  **Known limitation, deliberately not fixed.** Mixed-case clause keywords beyond the predicate vocabulary do not survive: a stored query body written `Select … From … Where …` fails on PostgreSQL. Widening the case-insensitive tier to the full clause skeleton was tried and reverted. That tier is evaluated case-insensitively, so adding `CASE`/`END`/`LIMIT`/`OFFSET` made those unquotable as column names — reintroducing, for 20 words, exactly the defect class this change eliminates. And it did not even work: `Cast(Amount As Decimal)`, `Insert Into Target (Name)` and `Select Top 10` all still failed, because mixed-case SQL needs a parser rather than a bigger denylist. The failure is a loud syntax error, not silently wrong rows, and rewriting the keywords in upper case fixes it.

  A CI test derives every column name from the newest shipped PostgreSQL baseline's `CREATE TABLE __mj."…"` blocks and fails the build if one collides with the case-insensitive tier. Its scope is exactly that — core-schema columns as of the last baseline; columns added by later migrations, and non-`__mj` schemas, are not covered by it. That scope is adequate for a tier this small (no predicate-vocabulary word can be a column name in any schema) and would not have been for the reverted widening.

  **Comments, template tags and literal prefixes.** The tokenizer is a parity machine, and three regions it did not recognize could invert that parity for the rest of a statement. `--` and (nesting) `/* */` comments are now skipped — an apostrophe inside a comment used to open a string-literal scan that ran to the _opening_ quote of the next real literal, after which literals and code swapped roles. Against this repository's own shipped query SQL that rewrote literal **values**: `WHERE ars."StepType" = 'Prompt'` became `= '"Prompt"'` (no rows), and the `jsonb_build_object` keys in `get-conversation-complete.pg.sql` became `'"ID"'` (JSON whose keys are `"\"ID\""`, so every consumer reading `.ID` got undefined) — all because line 10 of `calculate-ai-agent-run-cost.pg.sql` contains the word `doesn't` in a comment. Nunjucks tags (`{{ … }}`, `{% … %}`, `{# … #}`) are now skipped too, since the names inside them are query PARAMETER names matched exactly at render time and `{{ "ConversationID" | sqlString }}` never substitutes. `E'…'` / `N'…'` / `U&'…'` literal prefixes are recognized as part of the literal rather than tokenized as a word (previously `"E"'…'`), with backslash escapes honoured for the `E` form only. An unterminated `{{`/`{%` now emits its delimiters and resumes scanning rather than consuming the rest of the statement, matching what the dollar-quote branch already did for a missing close tag.

  `""` inside an already-quoted identifier is now consumed explicitly as an escape. This one is **defensive, not a bug fix**: the previous code stopped at the first `"` and then immediately re-entered the same branch at the second, pushing each span verbatim, so the two partitions concatenated identically. Brute-forcing 600,000 inputs over an alphabet built from that construct produced zero differences in output. The explicit form is easier to reason about; nothing observable changed, and the "known limitation" note it replaces was describing a failure that never occurred.

  A test runs the tokenizer over every shipped `metadata/queries/SQL/*.pg.sql` and asserts that string literals and template tags come back byte-identical and that the pass is idempotent, using a literal scanner written independently of the implementation. A second suite covers the quoting-policy tiers directly — dot-qualified words, both halves of each contextual pair, the words that must still quote when their partner is absent, literal prefixes, and the unterminated-delimiter cases — because those decide keyword-vs-identifier and are the only ones whose mistakes can make a real column unreachable.

  **Behavior changes to be aware of.** Both `autoQuoteIdentifiers` and `quoteSQLForExecution` are public methods whose output changes: identifiers that were previously emitted bare are now quoted. Two specific cases are worth calling out. A mixed-case cast type now quotes — write `x::text` or `x::TEXT` rather than `x::Text`, since `Text` is a real column name and must quote. And `INSERT INTO Target(Cols)` with no space before the paren leaves the table name unquoted, because a bare word before `(` is indistinguishable from a call; the spaced form `INSERT INTO Target (Cols)` quotes correctly. A third case, added after review: a **column alias** that collides with a keyword now quotes, which changes the KEY a driver returns. `SELECT COUNT(*) AS Count` previously emitted `Count` bare and PostgreSQL folded the result key to `count`; it now emits `AS "Count"` and the key is `Count`. The same applies to `AS Name`, `AS Type`, `AS Rank` and `AS Value`. The new behaviour is the correct one — it matches the declared `QueryField` name — but a consumer reading the folded lowercase key will break. The only in-repo occurrence is `SQLServerCodeGenProvider.ts:1235`, which is not on this path; stored `Query.SQL` rows in consumer databases can carry such aliases.

  Note also that the compatibility claim below is about **fragments**, not full statements: a stored `UserView.OrderBy` / `ExtraFilter` fragment keeps working, but a complete statement written in Title Case (`Select Name From … Where …`) does not — its keywords quote and it fails. That form previously worked. It does not occur in this repository, and the fix would be worse than the problem, so it is documented rather than changed.

  Neither of the first two patterns occurs in this repository. Note the scope of that check: `autoQuoteIdentifiers` runs inside `ExecuteSQL`, so it also processes hand-written SQL originating in CONSUMER repositories (bizapps and client apps), which were not surveyed. Consumers carrying either spelling will see their output change. SQL Server output is unchanged — `SQLServerCodeGenProvider.quoteSQLForExecution` remains the identity function and shares no code with this path.

  **Coverage.** 404 tests across the package (87 on the shared tokenizer directly), plus delegation suites through both providers' real entry points (the codegen tokenizer had no test coverage at all before this). A CI test extracts all 4,616 column definitions from the shipped PostgreSQL baseline and asserts each one survives quoting, so a newly added colliding column fails the build instead of shipping. Both entry points are additionally proven end-to-end against a live PostgreSQL server, including a control assertion that the same SQL unquoted still fails.

- 2741d46: Make the deterministic integration tier runnable against PostgreSQL, and fix the runtime and conversion defects that running it exposed.

  **Why.** MJ #3257 records that the integration suite is meant to run twice per build — once per backend — and that this was never implemented. PostgreSQL therefore shipped with migration parity verified and _runtime_ parity unverified. This change makes the tier run on PostgreSQL for the first time and fixes what that surfaced: **49 of 61 deterministic bundles now pass on PostgreSQL** (measured, MJAPI live; 61/61 executed, none skipped).

  **Harness (closes the #3257 blocker list).** `testing-cli` now branches on platform instead of unconditionally building an `mssql` pool: `mj-provider.ts` gains a PostgreSQL path (dynamic import, declared as an optionalDependency so SQL-Server-only consumers never resolve `pg`) with a PG-native user-cache load, `MJConfig` gains `dbPlatform`, and `getContextUser()` resolves the same user on both backends — System by name, then the well-known System ID, then the first active Owner, with `.trim()` because `Type` is space-padded in both ledgers. `mj.config.cjs` gains `dbPlatform` and a platform-aware `dbPort` default; with `DB_PLATFORM` unset both are exactly the previous SQL Server behaviour.

  **Runtime dialect leaks.**
  - `SQLDialect` gains `AffectedRowCountSQL()`. `TaskClaimStore` was emitting `SELECT @@ROWCOUNT`, which is T-SQL only — on PostgreSQL the `@@` is consumed as a parameter marker and the bare `ROWCOUNT` folds to lowercase, so _every_ guarded write failed with `column "rowcount" does not exist` (7,168 occurrences in one tier run, now zero). SQL Server keeps `@@ROWCOUNT`; PostgreSQL uses a data-modifying CTE.
  - `MJDashboardEntityExtended` no longer denies the owner. `Validate()` is synchronous and reads `DashboardEngine`'s cache directly, so in any process using the default `task` startup mode — where engine pre-warm is deferred — an unloaded cache was indistinguishable from "you have no permission", and `mj sync push` failed on a dashboard whose `UserID` _was_ the pushing user. Ownership is now answered from the row itself, which needs no cache; a non-owner still falls through to the engine and is refused when it is cold. `Delete()`, being async, loads the engine for the non-owner case and short-circuits for the owner, so a merely _stale_ cache — a dashboard created since the last `Config()` is absent from the backing array — cannot refuse its own owner either.

    Ownership is read from the **persisted** `UserID` (`GetFieldByName('UserID').OldValue`), never the in-memory one. `UserID` is a settable field on `UpdateMJDashboardInput`, and `ResolverBase.UpdateRecord` loads the row and then applies the client's values _before_ `Save()` runs `Validate()` — so an owner check written against `this.UserID` would be satisfied by a value the caller supplied in the same request. Since this class **is** the permission gate for dashboards, that would let any user who can load one send `UpdateMJDashboard(ID: <someone else's>, UserID: <self>)` and take the record. Transferring ownership is separately gated to the owner, so a user holding `CanEdit` through a share can edit but not appropriate. `MJDashboardEntityExtended.ownership.test.ts` covers both directions, including that the engine is still consulted for the attacker case.

  **Conversion (T-SQL → PostgreSQL).** Five defects, each caught only by applying the output to a fresh database — the converter reported `0 errors` every time:
  - CASE-expression keywords were quoted as identifiers inside `CHECK` bodies (`"CASE" "WHEN" …`), so the migration would not parse. The missing keyword set was derived by intersecting 2,084 `CHECK` bodies across 67 shipped migrations against the dialect keyword list: exactly `CASE`, `WHEN`, `THEN`, `ELSE`, `END`.
  - Every `IF EXISTS (…)` batch was classified `SKIP_SQLSERVER` and silently discarded. A guarded `DROP CONSTRAINT` therefore vanished — with exit code 0 — and the paired `ADD CONSTRAINT` later in the same migration failed with "already exists". The rewrite discards the guard, so it fires **only when the guard is a catalog probe** (`sys.check_constraints` / `key_constraints` / `foreign_keys` / `default_constraints` / `objects`) — the form that exists purely because SQL Server has no `DROP CONSTRAINT IF EXISTS`. A guard on data (`IF EXISTS (SELECT 1 FROM Payment WHERE Status = 'Legacy')`) is a real condition; dropping it would make PostgreSQL drop unconditionally while SQL Server does not. Those keep falling through to the generic path, which comments out what it cannot express. This mirrors the `sys.indexes` gate the conditional-index rule already had.
  - `CREATE SCHEMA` is folded to lowercase to match its unquoted references — `convertIdentifiers` emits the schema half of `[X].[Y]` bare, so a quoted `CREATE` and a bare reference name two different schemas. **`__mj_UDT` is exempt**, because it is the one schema with a producer outside the migration set: the Database Designer creates it, and every table in it, through `UDT_SCHEMA_NAME` — quoted and case-preserved, as do `CreateSchemaDDL`, `QuoteSchema` and the schema-builder's `QuotePostgres`. Folding it would leave the runtime writing into a schema no migration made, and would orphan every UDT entity from its table in `vwSQLTablesAndEntities`, which joins `nspname = e."SchemaName"` case-sensitively. Nothing wants the folded spelling: across `migrations-pg/` there is not one unquoted `__mj_udt` reference, and all 272 other occurrences of the name are prose or JSON string content. No reconciliation DDL is emitted for any schema — a guard at that point would land in the converted output of the migration that CREATES the schema, the one file every affected database has already applied and Flyway will never re-run, so it could only ever fire on a database that does not need it.
  - T-SQL table variables became the invalid declaration `v_X TABLE;`; they now become `CREATE TEMP TABLE … ON COMMIT DROP`.
  - `DELETE alias FROM … JOIN …` passed through as T-SQL; it now becomes PostgreSQL's `DELETE … USING` (the UPDATE analogue already existed).
  - `WITH CHECK ADD CONSTRAINT` survived on non-FK constraints, and `END ELSE BEGIN` left stray tokens. A subtler one: the `DECLARE` indent capture also matched a preceding blank line, which pushed the declaration out of the `DECLARE` section and into the block body.

  **Also fixed.** `spDeleteEntityWithCoreDependencies` could not be invoked on PostgreSQL — `callRoutineSQL` always emitted `SELECT * FROM fn(...)`, which PostgreSQL rejects for a `RETURNS SETOF record` routine with no OUT parameters, so entity pruning silently died and cascaded into 22 missing CRUD routines. `callRoutineSQL` gains an optional `expectsResultSet`; SQL Server ignores it. CodeGen's PostgreSQL audit-SQL folder swap was pinned to `v5` by exact match, so on v6 it wrote into the SQL Server tree. `applyLLMPrimaryKeys` validated primary-key names case-insensitively but then used the model's spelling in the `UPDATE`, matching zero rows on PostgreSQL while reporting success — it now uses the matched column's actual name.

  **Repeatable metadata refresh.** `R__RefreshMetadata` on PostgreSQL now also clears orphaned `EntityField` rows, as the SQL Server file has always done. Without it a from-scratch PostgreSQL database ends up with metadata describing columns its own base views do not have, and every read of those views fails.

  **Two test-authoring fixes, not product changes.** The aggregates bundle passed `MAX(__mj_UpdatedAt)` unquoted and the open-app-teardown fixture called `SYSDATETIMEOFFSET()`; both are SQL-Server-only spellings and are now dialect-quoted.

  **On the `migrations-pg/v6/**`files in this PR.**`CLAUDE.md`says a feature PR ships the T-SQL migration only and that PG counterparts are regenerated by the build engineer at release time. The five files here are`mj migrate convert`output, not hand-authored, and they exist because the tier cannot run on PostgreSQL without them — that is the whole subject of the change. They need the build engineer's sign-off before merge, and should be regenerated rather than merged if the release conversion runs first. Existing`migrations-pg`output is deliberately **not** regenerated against the converter changes above: the v5 files are frozen baselines, and the`\_\_mj_UDT` exemption above means the converter's new output agrees with what they already installed.

  SQL Server is unaffected: every changed path is either PostgreSQL-only or a same-output refactor. Unit tests across the touched packages pass — SQLDialect 404, SQLConverter 1139, MJCoreEntities 597, CodeGenLib 808, TaskGraph 60, testing-cli 23 — zero failures in any of them.

- 2e2879e: Stop emitting GraphQL child-array FieldResolvers (`Foo_BarIDArray`). Load children via RunView or a hand-written mutation result type. CurrentUser now returns a first-class Roles field; query create/update return Fields/Parameters/Entities/Permissions on the mutation result.

  CurrentUser is an intentional schema break for the first 6.x LTS (no deprecated MJUserRoles_UserIDArray alias). Role load now throws on a missing user or a failed RunView instead of presenting an empty role set.

- 84f276e: Related-entity grids prefill every join field on a new child record and persist those defaults on the new-record URL (`/record/:entity/new?NewRecordValues=...`) so the link survives refresh and deeplink.

  Left-nav related grids (including slot-mounted contributions) fill leftover column height and report their row-count badge: SetSectionRowCount upserts unknown section keys, contribution hosts are display:contents so they participate in the flex column, and accordion pixel heights are not applied while the rail is showing the panel.

  Section search matches contribution titles (Orders) in both accordion and left-nav, keeps the rail visible when only one group hits, and does not treat chrome-hidden panels as non-matches.

- Updated dependencies [834f8d7]
- Updated dependencies [d4a5b4c]
- Updated dependencies [f5ec13b]
- Updated dependencies [199eb2b]
- Updated dependencies [64bc5dc]
- Updated dependencies [e7f1f88]
- Updated dependencies [07cb22e]
- Updated dependencies [711c208]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [06ccfb2]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [8ec1515]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [d907a1b]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [cefc302]
- Updated dependencies [9cd81ca]
- Updated dependencies [2875f6f]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [c643ba3]
- Updated dependencies [be0bdb2]
- Updated dependencies [68b9cf0]
- Updated dependencies [1fdd5d0]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [b46330e]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [53d256f]
- Updated dependencies [f5ec13b]
- Updated dependencies [7a630ba]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
- Updated dependencies [9f6a53b]
- Updated dependencies [6d7d3da]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
  - @memberjunction/global@6.1.0-edge.3
  - @memberjunction/core@6.1.0-edge.3
  - @memberjunction/core-entities@6.1.0-edge.3
  - @memberjunction/aiengine@6.1.0-edge.3
  - @memberjunction/core-entities-server@6.1.0-edge.3
  - @memberjunction/ai@6.1.0-edge.3
  - @memberjunction/ai-core-plus@6.1.0-edge.3
  - @memberjunction/cli-core@6.1.0-edge.3
  - @memberjunction/generic-database-provider@6.1.0-edge.3
  - @memberjunction/postgresql-dataprovider@6.1.0-edge.3
  - @memberjunction/ai-prompts@6.1.0-edge.3
  - @memberjunction/sql-parser@6.1.0-edge.3
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.3
  - @memberjunction/server-bootstrap-lite@6.1.0-edge.3
  - @memberjunction/sql-dialect@6.1.0-edge.3
  - @memberjunction/actions-base@6.1.0-edge.3
  - @memberjunction/actions@6.1.0-edge.3
  - @memberjunction/external-data-sources@6.1.0-edge.3
  - @memberjunction/external-data-source-databricks@6.1.0-edge.3
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.3
  - @memberjunction/external-data-source-mysql@6.1.0-edge.3
  - @memberjunction/external-data-source-oracle@6.1.0-edge.3
  - @memberjunction/external-data-source-postgres@6.1.0-edge.3
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.3
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.3
  - @memberjunction/query-processor@6.1.0-edge.3
  - @memberjunction/ai-provider-bundle@6.1.0-edge.3
  - @memberjunction/config@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- d430fa5: Auto-created schema "bucket" Applications are now hidden from new users. `createNewApplication`'s
  INSERT omitted `DefaultForNewUser`, so the DB default of `1` won — every schema-named bucket app
  (`__mj_MySchema`, "Generated for schema") landed visible in each new user's app switcher, while a
  UI app's human-authored metadata Application often ships hidden. The bucket exists to carry entity
  links, role grants, and `SchemaAutoAddNewEntities`; it is plumbing, not a product, and is now
  emitted with `DefaultForNewUser = 0`. Affects newly emitted captures only — existing captured
  baselines keep their old INSERT until recaptured.
- c49a34a: Smart Field Identification could clear `IsNameField` and nominate nothing in its place, leaving an
  entity with **zero** name fields — and it did that by overriding a correct deterministic answer,
  not by failing to produce one. The pending-fields SQL emits `IIF(sf.FieldName = 'Name', 1, 0)`, so
  the flag was already right before the AI pass ran; the AI pass then removed it.

  The trigger is an IS-A (Table-Per-Type) child. Its `Name` is virtual by construction — the column
  lives on the parent table and reaches the child through the view's IS-A join — and
  `isFieldEligibleForNameField` blanket-rejected virtual fields. With nothing eligible,
  `selectNameFieldWinner` returned `null` and `applyNameFieldUpdates`' clear-loop wiped the flag it
  found. Downstream, everything that resolves a record's display value loses it: FK lookups to that
  entity render the raw UUID, and `getIsNameFieldForSingleEntity` has no field to denormalize into
  referencing base views. Silent, and it _removes_ correct metadata rather than merely failing to add
  any.

  Two independent guards, either of which would have prevented it:

  **Virtual fields are no longer rejected wholesale.** An IS-A inherited field is eligible, identified
  by `IsVirtual = 1 AND AllowUpdateAPI = 1` — the pair `syncISAParentFields` and
  `buildParentChainContext` already use, and unambiguous here: every virtual column discovered from a
  base view is inserted with `AllowUpdateAPI = 0`, and the IS-A sync is the only thing that sets it
  back. A borrowed FK-name column therefore cannot qualify, so the reasons virtual fields were
  rejected in the first place — the unbuildable self-FK view join, and a name that is itself a
  borrowed FK-name resolving circularly — still hold everywhere they applied.

  **Never clear without replacing.** Eligibility splits along the line that was being conflated:
  `isNameFieldTypeSafe` (a primary key, a non-text type or unbounded MAX text is _wrong_, and
  corrupts the SQL type of every FK-name virtual field that joins to this entity) versus virtuality (a
  _worse_ choice than a base-table column, not an invalid one). Winner selection gains a fourth tier
  that preserves an existing type-safe flag rather than clearing it with nothing to put in its place;
  an actively-wrong flag is still cleared with no replacement, so the v5.40 uniqueidentifier-PK
  guardrail behaves exactly as before.

  The sibling writers were checked while in the area — `applyDefaultInViewUpdates`,
  `applySearchableFieldUpdates` and the field-level full-text path are all SET-only and never clear,
  so this failure mode was unique to `IsNameField`.

- aa4fbe9: CodeGen can prune entity metadata on PostgreSQL again

  `PostgreSQLCodeGenProvider.callRoutineSQL` invoked every routine as `SELECT * FROM routine(...)`.
  PostgreSQL rejects that form outright for a function declared `RETURNS SETOF record` —
  `spDeleteEntityWithCoreDependencies` is one — with "a column definition list is required for
  functions returning record", and a routine that only performs work has no column list to supply.

  The entity-pruning pass therefore threw once per entity, logged `Error removing metadata for entity
undefined`, and carried on. CodeGen exited non-zero having pruned nothing, so orphaned `EntityField`
  rows survived; the engine then built base-view SELECTs for columns the regenerated views no longer
  had (`column "EntityAction" does not exist`), which broke `mj sync push` and the next CodeGen run.
  Nothing in that chain pointed back at the call shape.

  `callRoutineSQL` now takes `discardResult`, and emits `DO $$ BEGIN PERFORM routine(...); END $$` when
  set — PERFORM runs the function and discards whatever it returns. Passed at the one call site whose
  rows are never read. SQL Server's `EXEC` is unaffected and ignores the flag.

- d8adda1: **BREAKING — `UserCache` moved packages. Update the import, not just the call.**

  `UserCache` now lives in `@memberjunction/generic-database-provider`. It is no longer exported
  from `@memberjunction/sqlserver-dataprovider`, and there is deliberately **no re-export shim**,
  so every import of the symbol must be repointed or it will fail to resolve:

  ```diff
  - import { UserCache } from '@memberjunction/sqlserver-dataprovider';
  + import { UserCache } from '@memberjunction/generic-database-provider';
  ```

  `Refresh` is now dialect-neutral and takes the configured provider rather than an
  `mssql.ConnectionPool`:

  ```diff
  - await UserCache.Instance.Refresh(pool, intervalMs);
  + await UserCache.Instance.Refresh(provider, intervalMs);
  ```

  **These are two separate breaks, and the first is much wider than the second.** The import path
  affects _every_ consumer of the symbol — reads included. The signature affects only the handful
  of callers of `Refresh`. Anything that imports `UserCache` merely to call `Users`,
  `GetSystemUser()` or `UserByName()` still has to change its import, so a consumer who reads only
  "the signature changed" will treat this as a no-op and fail to build. In this repo the split was
  56 files versus 9 call sites.

  Packages that import `UserCache` must also declare `@memberjunction/generic-database-provider`
  as a dependency — pnpm resolves strictly, so an undeclared import fails rather than falling
  through to a hoisted copy.

  **Check for dynamic imports too**, not just static ones. `await import('@memberjunction/sqlserver-dataprovider')`
  destructuring `UserCache` breaks the same way, and a grep for `import { … } from` will not find it.

  **Unchanged:** the read surface (`Users`, `GetSystemUser`, `UserByName`, `SYSTEM_USER_ID`), and
  the class name. The name is load-bearing — `BaseSingleton` keys its global store on the
  constructor name, so keeping it `UserCache` preserves singleton identity across the move.

  **Also fixed:** `_users` now initializes to `[]`. It previously stayed `undefined` after a
  `Refresh` that never ran or that failed (failures are swallowed into `LogError`), so
  `GetSystemUser()` threw a `TypeError` off `.find()` instead of returning `undefined` as its
  callers already assume.

  **Why:** the cache was dialect-neutral except for that one `mssql` type, which left PostgreSQL
  with no user cache at all and produced four separate hand-rolled "read `vwUsers` + `vwUserRoles`,
  build `UserInfo[]`" implementations — one of which reached into the singleton's private field
  through a cast from another package. Those are all removed, and a PostgreSQL process that never
  goes through the server bootstrap now has a system user.

- Updated dependencies [255d506]
- Updated dependencies [5ecfdb4]
- Updated dependencies [59def38]
- Updated dependencies [11de1a3]
- Updated dependencies [080f4cd]
- Updated dependencies [8288711]
- Updated dependencies [48ff99f]
- Updated dependencies [97cbf5f]
- Updated dependencies [fccd0b2]
- Updated dependencies [9a29da4]
- Updated dependencies [e26c866]
- Updated dependencies [0967ba7]
- Updated dependencies [de343b5]
- Updated dependencies [d8adda1]
- Updated dependencies [15319b4]
- Updated dependencies [ca4feb4]
- Updated dependencies [1c0d586]
  - @memberjunction/core-entities@6.1.0-edge.2
  - @memberjunction/ai@6.1.0-edge.2
  - @memberjunction/actions-base@6.1.0-edge.2
  - @memberjunction/actions@6.1.0-edge.2
  - @memberjunction/generic-database-provider@6.1.0-edge.2
  - @memberjunction/core-entities-server@6.1.0-edge.2
  - @memberjunction/ai-core-plus@6.1.0-edge.2
  - @memberjunction/global@6.1.0-edge.2
  - @memberjunction/core@6.1.0-edge.2
  - @memberjunction/aiengine@6.1.0-edge.2
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.2
  - @memberjunction/server-bootstrap-lite@6.1.0-edge.2
  - @memberjunction/ai-prompts@6.1.0-edge.2
  - @memberjunction/external-data-sources@6.1.0-edge.2
  - @memberjunction/external-data-source-databricks@6.1.0-edge.2
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.2
  - @memberjunction/external-data-source-mysql@6.1.0-edge.2
  - @memberjunction/external-data-source-oracle@6.1.0-edge.2
  - @memberjunction/external-data-source-postgres@6.1.0-edge.2
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.2
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.2
  - @memberjunction/query-processor@6.1.0-edge.2
  - @memberjunction/ai-provider-bundle@6.1.0-edge.2
  - @memberjunction/postgresql-dataprovider@6.1.0-edge.2
  - @memberjunction/cli-core@6.1.0-edge.2
  - @memberjunction/config@6.1.0-edge.2
  - @memberjunction/sql-dialect@6.1.0-edge.2
  - @memberjunction/sql-parser@6.1.0-edge.2

## 6.1.0-edge.1

### Patch Changes

- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
  - @memberjunction/actions@6.1.0-edge.1
  - @memberjunction/core@6.1.0-edge.1
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.1
  - @memberjunction/generic-database-provider@6.1.0-edge.1
  - @memberjunction/external-data-source-databricks@6.1.0-edge.1
  - @memberjunction/core-entities@6.1.0-edge.1
  - @memberjunction/server-bootstrap-lite@6.1.0-edge.1
  - @memberjunction/ai-core-plus@6.1.0-edge.1
  - @memberjunction/postgresql-dataprovider@6.1.0-edge.1
  - @memberjunction/aiengine@6.1.0-edge.1
  - @memberjunction/ai-prompts@6.1.0-edge.1
  - @memberjunction/actions-base@6.1.0-edge.1
  - @memberjunction/external-data-sources@6.1.0-edge.1
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.1
  - @memberjunction/external-data-source-mysql@6.1.0-edge.1
  - @memberjunction/external-data-source-oracle@6.1.0-edge.1
  - @memberjunction/external-data-source-postgres@6.1.0-edge.1
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.1
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.1
  - @memberjunction/core-entities-server@6.1.0-edge.1
  - @memberjunction/query-processor@6.1.0-edge.1
  - @memberjunction/ai-provider-bundle@6.1.0-edge.1
  - @memberjunction/ai@6.1.0-edge.1
  - @memberjunction/cli-core@6.1.0-edge.1
  - @memberjunction/config@6.1.0-edge.1
  - @memberjunction/global@6.1.0-edge.1
  - @memberjunction/sql-dialect@6.1.0-edge.1
  - @memberjunction/sql-parser@6.1.0-edge.1

## 6.1.0-edge.0

### Minor Changes

- cd520e2: perf(codegen): narrow the `vwSQLColumnsAndEntityFields` introspection view to user objects.

  The view that drives CodeGen's per-field metadata sync scanned `sys.all_columns` / `sys.all_objects`, which include every system and internal-table column (~10× the rows actually needed). It now reads the user-object catalog views `sys.columns` / `sys.objects` instead — three catalog references swapped, no columns, joins, or predicates changed.

  On a 500-table synthetic schema a full cold CodeGen run dropped **190.7s → 105.9s (−44.5%)**, almost entirely from the "update existing fields" phase (~53s → ~5s); the gain scales with schema size. Generated output (SQL objects, entity classes, Angular forms) is byte-for-byte identical, verified against a golden-diff gate.

  The swap is behaviorally identical for every entity-bearing row CodeGen consumes. The only rows it drops are `sys`-internal objects (e.g. `sys.trace_xe_*`) that carry no `EntityID` and were already discarded downstream — so it is not a blanket "identical results" for arbitrary catalog introspection, only for the rows CodeGen uses.

  Ships as migration `V202608041347__v6.1.x__CodeGen_Introspection_View_Perf.sql`.

- 1d88e00: Layered base views: an entity can now have BOTH a generated base view and a custom one over it

  `BaseViewGenerated = 0` was all-or-nothing. To add one computed column an application inherited the
  entire generated view — every related-entity display join, the geo join, the recursive root-ID
  `OUTER APPLY`, the soft-delete predicate — and had to hand-maintain it from then on. Add a foreign
  key later and its display field simply never appeared, because nothing regenerated the join: the
  column was absent rather than wrong, so nothing errored and no test noticed. It also froze the entity
  at whatever CodeGen produced the day the view was copied.

  New `Entity.GeneratedBaseViewName`: when set, CodeGen writes its full generated view under THAT name
  and the application owns `BaseView`, wrapping it —

  ```sql
  CREATE VIEW vwOrderHeaders AS
  SELECT g.*, CASE WHEN ... END AS IsOverdue
  FROM   vwOrderHeadersGenerated g;
  ```

  Everything underneath keeps regenerating, so a new foreign key appears on its own, and the custom
  layer stays a few reviewable lines. Columns it adds become first-class virtual `EntityField` rows and
  are returned by `spCreate`/`spUpdate`/`spDelete`, which read `BaseView`.

  Additive: `NULL` — every existing entity — reproduces the previous behaviour exactly. No install
  changes unless it opts in.

  SQL Server only. CodeGen throws on a layered entity under PostgreSQL, which expands `SELECT *` at
  view creation and freezes it, has no `sp_refreshview` equivalent, and never recreates the
  application-owned outer view — so a late-added column would silently never reach it, the exact
  failure this feature exists to prevent. Fully custom base views are unaffected on both dialects.

  Also adds `EntityInfo.GeneratedViewName` (the single resolution of "which view does CodeGen write",
  derived from `HasLayeredBaseView` so the two cannot disagree) and `EntityInfo.HasLayeredBaseView`;
  orders `sp_refreshview` inner-before-outer, since the custom layer's `SELECT g.*` caches its column
  list and refreshing the outer against a stale inner leaves new columns missing; guards the refresh
  and grants aimed at the application-owned outer view on its existence, so the first CodeGen pass —
  which necessarily runs before that view can exist — bootstraps instead of failing; lets a layered
  entity's inner view self-heal through the failed-refresh regeneration path; and refuses a
  self-referencing name via a CHECK constraint and a case-insensitive comparison.

### Patch Changes

- 8d0d45a: build: declare dependencies that npm's hoisting was silently supplying, as part of the monorepo's cutover to pnpm.

  Under npm, a package could import a module it never declared and still resolve it, because npm flattens everything into the workspace-root `node_modules`. pnpm's strict, isolated linking gives a package only what it declares — so each of these was a latent bug that happened to work. They are fixed here independently of the package manager; nothing about the published API changes.

  Added declarations: `@types/mssql` (codegen-lib, sqlserver-dataprovider, testing-cli, testing-integration, react-test-harness), `@types/pg` (codegen-lib), `@types/express` (messaging-adapters, server-extensions-core), `@types/fs-extra` (codegen-lib), `@types/babel__traverse` (react-linter), `ora` (ai-cli), `glob` (react-test-harness), `tslib` (ng-bootstrap, which compiles with `importHelpers`), `@auth0/auth0-spa-js` (ng-auth-services), `@memberjunction/core-entities` + `@memberjunction/global` + `@memberjunction/aiengine` (cli), and `@memberjunction/ng-react` (ng-explorer-core, reached from a generated file).

  Two changes are more than a declaration:
  - **`@memberjunction/server`**: `@types/express` moves `^4.17.25` → `^5.0.6`. The package declares `express@^5.2.1` at runtime, so it was only compiling because hoisting supplied the v5 types that six sibling packages declare. The types now match the express it actually runs.
  - **`@memberjunction/ng-auth-services`**: `angularProviderFactory` gains an explicit `Provider[]` return type. Declaring `@auth0/auth0-spa-js` alone does not resolve TS2742 — the emitted declaration file still needed a nameable type rather than one inferred through a transitive package path.
  - **`@memberjunction/scheduled-actions-server`**: drops `@types/axios`, a deprecated stub package that carries no type definitions; its presence made TypeScript auto-include it and then fail to find any types. axios ships its own.

- e76b195: Tighten CodeGen smart-field-identification: prompt template defaults search OFF with a narrow whitelist, anti-pattern list for filter/narrative fields, and FTS-only Contains predicate. New search-guardrails module enforces the rules in code (narrative-field block, per-entity cap, predicate normalization, default-off entity-level enable) so flag drift can't sneak back in regardless of LLM output.
- Updated dependencies [2412415]
- Updated dependencies [9699d0e]
- Updated dependencies [052b4c7]
- Updated dependencies [fe7bd9d]
- Updated dependencies [9a905e8]
- Updated dependencies [841e6ea]
- Updated dependencies [1d88e00]
- Updated dependencies [27e4d09]
- Updated dependencies [8d0d45a]
- Updated dependencies [1100077]
  - @memberjunction/core-entities@6.1.0-edge.0
  - @memberjunction/actions@6.1.0-edge.0
  - @memberjunction/actions-base@6.1.0-edge.0
  - @memberjunction/core@6.1.0-edge.0
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.0
  - @memberjunction/generic-database-provider@6.1.0-edge.0
  - @memberjunction/aiengine@6.1.0-edge.0
  - @memberjunction/ai-provider-bundle@6.1.0-edge.0
  - @memberjunction/server-bootstrap-lite@6.1.0-edge.0
  - @memberjunction/ai-core-plus@6.1.0-edge.0
  - @memberjunction/ai-prompts@6.1.0-edge.0
  - @memberjunction/external-data-sources@6.1.0-edge.0
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.0
  - @memberjunction/external-data-source-mysql@6.1.0-edge.0
  - @memberjunction/external-data-source-oracle@6.1.0-edge.0
  - @memberjunction/external-data-source-postgres@6.1.0-edge.0
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.0
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.0
  - @memberjunction/core-entities-server@6.1.0-edge.0
  - @memberjunction/postgresql-dataprovider@6.1.0-edge.0
  - @memberjunction/ai@6.1.0-edge.0
  - @memberjunction/cli-core@6.1.0-edge.0
  - @memberjunction/config@6.1.0-edge.0
  - @memberjunction/global@6.1.0-edge.0
  - @memberjunction/sql-dialect@6.1.0-edge.0
  - @memberjunction/sql-parser@6.1.0-edge.0

## 6.0.0

### Patch Changes

- Updated dependencies [a2670a9]
  - @memberjunction/core@6.0.0
  - @memberjunction/ai-core-plus@6.0.0
  - @memberjunction/aiengine@6.0.0
  - @memberjunction/ai-prompts@6.0.0
  - @memberjunction/actions-base@6.0.0
  - @memberjunction/actions@6.0.0
  - @memberjunction/external-data-sources@6.0.0
  - @memberjunction/external-data-source-mongodb@6.0.0
  - @memberjunction/external-data-source-mysql@6.0.0
  - @memberjunction/external-data-source-oracle@6.0.0
  - @memberjunction/external-data-source-postgres@6.0.0
  - @memberjunction/external-data-source-sqlserver@6.0.0
  - @memberjunction/external-data-source-snowflake@6.0.0
  - @memberjunction/generic-database-provider@6.0.0
  - @memberjunction/core-entities@6.0.0
  - @memberjunction/core-entities-server@6.0.0
  - @memberjunction/postgresql-dataprovider@6.0.0
  - @memberjunction/sqlserver-dataprovider@6.0.0
  - @memberjunction/server-bootstrap-lite@6.0.0
  - @memberjunction/ai-provider-bundle@6.0.0
  - @memberjunction/ai@6.0.0
  - @memberjunction/cli-core@6.0.0
  - @memberjunction/config@6.0.0
  - @memberjunction/global@6.0.0
  - @memberjunction/sql-dialect@6.0.0
  - @memberjunction/sql-parser@6.0.0

## 5.51.0

### Patch Changes

- 1e048ef: Fix MJ Explorer lazy module loading: chunks are now deduped by an explicit `chunkId` instead of loader source text (which collapsed all 18 chunks into one and stopped lazy-only registrations like `FeaturePipelinesResource` from ever loading), and lookups fall back to the subclass key alone so resolution survives build-mode renames of the base class (`_BaseResourceComponent`, `BaseResourceComponent2`). Failed chunk imports now retry on the next navigation instead of caching the rejection for the rest of the session. Downstream apps must regenerate their lazy config (`mj codegen manifest --lazy-config …`) after upgrading — generated entries changed shape from a loader function to `{ chunkId, load }`, and `GetSnapshot().chunkCount` was renamed `loadedChunkCount`.
- Updated dependencies [a8fc549]
  - @memberjunction/core@5.51.0
  - @memberjunction/server-bootstrap-lite@5.51.0
  - @memberjunction/ai-core-plus@5.51.0
  - @memberjunction/aiengine@5.51.0
  - @memberjunction/ai-prompts@5.51.0
  - @memberjunction/actions-base@5.51.0
  - @memberjunction/actions@5.51.0
  - @memberjunction/external-data-sources@5.51.0
  - @memberjunction/external-data-source-mongodb@5.51.0
  - @memberjunction/external-data-source-mysql@5.51.0
  - @memberjunction/external-data-source-oracle@5.51.0
  - @memberjunction/external-data-source-postgres@5.51.0
  - @memberjunction/external-data-source-sqlserver@5.51.0
  - @memberjunction/external-data-source-snowflake@5.51.0
  - @memberjunction/generic-database-provider@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/core-entities-server@5.51.0
  - @memberjunction/postgresql-dataprovider@5.51.0
  - @memberjunction/sqlserver-dataprovider@5.51.0
  - @memberjunction/ai-provider-bundle@5.51.0
  - @memberjunction/ai@5.51.0
  - @memberjunction/cli-core@5.51.0
  - @memberjunction/config@5.51.0
  - @memberjunction/global@5.51.0
  - @memberjunction/sql-dialect@5.51.0
  - @memberjunction/sql-parser@5.51.0

## 5.50.0

### Minor Changes

- 54a037f: Gate reverse-relationship emission on actual GraphQL type availability, and add an opt-in `includeSchemas` scope.
  - **Reverse-relationship emission is now decided by the generated entity set, not a schema/package heuristic.** A reverse-relationship (child-array) `@Field`/`@FieldResolver` references the related entity's GraphQL type by bare class name, so it only compiles when that class is declared in the file being generated. `isRelatedTypeOutOfScope` now answers that from `GeneratedTypeAvailability` — the exact set of entities handed to the generator for the file — with one exception: a core (`__mj`) related entity in a non-core file, which resolves through the `mj_core_schema_server_object_types` namespace import. The previous predicate inferred the set from the `entityPackageName` schema→package map alone, but `runCodeGen` narrows the generated entities by _both_ that map and the `excludeSchemas`/inclusion filters, so anything dropped by the latter still produced a dangling reference (`TS2304: Cannot find name`) — the break seen when a base Open App is generated alongside a dependent app that foreign-keys into it. The gate emits exactly the compilable subset of prior output, so any run that compiled before is unaffected.
  - **New opt-in `includeSchemas` config (positive scope).** When set, CodeGen processes only the listed schemas. It is resolved into `excludeSchemas` — pure sugar over the existing exclude mechanism (in-scope ⇔ named in `includeSchemas` and not in `excludeSchemas`; no implicit includes, so the core schema must be listed explicitly). The authoritative resolution runs in `ManageMetadataBase.manageMetadata` against the **database's** schema list, so schemas MJ has never seen are excluded before `createNewEntities()` discovers their tables; a second idempotent pass in `runCodeGen` keeps the scope applied on the `--skipdb` path. Lets an Open App scope its CodeGen to its own schema without hand-maintaining an exclude list of every other installed app. Absent/empty leaves classic exclude-only behavior unchanged.

  Both `GraphQLServerGeneratorBase` signature changes are additive (a new optional trailing `availability` parameter), so existing subclasses and callers keep compiling and retain their previous behavior.

### Patch Changes

- a3bd648: Fix two External Data Sources read/codegen bugs.

  External read paths now resolve the remote object name via a new per-driver `ResolveObjectName(entity)` method on `BaseExternalDataSourceDriver`. SQL drivers (`BaseSqlExternalDataSourceDriver`) schema-qualify a bare name with the entity's `SchemaName` so objects in a non-default schema (e.g. medallion bronze/silver/gold, or any multi-schema source) resolve correctly; non-SQL drivers (e.g. MongoDB) return the name verbatim as a literal collection. The read router (`ExternalDataSourceReadRouterImpl`) no longer schema-qualifies the name itself, so a schema-qualified name can never reach a driver that treats the name literally — fixing a case where a MongoDB collection read would target a non-existent `schema.collection`.

  CodeGen entity-subclass generation now hoists and de-duplicates the base-class import (e.g. `ReadOnlyExternalBaseEntity`) into the file header once per file instead of once per entity, fixing a TS2300 duplicate-identifier error in generated files that contain 2+ external entities. The import is hoisted only for entities that actually emit a class (those with a primary key), so a skipped PK-less entity can't leave a dangling import.

- 76c0ffb: Exclude externally-owned entity schemas from generated GraphQL server code. `generateGraphQLServerCode` received the unfiltered `nonCoreEntities` list, so a package configured with external schemas emitted `@ObjectType` classes for entities owned by sibling packages. When two such packages were loaded together, `buildSchemaSync` threw `Schema must contain uniquely named types but contains multiple types named "..."` and the API crash-looped at boot. GraphQL generation now uses the same external-schema-filtered list already used for entity subclass and Angular generation.

  Withholding those entities also withholds their `@ObjectType` class declarations, so relationship members that named them would have been dangling identifiers. A local entity with a one-to-many to an externally-owned entity emitted `@Field(() => [<external>_])` and a matching `@FieldResolver`, neither of which resolves once the class is no longer declared in the file — turning the boot crash into a TypeScript compile error. Those members are now omitted (with a comment naming the relationship) when the related entity's schema is owned by another package. MJ-core related entities are unaffected: they resolve through the `mj_core_schema_server_object_types` namespace import rather than a local declaration.

- dd04a24: Widen the zod pin from `~3.24.4` to `^3.25.0` so it satisfies `@modelcontextprotocol/sdk`'s peer requirement (`zod ^3.25 || ^4.0`). The old tilde pin has no overlap with the SDK's peer range, which breaks strict package managers (pnpm) and MJCLI's oclif manifest generation under strict installs. zod 3.25.x keeps the classic v3 API at the root import, so this is a version-range correction with no behavior change.
- Updated dependencies [938ae80]
- Updated dependencies [623dfc5]
- Updated dependencies [8ce3356]
- Updated dependencies [12691e3]
- Updated dependencies [1afdc40]
- Updated dependencies [ce6374c]
- Updated dependencies [a3bd648]
- Updated dependencies [c221553]
- Updated dependencies [deb02b4]
- Updated dependencies [764d6f6]
- Updated dependencies [0ba33b3]
- Updated dependencies [dd04a24]
  - @memberjunction/core-entities@5.50.0
  - @memberjunction/core@5.50.0
  - @memberjunction/ai-core-plus@5.50.0
  - @memberjunction/ai-prompts@5.50.0
  - @memberjunction/server-bootstrap-lite@5.50.0
  - @memberjunction/external-data-sources@5.50.0
  - @memberjunction/ai@5.50.0
  - @memberjunction/core-entities-server@5.50.0
  - @memberjunction/actions-base@5.50.0
  - @memberjunction/config@5.50.0
  - @memberjunction/aiengine@5.50.0
  - @memberjunction/actions@5.50.0
  - @memberjunction/external-data-source-mongodb@5.50.0
  - @memberjunction/external-data-source-mysql@5.50.0
  - @memberjunction/external-data-source-oracle@5.50.0
  - @memberjunction/external-data-source-postgres@5.50.0
  - @memberjunction/external-data-source-sqlserver@5.50.0
  - @memberjunction/external-data-source-snowflake@5.50.0
  - @memberjunction/generic-database-provider@5.50.0
  - @memberjunction/sqlserver-dataprovider@5.50.0
  - @memberjunction/postgresql-dataprovider@5.50.0
  - @memberjunction/ai-provider-bundle@5.50.0
  - @memberjunction/cli-core@5.50.0
  - @memberjunction/global@5.50.0
  - @memberjunction/sql-dialect@5.50.0
  - @memberjunction/sql-parser@5.50.0

## 5.49.0

### Minor Changes

- 70113b1: Align the integrations framework — resolution overlay, EM/EFM lifecycle, sync locking, watermark backfill, and the U1–U5/U7/U10/U11 upstream defects.

  **Engine (`integration-engine`)**
  - U1: `IntrospectSchema`/creation-pipeline mappings propagate `undefined` PK/FK flags instead of coercing to `false` — a sample's silence can no longer wipe a declared primary key (`SourceFieldInfo.IsPrimaryKey/IsForeignKey` widened to optional).
  - Semantic overlay (`decideSemanticOverlay`): Description / DisplayName / IncrementalWatermarkField are external-wins-when-present, curated-fallback-when-silent (per-attribute overlay precedence).
  - Content-hash basis: the content-hash match/write covers MAPPED fields only — a newly-appearing custom key no longer forces a row rewrite. Custom-key candidates + sizing statistics are aggregated in-memory per sync (`SyncResult.CustomKeyStats`, `foldCustomKeyStats`, `inferColumnTypeFromStats`) and flow to the promotion callback regardless of row skips. **Operational note (one-time):** because the content-hash basis becomes mapped-only, the first sync after this deploys re-hashes and re-writes every overflow-carrying row exactly once — a bounded one-time load spike plus Record-Changes churn — after which stored hashes converge and steady-state (skip-unchanged) writes resume.
  - Maintenance lock (`AcquireMaintenanceLock`/`ReleaseMaintenanceLock`/`GetMaintenanceLock`): syncs refuse while a metadata refresh / schema evolution / RSU pipeline runs for the connection.
  - U3: live sync progress is monotonic under concurrency (`RatchetProgressSnapshot`).
  - U11: `IntrospectSchemaOptions.OnProgress` — determinate discovery progress (scanned/total).

  **Server (`server`)**
  - `IntegrationSchemaEvolution` is now the full re-resolution refresh: re-resolution → diff → removed objects' entity/field maps disabled (data kept) → changed objects' field maps reconciled + Pull watermarks reset (U10, backfills new columns) → new objects' tables created with entity maps born DISABLED (`autoEnableNewObjects` opts in) → RSU. Extended output: NewObjects/RemovedObjects/ChangedObjects/WatermarksReset.
  - `IntegrationApplyAll`/`ApplyAllBatch`: `UnselectedAction` ('disable' default) — objects absent from the selection get their entity + field maps disabled; re-selection re-enables both. First-ever apply defaults to a FULL sync.
  - U7: schedule creation is unique per (connection, job kind) — update-in-place instead of duplicates.
  - U5: boot-time assert when RSU's additionalSchemaInfo write path diverges from CodeGen's read path.
  - DAG exposure: `IntegrationListSourceObjects` items carry `DependsOn` parent names.
  - U11: RSU status/progress expose CurrentStepName/StepIndex/StepTotal; pipeline steps carry StepIndex/StepTotal.

  **SchemaEngine / schema-builder**
  - additionalSchemaInfo per-table REPLACE semantics for soft FKs (`ClearForeignKeysForTables`) — a refresh's resolution replaces the prior run's FK entries for its tables.
  - `RSUPendingWork`: `UnselectedAction` + `CreateDisabled` for the post-restart consumer; U11 step-index fields.

  **CodeGenLib / PostgreSQLDataProvider**
  - U2: `spUpdateExistingEntityFieldsFromSchema` honors `IsSoftPrimaryKey` on BOTH dialects (PG emitter + SQL Server migration) — schema sync no longer wipes resolved soft PKs.
  - U4: a keyless entity now throws a named "has no primary key" error instead of emitting malformed record-change SQL.

- 7d6e8fb: Large-schema CodeGen fix (PostgreSQL): filter system namespaces (`pg_catalog`, `information_schema`, `pg_toast*`, `pg_temp*`) in the four catalog-introspection views (`vwForeignKeys`, `vwTablePrimaryKeys`, `vwTableUniqueKeys`, `vwSQLTablesAndEntities`). They previously scanned the entire cluster catalog with no namespace filter, so `vwSQLColumnsAndEntityFields` paid per-column introspection for every system relation — a cost that grows as CodeGen inflates the catalog mid-run. MJ entities can never live in system namespaces, so no legitimate row is dropped.

  The fix is applied in BOTH channels so it survives a PG baseline regeneration: the migration patches the deployed views, and `@memberjunction/sql-converter`'s `CatalogViewRule` (the generator that emits these views when a PG baseline is cut) now emits the same filter — previously only the migration carried it, so the next regenerated baseline would have silently reverted the fix.

- fc1c693: SQL Server large-schema CodeGen fix: materialize the catalog-introspection views into #temp tables in `spUpdateExistingEntityFieldsFromSchema` before the reconciliation join. Joined directly, these views (over the `sys.*` catalog) get poor cardinality estimates and the optimizer nested-loops, going super-linear as CodeGen inflates the catalog mid-run — a single call measured 140s at 600 tables. #temp tables auto-get statistics so the join hash-joins (140s → 1.1s in isolation). Mirrors the pattern `spDeleteUnneededEntityFields` already uses. Migration only; behavior otherwise identical.

### Patch Changes

- 486b276: Advanced-generation (AI) CodeGen robustness + CPU hygiene:
  - **Credential circuit breaker.** The advanced-generation path had no rate-limit, retry, or circuit-breaker and swallowed per-entity errors, so a keyless / mis-credentialed CodeGen run attempted a doomed LLM call for _every_ entity ("Invalid Vertex AI credentials" ×N) before finishing. `AdvancedGeneration` now trips a per-run circuit after 3 consecutive credential/authentication failures: it logs one clear message and the batch driver skips the remaining entities (no further round-trips, no error-log spam). A successful call resets the counter; non-credential errors don't trip it.
  - **Field grouping.** The per-entity `allFields.filter(...)` in the advanced-generation batch driver was O(entities × fields) over the full pooled array (and dropped to the slow UUID-compare path on SQL Server upper-case IDs). Fields are now grouped into a `Map` by normalized EntityID once (O(total fields)), turning the per-entity lookup into O(1).

  No behavior change on a normally-credentialed run beyond the CPU win; advanced generation is unchanged for entities that succeed.

- a7733a9: Make CodeGen's auto-created application metadata idempotent. When CodeGen encounters a new schema it seeds an `__mj.Application` row plus its default `__mj.ApplicationRole` rows; these INSERTs were emitted bare into the generated migration, so replaying that block against a database where the rows already exist (e.g. after a schema teardown that leaves the app rows behind, an app reinstall, or a re-baseline) collided on `PK_Application_ID` / `UQ_ApplicationRole_App_Role`. Both INSERTs are now wrapped in the existing dialect-aware `conditionalInsert` guard (SQL Server `IF NOT EXISTS`, PostgreSQL `DO`-block) — the Application guarded on `ID`, the ApplicationRole on `(ApplicationID, RoleID)` — so the emitted SQL is safe to re-run. The guard is a no-op on a fresh database, matching the idempotency convention already used for the other folded metadata blocks.
- 3b23275: feat(codegen): validate declared IS-A (Table-Per-Type) relationships.

  IS-A intent is **declared, never inferred** — via the `additionalSchemaInfo` `ISARelationships` config or an `@lookup` on `Entity.ParentID` in a metadata-sync file. CodeGen now verifies that the declaration actually qualifies, instead of leaving a malformed one to fail confusingly at runtime.

  **Gated on declared intent.** The check reads only entities with a non-null `ParentID`, so it is channel-agnostic (one check covers `ISARelationships`, `@lookup`, and any future mechanism) and has no blast radius: schema nobody declared as IS-A — including customer or external schema — is never examined and cannot be false-positived. There is no schema-shape inference anywhere in this change. On a 385-entity install it inspects 3 rows in ~9ms.

  It reports **only provable-cannot-work defects** — never inference. A declared IS-A either passes silently or hard-fails on a certain defect: a composite PK on the child or the parent (the runtime routes one shared PK value and has no model for a multi-column subtype key), or a child PK type ≠ parent PK type (parent and child share one PK value, so it must be legal as both). Shapes that merely "look off" but still function — no physical FK to the parent, an FK to a different entity, a soft FK — pass silently: the runtime keys off `ParentID`, not the child PK's FK metadata, so those are valid working declarations and flagging them would misfire on correct schema.

  Also included: an unresolvable-`ParentID` guard, kept as defense-in-depth only and documented as such — `FK_Entity_ParentID` makes that state unstorable, but the parent JOIN must be a `LEFT JOIN` regardless, and without the guard an unresolved parent would silently skip the remaining checks rather than fail.

- ebe5b88: FK auto-indexing is now ON by default. `autoIndexForeignKeys()` previously returned `false`
  when the `auto_index_foreign_keys` setting was absent, so any deployment that never set it
  explicitly — including distribution installs, where the setting shipped commented out —
  generated no `IDX_AUTO_MJ_FKEY_*` indexes at all.

  **Notable behavior change:** after upgrading, a CodeGen run on a deployment that never set the
  setting will begin emitting FK index DDL for new/modified entities where it previously emitted
  none. The generated DDL is idempotent (`IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS`), so
  re-runs are no-ops. On large existing tables the initial index creation takes a lock and should
  be scheduled accordingly. To keep the old behavior, set
  `{ name: 'auto_index_foreign_keys', value: false }` explicitly in your config.

  Rationale: neither SQL Server nor PostgreSQL auto-indexes FK columns, and MJ leans on them
  heavily — generated base views join FK relationships, `RunView` filters on them, and CodeGen
  emits cascade-delete logic that walks children by FK. A missing FK index degrades silently and
  is hard to diagnose; a surplus index is cheap and trivially reversible.

  `distribution.config.cjs` now ships the setting explicitly enabled so downstream installs are
  immune to future default drift.

  Additionally, `generateForeignKeyIndexes` moved from an `abstract` declaration to a template
  method on `CodeGenDatabaseProvider`. Every dialect-independent decision — which fields qualify
  as indexable foreign keys, and how the index name is composed and truncated — now lives in the
  base class once; dialects supply only `formatIndexStatement`, `tableToken`, `columnToken`,
  `indexPrefix`, and `maxIdentifierLength`.

  This fixes a drift bug: the primary-key and virtual-field exclusions existed only in the
  PostgreSQL provider, so SQL Server would emit a redundant index for a PK-that-is-also-FK (1:1
  extension tables) and an invalid `CREATE INDEX` for a virtual field with no underlying column.
  Both dialects now share the exclusions by construction. **Generated DDL is otherwise unchanged
  and byte-identical** — index naming is deliberately NOT converged across dialects (SQL Server
  names from `BaseTableCodeName`/`CodeName`, PostgreSQL from snake-cased `BaseTable`/`Name`), since
  renaming would orphan every existing index in deployed databases.

- 38c69a6: Large-schema CodeGen efficiency: batch the per-field metadata INSERTs in `createNewEntityFieldsFromSchema`. Previously one INSERT + one synchronous migration-log append per field (~40k on a 2k-table install, ~37s); now flushed in chunks through the existing `LogSQLBatchAndExecute`, preserving the exact per-row SQL and replayable migration output. createNew 37s → 10.6s. Both dialects.

  Chunk size is configurable via the new top-level `metadataInsertBatchSize` CodeGen config field (default 250) for installs that want to tune round-trip size.

- b64efd1: Large-schema CodeGen efficiency (PostgreSQL): route `executeSQLFileViaShell` / `regenerateBaseView` / `executeEntityPhased` through a pooled client instead of opening a fresh `new pg.Client()` per entity (~2,000 connection handshakes on a 2k-table install; far worse over a network-attached Aurora). Also applies the codegen `statement_timeout` GUC the ad-hoc clients lacked.
- d23aa89: Large-schema CodeGen fix (PostgreSQL): eliminate the metadata-reconciliation quadratic. `spUpdateExistingEntityFieldsFromSchema` now materializes the catalog-introspection views into temp tables + `ANALYZE` before the reconciliation join (nested-loop → hash join; one call 77.8s → 0.5s at 600 tables), and `spDeleteUnneededEntityFields` uses `SET LOCAL enable_nestloop = off` to survive stale `pg_catalog` statistics in codegen Pass 2 (502s → 0.58s). Net: PG codegen at 2,000 tables ~87 min → ~85s.

  Also carries the PostgreSQL half of the U2 soft-PK guard on this same sproc (a field with `IsSoftPrimaryKey` — resolved from `additionalSchemaInfo`, with no physical PK/unique constraint — is excluded from the PK/unique material-change predicate and its flags are frozen in the UPDATE, so the physical-schema sync no longer wipes it). The guard lives here, with the sproc it guards; the SQL Server half ships as a migration in the RSU-lifecycle PR.

- 70c658c: Add configurable startup mode ('full' | 'task') for fast CLI/script boot. StartupManager.Startup() accepts startup options; 'task' mode skips all @RegisterForStartup engine pre-warm (engines lazy-load on first touch) while 'full' preserves existing behavior. Mode resolves via a shared four-level precedence chain (MJ_STARTUP_MODE env var > programmatic option > mj.config.cjs startup.mode > entry-point default). MJAPI defaults to 'full'; MJCLI, mj-sync, and CodeGen default to 'task'. Measured 14x CPU reduction on mj sync validate.
- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [7db8ef5]
- Updated dependencies [505c8b5]
- Updated dependencies [a9ec419]
- Updated dependencies [6c910ef]
- Updated dependencies [42a680a]
- Updated dependencies [70113b1]
- Updated dependencies [1a15bd2]
- Updated dependencies [b52ffa8]
- Updated dependencies [85575cf]
- Updated dependencies [38c220c]
- Updated dependencies [bc388e3]
- Updated dependencies [42fc86b]
- Updated dependencies [9c07270]
- Updated dependencies [e945700]
- Updated dependencies [1475e6c]
- Updated dependencies [6d0ec83]
- Updated dependencies [15e3017]
- Updated dependencies [70c658c]
  - @memberjunction/core@5.49.0
  - @memberjunction/ai-core-plus@5.49.0
  - @memberjunction/ai-prompts@5.49.0
  - @memberjunction/core-entities@5.49.0
  - @memberjunction/core-entities-server@5.49.0
  - @memberjunction/server-bootstrap-lite@5.49.0
  - @memberjunction/generic-database-provider@5.49.0
  - @memberjunction/global@5.49.0
  - @memberjunction/actions@5.49.0
  - @memberjunction/ai@5.49.0
  - @memberjunction/sql-parser@5.49.0
  - @memberjunction/postgresql-dataprovider@5.49.0
  - @memberjunction/sqlserver-dataprovider@5.49.0
  - @memberjunction/aiengine@5.49.0
  - @memberjunction/actions-base@5.49.0
  - @memberjunction/external-data-sources@5.49.0
  - @memberjunction/external-data-source-mongodb@5.49.0
  - @memberjunction/external-data-source-mysql@5.49.0
  - @memberjunction/external-data-source-oracle@5.49.0
  - @memberjunction/external-data-source-postgres@5.49.0
  - @memberjunction/external-data-source-sqlserver@5.49.0
  - @memberjunction/external-data-source-snowflake@5.49.0
  - @memberjunction/cli-core@5.49.0
  - @memberjunction/ai-provider-bundle@5.49.0
  - @memberjunction/config@5.49.0
  - @memberjunction/sql-dialect@5.49.0

## 5.48.0

### Patch Changes

- 09e1b4b: Fix Apply to my Form (resolve spec code, handle Pending overrides, improve # typeahead), auto-add app schemas to excludeSchemas on OpenApp install/upgrade, surface RenderedSQL through RunQueryResult and TestQuerySQL, strip ORDER BY before outer-wrapping unparseable SQL in MaxRows, fix lazy-config loader variable name collisions in codegen manifest, and add read-only provider support and missing SQL function keywords in PostgreSQL provider
- a94bd16: Fix `mj codegen manifest --lazy-config` generating invalid TypeScript when build tooling entered the app's dependency tree. Two fixes: (1) the lazy-config dependency walk now follows runtime `dependencies` only — packages reachable solely through a root `devDependency` (e.g. `@memberjunction/cli` and its server-side tree) no longer contribute browser lazy chunks; (2) loader variable names are package-qualified when two packages expose the same subpath export, so `./plugins` in two packages can never again emit duplicate `const loadPlugins` declarations (TS2451). Broke `next` after #3139 declared the CLI as a devDependency of MJExplorer.
- Updated dependencies [09e1b4b]
- Updated dependencies [80223ad]
- Updated dependencies [c20723a]
- Updated dependencies [f613d0d]
  - @memberjunction/generic-database-provider@5.48.0
  - @memberjunction/core@5.48.0
  - @memberjunction/postgresql-dataprovider@5.48.0
  - @memberjunction/external-data-source-sqlserver@5.48.0
  - @memberjunction/ai@5.48.0
  - @memberjunction/core-entities@5.48.0
  - @memberjunction/core-entities-server@5.48.0
  - @memberjunction/sqlserver-dataprovider@5.48.0
  - @memberjunction/ai-core-plus@5.48.0
  - @memberjunction/aiengine@5.48.0
  - @memberjunction/ai-prompts@5.48.0
  - @memberjunction/actions-base@5.48.0
  - @memberjunction/actions@5.48.0
  - @memberjunction/external-data-sources@5.48.0
  - @memberjunction/external-data-source-mongodb@5.48.0
  - @memberjunction/external-data-source-mysql@5.48.0
  - @memberjunction/external-data-source-oracle@5.48.0
  - @memberjunction/external-data-source-postgres@5.48.0
  - @memberjunction/external-data-source-snowflake@5.48.0
  - @memberjunction/server-bootstrap-lite@5.48.0
  - @memberjunction/ai-provider-bundle@5.48.0
  - @memberjunction/cli-core@5.48.0
  - @memberjunction/config@5.48.0
  - @memberjunction/global@5.48.0
  - @memberjunction/sql-dialect@5.48.0
  - @memberjunction/sql-parser@5.48.0

## 5.47.0

### Minor Changes

- 92ecbf8: Fix two PostgreSQL CodeGen bugs that turned every `mj codegen` run into a full ~380-entity regeneration instead of a differential (emitting ~184k lines of byte-identical views/sprocs each run):
  1. **Base-view false "changed" detection.** `checkBaseViewChangedInDB` compared the generated view text against PostgreSQL's `pg_get_viewdef()`, which re-qualifies columns and normalizes whitespace/casing — so it never byte-matched and reported ~314/380 base views as "changed." On PostgreSQL this now compares the view's exposed **column set** (`information_schema.columns`) against the entity's expected fields instead of text: deterministic, immune to `pg_get_viewdef` reformatting, and it still catches a stale view whose columns drifted from metadata (the v5.46 OpenApp outage — a migration adds a column + metadata but doesn't re-bake the view) plus the missing-view self-heal (empty column set → force-recreate). SQL Server keeps its verbatim-definition text comparison.
  2. **Sequence-renumber over-regeneration.** `spUpdateExistingEntityFieldsFromSchema` flagged an entity as modified for a pure `Sequence` renumber (a freshly-added field's temp `100037` → `19`), forcing a byte-identical view+sproc regen for dozens of entities. The renumber is still applied, but a Sequence-only change no longer marks the entity for regeneration.

  Net: a fresh-migrated PG database regenerates only genuinely-changed entities, and a stale view (columns not matching metadata) is still healed.

### Patch Changes

- f4dce92: Fix PostgreSQL CRUD save/update/delete/cascade failing on entities whose primary key has a multi-word (camelCase/PascalCase) name.

  The PG CodeGen provider declared CRUD function parameters with the canonical flat builder (`ParameterRef` → `p_<lower>`, e.g. `p_recordkey`) but _referenced_ the primary key in several body clauses via `toSnakeCase` (`p_record_key`). Because `toLowerCase()` and `toSnakeCase()` produce the _same_ string for single-word/`ID` keys, this was invisible on every `ID`-keyed entity — but a table keyed on a multi-word soft-PK (e.g. a connector's `recordKey`) generated a function that declared `p_recordkey` and referenced `p_record_key`, so every save/update/delete failed on PostgreSQL with `column "p_record_key" does not exist`.

  All parameter names now route through the single `ParameterRef` builder in both `PostgreSQLCodeGenProvider` (create/update/delete/cascade bodies) and `PostgreSQLDataProvider` (the save-call binding). This is a no-op for `ID`/single-word keys and fixes multi-word keys. Regenerate CRUD functions (`mj codegen`) after upgrading to apply the fix — no data migration required.

- Updated dependencies [b216f2b]
- Updated dependencies [06a1e44]
- Updated dependencies [31da520]
- Updated dependencies [f4dce92]
- Updated dependencies [936a286]
  - @memberjunction/core@5.47.0
  - @memberjunction/sql-dialect@5.47.0
  - @memberjunction/postgresql-dataprovider@5.47.0
  - @memberjunction/sqlserver-dataprovider@5.47.0
  - @memberjunction/ai-core-plus@5.47.0
  - @memberjunction/aiengine@5.47.0
  - @memberjunction/ai-prompts@5.47.0
  - @memberjunction/actions-base@5.47.0
  - @memberjunction/actions@5.47.0
  - @memberjunction/external-data-sources@5.47.0
  - @memberjunction/external-data-source-mongodb@5.47.0
  - @memberjunction/external-data-source-mysql@5.47.0
  - @memberjunction/external-data-source-oracle@5.47.0
  - @memberjunction/external-data-source-postgres@5.47.0
  - @memberjunction/external-data-source-sqlserver@5.47.0
  - @memberjunction/external-data-source-snowflake@5.47.0
  - @memberjunction/generic-database-provider@5.47.0
  - @memberjunction/core-entities@5.47.0
  - @memberjunction/core-entities-server@5.47.0
  - @memberjunction/server-bootstrap-lite@5.47.0
  - @memberjunction/sql-parser@5.47.0
  - @memberjunction/ai-provider-bundle@5.47.0
  - @memberjunction/ai@5.47.0
  - @memberjunction/cli-core@5.47.0
  - @memberjunction/config@5.47.0
  - @memberjunction/global@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
- Updated dependencies [33741fc]
- Updated dependencies [ef3e802]
  - @memberjunction/core@5.46.0
  - @memberjunction/core-entities@5.46.0
  - @memberjunction/aiengine@5.46.0
  - @memberjunction/ai-prompts@5.46.0
  - @memberjunction/ai-core-plus@5.46.0
  - @memberjunction/actions-base@5.46.0
  - @memberjunction/actions@5.46.0
  - @memberjunction/external-data-sources@5.46.0
  - @memberjunction/external-data-source-mongodb@5.46.0
  - @memberjunction/external-data-source-mysql@5.46.0
  - @memberjunction/external-data-source-oracle@5.46.0
  - @memberjunction/external-data-source-postgres@5.46.0
  - @memberjunction/external-data-source-sqlserver@5.46.0
  - @memberjunction/external-data-source-snowflake@5.46.0
  - @memberjunction/generic-database-provider@5.46.0
  - @memberjunction/core-entities-server@5.46.0
  - @memberjunction/postgresql-dataprovider@5.46.0
  - @memberjunction/sqlserver-dataprovider@5.46.0
  - @memberjunction/server-bootstrap-lite@5.46.0
  - @memberjunction/ai-provider-bundle@5.46.0
  - @memberjunction/ai@5.46.0
  - @memberjunction/cli-core@5.46.0
  - @memberjunction/config@5.46.0
  - @memberjunction/global@5.46.0
  - @memberjunction/sql-dialect@5.46.0
  - @memberjunction/sql-parser@5.46.0

## 5.45.1

### Patch Changes

- Updated dependencies [572d219]
- Updated dependencies [00e573c]
  - @memberjunction/ai-core-plus@5.45.1
  - @memberjunction/external-data-sources@5.45.1
  - @memberjunction/external-data-source-sqlserver@5.45.1
  - @memberjunction/external-data-source-mongodb@5.45.1
  - @memberjunction/external-data-source-oracle@5.45.1
  - @memberjunction/external-data-source-postgres@5.45.1
  - @memberjunction/external-data-source-mysql@5.45.1
  - @memberjunction/external-data-source-snowflake@5.45.1
  - @memberjunction/aiengine@5.45.1
  - @memberjunction/ai-prompts@5.45.1
  - @memberjunction/core-entities-server@5.45.1
  - @memberjunction/server-bootstrap-lite@5.45.1
  - @memberjunction/generic-database-provider@5.45.1
  - @memberjunction/sqlserver-dataprovider@5.45.1
  - @memberjunction/ai-provider-bundle@5.45.1
  - @memberjunction/postgresql-dataprovider@5.45.1
  - @memberjunction/ai@5.45.1
  - @memberjunction/actions-base@5.45.1
  - @memberjunction/actions@5.45.1
  - @memberjunction/cli-core@5.45.1
  - @memberjunction/config@5.45.1
  - @memberjunction/core@5.45.1
  - @memberjunction/core-entities@5.45.1
  - @memberjunction/global@5.45.1
  - @memberjunction/sql-dialect@5.45.1
  - @memberjunction/sql-parser@5.45.1

## 5.45.0

### Minor Changes

- b7cf50f: CodeGen-integrated external-entity field sync (`manageExternalEntities`).

  CodeGen now introspects the **remote** schema of external-data-source entities and syncs their `EntityField` metadata — the remote analogue of how it already manages view-backed `VirtualEntity` fields from `INFORMATION_SCHEMA`. This removes the manual-field-definition limitation for external entities.
  - **`@memberjunction/core`**: the schema-introspection contracts (`ExternalObjectType` / `ExternalSchemaColumn` / `ExternalSchemaObject` / `ExternalSchemaDescriptor`) move here from the engine; `ExternalDataSourceReadRouter` gains abstract `IntrospectExternalSchema(externalDataSourceID, schemaName?, contextUser?, provider?)` — so build-time consumers reference them without a hard dependency on the engine/driver SDKs.
  - **`@memberjunction/external-data-sources`**: `ExternalDataSourceReadRouterImpl.IntrospectExternalSchema` resolves the driver and delegates to its `IntrospectSchema`.
  - **`@memberjunction/codegen-lib`**: a new `manageExternalEntities` / `manageSingleExternalEntity` pass (mirroring `manageSingleVirtualEntity`) introspects each external entity's remote object, maps native types to MJ types (`mapExternalNativeTypeToMJ` — best-effort across PostgreSQL/Snowflake/MongoDB, falling back to `nvarchar(MAX)`), and creates/updates/deletes `EntityField` rows, reusing the virtual-entity field machinery. Real PK info from introspection is honored (falling back to first-column-as-PK).

  The pass resolves the router via `MJGlobal.ClassFactory`, so it requires the EDS engine + the relevant driver to be loaded in the CodeGen process; when none is registered it logs a clear message and skips (no effect on non-external entities). Native-type→MJ mapping is best-effort and refined by the existing LLM field-decoration pass + review.

- f4f11fa: External Data Sources — read MJ entities and queries directly from remote systems (Snowflake, MongoDB, PostgreSQL) without replicating their data into the MJ database.

  An Entity (or Query) that carries an `ExternalDataSourceID` is proxied live to a remote system through a pluggable driver, then returned through MJ's standard typed `RunView` / `RunQuery` / `Load` APIs. Behavior is fully additive: any entity/query with a null `ExternalDataSourceID` is unchanged and never touches the new code path.
  - **`@memberjunction/core`**: new abstract `ExternalDataSourceReadRouter` — the dependency-inversion seam (`RunViewExternal` / `RunQueryExternal` / `GetCacheTTLSeconds`) that lets foundational providers reach the EDS engine via `MJGlobal.ClassFactory` without any compile-time dependency on driver SDKs or the credential subsystem. `EntityInfo` gains `ExternalDataSourceID` / `ExternalObjectName`. `LocalCacheManager.SetRunViewResult` gains an optional `ttlMs` (with read-time expiry) so external reads can be time-bounded like RunQuery already is.
  - **`@memberjunction/core-entities`**: `ReadOnlyExternalBaseEntity` — `BaseEntity` subclass whose `Save`/`Delete` reject (populating `LatestResult`); MJ is never the system of record for external data.
  - **`@memberjunction/external-data-sources`**: the server-only engine — `ExternalDataSourceReadRouterImpl` (registered for the ClassFactory), `BaseExternalDataSourceDriver` contract, and `ExternalDataSourceRouter` (per-source driver + connection-pool cache, credential resolution). `BaseExternalDataSourceDriver` now provides `withConnectionRetry` — on an auth/credential failure it evicts the cached connection (forcing a fresh credential resolve) and retries the read once, self-healing rotated/expired credentials without a process restart; each driver implements `invalidateConnection`.
  - **Drivers** — `@memberjunction/external-data-source-postgres`, `…-snowflake` (PAT auth; `snowflake-sdk` as an optional peer loaded by dynamic import to avoid AWS-SDK version skew), `…-mongodb` (SQL-`WHERE`→Mongo filter translation, document-sampling introspection). Each wraps its read operations in the auth-retry self-heal and closes the evicted connection on the failure path.
  - **`@memberjunction/generic-database-provider`**: external dispatch for `RunView`, `RunQuery`, and single-record `Load` — guarded by an `ExternalDataSourceID` null check so MJ-DB entities are untouched. Browser/Explorer reads flow through the same provider path, so they route externally transparently. External `RunQuery` results are checked against the query's declared `QueryField` metadata (case-insensitive); when a remote object's columns have drifted, a warning is logged naming the missing field(s) while the rows are still returned (non-fatal, per the plan). External reads (both `RunView` and `RunQuery`) are cached with a TTL sourced from the data source's `DefaultCacheTTLSeconds` — external data can't be event-invalidated, so it's time-bounded instead (mitigating per-query cost on warehouses); external `RunView` writes without a TTL are refused to prevent stale-forever entries. External reads also **refuse rather than silently bypass** Row-Level Security — if RLS would filter a user's rows the read is rejected with a clear error (RLS can't be enforced on a remote system; users exempt from RLS pass through), and the external single-record `Load` primary-key filter single-quote-escapes values to block SQL injection. Unsupported external RunView params (AfterKey/keyset pagination, Aggregates, a non-empty UserSearchString) now hard-fail with a clear error instead of being silently dropped — a dropped AfterKey would otherwise return the same page on every call (an infinite loop in deep-pagination jobs). External read results now run through the same row post-processing MJ-DB reads get (field decryption + datetime normalization), so an Encrypt-flagged external field no longer surfaces as ciphertext.
  - **`@memberjunction/codegen-lib`**: external-backed entities now generate to extend `ReadOnlyExternalBaseEntity` (explicit custom subclasses still take precedence), and CodeGen skips all SQL-object generation (sprocs/views/permissions/FK-indexes) for them since no MJ table exists. GraphQL Create/Update/Delete mutation resolvers are still generated (gated only by `Allow*API`, like any entity) — they route through `entity.Save()`/`.Delete()`, which `ReadOnlyExternalBaseEntity` rejects before any sproc is reached, so an attempted write **fails loudly** with the read-only reason rather than silently lacking a resolver. (No sproc is generated for these entities, but none is ever called.)

  Additional hardening: the Postgres driver now **verifies TLS server certificates by default** (`sslRejectUnauthorized`, opt-out only for knowingly-accepted self-signed dev endpoints) instead of silently accepting any certificate; an unbounded external `RunView` (no `MaxRows`) is capped to the entity's `UserViewMaxRows` or a 1000-row default so a single read can't pull an entire remote table; caller-supplied `ExtraFilter` / `OrderBy` clauses are screened for forbidden SQL keywords before reaching the driver (the same screen the MJ-DB path applies); and a saved **UserView** over an external entity now has its stored `WhereClause` / `OrderByClause` folded into the remote read (previously the external dispatch returned before they were applied, so a view silently returned unfiltered, unordered rows).

  Dispatch-completeness fixes (an audit found read paths that bypassed external routing): CodeGen's PostgreSQL phased executor now skips external entities (it previously regenerated view/CRUD DDL and would `CREATE VIEW` against a non-existent base table); datasets fail loud per-item for external-backed entities rather than querying a non-existent MJ base view; `RunViewsWithCacheCheck` routes external entities to the standard external-dispatch path instead of issuing MJ-DB `COUNT/MAX` validation SQL; and external saved queries skip the outer `RunQuery` `CacheLocal` layer so only the TTL-correct `runExternalQueryWithCache` caches them. Two further validation tightenings: a saved view's merged `WhereClause`/`OrderByClause` is now re-screened for forbidden SQL keywords before reaching the driver, and non-quoted (numeric/boolean) primary-key values in the external `Load` filter are type-checked to block unquoted injection. Read-only is also enforced at the **provider layer** — `DatabaseProviderBase.Save`/`Delete` refuse any external-data-source entity regardless of its generated base class (a backstop for the edge case where an explicit custom subclass replaces `ReadOnlyExternalBaseEntity`). And the SQL drivers are **secure-by-default on transport**: Postgres/MongoDB refuse a plaintext connection to a non-local host unless TLS is enabled or `allowInsecureTransport: true` is explicitly set (local hosts stay exempt for dev).

  The starter `ExternalDataSourceType` catalog now seeds **PostgreSQL, Snowflake, and MongoDB** (all `Active` — the shipped drivers), and a developer guide ships at `guides/EXTERNAL_DATA_SOURCES_GUIDE.md`.

  Two new metadata tables (`ExternalDataSource`, `ExternalDataSourceType`) and additive `Entity` / `Query` columns ship in migration `v5.42`. Validated live end-to-end against real Snowflake and MongoDB. SQL Server as an external source is a deliberate fast-follow. Comprehensive unit tests across the engine, drivers, and CodeGen, plus CI-runnable Postgres/MongoDB driver integration suites.

### Patch Changes

- e370816: External-schema introspection: relationships (foreign keys), PascalCase contract, and Postgres FK discovery.
  - **Relationships seam** — `ExternalSchemaObject` gains an optional, additive `Relationships?: ExternalSchemaRelationship[]`: referencing-side foreign-key descriptors with composite-key support via `ExternalSchemaRelationshipColumn` (`Column` → `ReferencedColumn` pairings, plus `ReferencedObject` / `ReferencedSchema` / optional constraint `Name`).
  - **PascalCase contract** — the whole introspection contract (`ExternalSchemaColumn` / `ExternalSchemaObject` / `ExternalSchemaDescriptor` / the new relationship types) now uses PascalCase members (`Name`, `NativeType`, `Nullable`, `IsPrimaryKey`, `Columns`, `Objects`, `Database`, …), matching MJ's convention for public/exported members (every other exported `@memberjunction/core` interface is PascalCase). The three shipped drivers and CodeGen's `manageExternalEntities` are updated accordingly; contained to the EDS subsystem.
  - **Postgres FK introspection** — the PostgreSQL driver now populates `Relationships` from `information_schema` (referential_constraints + key_column_usage paired via the unique-constraint position, so composite keys map correctly). MongoDB has no foreign keys, and Snowflake's `INFORMATION_SCHEMA` does not expose them reliably, so those leave `Relationships` empty.
  - **CodeGen FK consumption (baseline)** — `manageExternalEntities` now consumes the introspected `Relationships`: for each single-column FK whose referenced remote object is _also_ an imported external entity in the same data source, it sets the FK field's `RelatedEntityID` + `RelatedEntityFieldName` + `IsSoftForeignKey`, then a second `manageEntityRelationships` pass materializes them into `EntityRelationship` records (the external FKs are processed after the main relationship pass, so they get their own). Composite FKs and references to non-imported objects are skipped with a log — that hardening is the follow-on. Verified end-to-end via CodeGen against a live Postgres source (an external `orders.customer_id → customers.id` FK becomes a Demo Customers → Demo Orders relationship). CodeGen also now loads the SQL Server / MySQL / Oracle driver packages so external entities backed by those sources can be introspected.
  - **Connection model** — confirmed (and unit-tested) that a single driver instance holds one connection pool per configured data source (`Map<dataSourceId, pool>`), so any number of independent connections per driver type is supported.

- e370816: Fix external-data-source single-record `Load` through the GraphQL transport (Explorer full-record forms).

  The generated single-record GraphQL query resolver ran `SELECT * FROM <baseView>` directly, which has no analogue for external-data-source entities — their data is proxied live from a remote system and no MJ view exists — so opening an external record's **full** form in Explorer failed (`InnerLoad returned false`), even though the grid (`RunView`) and the provider-level single-record `Load` already routed externally.
  - **`@memberjunction/server`**: new `ResolverBase.LoadExternalRecordByKey` loads an external record by primary key through a `BaseEntity` object, which the data provider dispatches to the external read router (the same path the grid uses), applying the same RLS gate and row post-processing (field decryption / datetime normalization) as the MJ-DB path.
  - **`@memberjunction/codegen-lib`**: the single-record resolver template now branches on `ExternalDataSourceID` — external entities call `LoadExternalRecordByKey`, while every MJ-DB entity keeps the identical `SELECT * FROM <baseView>` path (the branch is inert without the feature). Record-access audit logging (`AuditRecordAccess`) is preserved on the external branch.

  Verified end-to-end in Explorer against a live PostgreSQL source — the full read-only record form now renders the remote row.

- b18fcd0: Preserve external-data-source entities through CodeGen's metadata management.

  External-data-source entities (`Entity.ExternalDataSourceID` set) have no physical MJ table or view — their data is proxied live from a remote system — so CodeGen's `manage-metadata` pass would otherwise treat them as orphaned and prune them on every run, and never provision their fields. These guards are added, each the analogue of an existing `VirtualEntity` exclusion (found and fixed via an end-to-end CodeGen run against a live external source):
  - **Entity pruning:** `checkAndRemoveMetadataForDeletedTables` skips entities whose `ExternalDataSourceID` is set via a single, dialect-agnostic code guard (the analogue of the `VirtualEntity` exclusion, kept in code rather than the per-dialect filter so it applies uniformly to SQL Server and PostgreSQL). Such entities always appear in `vwEntitiesWithMissingBaseTables` (no base table in `INFORMATION_SCHEMA`). The guard alone was firing as a no-op because that view is a `SELECT e.*` whose cached column list predated `ExternalDataSourceID` — so the v5.42 migration **recreates `vwEntitiesWithMissingBaseTables`** (re-expanding `*`) solely to re-expose the column to the guard. The view stays semantically unchanged — a pure "missing base table" detector — and the exclusion lives only in the code guard, not duplicated in the view.
  - **Field pruning:** the `spDeleteUnneededEntityFields` stored proc (re-created in the v5.42 migration) excludes external-data-source entities, so their `EntityField` rows aren't deleted for being absent from the SQL catalog (`vwSQLColumnsAndEntityFields`).
  - **Field provisioning:** `manageExternalEntities` now refreshes the in-memory metadata cache before syncing fields. Without it, `EntityByName()` returned null for entities created/seeded after CodeGen's startup load and field sync was silently skipped — so external entities never got their introspected fields. This mirrors the existing refresh for config-created virtual entities.
  - **System-column ensuring:** `ensureCreatedAtUpdatedAtFieldsExist` skips external entities — they have no physical base table to add `__mj_CreatedAt/UpdatedAt/DeletedAt` columns to.

  The create-new-fields-from-schema and `spUpdateExistingEntityFieldsFromSchema` paths are unaffected — they INNER JOIN to the SQL catalog, which yields no rows for external entities.

- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [19ec4b0]
- Updated dependencies [bc085e0]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [fbee64c]
- Updated dependencies [b2927f1]
- Updated dependencies [6125dcd]
- Updated dependencies [ad9f4a3]
- Updated dependencies [c1f2d3d]
- Updated dependencies [0b1e009]
  - @memberjunction/core@5.45.0
  - @memberjunction/server-bootstrap-lite@5.45.0
  - @memberjunction/core-entities-server@5.45.0
  - @memberjunction/external-data-sources@5.45.0
  - @memberjunction/external-data-source-sqlserver@5.45.0
  - @memberjunction/external-data-source-mysql@5.45.0
  - @memberjunction/external-data-source-oracle@5.45.0
  - @memberjunction/external-data-source-postgres@5.45.0
  - @memberjunction/external-data-source-snowflake@5.45.0
  - @memberjunction/external-data-source-mongodb@5.45.0
  - @memberjunction/core-entities@5.45.0
  - @memberjunction/generic-database-provider@5.45.0
  - @memberjunction/aiengine@5.45.0
  - @memberjunction/ai-core-plus@5.45.0
  - @memberjunction/global@5.45.0
  - @memberjunction/ai-prompts@5.45.0
  - @memberjunction/actions-base@5.45.0
  - @memberjunction/actions@5.45.0
  - @memberjunction/postgresql-dataprovider@5.45.0
  - @memberjunction/sqlserver-dataprovider@5.45.0
  - @memberjunction/ai@5.45.0
  - @memberjunction/cli-core@5.45.0
  - @memberjunction/ai-provider-bundle@5.45.0
  - @memberjunction/config@5.45.0
  - @memberjunction/sql-dialect@5.45.0
  - @memberjunction/sql-parser@5.45.0

## 5.44.0

### Minor Changes

- 7279819: Fixes PostgreSQL lowercase-schema entity class names breaking mixed-case OpenApp builds.

### Patch Changes

- e315b2f: IS-A Relationship codegen patch
- Updated dependencies [3633fbb]
- Updated dependencies [1367fbb]
- Updated dependencies [5396d90]
- Updated dependencies [89ea055]
- Updated dependencies [7279819]
- Updated dependencies [d44e430]
- Updated dependencies [6f74b17]
- Updated dependencies [be5ab50]
- Updated dependencies [aa9102d]
- Updated dependencies [2f926df]
- Updated dependencies [863a10d]
- Updated dependencies [2f9b863]
  - @memberjunction/ai-core-plus@5.44.0
  - @memberjunction/aiengine@5.44.0
  - @memberjunction/core-entities@5.44.0
  - @memberjunction/core-entities-server@5.44.0
  - @memberjunction/core@5.44.0
  - @memberjunction/global@5.44.0
  - @memberjunction/ai@5.44.0
  - @memberjunction/server-bootstrap-lite@5.44.0
  - @memberjunction/ai-prompts@5.44.0
  - @memberjunction/generic-database-provider@5.44.0
  - @memberjunction/sqlserver-dataprovider@5.44.0
  - @memberjunction/actions-base@5.44.0
  - @memberjunction/actions@5.44.0
  - @memberjunction/postgresql-dataprovider@5.44.0
  - @memberjunction/cli-core@5.44.0
  - @memberjunction/ai-provider-bundle@5.44.0
  - @memberjunction/config@5.44.0
  - @memberjunction/sql-dialect@5.44.0
  - @memberjunction/sql-parser@5.44.0

## 5.43.0

### Patch Changes

- d94275b: refactor(codegen-lib): multi-provider `SetupDataSource` + PostgreSQL pool symmetry

  **Why patch (not minor):** under the convention recent `@memberjunction/codegen-lib` entries
  follow (see `5.42.0` — minor for `2f225e4` / `b7092ca`, both of which carried SQL migrations;
  patch for `ded7a20`, which restructured `db-connection.ts` and added `getSqlConfig()` with no
  migration), the semver bump is driven by whether the change ships a DB migration or schema
  modification. This PR has no migration, no metadata changes, and no DB schema changes — it is
  a pure code refactor + new optional `codegenPool` knobs + a new abstract `SetupDataSource()`
  on the provider base. End-user behavior is unchanged when the new optional APIs / config keys
  aren't touched, and no external code depends on the new exports yet — so `patch` is consistent
  with the recent precedent.
  - `RunCodeGenBase.setupDataSource()` now dispatches via `MJGlobal.Instance.ClassFactory.CreateInstance(CodeGenDatabaseProvider, dbPlatform)` instead of a hard-coded `if (platform === 'postgresql')` switch. Adding a new platform is a single `@RegisterClass` registration — no orchestrator change.
  - `CodeGenDatabaseProvider` gains an abstract `SetupDataSource()` method; `SQLServerCodeGenProvider` and `PostgreSQLCodeGenProvider` own their respective implementations. The shared `DataSourceResult` interface moved to the base class.
  - New `Config/pg-connection.ts` mirrors `Config/db-connection.ts`'s shape for PostgreSQL: lazy + module-cached pool via `PGConnectionManager`, plus a `getPgConfig()` accessor. Eliminates the previous function-local `pg.Pool` that was rebuilt on every `setupDataSource()`.
  - New optional `codegenPool` config block (max, min, idleTimeoutMillis, connectionTimeoutMillis, statementTimeoutMs). When unset, underlying driver defaults apply — fully backwards compatible. `statementTimeoutMs` applies to both providers: it maps to mssql's `requestTimeout` and to PG's per-connection `statement_timeout` GUC.
  - PG env vars (`PG_HOST` / `PG_PORT` / `PG_DATABASE` / `PG_USERNAME` / `PG_PASSWORD`) are now resolved once in `DEFAULT_CODEGEN_CONFIG` and flow through `configInfo`. When a PG*\* env var differs from its `DB*\*`counterpart, a`logWarning`records which one is winning and which one was overridden — silent precedence was the cause of "I set DB_HOST but it's still connecting to localhost" reports during dev. The provider reads`configInfo.dbHost` etc. directly — no second env-resolution layer at the connection site.

  Documented in CLAUDE.md under "CodeGen Database Connections (SQL Server + PostgreSQL)".

- fe89e68: Post-merge follow-up to PR #2854 (`refactor(codegen-lib): multi-provider SetupDataSource + PostgreSQL pool symmetry`), addressing review feedback. Bug-fix scope only — no migration, no schema changes — so this is patch under the same convention PR #2854 followed.

  **Behavior fixes (silent regressions introduced by PR #2854):**
  - **PG\_\* env-var precedence regressed when `dbPlatform` was set only in `mj.config.cjs`.** `_resolveConnEnv()` keyed its PG\** check on `_IS_PG_DEFAULT`, which derives from `process.env.DB_PLATFORM` alone. A user who set `dbPlatform: 'postgresql'` in their `mj.config.cjs` (no `DB_PLATFORM` env var) and supplied the host via `PG_HOST` would silently connect to `localhost`. New helper `applyPlatformDependentEnvVars()` runs *after\* `mergeConfigs(DEFAULT_CODEGEN_CONFIG, userConfig)` to re-apply PG\*\* precedence to any field the user didn't explicitly set in `mj.config.cjs`, restoring the pre-refactor behavior (`process.env.PG_HOST ?? configInfo.dbHost`). Wired into both the module-load merge and `initializeConfig()`.
  - **SSL silently flipped on in `NODE_ENV=production`.** PR #2854's `buildPgConfig()` didn't set `SSL`, so `PGConnectionManager.Initialize()`'s `ssl: config.SSL ?? (process.env.NODE_ENV === 'production')` default kicked in — flipping codegen against non-SSL/locally-bridged PostgreSQL from off (the pre-refactor inline `pg.Pool` behavior) to on under any production shell. `buildPgConfig()` now passes `SSL: false` by default and exposes a new optional `codegenPool.ssl` knob (boolean or pg-ssl object) for callers that genuinely need SSL.
  - **`statement_timeout` GUC missed the verify-SELECT-1 connection.** The runtime `connect` listener was attached _after_ `PGConnectionManager.Initialize()` had already opened, used, and released the first physical connection for its `SELECT 1` health check. That first warm client gets reused later without the GUC. The fix carries the timeout via the libpq `-c statement_timeout=<ms>` startup option (new optional `PGConnectionConfig.Options` field, threaded into the `pg.Pool` config), so every backend honors it from query #1 — including the verify connection. The runtime listener is removed entirely; the connect-string path is both correct and simpler.

  **Warning hygiene:**
  - The PG*\*/DB*\* precedence `console.warn` is now de-duplicated across the
    module-load merge, the post-merge `applyPlatformDependentEnvVars` pass,
    and any subsequent `initializeConfig()` calls. Without de-dup, a single
    env-var divergence would emit 2–3 identical warnings; now it emits once
    per `<pgEnv>:<ssEnv>` pair per process. A module-level set tracks which
    pairs have already warned.

  **Doc / API clarity:**
  - `codegenPool` JSDoc + CLAUDE.md now spell out per-provider applicability: `statementTimeoutMs` is cross-platform; `max` / `min` / `idleTimeoutMillis` / `connectionTimeoutMillis` / `ssl` are PG-only today. Previously the docs claimed cross-platform application of pool-sizing knobs, but only `statementTimeoutMs` is wired into `buildSqlConfig()` — so a user setting `codegenPool.max: 50` for SQL Server was silently ignored.
  - Added a `KEEP IN SYNC` comment near `DEFAULT_CODEGEN_CONFIG` pointing to `applyPlatformDependentEnvVars`'s `overrides` table — the two share the same set of PG*\*/DB*\* env-var pairs and must be updated together.
  - Fixed JSDoc typo `@memberjunction/postgresql-data-provider` → `@memberjunction/postgresql-dataprovider`.

  **Test quality:**
  - `setupDataSource.test.ts` now exercises the actual `resolveCodeGenDatabaseProvider()` function the orchestrator delegates to, instead of re-implementing the factory call inline. The orchestrator's "not registered → throw with descriptive message" branch is now genuinely covered — previously the assertions would have kept passing even if the real method had drifted. The dispatch logic was extracted from `RunCodeGenBase.setupDataSource()` into a free function on `codeGenDatabaseProvider.ts` to make this possible without forcing the test to import the heavy `runCodeGen.ts` module.
  - New `db-connection.test.ts` covers the SQL Server `codegenPool.statementTimeoutMs` → `dbRequestTimeout` → 120000 precedence chain — previously only validated E2E. `buildSqlConfig` is exported for the test (sole production caller remains `MSSQLConnection()`).
  - New `applyPlatformDependentEnvVars.test.ts` covers the helper added by this PR: short-circuit on non-PG `dbPlatform`, PG\_\* override semantics, user-explicit precedence, non-numeric PG_PORT handling, and warning de-dup (single warning across multiple `initializeConfig()` calls). The function is exported solely for testing — production code only calls it internally.

  **`@memberjunction/postgresql-dataprovider`:** additive — `PGConnectionConfig` gains an optional `Options` field threaded into `pg.PoolConfig.options`. Existing consumers that don't set it see identical behavior.

- Updated dependencies [40eb4e0]
- Updated dependencies [fe89e68]
- Updated dependencies [9f6aa87]
- Updated dependencies [b98366b]
- Updated dependencies [9200b13]
- Updated dependencies [ad8d8f1]
- Updated dependencies [a4cdfb0]
- Updated dependencies [4e05350]
  - @memberjunction/core@5.43.0
  - @memberjunction/postgresql-dataprovider@5.43.0
  - @memberjunction/global@5.43.0
  - @memberjunction/ai-core-plus@5.43.0
  - @memberjunction/actions@5.43.0
  - @memberjunction/ai-prompts@5.43.0
  - @memberjunction/ai@5.43.0
  - @memberjunction/sql-dialect@5.43.0
  - @memberjunction/core-entities@5.43.0
  - @memberjunction/sqlserver-dataprovider@5.43.0
  - @memberjunction/aiengine@5.43.0
  - @memberjunction/actions-base@5.43.0
  - @memberjunction/generic-database-provider@5.43.0
  - @memberjunction/core-entities-server@5.43.0
  - @memberjunction/server-bootstrap-lite@5.43.0
  - @memberjunction/cli-core@5.43.0
  - @memberjunction/ai-provider-bundle@5.43.0
  - @memberjunction/sql-parser@5.43.0
  - @memberjunction/config@5.43.0

## 5.42.0

### Minor Changes

- 2f225e4: CodeGen + SS→PG converter type-correctness on PostgreSQL:
  - **codegen-lib / core / actions-base**: core + codegen type correctness on PostgreSQL, plus a
    PG-only migration repairing TypeScript that the SS→PG baseline conversion corrupted in
    GeneratedCode rows. _(migration → minor)_
  - **sql-converter**: never quote identifiers inside string literals during SS→PG conversion. _(code → patch)_

- b7092ca: PostgreSQL runtime correctness, found during fresh-DB PG end-to-end testing:
  - **codegen-lib**: clean MJAPI engine load on PostgreSQL — `AutoUpdatePath` written as a
    dialect-correct boolean literal, plus a PG-only migration removing orphan related-entity-name
    virtual EntityField rows whose column the generated PG base view never emits (these crashed
    EntityActionEngine / AI Credential Bindings / Scheduling with `column "..." does not exist`).
  - **open-app-engine**: app uninstall now deletes all FK-dependent metadata (Entity Field Values,
    Entity Settings) in dependency order and reports a real failure instead of swallowing errors
    into a false "success".
  - **postgresql-dataprovider**: dialect-correct per-field entity-search predicate (no `N'...'`
    literal prefix, no `ESCAPE` clause) — fixes `syntax error at or near "ESCAPE"` on live search.

### Patch Changes

- ded7a20: Install-pipeline + codegen-lib bug fixes surfaced during E2E testing.

  **Installer (`@memberjunction/installer`):**
  - **ConfigurePhase** — checkpoint resume no longer corrupts `.env` on restart. The resume path now reads-then-merges instead of re-writing empty defaults, so a partially-completed install can pick up where it left off without losing user-entered credentials.
  - **ConfigurePhase** — `syncEnvFieldsFromRoot()` now propagates `PG_HOST` / `PG_PORT` / `PG_DATABASE` / `PG_USERNAME` / `PG_PASSWORD` in addition to the SQL-Server-style `DB_*` keys, so a PostgreSQL install whose root `.env` uses PG-prefixed env vars keeps the MJAPI `.env` in sync on re-run.
  - **ConfigurePhase / DependencyPhase** — `tagToNpmVersion()` does strict semver validation and falls back to `latest` for non-semver tags, so branch refs like `feature/some-branch` no longer get passed to `npm install --tag` (npm interprets those as GitHub shorthand and ssh-clones).
  - **DatabaseProvisionPhase** — `mj-db-setup.sql` skips `CREATE LOGIN`, `CREATE USER`, `ALTER ROLE`, and `GRANT EXECUTE` when the configured DB user is a SQL Server built-in sysadmin (`sa`). `isBuiltInSysadmin()` guard added with 5 unit tests.
  - **MigratePhase** — migration timeout is now configurable via the `MJ_INSTALL_MIGRATE_TIMEOUT_MIN` env var, with an accurate error message on timeout.
  - **PreflightPhase + DatabaseProvisionPhase** — both phases now honor the actual `.env` target path during connectivity preflight, reading `PG_HOST` / `PG_PORT` first then falling back to `DB_HOST` / `DB_PORT`. Matches `codegen-lib`'s `DEFAULT_CODEGEN_CONFIG` precedence so a PG `.env` doesn't yield a false-negative "missing credentials" warning.
  - **models/InstallConfig** — accept user-facing `AuthProviderValues` key shapes (`ClientID` / `TenantID` for entra, `Domain` / `ClientID` for auth0) and add a legacy-alias compat layer so existing camelCase `install.config.json` files (`dbUrl` / `codeGenLogin` / `msalWebClientId` / etc.) keep working alongside the new PascalCase shape.

  **CodeGen-lib (`@memberjunction/codegen-lib`):**
  - **`Config/db-connection.ts`** — mssql config is now built lazily inside `MSSQLConnection()` instead of destructured at module load. The previous behavior captured empty defaults before `initializeConfig()` populated them, producing `"config.server property is required"` at codegen time. The exported mutable `sqlConfig` `let` was refactored into a `getSqlConfig()` accessor function (no exposed mutable storage). JSDoc explicitly clarifies the file is SQL-Server-only.
  - **`Config/config.ts`** — schema-validation failures in `initializeConfig()` now surface via `LogError`. A visible error beats a silent empty `configInfo` plus a downstream `"config.server"` crash.
  - **`runCodeGen.ts`** — single consumer updated to use the new `getSqlConfig()` accessor instead of importing `sqlConfig` directly.

- 6ac8ca4: feat(integration): v2 integration framework + unified connector set (GrowthZone, OpenWater, ORCID, PropFuel, Path LMS)

  Consolidated integration-v2 work — framework hardening + five connectors — proven end-to-end via the
  GraphQL stand-up path (clean DB, CreateConnection → ApplyAll → StartSync) on SQL Server.

  **Integration core (`integration-engine`, `integration-engine-base`, `integration-schema-builder`):**
  - Deterministic §4 content-hash identity stamp for keyless rows (stable storage key + idempotent re-sync).
  - Door-before-child dependency ordering derived from soft-FK `parentObjectName`/`ReferencedType` — children
    land in one pass (no ZERO_PARENTS, no second-sync self-heal).
  - Adaptive rate-limit hooks (`RateLimitAcquire`/`Report`/`MaxConcurrency`) on `FetchContext`.
  - Shared `auth-helpers` (`OAuth2TokenManager`); `KeySerialization`/`RecordFlatten` committed (were
    imported-but-untracked — fresh clones could not build); `IntegrationEngineBase.SeedForTesting` for
    offline replay harnesses.

  **Schema correctness + sizing (`integration-engine`, `integration-schema-builder`):**
  - `json`/`text`/`array`/`object` and unsized strings map to `NVARCHAR(MAX)`/unbounded text instead of
    being collapsed to `nvarchar(255)` — a nested-array JSON or long field routinely exceeds 255 and was
    dropped at sync time (OpenWater `Program.rounds` went from **0** rows to all of them). Bounded scalar
    strings keep a small, space-efficient size (255 floor; declared length + headroom when the source
    reports one; PK strings capped at the dialect index-key limit). Soft-PK columns are emitted nullable.
  - String-overflow is **skip-and-surface** (`STRING_OVERFLOW_SKIPPED` SyncWarning via the new
    `StringOverflowError`), not truncate or fail-the-batch.
  - **Active-only materialization (phantom-skip):** `buildSourceSchemaFromPersistedRows` materializes only
    `Status='Active'` objects/fields — no empty phantom tables, no wasted per-entity CodeGen/advancedGen cost.

  **StartSync honesty (`server`):**
  - `IntegrationStartSync` no longer returns optimistic `{Success:true, RunID:null}` for fast/no-op syncs;
    it resolves the run by recency over a bounded poll (real `RunID`), and returns `Success:false` with a
    message when no run record appears.

  **Soft-PK config cache (`codegen-lib`):**
  - `RunInProcess` invalidates `ManageMetadataBase`'s soft-PK/FK config cache per in-process run — the
    path-keyed cache went stale in the long-lived MJAPI RSU CodeGen path ("No primary key found" → entity
    never created → 0 rows synced until restart). Deterministic; the CLI `Run()` path is unchanged.

  **Unified connector set (`integration-connectors`):**
  - **GrowthZone** — OAuth2, 38 objects, idempotency + probe-amended pagination metadata.
  - **OpenWater** — 25 objects, OpenAPI-complete.
  - **ORCID** — 12 per-record objects, public-API live-verified.
  - **PropFuel** — file-feed slice (rich REST API documented out-of-scope).
  - **Path LMS (Blue Sky eLearn)** — GraphQL Reporting API, pull-only; GraphQL over `/graphql`, two-step
    app-credential → bearer auth; credential-free discovery from the public SpectaQL schema (84 record
    types / 1175 fields); per-object `AccessPath` walks the 16 GraphQL query doors to leaf records;
    content-hash idempotency.
  - All five validated under the v2 architecture (RealityProbe / completeness-diff / T12 idempotency).

  **Migration + metadata (additive schema → minor):** ships forward migration(s) + integration metadata
  seeds; additive only — no column drops, narrowing, renames, or new required params — backward-compatible
  **minor** per the publish-then-no-breaking-changes policy.

- 34152e1: Pluggable mj CLI with AI agent and automation friendly output: new cli-core package (BaseCLIPlugin + runtime host), json formatting for machine readable output and two tier progressive disclosure. with per-command runtime/timeout hints, and a fix for sync/push/pull hanging on DB-pool teardown after emitting results
- Updated dependencies [256ab06]
- Updated dependencies [c871a4d]
- Updated dependencies [9b9b484]
- Updated dependencies [d185a5c]
- Updated dependencies [e7c2437]
- Updated dependencies [37c73f6]
- Updated dependencies [0c6bf61]
- Updated dependencies [5ada858]
- Updated dependencies [2f225e4]
- Updated dependencies [b7092ca]
- Updated dependencies [6d970cd]
- Updated dependencies [0fa3cbc]
- Updated dependencies [da5a3dd]
- Updated dependencies [34152e1]
  - @memberjunction/ai-core-plus@5.42.0
  - @memberjunction/ai-prompts@5.42.0
  - @memberjunction/core@5.42.0
  - @memberjunction/generic-database-provider@5.42.0
  - @memberjunction/server-bootstrap-lite@5.42.0
  - @memberjunction/actions@5.42.0
  - @memberjunction/aiengine@5.42.0
  - @memberjunction/sqlserver-dataprovider@5.42.0
  - @memberjunction/actions-base@5.42.0
  - @memberjunction/postgresql-dataprovider@5.42.0
  - @memberjunction/core-entities@5.42.0
  - @memberjunction/global@5.42.0
  - @memberjunction/core-entities-server@5.42.0
  - @memberjunction/cli-core@5.42.0
  - @memberjunction/ai@5.42.0
  - @memberjunction/ai-provider-bundle@5.42.0
  - @memberjunction/config@5.42.0
  - @memberjunction/sql-dialect@5.42.0
  - @memberjunction/sql-parser@5.42.0

## 5.41.0

### Minor Changes

- cd6c5f0: Realtime AI Agents wave 3: consolidated v5.41 migration (sessions, channels, co-agent schema) with the AIAgentCoAgent affinity registry replacing AIAgentPairedAgent — typed relationship vocabulary (CoAgent implemented; Peer/Delegate/Fallback/Reviewer/Observer reserved), type-level co-agent defaults as junction rows (removing the only FK cycle in core MJ), and the full code sweep (engine cache, resolver resolution chain, server-side invariants, client pairing reads, regenerated manifests). Realtime UX: progressive-disclosure voice console with persisted captions preference, user-owned composer and tabs toggles, audio-reactive visuals; whiteboard pages/multi-select and review-persistence fixes. Gemini Live triggering turns ride realtime text so widget clicks/typed input/narration speak immediately on native-audio models. CodeGen: single-winner IsNameField enforcement with eligibility guardrail fixes, SCC-based cycle diagnostics, and clean-database bootstrap robustness (conditional engine registry datasets).

### Patch Changes

- a69b0fa: Fix CodeGen SP generation for PK-only entities, fix mj sync push exit code on failure, and use GetSystemUser for API Key scope checks
- Updated dependencies [8fd6f59]
- Updated dependencies [1e81848]
- Updated dependencies [2e48d1a]
- Updated dependencies [84089ae]
- Updated dependencies [cd6c5f0]
- Updated dependencies [8c8b658]
- Updated dependencies [659ee5b]
- Updated dependencies [cc604aa]
- Updated dependencies [15b743b]
- Updated dependencies [a5f5472]
- Updated dependencies [ddaa30e]
- Updated dependencies [1568bae]
- Updated dependencies [4b3fb9d]
  - @memberjunction/core@5.41.0
  - @memberjunction/core-entities@5.41.0
  - @memberjunction/core-entities-server@5.41.0
  - @memberjunction/ai@5.41.0
  - @memberjunction/aiengine@5.41.0
  - @memberjunction/server-bootstrap-lite@5.41.0
  - @memberjunction/generic-database-provider@5.41.0
  - @memberjunction/ai-core-plus@5.41.0
  - @memberjunction/ai-provider-bundle@5.41.0
  - @memberjunction/ai-prompts@5.41.0
  - @memberjunction/actions-base@5.41.0
  - @memberjunction/actions@5.41.0
  - @memberjunction/postgresql-dataprovider@5.41.0
  - @memberjunction/sqlserver-dataprovider@5.41.0
  - @memberjunction/config@5.41.0
  - @memberjunction/global@5.41.0
  - @memberjunction/sql-dialect@5.41.0
  - @memberjunction/sql-parser@5.41.0

## 5.40.2

### Patch Changes

- Updated dependencies [da2ee38]
  - @memberjunction/core-entities-server@5.40.2
  - @memberjunction/sqlserver-dataprovider@5.40.2
  - @memberjunction/server-bootstrap-lite@5.40.2
  - @memberjunction/ai@5.40.2
  - @memberjunction/ai-core-plus@5.40.2
  - @memberjunction/aiengine@5.40.2
  - @memberjunction/ai-prompts@5.40.2
  - @memberjunction/ai-provider-bundle@5.40.2
  - @memberjunction/actions-base@5.40.2
  - @memberjunction/actions@5.40.2
  - @memberjunction/config@5.40.2
  - @memberjunction/generic-database-provider@5.40.2
  - @memberjunction/core@5.40.2
  - @memberjunction/core-entities@5.40.2
  - @memberjunction/global@5.40.2
  - @memberjunction/postgresql-dataprovider@5.40.2
  - @memberjunction/sql-dialect@5.40.2
  - @memberjunction/sql-parser@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/ai-core-plus@5.40.1
  - @memberjunction/aiengine@5.40.1
  - @memberjunction/ai-prompts@5.40.1
  - @memberjunction/actions-base@5.40.1
  - @memberjunction/actions@5.40.1
  - @memberjunction/generic-database-provider@5.40.1
  - @memberjunction/core-entities@5.40.1
  - @memberjunction/core-entities-server@5.40.1
  - @memberjunction/postgresql-dataprovider@5.40.1
  - @memberjunction/sqlserver-dataprovider@5.40.1
  - @memberjunction/server-bootstrap-lite@5.40.1
  - @memberjunction/ai-provider-bundle@5.40.1
  - @memberjunction/ai@5.40.1
  - @memberjunction/config@5.40.1
  - @memberjunction/global@5.40.1
  - @memberjunction/sql-dialect@5.40.1
  - @memberjunction/sql-parser@5.40.1

## 5.40.0

### Patch Changes

- 804f9f6: Security audit fixes: parameterize SQL queries in GraphQL resolvers to prevent injection, validate entity read permissions on query execution, centralize permission logic in UserCanRun with recursive dependency checks, and fix UUID/multi-provider compliance violations.
- Updated dependencies [804f9f6]
- Updated dependencies [73bb233]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
  - @memberjunction/core@5.40.0
  - @memberjunction/core-entities@5.40.0
  - @memberjunction/generic-database-provider@5.40.0
  - @memberjunction/sqlserver-dataprovider@5.40.0
  - @memberjunction/server-bootstrap-lite@5.40.0
  - @memberjunction/ai-core-plus@5.40.0
  - @memberjunction/aiengine@5.40.0
  - @memberjunction/ai-prompts@5.40.0
  - @memberjunction/actions-base@5.40.0
  - @memberjunction/actions@5.40.0
  - @memberjunction/core-entities-server@5.40.0
  - @memberjunction/postgresql-dataprovider@5.40.0
  - @memberjunction/ai-provider-bundle@5.40.0
  - @memberjunction/ai@5.40.0
  - @memberjunction/config@5.40.0
  - @memberjunction/global@5.40.0
  - @memberjunction/sql-dialect@5.40.0
  - @memberjunction/sql-parser@5.40.0

## 5.39.0

### Patch Changes

- db4addf: feat(integration): Integration Framework Expansion — schema + metadata-driven CRUD base class, generated layer, cross-dialect hardening, and field-mapping cache

  End-to-end increment expanding the integration framework: new per-operation write metadata on the schema, a generic metadata-driven CRUD base class, the regenerated entity/GraphQL/form layers that expose it, plus the cross-dialect (PostgreSQL + SQL Server) bug fixes and a field-mapping performance cache found while proving it live.

  **Schema (v5.39.x migration)**
  - `IntegrationObject`: explicit per-operation write columns — `CreateAPIPath`/`Method`/`BodyShape`/`BodyKey`/`IDLocation`, `UpdateAPIPath`/`Method`/`BodyShape`/`BodyKey`/`IDLocation`, `DeleteAPIPath`/`DeleteIDLocation`. The legacy `WriteAPIPath`/`WriteMethod` are kept one release as deprecated aliases.
  - `IntegrationObject`: `IncrementalWatermarkField` — vendor cursor/timestamp field name driving the incremental sync filter.
  - `IntegrationObject` + `IntegrationObjectField`: `MetadataSource` enum `{Declared, Discovered, Custom}` — provenance for merge precedence in `IntegrationSchemaSync`.

  All schema changes are additive (new nullable fields + a new enum field) — no existing field is removed, renamed, or narrowed — so the bumps are **minor**.

  **Engine / base class (`@memberjunction/integration-engine`)**
  - `ExternalFieldSchema`: add `IsPrimaryKey` (distinct from `IsUniqueKey`). Fixes an `IntrospectSchema` bug where `IsPrimaryKey` was incorrectly mapped from `IsUniqueKey` — an object can have multiple unique fields but only one primary key.
  - `BaseRESTIntegrationConnector`: new `TransformRecord` hook — optional per-record customization seam between `NormalizeResponse` and `ToExternalRecord` (default identity); override for vendor-specific record-level shape changes.
  - `BaseRESTIntegrationConnector`: generic metadata-driven CRUD — `CreateRecord`/`UpdateRecord`/`DeleteRecord`/`GetRecord` read the per-operation columns and execute generically. Concrete connectors override only when an API is genuinely idiosyncratic. Replaces the hand-rolled write logic previously duplicated across every concrete connector.
  - `FieldMappingEngine`: cache compiled `custom`-transform expressions instead of recompiling `new Function` once per field per record. A batch of N records sharing an expression compiles it once and executes the cached function N times, dropping per-record cost from `O(compile + execute)` to `O(execute)`. The cache stores a typed `CompiledExpression = (value, fields) => unknown` (no weak typing), caches compile failures too (a malformed expression is compiled once and the resulting `Error` re-thrown from cache per record, leaving `OnError` `Fail`/`Null`/`Skip` semantics unchanged), and is bounded by `MJLruCache` (1000-entry default) since the owning `IntegrationEngine` is a process-lifetime singleton.

  **Generated layer (CodeGen for the v5.39.x migration)**
  - `@memberjunction/core-entities` — `IntegrationObjectEntity` / `IntegrationObjectFieldEntity` gain strongly-typed accessors for the per-operation write columns, `IncrementalWatermarkField`, and the `MetadataSource` enum (`'Declared' | 'Discovered' | 'Custom'`).
  - `@memberjunction/server` — regenerated resolvers / GraphQL types expose the new fields.
  - `@memberjunction/ng-core-entity-forms` — regenerated `MJ: Integration Objects` / `MJ: Integration Object Fields` forms render the new fields.

  **Cross-dialect hardening (PostgreSQL + SQL Server)**

  Bugs found and fixed while proving the framework end-to-end on both dialects with live generated actions:
  - `@memberjunction/codegen-lib` — PostgreSQL CRUD generation emitted the primary-key column twice for composite-PK entities, so association/junction tables never synced on PG; `PostgreSQLCodeGenProvider` now treats a multi-column PK as strategy-handled. Soft-PK/FK application uses dialect-aware identifier quoting and boolean literals (`this.dialect.QuoteIdentifier` / `BooleanLiteral`) so the pass runs correctly on PostgreSQL.
  - `@memberjunction/server` — wired the PostgreSQL branch of the in-process CodeGen runner (`RuntimeSchemaManager.SetCodeGenRunner`) that previously existed only for SQL Server, so runtime schema sync no longer falls back to a hang-prone child process on PG. `IntegrationDiscoveryResolver` entity/field-map creation is now create-or-reuse (idempotent on re-apply), and its idempotency + operational list reads use `BypassCache` so create-vs-update decisions read committed state.
  - `@memberjunction/integration-engine` — `MatchEngine.FindRecordMapEntry` and the bulk record-map load now read committed state (`BypassCache`), fixing duplicate-create after a direct-DB change; watermark save/load is idempotent to avoid a transaction-abort on retry. `LoadRunConfiguration` and every remaining operational decision-read — the upsert-by-identity record-map lookup, field-maps, the full-vs-incremental gate, write-back external-id lookup, orphan-sweep, and orphaned-run resume — now also `BypassCache`. This closes a Postgres-only gap where a freshly-toggled entity-map `Configuration` (e.g. enabling partition/Merkle reconcile) was read stale → the ChangeToken rollup was silently never written on PG, and removes the broader read-stale-then-decide bug class so the read-your-own-writes pipeline always decides from committed state on both dialects.
  - `@memberjunction/core-actions` — the generated integration-action executor used stale entity names (`'Integrations'`, `'Company Integrations'`); corrected to `'MJ: Integrations'` / `'MJ: Company Integrations'` so `List`/`Get` invoke successfully.
  - `@memberjunction/core-entities-server` — declares its previously-undeclared `@memberjunction/integration-pk-classifier` dependency (used by the server-side LLM PK-detection callback), fixing the missing-dependency check; covers the integration server-entity behavior (`MJCompanyIntegrationEntityServer`, `IntegrationLLMPKCallback`).
  - Multi-provider safety — the post-pipeline metadata `Refresh()` calls in `IntegrationDiscoveryResolver` and `MJCompanyIntegrationEntityServer` now refresh the request's own provider (`provider ?? new Metadata()`) instead of the global default, satisfying the `MultiProviderCompliance` gate and refreshing the correct cache under a non-default provider.
  - Dialect layer (`@memberjunction/sql-dialect`) — statement splitting for runtime schema migrations is now a dialect concern: `SplitStatements` (naive `;`-split on the base, dollar-quote-aware override on PostgreSQL so `DO $$…$$` blocks stay intact) instead of living in the schema-engine runtime.

- Updated dependencies [26761b8]
- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [7dfacc7]
- Updated dependencies [eaee99f]
- Updated dependencies [2d1b4e1]
- Updated dependencies [3c53858]
- Updated dependencies [d1cc0ad]
- Updated dependencies [db4addf]
- Updated dependencies [8c39dd9]
- Updated dependencies [0f9acba]
- Updated dependencies [ae74fd5]
- Updated dependencies [a2aecc7]
- Updated dependencies [1b0f355]
- Updated dependencies [9bc2916]
- Updated dependencies [34fe6d1]
- Updated dependencies [a101a34]
  - @memberjunction/actions@5.39.0
  - @memberjunction/core@5.39.0
  - @memberjunction/postgresql-dataprovider@5.39.0
  - @memberjunction/sqlserver-dataprovider@5.39.0
  - @memberjunction/server-bootstrap-lite@5.39.0
  - @memberjunction/generic-database-provider@5.39.0
  - @memberjunction/ai-core-plus@5.39.0
  - @memberjunction/core-entities@5.39.0
  - @memberjunction/core-entities-server@5.39.0
  - @memberjunction/ai-prompts@5.39.0
  - @memberjunction/global@5.39.0
  - @memberjunction/ai@5.39.0
  - @memberjunction/aiengine@5.39.0
  - @memberjunction/actions-base@5.39.0
  - @memberjunction/ai-provider-bundle@5.39.0
  - @memberjunction/config@5.39.0
  - @memberjunction/sql-dialect@5.39.0
  - @memberjunction/sql-parser@5.39.0

## 5.38.0

### Patch Changes

- 6a3ac36: Fix AllowUpdateAPI clearing when EntityField transitions to virtual, use subqueries for organic key INSERTs for portable SQL, prevent permanent engine failure when MJAPI is temporarily unavailable, and centralize RLS exemption check in GetUserRowLevelSecurityWhereClause
- 3d739a3: refactor(sql-parser): instance-based parser with dialect adapters, parse-preprocessing, instance-based count SQL, and a render-pipeline write-statement guard
  - **`SQLParser` is now instance-based** (`new SQLParser(sql, dialect)`). AST inspection/mutation (`IsValid`, `StatementKind`, `HasWriteStatement`, `OuterCap`, `SetOuterCap`, `ClearOuterCap`, `ClearOrderBy`, `ToSQL`) and extraction (`ExtractCTEs`, `ExtractTableRefs`, `ExtractColumnRefs`, `ExtractSelectColumns`) are instance members; pure string/token utilities (`ParseSQL`, `SqlifyAST`, `StripComments`, `Tokenize`, `Analyze`, `HasUnwrappableTrailingClause`, `HasStackedStatements`, the MJ-template helpers, …) remain static.
  - **Dialect-neutral row caps via an internal `ASTDialectAdapter`** (keyed by `ParserDialect`). The exported `SQLOuterCap` (with its `kind: 'top' | 'limit'`) is replaced by `RowCapInfo` with an explicit `form: 'numeric' | 'percent' | 'opaque'` discriminant. The `isSQLServerDialect()` quote-probe and the `dialect.PlatformKey === 'sqlserver'` branch in the row-cap path are gone (`outerWrap` now uses `dialect.LimitClause()`).
  - **Parse-preprocessing fallback** in the constructor: on a direct-parse failure it aliases bracket-quoted identifiers with parser-defeating characters (`[Active People]`, `[my-cte]`) and splits a trailing `OPTION (...)` clause, then restores both on `ToSQL`. This lets Skip-style CTE queries and `OPTION` queries reach the precise AST row-cap path (`TOP N` / `LIMIT N`) instead of the OFFSET/FETCH or outer-wrap fallback.
  - **Instance-based count SQL**: `QueryPagingEngine`'s count builder is unified onto the instance API (`ExtractCTEs` + `ClearOuterCap` + `ClearOrderBy` + `ToSQL`), removing the last `as unknown as Record<string, unknown>` cast and raw AST field pokes from the engine. The count now strips the outer cap on **both** dialects, so a paged query's `COUNT(*)` reflects the full set — fixing a PostgreSQL inconsistency where an explicit `LIMIT` previously yielded a capped count (SQL Server already stripped `TOP`).
  - **Render-pipeline safety guard** (`RenderPipeline.Run`): a rendered query must be a single read statement, enforced by two complementary checks. (1) `SQLParser.HasWriteStatement` (AST) rejects a write _type_ anywhere — DML (INSERT/UPDATE/DELETE/MERGE/REPLACE), DDL (DROP/CREATE/ALTER/TRUNCATE/RENAME), or EXEC/CALL/GRANT/REVOKE/USE — catching single writes and parseable stacked writes (`SELECT 1; DROP TABLE x`). (2) `SQLParser.HasStackedStatements` (token scan) rejects any internal statement-separating `;`, catching stacked payloads that don't parse (`SELECT 1; EXEC xp_cmdshell '…'`, `SELECT 1; WAITFOR DELAY '…'`) — the class an AST scan misses because the whole string fails to parse. Both are precise: the `REPLACE()` string function and parenthesized SELECTs pass, and a single trailing `;` is fine; only genuine multi-statement inputs (including `SET` / `DECLARE` prefixes) are rejected. (The broad dangerous-keyword scan stays on the ad-hoc execution path, where input is untrusted free text.)
  - **`SQLExpressionValidator`**: `FOR` is now allowed in `full_query` context so `FOR JSON` / `FOR XML` queries aren't wrongly rejected (`FOR UPDATE` remains blocked via the independent `UPDATE` keyword).

  No behavior change for already-valid read queries; preprocessing only widens AST coverage, the count fix only affects paged queries that carried an explicit cap, and the guard only rejects writes/stacked statements. All consumers (`queryPagingEngine`, `queryCompositionEngine`, `query-extraction`, `manage-metadata`, `structuralParser`) migrated to the instance API.

- Updated dependencies [6b6c321]
- Updated dependencies [4ee0b06]
- Updated dependencies [30f598d]
- Updated dependencies [748b2e7]
- Updated dependencies [ce7d2f5]
- Updated dependencies [275afda]
- Updated dependencies [8bd97f3]
- Updated dependencies [6a3ac36]
- Updated dependencies [c0b40c0]
- Updated dependencies [d5a51b3]
- Updated dependencies [3d739a3]
- Updated dependencies [ebb0e3d]
  - @memberjunction/ai-core-plus@5.38.0
  - @memberjunction/aiengine@5.38.0
  - @memberjunction/core@5.38.0
  - @memberjunction/core-entities@5.38.0
  - @memberjunction/global@5.38.0
  - @memberjunction/generic-database-provider@5.38.0
  - @memberjunction/sql-dialect@5.38.0
  - @memberjunction/sql-parser@5.38.0
  - @memberjunction/core-entities-server@5.38.0
  - @memberjunction/sqlserver-dataprovider@5.38.0
  - @memberjunction/server-bootstrap-lite@5.38.0
  - @memberjunction/ai-prompts@5.38.0
  - @memberjunction/actions-base@5.38.0
  - @memberjunction/actions@5.38.0
  - @memberjunction/postgresql-dataprovider@5.38.0
  - @memberjunction/ai@5.38.0
  - @memberjunction/ai-provider-bundle@5.38.0
  - @memberjunction/config@5.38.0

## 5.37.0

### Minor Changes

- baf3032: Add UNIQUE constraints to 17 pure junction tables in `__mj` so duplicate natural-key pairs fail loudly instead of silently accumulating. `__mj.Entity` has long had `UQ_Entity_Name` protecting its natural key, but the closely-related junction tables (ApplicationEntity, UserApplicationEntity, ActionLibrary, AIAgentArtifactType, AIModelAction, APIKeyApplication, AuthorizationRole, ComponentDependency, ComponentLibraryLink, EmployeeRole, EmployeeSkill, EntityAction, EntityCommunicationMessageType, FileEntityRecordLink, QueryPermission, ActionAuthorization, ActionContext) had no equivalent enforcement — CodeGen's blind `INSERT` paths and other writers could (and did, in production) accumulate semantic duplicates when input gating failed (entity delete/recreate cycles, parallel CodeGen runs, manual bootstrap scripts). Migration assumes the affected tables are free of duplicate `(FK1, FK2)` pairs before running; verified zero dups on the reference environment but databases with pre-existing duplicates must dedup before applying. Tightening change — writes producing duplicates now error rather than silently succeed.

### Patch Changes

- Updated dependencies [464f30c]
- Updated dependencies [22b775f]
- Updated dependencies [1af94d0]
- Updated dependencies [4f15f31]
- Updated dependencies [f5531e0]
  - @memberjunction/server-bootstrap-lite@5.37.0
  - @memberjunction/ai-core-plus@5.37.0
  - @memberjunction/actions@5.37.0
  - @memberjunction/core@5.37.0
  - @memberjunction/core-entities@5.37.0
  - @memberjunction/sql-parser@5.37.0
  - @memberjunction/generic-database-provider@5.37.0
  - @memberjunction/aiengine@5.37.0
  - @memberjunction/ai-prompts@5.37.0
  - @memberjunction/core-entities-server@5.37.0
  - @memberjunction/sqlserver-dataprovider@5.37.0
  - @memberjunction/actions-base@5.37.0
  - @memberjunction/postgresql-dataprovider@5.37.0
  - @memberjunction/ai-provider-bundle@5.37.0
  - @memberjunction/ai@5.37.0
  - @memberjunction/config@5.37.0
  - @memberjunction/global@5.37.0
  - @memberjunction/sql-dialect@5.37.0

## 5.36.0

### Patch Changes

- e215af2: Stop related-entity grid panels in generated forms from fetching data on form open, and decouple panel-height persistence from expansion state.
  - `IsSectionExpanded()` now honors the collapsed default seeded by `initSections()` instead of falling back to the global expanded default, and the entity data grid defers its auto-load decision one microtask so a later `[AllowLoad]="false"` binding is applied before the load check runs.
  - Fixed the underlying bug where persisting a panel's height silently marked the section expanded: a `ResizeObserver` fired on initial measurement and `updateSectionState` merged `DEFAULT_SECTION_STATE` (`isExpanded: true`) into a height-only write, so on the next form open that persisted value won over the seeded collapsed default. `FormSectionState.isExpanded` is now optional (`undefined` = no explicit user choice), `updateSectionState` no longer seeds the default, and the `ResizeObserver` skips its initial fire and only persists while expanded.
  - Related-entity grids now lazy-load via an `IntersectionObserver` in `ExplorerEntityDataGridComponent`: a grid fetches only once its host scrolls into view, so off-screen and collapsed panels never fire a `RunView` on form open.
  - CodeGen now seeds all field panels expanded by default (except System Metadata), with related-entity grids collapsed. **Visible UX change:** generated forms that previously opened with related-entity sections expanded will now show those sections collapsed. Regenerate forms to pick up the new defaults.

- Updated dependencies [1c0fce9]
- Updated dependencies [91036ee]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/server-bootstrap-lite@5.36.0
  - @memberjunction/core-entities@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/ai-core-plus@5.36.0
  - @memberjunction/aiengine@5.36.0
  - @memberjunction/ai-prompts@5.36.0
  - @memberjunction/actions-base@5.36.0
  - @memberjunction/actions@5.36.0
  - @memberjunction/generic-database-provider@5.36.0
  - @memberjunction/core-entities-server@5.36.0
  - @memberjunction/sqlserver-dataprovider@5.36.0
  - @memberjunction/postgresql-dataprovider@5.36.0
  - @memberjunction/ai-provider-bundle@5.36.0
  - @memberjunction/ai@5.36.0
  - @memberjunction/config@5.36.0
  - @memberjunction/global@5.36.0
  - @memberjunction/sql-dialect@5.36.0
  - @memberjunction/sql-parser@5.36.0

## 5.35.0

### Patch Changes

- 207cba4: Scope the Developer delete-permission grant migration to the `__mj` schema so it never touches customer-defined schemas, and flip CodeGen's default `CanDelete` for the Developer role to `true` so newly registered entities ship with the Developer role's full CRUD permissions.
- ac4b9a5: **Multi-tenant switching** (`@memberjunction/global`, `@memberjunction/ng-explorer-core`): Add `TenantChanged` event type to `MJEventType`. Add `clearCacheByPredicate()` on `ComponentCacheManager` for selective tenant-scoped cache clearing. Add `ClearComponentCache()` and `ReloadAllTabs()` on `TabContainerComponent` — destroys cached components and reloads the active tab immediately (inactive tabs reload lazily). Shell subscribes to `TenantChanged` with two-phase protocol: `TenantChanging` shows the loading screen, `TenantChanged` reloads tabs and hides it. Loading screen CSS made `position: fixed` with `z-index: 99999` to fully cover viewport during switches.

  **Open App fixes** (`@memberjunction/open-app-engine`): Make `mj app upgrade` idempotent when already at target version. Allow mixed-case schema names in Open App manifest validation.

  **CodeGen fix** (`@memberjunction/codegen-lib`): Emit `override` modifier on generated `Save()` method to satisfy strict TypeScript when entity subclasses override the base `Save()`.

  **AI Agents dashboard** (`@memberjunction/ng-dashboards`): Fix category filter not filtering results, make category filter extraction defensive, fix Reset Filters button. Rename Actions `ExecutionMonitoringComponent` to avoid name collision with dashboards package.

  **Scheduling** (`@memberjunction/server`): Warn loudly when a scheduled job is configured to run more often than every 5 minutes.

  **Palette** (`@memberjunction/ng-ui-components`): Add ARIA labels to icon-only buttons in dialogs and slides for accessibility compliance.

- Updated dependencies [6fa8e13]
- Updated dependencies [31f2a7f]
- Updated dependencies [c1f1cad]
- Updated dependencies [6f083dd]
- Updated dependencies [32c4a02]
- Updated dependencies [9580189]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
- Updated dependencies [ac4b9a5]
  - @memberjunction/core@5.35.0
  - @memberjunction/core-entities@5.35.0
  - @memberjunction/server-bootstrap-lite@5.35.0
  - @memberjunction/generic-database-provider@5.35.0
  - @memberjunction/ai-core-plus@5.35.0
  - @memberjunction/ai-prompts@5.35.0
  - @memberjunction/core-entities-server@5.35.0
  - @memberjunction/postgresql-dataprovider@5.35.0
  - @memberjunction/sqlserver-dataprovider@5.35.0
  - @memberjunction/global@5.35.0
  - @memberjunction/aiengine@5.35.0
  - @memberjunction/actions-base@5.35.0
  - @memberjunction/actions@5.35.0
  - @memberjunction/ai-provider-bundle@5.35.0
  - @memberjunction/ai@5.35.0
  - @memberjunction/config@5.35.0
  - @memberjunction/sql-dialect@5.35.0
  - @memberjunction/sql-parser@5.35.0

## 5.34.1

### Patch Changes

- 16e799c: no migration/metadata
- Updated dependencies [3a35358]
- Updated dependencies [5abf790]
  - @memberjunction/core@5.34.1
  - @memberjunction/generic-database-provider@5.34.1
  - @memberjunction/ai-core-plus@5.34.1
  - @memberjunction/aiengine@5.34.1
  - @memberjunction/ai-prompts@5.34.1
  - @memberjunction/actions-base@5.34.1
  - @memberjunction/actions@5.34.1
  - @memberjunction/core-entities@5.34.1
  - @memberjunction/core-entities-server@5.34.1
  - @memberjunction/postgresql-dataprovider@5.34.1
  - @memberjunction/sqlserver-dataprovider@5.34.1
  - @memberjunction/server-bootstrap-lite@5.34.1
  - @memberjunction/ai-provider-bundle@5.34.1
  - @memberjunction/ai@5.34.1
  - @memberjunction/config@5.34.1
  - @memberjunction/global@5.34.1
  - @memberjunction/sql-dialect@5.34.1
  - @memberjunction/sql-parser@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- 003317f: Add `EntityField.IsComputed` flag to distinguish SQL Server computed columns and PostgreSQL generated columns from view-only virtual columns. Both flavors continue to be flagged `IsVirtual = 1`, so every existing IsVirtual consumer (sproc generation, GraphQL input types, IS-A inheritance, RLS, form generation) is unchanged. The new flag refines base-view JOIN-target selection in CodeGen — when an FK's related Name Field is `IsComputed = 1`, the generated view joins to the related entity's base table instead of its view, avoiding unnecessary view materialization and unblocking self-referencing FKs whose Name Field is computed. Includes the SQL Server migration that adds the column, extends the `vwSQLColumnsAndEntityFields` metadata view, and updates `spUpdateExistingEntityFieldsFromSchema` to sync the flag from the catalog. The CodeGenLib PostgreSQL provider's pending-fields query already projects `IsComputed`; the corresponding PG view + sproc updates and the PG migration counterpart are produced by the version build / release pipeline (SQLConverter + pg-migrate skill) and are not included here. After deploying, run CodeGen once to repopulate `IsComputed` and regenerate base views that depend on entities with computed Name Fields.
- 5d6110f: Fix `generateInsertFieldString` silently dropping primary-key columns from generated `spCreate` statements for tables with composite primary keys or single non-UUID primary keys (e.g. string `Code` keys). The metadata discovery query hardcodes `AllowUpdateAPI=0` for every PK column — semantically correct for UPDATE (PKs aren't updatable via the API) but the CREATE-side filter was reading the same flag to decide what goes into the INSERT, which incorrectly stripped PKs the caller is _required_ to supply on create. Added an `isCallerSuppliedPK` exception that keeps PK columns in the INSERT when they're neither auto-generated (no IDENTITY, no UUID-with-default) nor explicitly excluded via `excludePrimaryKey=true`. The four other skip clauses (`excludePrimaryKey`, `autoGeneratedPrimaryKey`, `IsVirtual`, `AutoIncrement`) are unchanged — IDENTITY and UUID-with-default PKs are still stripped via their own dedicated clauses, and non-PK `AllowUpdateAPI=false` columns (audit timestamps, etc.) are still stripped because the new exception only fires when `IsPrimaryKey=true`. The `AllowUpdateAPI=0` metadata flag is left untouched — it correctly encodes "no API updates" for the UPDATE-side codegen. Five regression tests added covering composite PK, single non-UUID PK, and three canaries (IDENTITY PK omission, UUID-with-default PK omission, non-PK audit-column omission).
- 0caffca: Emit `override` modifier on CodeGen-generated `Delete()`. Consumers compiling with `noImplicitOverride: true` were hitting TS4114. Compile-time-only; no runtime change. Fixes #2588
- 1b258e6: Don't append ';' to logged SQL ending with a T-SQL 'GO' batch separator — 'GO;' is invalid in SSMS/sqlcmd.
- 6d8ee1a: no migration
- Updated dependencies [4b8d9ed]
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [0caffca]
- Updated dependencies [cfffb6d]
- Updated dependencies [e999e0d]
- Updated dependencies [389d356]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [72cb92e]
  - @memberjunction/core-entities-server@5.34.0
  - @memberjunction/ai-core-plus@5.34.0
  - @memberjunction/aiengine@5.34.0
  - @memberjunction/ai-prompts@5.34.0
  - @memberjunction/ai-provider-bundle@5.34.0
  - @memberjunction/actions-base@5.34.0
  - @memberjunction/actions@5.34.0
  - @memberjunction/config@5.34.0
  - @memberjunction/generic-database-provider@5.34.0
  - @memberjunction/postgresql-dataprovider@5.34.0
  - @memberjunction/sql-dialect@5.34.0
  - @memberjunction/sql-parser@5.34.0
  - @memberjunction/sqlserver-dataprovider@5.34.0
  - @memberjunction/server-bootstrap-lite@5.34.0
  - @memberjunction/core@5.34.0
  - @memberjunction/core-entities@5.34.0
  - @memberjunction/global@5.34.0
  - @memberjunction/ai@5.34.0

## 5.33.0

### Minor Changes

- 5cc5326: PostgreSQL end-to-end support — first MJ release where a fresh PG database can be migrated, codegen'd against, signed into, and synced from `mj sync push` without manual intervention. Plus a structural cleanup pass over how the stack handles the database-platform vocabulary and dialect-aware SQL.

  ### PG fresh-install path
  - **`@memberjunction/postgresql-dataprovider`** — replaces the `Nested transactions are not yet supported` throw with full SAVEPOINT-based nesting (mirrors SQL Server's depth/savepoint model). Adds the missing `ValidateDeleteResult` override that the Phase-2 Save/Delete refactor introduced for SS but skipped for PG, so `BaseEntity.Delete()` correctly recognizes successful deletes on PG. RDS-compatible startup wrapper (no `pg_catalog` writes, rejected by managed PG). Per-connection transaction mutex prevents interleaved BEGIN on shared connections during `mj sync` fan-out.
  - **`@memberjunction/sql-converter`** — new `ConditionalDDLRule` handlers for SS-only patterns that previously survived into PG output untranslated: `IF NOT EXISTS (sys.schemas …) EXEC('CREATE SCHEMA [X]')` → `CREATE SCHEMA IF NOT EXISTS "X"`, and `sp_addextendedproperty` schema descriptions → `COMMENT ON SCHEMA "X" IS '...'`. Function-output now emits a `DROP FUNCTION IF EXISTS` guard before recreate so re-runs don't trip "function … is not unique." `ADD COLUMN IF NOT EXISTS` for idempotent column-add migrations. `bit`-parameter body coercion + tagged dollar-quoting on `DO` blocks containing nested `$$`.
  - **`@memberjunction/codegen-lib`** — PG `CodeGenProvider` emits `spCreate*` / `spUpdate*` / `spDelete*` matching the SS-ported baseline (was `fn_create_<snake>`). `pgDialect.ParameterRef` produces `p_<flat lowercase>` matching baseline + runtime `buildCRUDParams`. Without these, every `Save()` against PG failed with `function does not exist`. Pre-pass in `spUpdateExistingEntityFieldsFromSchema` reseats stale negative `Sequence` values from prior interrupted runs at the tail of each entity's positive range, eliminating `UQ_EntityField_EntityID_Sequence` collisions on re-runs. PG-output statement termination — `;` after `INSERT`, `ALTER`, etc. so generated `CodeGen_Run_*.pg.sql` replays cleanly.
  - **`@memberjunction/cli`** (`mj migrate`) — fresh-PG-install blockers: now reads `DB_PLATFORM` from env to select dialect (was config-only); auto-defaults `dbPort` to 5432/1433 based on inferred platform; defaults `BaselineVersion` to `'1'` (Skyway sentinel meaning "auto-select highest-versioned `B__` baseline file"). Without these, `mj migrate` against a PG `.env` silently constructed a `SqlServerProvider`.

  ### Single source of truth for database-platform vocabulary

  Addresses code-review feedback that the stack had three parallel definitions of the same concept and a normalizer in the middle "translating" between them.
  - **`@memberjunction/global`** — new canonical `DatabasePlatform` type (`'sqlserver' | 'postgresql'`) and `resolveDbPlatformFromEnv()` helper that reads from `DB_PLATFORM`. STRICT — only the canonical pair is recognized; legacy aliases (`mssql`, `postgres`, `pg`) are no longer honored, and unrecognized non-empty values **throw** rather than silently falling back to `'sqlserver'`. The earlier dev-only `DB_TYPE` env var is no longer consulted.
  - **`@memberjunction/core`** and **`@memberjunction/sql-dialect`** — both packages re-export `DatabasePlatform` from global instead of defining their own copies.
  - **`@memberjunction/codegen-lib`** — config schema drops `dbType` entirely. `dbPlatform` is the only field. The `dbType()` exported helper is renamed to `dbPlatform()`. `normalizeDbPlatformAndType()` and its tests are deleted.
  - **`@memberjunction/cli`** and **`@memberjunction/server`** — drop their local `resolveDbPlatformFromEnv` copies in favor of the global helper. MJServer's `getDbType()` is now a 1-line wrapper.

  ### SQLDialect as the single source of truth for SQL type ↔ category mapping

  Replaces 5+ hand-coded SQL type-name lists scattered across the codebase ("when you see this pattern repeat, alarm bells").
  - **`@memberjunction/sql-dialect`** — each dialect now exposes 11 typed getters listing the SQL type names IT uses for each conceptual category: `BooleanTypeNames`, `StringTypeNames`, `DateTypeNames`, `IntegerTypeNames`, `FloatTypeNames`, `UuidTypeNames`, `BinaryTypeNames`, `JsonTypeNames`, `CurrencyTypeNames`, `IntervalTypeNames`, `NetworkTypeNames`. New `typeClassification.ts` module unions both dialects into cross-platform predicates (`IsBooleanSQLType`, `IsStringSQLType`, …, plus `IsNumericSQLType` aggregate). New `LowerCase(expr)` method on the base dialect (default `LOWER(${expr})`, ANSI-portable) replaces hardcoded `LOWER(...)` strings in callers. New `BooleanParameterType()` returns `'bit'` on SS, `'boolean'` on PG — used by codegen to emit dialect-correct tolerant-SP `_Clear` parameter declarations. Adding a future dialect = implementing the getters; no other site changes.
  - **`@memberjunction/core`** — `DatabaseProviderBase` gains a `Dialect: SQLDialect` getter, lazily resolved from `PlatformKey`. Server-side code can now write `provider.Dialect.BooleanLiteral(true)` etc. without independently importing `GetDialect`. `util.ts` `TypeScriptTypeFromSQLType` and `FormatValueInternal` rewritten over the predicates — ~70 lines of hardcoded switches collapse to ~25 lines of dispatches. New dep on `@memberjunction/sql-dialect`.
  - **`@memberjunction/codegen-lib`** — `getTypeGraphQLFieldString` 50-line switch replaced with predicate dispatch. `createNewUser.ts` boolean filter that previously avoided dialect-specific SQL via client-side `.filter()` post-pass now uses `dialect.BooleanLiteral(true)` and filters server-side.
  - **`@memberjunction/metadata-sync`** — `sync-engine.ts` lookup-filter type detection uses `IsUuidSQLType` / `IsDateSQLType` instead of a hand-maintained `!== 'uuid' && !== 'datetime' && …` chain. `LOWER()` wrapping goes through `dialect.LowerCase()`. `PushService.ts:isTextLikeColumn` is now a one-liner over `IsStringSQLType`. New dep on `@memberjunction/sql-dialect`.
  - **`@memberjunction/server`** — `auth/newUsers.ts` and `resolvers/IntegrationDiscoveryResolver.ts` boolean filters that previously loaded all rows + filtered client-side now run server-side via `provider.Dialect.BooleanLiteral(true)`.
  - **`@memberjunction/core-entities-server`** — `MJApplicationEntityServer.server.ts` IsActive filter on Users moved server-side via `provider.Dialect.BooleanLiteral(true)`. `MJTemplateContentEntityServer.server.ts` AI enrichment now wrapped in a SAVEPOINT so failures don't poison the outer Save tx (PG's whole-tx-aborts-on-stmt-error policy made this fatal where SS treated it as a per-stmt skip).

  ### Cross-dialect runtime fixes
  - **`@memberjunction/sql-dialect`** — `pgDialect.ParameterRef` flat-lowercase contract; PG type → GraphQL `String` mapping for `character`, `varchar`, `citext`. `sqlDialect.ts` runtime SQL emission: `INTEGER`, `DOUBLE`, `PRECISION`, `BYTEA`, `OID`, `REGCLASS`, `REGPROC`, `NAME` added to `autoQuoteIdentifiers` keyword set so casts in hand-written SQL (`CAST(x AS INTEGER)`) stop being quoted as user-defined types. New `coerceBooleanLiteralsInSQL` pass rewrites SS bit literals (`Bool = 1` / `= 0` / `!= 1` / `<> 0`) to `TRUE`/`FALSE` for fields whose `TSType` is Boolean — fixes `operator does not exist: boolean = integer` for `ExtraFilter` clauses across engines, agents, and dashboards.
  - **`@memberjunction/codegen-lib`** — `applyPermissions` inner catch was binding `e` and shadowing the outer `EntityInfo` loop variable, producing `Error executing permissions file ... for entity undefined` log lines. Renamed to `sqlError` with `instanceof Error` typed message extraction.
  - **`@memberjunction/metadata-sync`** — `mj sync push` tolerates UUID case mismatches (PG returns lowercase, SS returns uppercase) on lookup resolution. `@file:` JSON references serialize to `jsonb` correctly on PG (was double-stringifying via the SS path).
  - **`@memberjunction/core`** (`baseEntity.ts`) — string default values now strip PG's typed-literal wrapper (`'Single'::character varying` → `Single`) before assignment so `MaxLength` validation doesn't fail on the wrapper length.
  - **`@memberjunction/core`** (`entityInfo.ts`) — multi-`IsNameField` resolution rule: when more than one field is marked, prefer the one literally named `Name`. Without this rule the pick depended on insertion order (PG returns DisplayName first, SS returns Name first), producing wrong codegen view aliases on PG.

  ### Breaking changes (for direct config consumers)
  - Any user `mj.config.cjs` with `dbType: 'mssql'` or `dbType: 'postgresql'` must rename to `dbPlatform: 'sqlserver'` or `dbPlatform: 'postgresql'`. The `dbType` field is removed.
  - Any user `.env` with `DB_TYPE=...` must rename it to `DB_PLATFORM=...`. The legacy `DB_TYPE` env var is no longer consulted at all (no fallback). `DB_PLATFORM` accepts only `sqlserver` or `postgresql` (case-insensitive); legacy aliases (`mssql`, `postgres`, `pg`) and any other non-empty value throw a clear "Invalid DB_PLATFORM value" error at startup rather than silently routing the wrong provider.
  - Both `dbType`/`DB_TYPE` were dev-only additions during PG support development (Feb 2026, first appeared in v5.30.0). They were never documented as customer-facing and never exposed a stable contract.

  ### Validation
  - 2,536 unit tests passing across the 8 affected packages (`@memberjunction/global` 381, `@memberjunction/core` 1099, `@memberjunction/sql-dialect` 213, `@memberjunction/codegen-lib` 435, `@memberjunction/metadata-sync` 220, `@memberjunction/server` 188), 0 failed.
  - Fresh-DB PostgreSQL replay clean: `DROP SCHEMA __mj CASCADE` → `mj migrate` applies 127/127 migrations, produces 316 `spCreate*` + 319 `spUpdate*` functions, with 0 `EntityField` rows in the staging-band Sequence range.

- 7e4957d: Universal search performance + correctness fix: honor `EntityField.UserSearchPredicateAPI`, escape LIKE metacharacters, add resilience layer, and stop CodeGen from re-introducing invalid search flags.

  **Why:** `LIKE '%term%'` was the only SQL the data provider ever generated for non-FTX entities, regardless of the configured predicate. CodeGen has been populating `UserSearchPredicateAPI` (Exact / BeginsWith / EndsWith / Contains) for months, but the runtime was discarding it. Combined with primary keys, non-text columns, and `nvarchar(MAX)` columns being auto-flagged as searchable, every keystroke against the global search box produced unindexed scans across tables of arbitrary size.

  **`@memberjunction/generic-database-provider`** — `GenericDatabaseProvider.createViewUserSearchSQL` now:
  - Honors `UserSearchPredicateAPI`: `Exact` emits `= N'term'` (index-seekable), `BeginsWith` emits `LIKE N'term%' ESCAPE '\'` (index-seekable), `EndsWith` emits `LIKE N'%term' ESCAPE '\'`, and the default `Contains` emits `LIKE N'%term%' ESCAPE '\'`. `UserSearchParamFormatAPI` still wins when set.
  - Escapes LIKE metacharacters (`%`, `_`, `[`, `]`, `\`) in user input with `ESCAPE '\'`. Previously a query of `50%` was treated as a wildcard.
  - Skips fields that aren't sensible text-search targets (non-text types; unbounded text on non-FTX entities) so an OR'd OR-predicate isn't built around an implicit per-row CONVERT.
  - Emits `N''` Unicode literals throughout to avoid collation surprises.

  **`@memberjunction/core`** — adds `EntityFieldInfo.UserSearchPredicateAPI: string` so consumers see the value the runtime now honors. Default `'Contains'`.

  **`@memberjunction/search-engine`** — Resilience layer:
  - `EntitySearchProvider`, `FullTextSearchProvider`, and `SearchEngine.Search` reject queries shorter than 3 characters early — these always fan out to full-database scans across every searchable entity.
  - `EntitySearchProvider` wraps each per-entity RunView in a 5-second hard timeout. A slow entity no longer holds up the whole fan-out; the other entities' results still land for the user. The underlying SQL keeps running on the server until it finishes (Request cancellation is a follow-up).
  - `SearchEngine.Search` has an in-process LRU result cache keyed by `(userID, query, MaxResults, MinScore, Filters)` with a 30s TTL and 500-entry cap. Preview-mode searches skip the cache. New `ClearResultCache()` admin/test hook.

  **`@memberjunction/codegen-lib`** — CodeGen guardrails so the metadata stays clean:
  - `applySearchableFieldUpdates` now refuses to set `IncludeInUserSearchAPI = 1` on primary keys, non-text columns, or unbounded text columns whose parent entity has `FullTextSearchEnabled = 0`. The LLM can still propose them; CodeGen drops the proposal silently.
  - `applyEntitySearchConfig` refuses to flip `AllowUserSearchAPI` from `0` to `1` on entities whose names match log/audit/run-history patterns (`*Logs`, `*Audit*`, `*Record Changes`, `*Runs`, `*Run Steps/Messages/History`, `*Execution Logs`). It still allows the LLM to _disable_ search on any entity.

  **Migrations (run via Flyway in the same release):**
  - `migrations/v5/V202605041250__v5.33.x__Search_Hygiene_For_Mj_Schema_And_Field_Types.sql` — disables `AllowUserSearchAPI` on 40 `__mj` log / audit / run-history / snapshot entities (Record Changes, Audit Logs, AI Agent + Prompt Runs, Company Integration Runs/Details/API Logs, Error Logs, Action Execution Logs, Test/Workflow/Recommendation/Scheduled/Duplicate Runs, User View Runs/Details, Report Snapshots, Archive Runs/Details, etc.) and clears `IncludeInUserSearchAPI` on PKs, non-text columns, and non-FTX unbounded text columns system-wide. Freezes the corresponding `AutoUpdate*` flags so CodeGen doesn't re-promote any of these silently.
  - `migrations/v5/V202605041300__v5.33.x__EntityField_UserSearchPredicateAPI_Check_Constraint.sql` — adds a trusted CHECK constraint enforcing the four documented values. Defensively normalizes any out-of-band rows to `'Contains'` first.

  **Behavior change to call out:** any caller that previously relied on `%` or `_` in a `UserSearchString` being interpreted as a SQL wildcard will now match those characters literally. There were no such known callers in the MJ ecosystem; this aligns the runtime with the documented contract.

### Patch Changes

- 95eb27e: fix delete SP cascade updates to pass \_Clear flag for tolerant update SPs, preventing FK constraint violations when deleting conversations and other entities with nullable FK references (patch)
- 8836d2d: Add enum/value-list detection for databases without CHECK constraints — deterministic pre-filter gates identify candidate columns, LLM verdicts are emitted in additionalSchemaInfo Fields[], and CodeGen consumes them to populate EntityFieldValue rows (patch)
- af7180f: Disable view self-join for virtual NameField across all CodeGen providers. Flip `canSelfJoinViewForVirtualNameField()` default to `false` and drop the now-redundant PostgreSQL override; SQL Server already cannot support the self-reference because the base view emitter uses `DROP VIEW` then `CREATE VIEW` and SQL Server resolves view-body references at parse time. Behavior is unchanged for all currently emitted views.
- c8039b3: Make the CodeGen SQL request timeout configurable via `dbRequestTimeout` in `mj.config.cjs` or the `MJ_CODEGEN_REQUEST_TIMEOUT` environment variable. Default behavior is unchanged (120000ms); the config-file field name matches MJCLI's existing `dbRequestTimeout` so a single value covers both `mj migrate` and `mj codegen`.
- b0329f6: PG: JSON-arg CRUD sprocs for wide entities + Bug 5 four-pass fix + codegen lookup fixes (#2552)
- Updated dependencies [95eb27e]
- Updated dependencies [74b0be0]
- Updated dependencies [5cc5326]
- Updated dependencies [312fcee]
- Updated dependencies [7e4957d]
- Updated dependencies [f94ebd6]
- Updated dependencies [7add405]
- Updated dependencies [b0329f6]
- Updated dependencies [7716c98]
- Updated dependencies [fad046c]
  - @memberjunction/core@5.33.0
  - @memberjunction/generic-database-provider@5.33.0
  - @memberjunction/postgresql-dataprovider@5.33.0
  - @memberjunction/sql-dialect@5.33.0
  - @memberjunction/global@5.33.0
  - @memberjunction/core-entities-server@5.33.0
  - @memberjunction/sqlserver-dataprovider@5.33.0
  - @memberjunction/ai-prompts@5.33.0
  - @memberjunction/ai-core-plus@5.33.0
  - @memberjunction/aiengine@5.33.0
  - @memberjunction/actions-base@5.33.0
  - @memberjunction/actions@5.33.0
  - @memberjunction/core-entities@5.33.0
  - @memberjunction/server-bootstrap-lite@5.33.0
  - @memberjunction/sql-parser@5.33.0
  - @memberjunction/ai@5.33.0
  - @memberjunction/ai-provider-bundle@5.33.0
  - @memberjunction/config@5.33.0

## 5.32.0

### Minor Changes

- ef8f900: All nullable fields have \_Clear

### Patch Changes

- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
  - @memberjunction/core@5.32.0
  - @memberjunction/server-bootstrap-lite@5.32.0
  - @memberjunction/ai-core-plus@5.32.0
  - @memberjunction/aiengine@5.32.0
  - @memberjunction/ai-prompts@5.32.0
  - @memberjunction/actions-base@5.32.0
  - @memberjunction/actions@5.32.0
  - @memberjunction/core-entities@5.32.0
  - @memberjunction/core-entities-server@5.32.0
  - @memberjunction/postgresql-dataprovider@5.32.0
  - @memberjunction/sqlserver-dataprovider@5.32.0
  - @memberjunction/ai-provider-bundle@5.32.0
  - @memberjunction/ai@5.32.0
  - @memberjunction/config@5.32.0
  - @memberjunction/global@5.32.0
  - @memberjunction/sql-dialect@5.32.0
  - @memberjunction/sql-parser@5.32.0

## 5.31.0

### Minor Changes

- 9457655: lift CRUD-routine generation to the base class via new SQLDialect abstractions (IsNull, ParameterRef, ParameterDefault, NullLiteral, EmptyUUIDLiteral) so SP generation logic lives once and dialects override only what's syntax-specific
- 3c5176f: Bring MJ to a state where it runs end-to-end on PostgreSQL — including managed PG services (RDS, Aurora, Cloud SQL, Azure) — on a developer machine and in self-hosted environments.

  **Runtime (`@memberjunction/postgresql-dataprovider`):** new `autoQuoteIdentifiers` tokenizer in `ExecuteSQL` auto-quotes mixed-case identifiers in raw SQL (PascalCase columns, `vw*` views) so hand-written queries from MJ resolvers, engines, and dashboards work on PG without per-call quoting. Conservative — only quotes PascalCase or lowercase-first identifiers preceded by `.` (object refs). 30 new tokenizer tests covering keywords, dollar-quoted blocks, positional `$N` params, string literals, `[bracketed]` SQL Server identifiers, and the regression cases from Memory Manager and ConversationEngine flows.

  **Converter (`@memberjunction/sql-converter`):** `quoteAsAliases` regex made case-insensitive on the `AS` keyword (caught the `vwEntityPermissions.RoleName` alias case-fold bug). `SequenceDeduplicator` now auto-detects and fixes EntityField sequence collisions as a post-conversion step. Heavy regression tests gated behind `process.env.CI === 'true'` (with `CI_HEAVY_REGRESSION=true` opt-out for nightly) — pg-migrations.yml workflow already does the equivalent gate at the workflow level.

  **CodeGen (`@memberjunction/codegen-lib`):** CodeGen audit SQL output now routes to `migrations-pg/v5/` when `dbPlatform=postgresql` (was always going to `migrations/v5/`).

  **CLI (`@memberjunction/cli`):** consumes published Skyway 0.6.0 multi-dialect packages (`skyway-core`, `skyway-sqlserver`, `skyway-postgres`).

  **Managed-PG support:** historical PG migrations rewritten to drop the `pg_cast` UPDATE that required superuser, with INSERT VALUES tuples / WHERE-comparisons / CHECK constraints rewritten to use BOOLEAN literals (`TRUE`/`FALSE`) directly. 50 files touched in the companion `pg-migration-files` PR; 10,967 INSERT tuples + 3,510 comparisons + 9 CHECK constraints fixed.

  The actual PG migration content — v5.0 baseline + every V\*.pg.sql for v5.0–v5.30 — ships in the companion `pg-migration-files` PR. The two PRs merge together.

  See `migrations-pg/TESTING_GUIDE.md` for the verification strategy used during this PR's development (per-migration audit, schema dump diff, snapshot scripts, autoQuoter coverage).

- 132ce24: Fix CodeGen dropping primary-key columns from `spCreate` INSERT statements for tables with composite (multi-column) primary keys. The existing single-PK uniqueidentifier workaround that re-injects the PK column into the generated INSERT was gated on `entity.PrimaryKeys.length === 1`, so composite-PK tables fell through to the else branch which only built the SELECT-back clause. Combined with metadata sync setting `AllowUpdateAPI=0` on every PK column (and `generateInsertFieldString` filtering on `!ef.AllowUpdateAPI`), every PK column was filtered out of the INSERT, producing broken stored procs that fail at runtime with `NOT NULL` violations on the missing PK columns. Both SQL Server and PostgreSQL providers now re-inject all PK columns and parameters into the INSERT column/value lists when `PrimaryKeys.length > 1`, mirroring what the single-PK branch already does for one key.

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- e545a51: tolerant spCreate/spUpdate signatures - SPs now accept NULL for non-required params with ISNULL merge semantics on update and \_Clear companions for nullable columns with non-NULL defaults
- Updated dependencies [fc8b9b8]
- Updated dependencies [cde4d2c]
- Updated dependencies [7ed7a4b]
- Updated dependencies [84494bb]
- Updated dependencies [9457655]
- Updated dependencies [60e7541]
- Updated dependencies [18be074]
- Updated dependencies [17b8087]
- Updated dependencies [6779c1e]
- Updated dependencies [3c5176f]
- Updated dependencies [de34786]
- Updated dependencies [5db36d9]
  - @memberjunction/core-entities@5.31.0
  - @memberjunction/core-entities-server@5.31.0
  - @memberjunction/ai@5.31.0
  - @memberjunction/ai-core-plus@5.31.0
  - @memberjunction/aiengine@5.31.0
  - @memberjunction/ai-prompts@5.31.0
  - @memberjunction/ai-provider-bundle@5.31.0
  - @memberjunction/actions-base@5.31.0
  - @memberjunction/actions@5.31.0
  - @memberjunction/config@5.31.0
  - @memberjunction/core@5.31.0
  - @memberjunction/global@5.31.0
  - @memberjunction/postgresql-dataprovider@5.31.0
  - @memberjunction/sql-dialect@5.31.0
  - @memberjunction/sql-parser@5.31.0
  - @memberjunction/sqlserver-dataprovider@5.31.0
  - @memberjunction/server-bootstrap-lite@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ai@5.30.1
- @memberjunction/ai-core-plus@5.30.1
- @memberjunction/aiengine@5.30.1
- @memberjunction/ai-prompts@5.30.1
- @memberjunction/ai-provider-bundle@5.30.1
- @memberjunction/actions-base@5.30.1
- @memberjunction/actions@5.30.1
- @memberjunction/config@5.30.1
- @memberjunction/core@5.30.1
- @memberjunction/core-entities@5.30.1
- @memberjunction/core-entities-server@5.30.1
- @memberjunction/global@5.30.1
- @memberjunction/postgresql-dataprovider@5.30.1
- @memberjunction/sql-dialect@5.30.1
- @memberjunction/sql-parser@5.30.1
- @memberjunction/sqlserver-dataprovider@5.30.1
- @memberjunction/server-bootstrap-lite@5.30.1

## 5.30.0

### Patch Changes

- 8980b38: fix(codegen): native geo-field detection ignores virtual fields; relax strictTemplates on generated forms
  1. **Native geo-field detection now excludes virtual fields.** The view-introspection pass synthesizes virtual `__mj_Latitude`/`__mj_Longitude` EntityField rows that an in-file UPDATE intentionally tags with `ExtendedType=GeoLatitude/Longitude` (so downstream consumers can introspect them as geo data — by design). Without this fix, the native-vs-JOIN view-shape detector mistook those tags for real native table columns on the next CodeGen run, switched to native-path DDL, and tried to `SELECT e.__mj_Longitude FROM dbo.<Table> e` — column doesn't exist on the table, view CREATE fails. Because CodeGen drops the existing view before recreating, the failed CREATE left the entity with no view at all, cascading into broken stored procs. Detection now enforces the precondition the native path requires: `ExtendedType=Geo*` AND `IsVirtual=false`. Virtual rows stay tagged for downstream consumers; they just no longer mislead the table-vs-JOIN switch, so geo-eligible entities correctly fall through to the LEFT JOIN against `vwRecordGeoCodes`.
  2. **`strictTemplates: false` on `@memberjunction/ng-core-entity-forms`.** Forms in that package are emitted by CodeGen, one per entity. Supertype entities with many inbound FKs (Salesforce User, Account, Contact frequently exceed 1000) generate a single template with one `<mj-collapsible-panel>` per related entity. With `strictTemplates: true`, Angular generates a Type Check Block representing the whole template as one TypeScript expression — at ~150+ panels the TCB exceeds TypeScript's expression-complexity limit (TS2563 "Excessive complexity in this expression"), failing the build. Type safety on these templates is guaranteed by CodeGen construction (bindings come from the same metadata that generates the component class), so the trade is acceptable to remove the form-generator's hard scale ceiling. Runtime behavior, render perf, and bundle size are unchanged.

- fe35537: Scope CodeGen Pass 2 entity field management to changed entities. Adds optional `@EntityIDs` (comma-delimited UUID list) parameter to `spDeleteUnneededEntityFields` and `spUpdateExistingEntityFieldsFromSchema`; adds `--forced-advanced-gen` CLI flag for bypassing scoped behavior in regression testing.
- 216ddc3: Wrap sequential Save/Delete looops in atomic transcatoins (TransactionGroup client-side BeginTransaction/Commit/Rollback server-side)
- Updated dependencies [366e646]
- Updated dependencies [c2c5892]
- Updated dependencies [68bf87f]
- Updated dependencies [70c054d]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [4e2da93]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
  - @memberjunction/server-bootstrap-lite@5.30.0
  - @memberjunction/aiengine@5.30.0
  - @memberjunction/core-entities@5.30.0
  - @memberjunction/core-entities-server@5.30.0
  - @memberjunction/core@5.30.0
  - @memberjunction/ai-provider-bundle@5.30.0
  - @memberjunction/actions-base@5.30.0
  - @memberjunction/actions@5.30.0
  - @memberjunction/ai-core-plus@5.30.0
  - @memberjunction/ai-prompts@5.30.0
  - @memberjunction/sqlserver-dataprovider@5.30.0
  - @memberjunction/postgresql-dataprovider@5.30.0
  - @memberjunction/ai@5.30.0
  - @memberjunction/config@5.30.0
  - @memberjunction/global@5.30.0
  - @memberjunction/sql-dialect@5.30.0
  - @memberjunction/sql-parser@5.30.0

## 5.29.0

### Patch Changes

- bc0b6b3: feat(codegen): add `--skipfiles` flag for DB-only CodeGen runs

  Adds the inverse of the existing `--skipdb` flag so CodeGen's database and file-generation phases can be driven independently:
  - `mj codegen` → DB writes + file generation (existing default)
  - `mj codegen --skipdb` → file generation only (existing)
  - `mj codegen --skipfiles` → DB writes only (new)
  - `mj codegen --skipdb --skipfiles` → both phases skipped (valid combination)

  Useful for migration-dependent DB touch-ups, CI pipelines that only need SPs/views/permissions refreshed, and reset-and-rebuild scenarios where re-running file generation would conflict with stub files already on disk.

  Also adds `skip_file_generation` (default `false`) to the CodeGen default settings, mirroring the existing `skip_database_generation` config key — so the behavior can be controlled from `mj.config.cjs` as well as the CLI.

  Also fixes a pre-existing CLI bug: the `codegen` command was reading `this.flags.skipDb` (camelCase), which did not match the flag key `skipdb`, so `--skipdb` was always being passed as `undefined` from the CLI layer. Corrected to `this.flags.skipdb`.

  Closes #2440

- Updated dependencies [5c7a57f]
- Updated dependencies [e02e24e]
- Updated dependencies [7006276]
- Updated dependencies [98bad3a]
  - @memberjunction/server-bootstrap-lite@5.29.0
  - @memberjunction/core@5.29.0
  - @memberjunction/sql-dialect@5.29.0
  - @memberjunction/sql-parser@5.29.0
  - @memberjunction/core-entities-server@5.29.0
  - @memberjunction/core-entities@5.29.0
  - @memberjunction/ai-core-plus@5.29.0
  - @memberjunction/aiengine@5.29.0
  - @memberjunction/ai-prompts@5.29.0
  - @memberjunction/actions-base@5.29.0
  - @memberjunction/actions@5.29.0
  - @memberjunction/postgresql-dataprovider@5.29.0
  - @memberjunction/sqlserver-dataprovider@5.29.0
  - @memberjunction/ai-provider-bundle@5.29.0
  - @memberjunction/ai@5.29.0
  - @memberjunction/config@5.29.0
  - @memberjunction/global@5.29.0

## 5.28.0

### Patch Changes

- 0779734: fix(codegen): whitelist LLM-supplied codeType against CK_EntityField_CodeType

  Advanced Generation's Form Layout + Virtual Entity Decoration prompts occasionally return `codeType` values outside the six the DB's `CK_EntityField_CodeType` CHECK constraint allows (`CSS`, `HTML`, `JavaScript`, `SQL`, `TypeScript`, `Other`) — e.g. `Python`, `Markdown`, `javascript` (wrong case). Because `applyFieldCategories` batches every field's UPDATE for an entity into one execution, a single bad value previously aborted the entire batch, losing all the AI-assigned categories, display names, and extended types for that entity.

  Adds a runtime whitelist (`sanitizeCodeType`) at the single point where `CodeType` is written. Out-of-enum values are coerced to `Other` and logged so prompt drift stays visible instead of silently failing at the DB. Both the regular entity pipeline and the VE decoration pipeline converge on `applyFieldCategories`, so one choke point covers both paths.

  Also tightens the `CodeGen: Form Layout Generation` and `CodeGen: Virtual Entity Field Decoration` prompt templates with an explicit case-sensitive strict-enum directive and an explicit fallback-to-`Other` rule for any other language.

- 1d62875: feat: bidirectional sync engine, HubSpot/YM connector improvements, RSU #2239 fixes
  - Integration engine now respects SyncDirection (Pull/Push/Bidirectional) on entity maps
  - Push sync uses Record Changes to detect MJ-side modifications, reverse-maps fields, and calls connector CRUD methods
  - Separate Push watermarks tracked alongside Pull watermarks
  - New IntegrationWriteRecord GraphQL mutation for ad-hoc writes to any connector
  - HubSpot: 130 objects with full field metadata; association CRUD via v4 PUT/DELETE API; composite hs_object_id for association sync
  - YourMembership: 228 objects with accurate PKs across all endpoints; 400 errors now surfaced (not silently swallowed); DateTime.MinValue → null conversion
  - SchemaBuilder logs DDL history to \_\_mj_integration.SchemaHistory (separate schema, not surfaced as MJ Application)
  - IntegrationObject.IsCustom column added to distinguish static vs runtime-discovered objects
  - RSU #2239: in-process SQL execution for CodeGen (no sqlcmd dependency)
  - RSU #2239: RSU_RESTART_COMMAND env var override for non-PM2 environments
  - SQLServerDataProvider: incremental schema sync improvements

- Updated dependencies [fdab4bb]
- Updated dependencies [115e4da]
  - @memberjunction/ai-prompts@5.28.0
  - @memberjunction/core@5.28.0
  - @memberjunction/core-entities@5.28.0
  - @memberjunction/actions@5.28.0
  - @memberjunction/core-entities-server@5.28.0
  - @memberjunction/ai-core-plus@5.28.0
  - @memberjunction/aiengine@5.28.0
  - @memberjunction/actions-base@5.28.0
  - @memberjunction/postgresql-dataprovider@5.28.0
  - @memberjunction/sqlserver-dataprovider@5.28.0
  - @memberjunction/server-bootstrap-lite@5.28.0
  - @memberjunction/ai-provider-bundle@5.28.0
  - @memberjunction/ai@5.28.0
  - @memberjunction/config@5.28.0
  - @memberjunction/global@5.28.0
  - @memberjunction/sql-dialect@5.28.0
  - @memberjunction/sql-parser@5.28.0

## 5.27.1

### Patch Changes

- Updated dependencies [d18aa6c]
  - @memberjunction/global@5.27.1
  - @memberjunction/ai@5.27.1
  - @memberjunction/ai-core-plus@5.27.1
  - @memberjunction/aiengine@5.27.1
  - @memberjunction/ai-prompts@5.27.1
  - @memberjunction/actions-base@5.27.1
  - @memberjunction/actions@5.27.1
  - @memberjunction/core@5.27.1
  - @memberjunction/core-entities@5.27.1
  - @memberjunction/core-entities-server@5.27.1
  - @memberjunction/postgresql-dataprovider@5.27.1
  - @memberjunction/sqlserver-dataprovider@5.27.1
  - @memberjunction/server-bootstrap-lite@5.27.1
  - @memberjunction/ai-provider-bundle@5.27.1
  - @memberjunction/config@5.27.1
  - @memberjunction/sql-dialect@5.27.1
  - @memberjunction/sql-parser@5.27.1

## 5.27.0

### Patch Changes

- Updated dependencies [4357090]
  - @memberjunction/core-entities-server@5.27.0
  - @memberjunction/sql-parser@5.27.0
  - @memberjunction/server-bootstrap-lite@5.27.0
  - @memberjunction/postgresql-dataprovider@5.27.0
  - @memberjunction/sqlserver-dataprovider@5.27.0
  - @memberjunction/ai@5.27.0
  - @memberjunction/ai-core-plus@5.27.0
  - @memberjunction/aiengine@5.27.0
  - @memberjunction/ai-prompts@5.27.0
  - @memberjunction/ai-provider-bundle@5.27.0
  - @memberjunction/actions-base@5.27.0
  - @memberjunction/actions@5.27.0
  - @memberjunction/config@5.27.0
  - @memberjunction/core@5.27.0
  - @memberjunction/core-entities@5.27.0
  - @memberjunction/global@5.27.0
  - @memberjunction/sql-dialect@5.27.0

## 5.26.0

### Minor Changes

- a1002f4: - Entities now expose AllowCaching as the runtime source of truth for

### Patch Changes

- Updated dependencies [55de456]
- Updated dependencies [a1002f4]
  - @memberjunction/core-entities@5.26.0
  - @memberjunction/server-bootstrap-lite@5.26.0
  - @memberjunction/core@5.26.0
  - @memberjunction/ai-core-plus@5.26.0
  - @memberjunction/aiengine@5.26.0
  - @memberjunction/ai-prompts@5.26.0
  - @memberjunction/actions-base@5.26.0
  - @memberjunction/actions@5.26.0
  - @memberjunction/core-entities-server@5.26.0
  - @memberjunction/sqlserver-dataprovider@5.26.0
  - @memberjunction/postgresql-dataprovider@5.26.0
  - @memberjunction/ai-provider-bundle@5.26.0
  - @memberjunction/ai@5.26.0
  - @memberjunction/config@5.26.0
  - @memberjunction/global@5.26.0
  - @memberjunction/sql-dialect@5.26.0
  - @memberjunction/sql-parser@5.26.0

## 5.25.0

### Minor Changes

- 4f8e980: migration

### Patch Changes

- Updated dependencies [fc8cd52]
- Updated dependencies [d6370e8]
- Updated dependencies [008a62d]
- Updated dependencies [7ddf732]
- Updated dependencies [cbcf477]
  - @memberjunction/core@5.25.0
  - @memberjunction/core-entities@5.25.0
  - @memberjunction/core-entities-server@5.25.0
  - @memberjunction/server-bootstrap-lite@5.25.0
  - @memberjunction/sql-parser@5.25.0
  - @memberjunction/actions@5.25.0
  - @memberjunction/ai-core-plus@5.25.0
  - @memberjunction/aiengine@5.25.0
  - @memberjunction/ai-prompts@5.25.0
  - @memberjunction/actions-base@5.25.0
  - @memberjunction/postgresql-dataprovider@5.25.0
  - @memberjunction/sqlserver-dataprovider@5.25.0
  - @memberjunction/ai-provider-bundle@5.25.0
  - @memberjunction/ai@5.25.0
  - @memberjunction/config@5.25.0
  - @memberjunction/global@5.25.0
  - @memberjunction/sql-dialect@5.25.0

## 5.24.0

### Minor Changes

- c318a0c: metadata + migrations in this PR == minor

### Patch Changes

- Updated dependencies [c318a0c]
- Updated dependencies [1912726]
  - @memberjunction/ai-core-plus@5.24.0
  - @memberjunction/ai-prompts@5.24.0
  - @memberjunction/core@5.24.0
  - @memberjunction/core-entities@5.24.0
  - @memberjunction/core-entities-server@5.24.0
  - @memberjunction/server-bootstrap-lite@5.24.0
  - @memberjunction/aiengine@5.24.0
  - @memberjunction/actions@5.24.0
  - @memberjunction/sqlserver-dataprovider@5.24.0
  - @memberjunction/ai-provider-bundle@5.24.0
  - @memberjunction/actions-base@5.24.0
  - @memberjunction/postgresql-dataprovider@5.24.0
  - @memberjunction/ai@5.24.0
  - @memberjunction/config@5.24.0
  - @memberjunction/global@5.24.0
  - @memberjunction/sql-dialect@5.24.0
  - @memberjunction/sql-parser@5.24.0

## 5.23.0

### Minor Changes

- 44bc22b: JSONType strong typing system: adds JSONType, JSONTypeIsArray, and JSONTypeDefinition metadata.

### Patch Changes

- 247df16: Fix server-side RunView cache write asymmetry that caused repeated DB queries during metadata sync, add deterministic Nunjucks template parameter extraction via AST, support comma-delimited multi-value fields in validation, and redesign QueryPagingEngine to append paging directly instead of wrapping in CTEs (fixing ORDER BY on non-projected columns and apostrophe-in-comments bugs).
- 37dc301: Remove Kendo LayoutModule from CodeGen Angular form template, replace with angular-split
- Updated dependencies [247df16]
- Updated dependencies [9250070]
- Updated dependencies [513b20c]
- Updated dependencies [44bc22b]
- Updated dependencies [1d1e02e]
  - @memberjunction/core@5.23.0
  - @memberjunction/global@5.23.0
  - @memberjunction/core-entities-server@5.23.0
  - @memberjunction/ai-prompts@5.23.0
  - @memberjunction/sqlserver-dataprovider@5.23.0
  - @memberjunction/core-entities@5.23.0
  - @memberjunction/ai-core-plus@5.23.0
  - @memberjunction/aiengine@5.23.0
  - @memberjunction/actions-base@5.23.0
  - @memberjunction/actions@5.23.0
  - @memberjunction/postgresql-dataprovider@5.23.0
  - @memberjunction/server-bootstrap-lite@5.23.0
  - @memberjunction/ai@5.23.0
  - @memberjunction/ai-provider-bundle@5.23.0
  - @memberjunction/config@5.23.0
  - @memberjunction/sql-dialect@5.23.0
  - @memberjunction/sql-parser@5.23.0

## 5.22.0

### Patch Changes

- f2a6bec: Universal lazy loading via ClassFactory async API. Fixes HomeApplication being tree-shaken by moving lazy loading from consumer-specific retry patterns into ClassFactory itself with RegisterLazyLoader, CreateInstanceAsync, and GetRegistrationAsync. Lazy config now uses compound keys (BaseClassName::Key) to support any base class. Adds coverage audit to codegen to detect gaps.
- Updated dependencies [0b23772]
- Updated dependencies [cf91278]
- Updated dependencies [6a5093b]
- Updated dependencies [e123e4b]
- Updated dependencies [a42aba6]
- Updated dependencies [f2a6bec]
  - @memberjunction/ai-core-plus@5.22.0
  - @memberjunction/ai-prompts@5.22.0
  - @memberjunction/sql-parser@5.22.0
  - @memberjunction/core@5.22.0
  - @memberjunction/server-bootstrap-lite@5.22.0
  - @memberjunction/global@5.22.0
  - @memberjunction/aiengine@5.22.0
  - @memberjunction/actions@5.22.0
  - @memberjunction/core-entities-server@5.22.0
  - @memberjunction/actions-base@5.22.0
  - @memberjunction/core-entities@5.22.0
  - @memberjunction/postgresql-dataprovider@5.22.0
  - @memberjunction/sqlserver-dataprovider@5.22.0
  - @memberjunction/ai-provider-bundle@5.22.0
  - @memberjunction/ai@5.22.0
  - @memberjunction/config@5.22.0
  - @memberjunction/sql-dialect@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
- Updated dependencies [76cd2bc]
- Updated dependencies [845c980]
  - @memberjunction/core@5.21.0
  - @memberjunction/core-entities-server@5.21.0
  - @memberjunction/ai-core-plus@5.21.0
  - @memberjunction/ai-prompts@5.21.0
  - @memberjunction/ai-provider-bundle@5.21.0
  - @memberjunction/server-bootstrap-lite@5.21.0
  - @memberjunction/sqlserver-dataprovider@5.21.0
  - @memberjunction/aiengine@5.21.0
  - @memberjunction/actions-base@5.21.0
  - @memberjunction/actions@5.21.0
  - @memberjunction/core-entities@5.21.0
  - @memberjunction/postgresql-dataprovider@5.21.0
  - @memberjunction/ai@5.21.0
  - @memberjunction/config@5.21.0
  - @memberjunction/global@5.21.0
  - @memberjunction/sql-dialect@5.21.0
  - @memberjunction/sql-parser@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [2298f8a]
  - @memberjunction/core@5.20.0
  - @memberjunction/core-entities-server@5.20.0
  - @memberjunction/postgresql-dataprovider@5.20.0
  - @memberjunction/sqlserver-dataprovider@5.20.0
  - @memberjunction/server-bootstrap-lite@5.20.0
  - @memberjunction/ai-core-plus@5.20.0
  - @memberjunction/aiengine@5.20.0
  - @memberjunction/ai-prompts@5.20.0
  - @memberjunction/actions-base@5.20.0
  - @memberjunction/actions@5.20.0
  - @memberjunction/core-entities@5.20.0
  - @memberjunction/ai-provider-bundle@5.20.0
  - @memberjunction/ai@5.20.0
  - @memberjunction/config@5.20.0
  - @memberjunction/global@5.20.0
  - @memberjunction/sql-dialect@5.20.0
  - @memberjunction/sql-parser@5.20.0

## 5.19.0

### Patch Changes

- @memberjunction/server-bootstrap-lite@5.19.0
- @memberjunction/ai@5.19.0
- @memberjunction/ai-core-plus@5.19.0
- @memberjunction/aiengine@5.19.0
- @memberjunction/ai-prompts@5.19.0
- @memberjunction/ai-provider-bundle@5.19.0
- @memberjunction/actions-base@5.19.0
- @memberjunction/actions@5.19.0
- @memberjunction/config@5.19.0
- @memberjunction/core@5.19.0
- @memberjunction/core-entities@5.19.0
- @memberjunction/core-entities-server@5.19.0
- @memberjunction/global@5.19.0
- @memberjunction/postgresql-dataprovider@5.19.0
- @memberjunction/sql-dialect@5.19.0
- @memberjunction/sql-parser@5.19.0
- @memberjunction/sqlserver-dataprovider@5.19.0

## 5.18.0

### Patch Changes

- Updated dependencies [322dac6]
- Updated dependencies [931740a]
- Updated dependencies [48f7296]
  - @memberjunction/ai-core-plus@5.18.0
  - @memberjunction/sql-parser@5.18.0
  - @memberjunction/core-entities-server@5.18.0
  - @memberjunction/ai-prompts@5.18.0
  - @memberjunction/server-bootstrap-lite@5.18.0
  - @memberjunction/aiengine@5.18.0
  - @memberjunction/actions@5.18.0
  - @memberjunction/sqlserver-dataprovider@5.18.0
  - @memberjunction/postgresql-dataprovider@5.18.0
  - @memberjunction/ai-provider-bundle@5.18.0
  - @memberjunction/ai@5.18.0
  - @memberjunction/actions-base@5.18.0
  - @memberjunction/config@5.18.0
  - @memberjunction/core@5.18.0
  - @memberjunction/core-entities@5.18.0
  - @memberjunction/global@5.18.0
  - @memberjunction/sql-dialect@5.18.0

## 5.17.0

### Patch Changes

- 001fd3e: no migration
- Updated dependencies [4b6fd2a]
- Updated dependencies [9881045]
  - @memberjunction/sql-parser@5.17.0
  - @memberjunction/core-entities-server@5.17.0
  - @memberjunction/core@5.17.0
  - @memberjunction/postgresql-dataprovider@5.17.0
  - @memberjunction/sqlserver-dataprovider@5.17.0
  - @memberjunction/server-bootstrap-lite@5.17.0
  - @memberjunction/ai-core-plus@5.17.0
  - @memberjunction/aiengine@5.17.0
  - @memberjunction/ai-prompts@5.17.0
  - @memberjunction/actions-base@5.17.0
  - @memberjunction/actions@5.17.0
  - @memberjunction/core-entities@5.17.0
  - @memberjunction/ai-provider-bundle@5.17.0
  - @memberjunction/ai@5.17.0
  - @memberjunction/config@5.17.0
  - @memberjunction/global@5.17.0
  - @memberjunction/sql-dialect@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [2387400]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/ai-core-plus@5.16.0
  - @memberjunction/aiengine@5.16.0
  - @memberjunction/ai-prompts@5.16.0
  - @memberjunction/actions-base@5.16.0
  - @memberjunction/actions@5.16.0
  - @memberjunction/core-entities@5.16.0
  - @memberjunction/core-entities-server@5.16.0
  - @memberjunction/postgresql-dataprovider@5.16.0
  - @memberjunction/sqlserver-dataprovider@5.16.0
  - @memberjunction/server-bootstrap-lite@5.16.0
  - @memberjunction/ai-provider-bundle@5.16.0
  - @memberjunction/ai@5.16.0
  - @memberjunction/config@5.16.0
  - @memberjunction/global@5.16.0
  - @memberjunction/sql-dialect@5.16.0
  - @memberjunction/sql-parser@5.16.0

## 5.15.0

### Patch Changes

- d01f697: MJ SQL Parser: unified parser for SQL + Nunjucks templates + composition tokens. Replaces fragmented regex-based SQL parsing across 6 packages with a single MJSQLParser class providing AST-based tokenization, placeholder substitution, CTE extraction, ORDER BY remapping, and deterministic parameter/field extraction. Moves QueryPagingEngine from MJCore to GenericDatabaseProvider with AST-based paging. Fixes backtick quoting, table-qualified ORDER BY remapping, trailing semicolon, and FOR XML parsing bugs.
- Updated dependencies [662d56b]
- Updated dependencies [5e85b29]
- Updated dependencies [d01f697]
- Updated dependencies [c3e8b94]
  - @memberjunction/core@5.15.0
  - @memberjunction/sql-parser@5.15.0
  - @memberjunction/core-entities-server@5.15.0
  - @memberjunction/ai@5.15.0
  - @memberjunction/ai-core-plus@5.15.0
  - @memberjunction/ai-prompts@5.15.0
  - @memberjunction/ai-provider-bundle@5.15.0
  - @memberjunction/aiengine@5.15.0
  - @memberjunction/actions-base@5.15.0
  - @memberjunction/actions@5.15.0
  - @memberjunction/core-entities@5.15.0
  - @memberjunction/postgresql-dataprovider@5.15.0
  - @memberjunction/sqlserver-dataprovider@5.15.0
  - @memberjunction/server-bootstrap-lite@5.15.0
  - @memberjunction/config@5.15.0
  - @memberjunction/global@5.15.0
  - @memberjunction/sql-dialect@5.15.0

## 5.14.0

### Patch Changes

- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
- Updated dependencies [6489cd8]
  - @memberjunction/core@5.14.0
  - @memberjunction/server-bootstrap-lite@5.14.0
  - @memberjunction/actions-base@5.14.0
  - @memberjunction/actions@5.14.0
  - @memberjunction/ai-core-plus@5.14.0
  - @memberjunction/aiengine@5.14.0
  - @memberjunction/ai-prompts@5.14.0
  - @memberjunction/core-entities@5.14.0
  - @memberjunction/core-entities-server@5.14.0
  - @memberjunction/postgresql-dataprovider@5.14.0
  - @memberjunction/sqlserver-dataprovider@5.14.0
  - @memberjunction/ai-provider-bundle@5.14.0
  - @memberjunction/ai@5.14.0
  - @memberjunction/config@5.14.0
  - @memberjunction/global@5.14.0
  - @memberjunction/sql-dialect@5.14.0
  - @memberjunction/sql-parser@5.14.0

## 5.13.0

### Patch Changes

- Updated dependencies [f72b538]
- Updated dependencies [d0d9eba]
  - @memberjunction/core@5.13.0
  - @memberjunction/global@5.13.0
  - @memberjunction/ai-core-plus@5.13.0
  - @memberjunction/aiengine@5.13.0
  - @memberjunction/ai-prompts@5.13.0
  - @memberjunction/actions-base@5.13.0
  - @memberjunction/actions@5.13.0
  - @memberjunction/core-entities@5.13.0
  - @memberjunction/core-entities-server@5.13.0
  - @memberjunction/postgresql-dataprovider@5.13.0
  - @memberjunction/sqlserver-dataprovider@5.13.0
  - @memberjunction/server-bootstrap-lite@5.13.0
  - @memberjunction/ai@5.13.0
  - @memberjunction/ai-provider-bundle@5.13.0
  - @memberjunction/config@5.13.0
  - @memberjunction/sql-dialect@5.13.0

## 5.12.0

### Minor Changes

- 257512b: feat: Integration scheduled job type, YM/HubSpot connector improvements, CodeGen custom view refresh
  - Add ScheduledJobRunID FK to CompanyIntegrationRun and ScheduledJobID FK to CompanyIntegration (migration v5.12.x)
  - Add Integration Sync scheduled job type metadata
  - Pass contextUser through HubSpot credential loading for proper server-side data isolation
  - Make YM connector performance defaults (retries, timeouts, batch size, throttle) overrideable per Configuration JSON
  - CodeGen now auto-emits sp_refreshview for custom base views (BaseViewGenerated=false) so devs don't need to add it manually to migrations
  - BaseIntegrationPointAction scaffold for future write-back actions

- 1e5d181: migration

### Patch Changes

- 217bca4: no migration
- 21a04c1: Support per-schema entity package resolution in CodeGen for OpenApp multi-package distribution
- Updated dependencies [05f19ff]
- Updated dependencies [7def002]
- Updated dependencies [d92502e]
- Updated dependencies [1567293]
- Updated dependencies [8ca8698]
- Updated dependencies [1e5d181]
  - @memberjunction/core@5.12.0
  - @memberjunction/core-entities-server@5.12.0
  - @memberjunction/aiengine@5.12.0
  - @memberjunction/server-bootstrap-lite@5.12.0
  - @memberjunction/core-entities@5.12.0
  - @memberjunction/postgresql-dataprovider@5.12.0
  - @memberjunction/ai-core-plus@5.12.0
  - @memberjunction/ai-prompts@5.12.0
  - @memberjunction/actions-base@5.12.0
  - @memberjunction/actions@5.12.0
  - @memberjunction/sqlserver-dataprovider@5.12.0
  - @memberjunction/ai-provider-bundle@5.12.0
  - @memberjunction/ai@5.12.0
  - @memberjunction/config@5.12.0
  - @memberjunction/global@5.12.0
  - @memberjunction/sql-dialect@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [a4c3c81]
  - @memberjunction/core@5.11.0
  - @memberjunction/postgresql-dataprovider@5.11.0
  - @memberjunction/sqlserver-dataprovider@5.11.0
  - @memberjunction/ai-core-plus@5.11.0
  - @memberjunction/aiengine@5.11.0
  - @memberjunction/ai-prompts@5.11.0
  - @memberjunction/actions-base@5.11.0
  - @memberjunction/actions@5.11.0
  - @memberjunction/core-entities@5.11.0
  - @memberjunction/core-entities-server@5.11.0
  - @memberjunction/server-bootstrap-lite@5.11.0
  - @memberjunction/ai-provider-bundle@5.11.0
  - @memberjunction/ai@5.11.0
  - @memberjunction/config@5.11.0
  - @memberjunction/global@5.11.0
  - @memberjunction/sql-dialect@5.11.0

## 5.10.1

### Patch Changes

- a4ac83d: no migration
  - @memberjunction/ai@5.10.1
  - @memberjunction/ai-core-plus@5.10.1
  - @memberjunction/aiengine@5.10.1
  - @memberjunction/ai-prompts@5.10.1
  - @memberjunction/ai-provider-bundle@5.10.1
  - @memberjunction/actions-base@5.10.1
  - @memberjunction/actions@5.10.1
  - @memberjunction/config@5.10.1
  - @memberjunction/core@5.10.1
  - @memberjunction/core-entities@5.10.1
  - @memberjunction/core-entities-server@5.10.1
  - @memberjunction/global@5.10.1
  - @memberjunction/postgresql-dataprovider@5.10.1
  - @memberjunction/sql-dialect@5.10.1
  - @memberjunction/sqlserver-dataprovider@5.10.1
  - @memberjunction/server-bootstrap-lite@5.10.1

## 5.10.0

### Patch Changes

- f2df653: Add ExternalReferenceID column to AIAgentRun for cross-system run correlation and wire it through Skip proxy. Fix CodeGen validator duplicate generation and cleanup existing duplicates.
- Updated dependencies [f2df653]
- Updated dependencies [98e9f15]
- Updated dependencies [5ce18ff]
- Updated dependencies [75dd36b]
  - @memberjunction/core@5.10.0
  - @memberjunction/core-entities@5.10.0
  - @memberjunction/ai-core-plus@5.10.0
  - @memberjunction/aiengine@5.10.0
  - @memberjunction/ai-prompts@5.10.0
  - @memberjunction/actions-base@5.10.0
  - @memberjunction/actions@5.10.0
  - @memberjunction/core-entities-server@5.10.0
  - @memberjunction/postgresql-dataprovider@5.10.0
  - @memberjunction/sqlserver-dataprovider@5.10.0
  - @memberjunction/server-bootstrap-lite@5.10.0
  - @memberjunction/ai-provider-bundle@5.10.0
  - @memberjunction/ai@5.10.0
  - @memberjunction/config@5.10.0
  - @memberjunction/global@5.10.0
  - @memberjunction/sql-dialect@5.10.0

## 5.9.0

### Patch Changes

- f991f6d: Fix manifest generator to detect @RegisterClass in npm packages that only ship dist/ by falling back to scanning compiled JS files for \_\_decorate patterns
- Updated dependencies [c6a0df2]
- Updated dependencies [194ddf2]
  - @memberjunction/core-entities@5.9.0
  - @memberjunction/global@5.9.0
  - @memberjunction/core@5.9.0
  - @memberjunction/sqlserver-dataprovider@5.9.0
  - @memberjunction/postgresql-dataprovider@5.9.0
  - @memberjunction/server-bootstrap-lite@5.9.0
  - @memberjunction/ai-core-plus@5.9.0
  - @memberjunction/aiengine@5.9.0
  - @memberjunction/ai-prompts@5.9.0
  - @memberjunction/actions-base@5.9.0
  - @memberjunction/actions@5.9.0
  - @memberjunction/core-entities-server@5.9.0
  - @memberjunction/ai@5.9.0
  - @memberjunction/ai-provider-bundle@5.9.0
  - @memberjunction/config@5.9.0
  - @memberjunction/sql-dialect@5.9.0

## 5.8.0

### Patch Changes

- 064cf3a: Make API key generation configurable via mj.config.cjs, fix codegen TVF sync and EntityRelationship deduplication, fix SQL logger post-processing, preserve version range prefixes in CLI bump command, and fix SkipProxyAgent crash on error responses
- Updated dependencies [0753249]
  - @memberjunction/core@5.8.0
  - @memberjunction/postgresql-dataprovider@5.8.0
  - @memberjunction/sqlserver-dataprovider@5.8.0
  - @memberjunction/server-bootstrap-lite@5.8.0
  - @memberjunction/ai-core-plus@5.8.0
  - @memberjunction/aiengine@5.8.0
  - @memberjunction/ai-prompts@5.8.0
  - @memberjunction/actions-base@5.8.0
  - @memberjunction/actions@5.8.0
  - @memberjunction/core-entities@5.8.0
  - @memberjunction/core-entities-server@5.8.0
  - @memberjunction/ai-provider-bundle@5.8.0
  - @memberjunction/ai@5.8.0
  - @memberjunction/config@5.8.0
  - @memberjunction/global@5.8.0
  - @memberjunction/sql-dialect@5.8.0

## 5.7.0

### Patch Changes

- Updated dependencies [f52e156]
- Updated dependencies [642c4df]
  - @memberjunction/ai@5.7.0
  - @memberjunction/ai-prompts@5.7.0
  - @memberjunction/core@5.7.0
  - @memberjunction/ai-core-plus@5.7.0
  - @memberjunction/aiengine@5.7.0
  - @memberjunction/actions@5.7.0
  - @memberjunction/core-entities@5.7.0
  - @memberjunction/core-entities-server@5.7.0
  - @memberjunction/sqlserver-dataprovider@5.7.0
  - @memberjunction/server-bootstrap-lite@5.7.0
  - @memberjunction/actions-base@5.7.0
  - @memberjunction/postgresql-dataprovider@5.7.0
  - @memberjunction/ai-provider-bundle@5.7.0
  - @memberjunction/config@5.7.0
  - @memberjunction/global@5.7.0
  - @memberjunction/sql-dialect@5.7.0

## 5.6.0

### Patch Changes

- Updated dependencies [4547d05]
- Updated dependencies [76eaabc]
  - @memberjunction/core@5.6.0
  - @memberjunction/ai-core-plus@5.6.0
  - @memberjunction/aiengine@5.6.0
  - @memberjunction/ai-prompts@5.6.0
  - @memberjunction/actions-base@5.6.0
  - @memberjunction/actions@5.6.0
  - @memberjunction/core-entities@5.6.0
  - @memberjunction/core-entities-server@5.6.0
  - @memberjunction/postgresql-dataprovider@5.6.0
  - @memberjunction/sqlserver-dataprovider@5.6.0
  - @memberjunction/server-bootstrap-lite@5.6.0
  - @memberjunction/ai-provider-bundle@5.6.0
  - @memberjunction/ai@5.6.0
  - @memberjunction/config@5.6.0
  - @memberjunction/global@5.6.0
  - @memberjunction/sql-dialect@5.6.0

## 5.5.0

### Minor Changes

- 6421543: migration

### Patch Changes

- bf2c142: no migration
- df2457c: no migration, just small code changes
- Updated dependencies [2b1d842]
- Updated dependencies [a1648c5]
- Updated dependencies [7ca2459]
- Updated dependencies [ee9f788]
- Updated dependencies [df2457c]
  - @memberjunction/core@5.5.0
  - @memberjunction/ai-provider-bundle@5.5.0
  - @memberjunction/server-bootstrap-lite@5.5.0
  - @memberjunction/sqlserver-dataprovider@5.5.0
  - @memberjunction/core-entities@5.5.0
  - @memberjunction/core-entities-server@5.5.0
  - @memberjunction/global@5.5.0
  - @memberjunction/postgresql-dataprovider@5.5.0
  - @memberjunction/sql-dialect@5.5.0
  - @memberjunction/ai@5.5.0
  - @memberjunction/ai-core-plus@5.5.0
  - @memberjunction/aiengine@5.5.0
  - @memberjunction/ai-prompts@5.5.0
  - @memberjunction/actions-base@5.5.0
  - @memberjunction/actions@5.5.0
  - @memberjunction/config@5.5.0

## 5.4.1

### Patch Changes

- @memberjunction/ai@5.4.1
- @memberjunction/ai-core-plus@5.4.1
- @memberjunction/aiengine@5.4.1
- @memberjunction/ai-prompts@5.4.1
- @memberjunction/ai-provider-bundle@5.4.1
- @memberjunction/actions-base@5.4.1
- @memberjunction/actions@5.4.1
- @memberjunction/config@5.4.1
- @memberjunction/core@5.4.1
- @memberjunction/core-entities@5.4.1
- @memberjunction/core-entities-server@5.4.1
- @memberjunction/global@5.4.1
- @memberjunction/sqlserver-dataprovider@5.4.1
- @memberjunction/server-bootstrap-lite@5.4.1

## 5.4.0

### Patch Changes

- c9a760c: no migration
- Updated dependencies [c9a760c]
  - @memberjunction/core-entities@5.4.0
  - @memberjunction/server-bootstrap-lite@5.4.0
  - @memberjunction/ai-core-plus@5.4.0
  - @memberjunction/aiengine@5.4.0
  - @memberjunction/ai-prompts@5.4.0
  - @memberjunction/actions-base@5.4.0
  - @memberjunction/actions@5.4.0
  - @memberjunction/core-entities-server@5.4.0
  - @memberjunction/sqlserver-dataprovider@5.4.0
  - @memberjunction/ai-provider-bundle@5.4.0
  - @memberjunction/ai@5.4.0
  - @memberjunction/config@5.4.0
  - @memberjunction/core@5.4.0
  - @memberjunction/global@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/ai@5.3.1
- @memberjunction/ai-core-plus@5.3.1
- @memberjunction/aiengine@5.3.1
- @memberjunction/ai-prompts@5.3.1
- @memberjunction/ai-provider-bundle@5.3.1
- @memberjunction/actions-base@5.3.1
- @memberjunction/actions@5.3.1
- @memberjunction/config@5.3.1
- @memberjunction/core@5.3.1
- @memberjunction/core-entities@5.3.1
- @memberjunction/core-entities-server@5.3.1
- @memberjunction/global@5.3.1
- @memberjunction/sqlserver-dataprovider@5.3.1
- @memberjunction/server-bootstrap-lite@5.3.1

## 5.3.0

### Minor Changes

- 24d54d2: metadata and migrations

### Patch Changes

- Updated dependencies [1692c53]
  - @memberjunction/core-entities@5.3.0
  - @memberjunction/server-bootstrap-lite@5.3.0
  - @memberjunction/ai-core-plus@5.3.0
  - @memberjunction/aiengine@5.3.0
  - @memberjunction/ai-prompts@5.3.0
  - @memberjunction/actions-base@5.3.0
  - @memberjunction/actions@5.3.0
  - @memberjunction/core-entities-server@5.3.0
  - @memberjunction/sqlserver-dataprovider@5.3.0
  - @memberjunction/ai-provider-bundle@5.3.0
  - @memberjunction/ai@5.3.0
  - @memberjunction/config@5.3.0
  - @memberjunction/core@5.3.0
  - @memberjunction/global@5.3.0

## 5.2.0

### Minor Changes

- 8d26189: migration

### Patch Changes

- 5e5fab6: Standardize entity subclass naming with MJ-prefix rename map in CodeGen, update cross-package references to use new names, add share/edit/delete UI triggers to collections dashboard, add dbEncrypt CLI config, and fix stale entity name references in migration JSON config columns
- Updated dependencies [5e5fab6]
- Updated dependencies [06d889c]
- Updated dependencies [3542cb6]
  - @memberjunction/core-entities@5.2.0
  - @memberjunction/core-entities-server@5.2.0
  - @memberjunction/core@5.2.0
  - @memberjunction/server-bootstrap-lite@5.2.0
  - @memberjunction/sqlserver-dataprovider@5.2.0
  - @memberjunction/ai-core-plus@5.2.0
  - @memberjunction/aiengine@5.2.0
  - @memberjunction/ai-prompts@5.2.0
  - @memberjunction/actions-base@5.2.0
  - @memberjunction/actions@5.2.0
  - @memberjunction/ai-provider-bundle@5.2.0
  - @memberjunction/ai@5.2.0
  - @memberjunction/config@5.2.0
  - @memberjunction/global@5.2.0

## 5.1.0

### Patch Changes

- f426d43: Fix CodeGen to apply excludeSchemas filter consistently across all generators (TypeScript, Angular, GraphQL), not just SQL generation. Also adds cleanup for orphaned Angular entity form directories when entities are renamed or deleted.
- ae7e9e7: Fix DELETE cascade behavior for nullable foreign keys in composite unique constraints
- Updated dependencies [f426d43]
- Updated dependencies [61079e9]
  - @memberjunction/server-bootstrap-lite@5.1.0
  - @memberjunction/global@5.1.0
  - @memberjunction/ai@5.1.0
  - @memberjunction/ai-core-plus@5.1.0
  - @memberjunction/aiengine@5.1.0
  - @memberjunction/ai-prompts@5.1.0
  - @memberjunction/actions-base@5.1.0
  - @memberjunction/actions@5.1.0
  - @memberjunction/core@5.1.0
  - @memberjunction/core-entities@5.1.0
  - @memberjunction/core-entities-server@5.1.0
  - @memberjunction/sqlserver-dataprovider@5.1.0
  - @memberjunction/ai-provider-bundle@5.1.0
  - @memberjunction/config@5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

### Patch Changes

- Updated dependencies [737b56b]
- Updated dependencies [a3e7cb6]
- Updated dependencies [4aa1b54]
  - @memberjunction/server-bootstrap-lite@5.0.0
  - @memberjunction/core@5.0.0
  - @memberjunction/core-entities@5.0.0
  - @memberjunction/sqlserver-dataprovider@5.0.0
  - @memberjunction/ai@5.0.0
  - @memberjunction/ai-core-plus@5.0.0
  - @memberjunction/aiengine@5.0.0
  - @memberjunction/ai-prompts@5.0.0
  - @memberjunction/ai-provider-bundle@5.0.0
  - @memberjunction/actions-base@5.0.0
  - @memberjunction/actions@5.0.0
  - @memberjunction/config@5.0.0
  - @memberjunction/core-entities-server@5.0.0
  - @memberjunction/global@5.0.0

## 4.4.0

### Patch Changes

- Updated dependencies [61079e9]
- Updated dependencies [bef7f69]
- Updated dependencies [3bab2cd]
  - @memberjunction/core@4.4.0
  - @memberjunction/ai-provider-bundle@4.4.0
  - @memberjunction/ai-core-plus@4.4.0
  - @memberjunction/aiengine@4.4.0
  - @memberjunction/ai-prompts@4.4.0
  - @memberjunction/actions-base@4.4.0
  - @memberjunction/actions@4.4.0
  - @memberjunction/core-entities@4.4.0
  - @memberjunction/core-entities-server@4.4.0
  - @memberjunction/sqlserver-dataprovider@4.4.0
  - @memberjunction/server-bootstrap-lite@4.4.0
  - @memberjunction/ai@4.4.0
  - @memberjunction/config@4.4.0
  - @memberjunction/global@4.4.0

## 4.3.1

### Patch Changes

- 86f6f48: no migration
  - @memberjunction/ai@4.3.1
  - @memberjunction/ai-core-plus@4.3.1
  - @memberjunction/aiengine@4.3.1
  - @memberjunction/ai-prompts@4.3.1
  - @memberjunction/ai-provider-bundle@4.3.1
  - @memberjunction/actions-base@4.3.1
  - @memberjunction/actions@4.3.1
  - @memberjunction/config@4.3.1
  - @memberjunction/core@4.3.1
  - @memberjunction/core-entities@4.3.1
  - @memberjunction/core-entities-server@4.3.1
  - @memberjunction/global@4.3.1
  - @memberjunction/sqlserver-dataprovider@4.3.1
  - @memberjunction/server-bootstrap-lite@4.3.1

## 4.3.0

### Patch Changes

- Updated dependencies [564e1af]
  - @memberjunction/core@4.3.0
  - @memberjunction/core-entities@4.3.0
  - @memberjunction/server-bootstrap-lite@4.3.0
  - @memberjunction/ai-core-plus@4.3.0
  - @memberjunction/aiengine@4.3.0
  - @memberjunction/ai-prompts@4.3.0
  - @memberjunction/actions-base@4.3.0
  - @memberjunction/actions@4.3.0
  - @memberjunction/core-entities-server@4.3.0
  - @memberjunction/sqlserver-dataprovider@4.3.0
  - @memberjunction/ai-provider-bundle@4.3.0
  - @memberjunction/ai@4.3.0
  - @memberjunction/config@4.3.0
  - @memberjunction/global@4.3.0

## 4.2.0

### Minor Changes

- 65ac988: mgration

### Patch Changes

- @memberjunction/ai@4.2.0
- @memberjunction/ai-core-plus@4.2.0
- @memberjunction/aiengine@4.2.0
- @memberjunction/ai-prompts@4.2.0
- @memberjunction/ai-provider-bundle@4.2.0
- @memberjunction/actions-base@4.2.0
- @memberjunction/actions@4.2.0
- @memberjunction/config@4.2.0
- @memberjunction/core@4.2.0
- @memberjunction/core-entities@4.2.0
- @memberjunction/core-entities-server@4.2.0
- @memberjunction/global@4.2.0
- @memberjunction/sqlserver-dataprovider@4.2.0
- @memberjunction/server-bootstrap-lite@4.2.0

## 4.1.0

### Patch Changes

- 77839a9: Enable cascade deletes for AI Agent and Prompt entities, add cross-file dependency detection and --delete-db-only flag to MetadataSync for proper deletion ordering, fix CodeGen duplicate variable names for self-referential FKs, add requireConnectivity config to QueryGen, and add Gemini JSON parser support to DBAutoDoc.
- Updated dependencies [f54a9e4]
- Updated dependencies [77839a9]
- Updated dependencies [9fab8ca]
- Updated dependencies [2ea241f]
- Updated dependencies [5af036f]
  - @memberjunction/sqlserver-dataprovider@4.1.0
  - @memberjunction/core@4.1.0
  - @memberjunction/server-bootstrap-lite@4.1.0
  - @memberjunction/core-entities-server@4.1.0
  - @memberjunction/core-entities@4.1.0
  - @memberjunction/ai-core-plus@4.1.0
  - @memberjunction/aiengine@4.1.0
  - @memberjunction/ai-prompts@4.1.0
  - @memberjunction/actions-base@4.1.0
  - @memberjunction/actions@4.1.0
  - @memberjunction/ai-provider-bundle@4.1.0
  - @memberjunction/ai@4.1.0
  - @memberjunction/config@4.1.0
  - @memberjunction/global@4.1.0

## 4.0.0

### Major Changes

- 8366d44: we goin' to 4.0!
- fe73344: Angular 21/Node 24/ESM everywhere, and more
- 5f6306c: 4.0

### Minor Changes

- e06f81c: changed SO much!

### Patch Changes

- Updated dependencies [2f86270]
- Updated dependencies [65b4274]
- Updated dependencies [8366d44]
- Updated dependencies [f159146]
- Updated dependencies [718b0ee]
- Updated dependencies [5c7f6ab]
- Updated dependencies [fe73344]
- Updated dependencies [5f6306c]
- Updated dependencies [e06f81c]
  - @memberjunction/aiengine@4.0.0
  - @memberjunction/core-entities-server@4.0.0
  - @memberjunction/sqlserver-dataprovider@4.0.0
  - @memberjunction/ai@4.0.0
  - @memberjunction/ai-core-plus@4.0.0
  - @memberjunction/ai-prompts@4.0.0
  - @memberjunction/ai-provider-bundle@4.0.0
  - @memberjunction/actions-base@4.0.0
  - @memberjunction/actions@4.0.0
  - @memberjunction/config@4.0.0
  - @memberjunction/core@4.0.0
  - @memberjunction/core-entities@4.0.0
  - @memberjunction/global@4.0.0
  - @memberjunction/server-bootstrap-lite@4.0.0

## 3.4.0

### Minor Changes

- a3961d5: feat(codegen): Add soft PK/FK support for messy databases

### Patch Changes

- b0944c9: Add multi-schema support with configurable schema placeholders to MJCLI migrate command, add configurable entity package name to CodeGen, and fix node-flyway diagnostic issues
- 3a71e4e: Fix large text field corruptions, cross-platform improvements, more robust environment variable parsing for boolean values
- e552e5f: no migration
- 38d9596: no migration - and this was actually a change for CodeGenAPI
- Updated dependencies [d596467]
- Updated dependencies [3a71e4e]
- Updated dependencies [18b4e65]
- Updated dependencies [a3961d5]
  - @memberjunction/ai-provider-bundle@3.4.0
  - @memberjunction/ai-prompts@3.4.0
  - @memberjunction/sqlserver-dataprovider@3.4.0
  - @memberjunction/config@3.4.0
  - @memberjunction/core-entities@3.4.0
  - @memberjunction/core@3.4.0
  - @memberjunction/core-entities-server@3.4.0
  - @memberjunction/actions@3.4.0
  - @memberjunction/aiengine@3.4.0
  - @memberjunction/ai-core-plus@3.4.0
  - @memberjunction/actions-base@3.4.0
  - @memberjunction/ai@3.4.0
  - @memberjunction/global@3.4.0

## 3.3.0

### Patch Changes

- Updated dependencies [ca551dd]
  - @memberjunction/core-entities@3.3.0
  - @memberjunction/ai-core-plus@3.3.0
  - @memberjunction/aiengine@3.3.0
  - @memberjunction/ai-prompts@3.3.0
  - @memberjunction/actions-base@3.3.0
  - @memberjunction/actions@3.3.0
  - @memberjunction/core-entities-server@3.3.0
  - @memberjunction/sqlserver-dataprovider@3.3.0
  - @memberjunction/ai-provider-bundle@3.3.0
  - @memberjunction/ai@3.3.0
  - @memberjunction/config@3.3.0
  - @memberjunction/core@3.3.0
  - @memberjunction/global@3.3.0

## 3.2.0

### Patch Changes

- Updated dependencies [039983c]
- Updated dependencies [6806a6c]
- Updated dependencies [582ca0c]
  - @memberjunction/core-entities@3.2.0
  - @memberjunction/ai-core-plus@3.2.0
  - @memberjunction/aiengine@3.2.0
  - @memberjunction/ai-prompts@3.2.0
  - @memberjunction/actions-base@3.2.0
  - @memberjunction/actions@3.2.0
  - @memberjunction/core-entities-server@3.2.0
  - @memberjunction/sqlserver-dataprovider@3.2.0
  - @memberjunction/ai-provider-bundle@3.2.0
  - @memberjunction/ai@3.2.0
  - @memberjunction/config@3.2.0
  - @memberjunction/core@3.2.0
  - @memberjunction/global@3.2.0

## 3.1.1

### Patch Changes

- @memberjunction/ai@3.1.1
- @memberjunction/ai-core-plus@3.1.1
- @memberjunction/aiengine@3.1.1
- @memberjunction/ai-prompts@3.1.1
- @memberjunction/ai-provider-bundle@3.1.1
- @memberjunction/actions-base@3.1.1
- @memberjunction/actions@3.1.1
- @memberjunction/config@3.1.1
- @memberjunction/core@3.1.1
- @memberjunction/core-entities@3.1.1
- @memberjunction/core-entities-server@3.1.1
- @memberjunction/global@3.1.1
- @memberjunction/sqlserver-dataprovider@3.1.1

## 3.0.0

### Major Changes

- f25f757: The foundation for MemberJunction v3.0's improved architecture, making it easier for developers to adopt and customize MJ for their needs.

### Patch Changes

- Updated dependencies [f25f757]
  - @memberjunction/config@3.0.0
  - @memberjunction/ai@3.0.0
  - @memberjunction/ai-core-plus@3.0.0
  - @memberjunction/aiengine@3.0.0
  - @memberjunction/ai-prompts@3.0.0
  - @memberjunction/ai-provider-bundle@3.0.0
  - @memberjunction/actions-base@3.0.0
  - @memberjunction/actions@3.0.0
  - @memberjunction/core@3.0.0
  - @memberjunction/core-entities@3.0.0
  - @memberjunction/core-entities-server@3.0.0
  - @memberjunction/global@3.0.0
  - @memberjunction/sqlserver-dataprovider@3.0.0

## 2.133.0

### Patch Changes

- Updated dependencies [c00bd13]
  - @memberjunction/core@2.133.0
  - @memberjunction/ai-core-plus@2.133.0
  - @memberjunction/aiengine@2.133.0
  - @memberjunction/ai-prompts@2.133.0
  - @memberjunction/actions-base@2.133.0
  - @memberjunction/actions@2.133.0
  - @memberjunction/core-entities@2.133.0
  - @memberjunction/core-entities-server@2.133.0
  - @memberjunction/sqlserver-dataprovider@2.133.0
  - @memberjunction/ai-provider-bundle@2.133.0
  - @memberjunction/ai@2.133.0
  - @memberjunction/global@2.133.0

## 2.132.0

### Patch Changes

- Updated dependencies [55a2b08]
  - @memberjunction/core@2.132.0
  - @memberjunction/ai-core-plus@2.132.0
  - @memberjunction/aiengine@2.132.0
  - @memberjunction/ai-prompts@2.132.0
  - @memberjunction/actions-base@2.132.0
  - @memberjunction/actions@2.132.0
  - @memberjunction/core-entities@2.132.0
  - @memberjunction/core-entities-server@2.132.0
  - @memberjunction/sqlserver-dataprovider@2.132.0
  - @memberjunction/ai-provider-bundle@2.132.0
  - @memberjunction/ai@2.132.0
  - @memberjunction/global@2.132.0

## 2.131.0

### Patch Changes

- Updated dependencies [280a4c7]
- Updated dependencies [81598e3]
  - @memberjunction/core@2.131.0
  - @memberjunction/ai-core-plus@2.131.0
  - @memberjunction/aiengine@2.131.0
  - @memberjunction/ai-prompts@2.131.0
  - @memberjunction/actions-base@2.131.0
  - @memberjunction/actions@2.131.0
  - @memberjunction/core-entities@2.131.0
  - @memberjunction/core-entities-server@2.131.0
  - @memberjunction/sqlserver-dataprovider@2.131.0
  - @memberjunction/ai-provider-bundle@2.131.0
  - @memberjunction/ai@2.131.0
  - @memberjunction/global@2.131.0

## 2.130.1

### Patch Changes

- @memberjunction/ai@2.130.1
- @memberjunction/ai-core-plus@2.130.1
- @memberjunction/aiengine@2.130.1
- @memberjunction/ai-prompts@2.130.1
- @memberjunction/ai-provider-bundle@2.130.1
- @memberjunction/actions-base@2.130.1
- @memberjunction/actions@2.130.1
- @memberjunction/core@2.130.1
- @memberjunction/core-entities@2.130.1
- @memberjunction/core-entities-server@2.130.1
- @memberjunction/global@2.130.1
- @memberjunction/sqlserver-dataprovider@2.130.1

## 2.130.0

### Patch Changes

- Updated dependencies [83ae347]
- Updated dependencies [9f2ece4]
- Updated dependencies [02e84a2]
  - @memberjunction/ai@2.130.0
  - @memberjunction/ai-core-plus@2.130.0
  - @memberjunction/aiengine@2.130.0
  - @memberjunction/ai-prompts@2.130.0
  - @memberjunction/ai-provider-bundle@2.130.0
  - @memberjunction/sqlserver-dataprovider@2.130.0
  - @memberjunction/core@2.130.0
  - @memberjunction/core-entities-server@2.130.0
  - @memberjunction/actions@2.130.0
  - @memberjunction/core-entities@2.130.0
  - @memberjunction/actions-base@2.130.0
  - @memberjunction/global@2.130.0

## 2.129.0

### Patch Changes

- 0fb62af: Move GraphQL type name utilities to @memberjunction/core and clean up unused imports
- 7d42aa5: Fix non-deterministic entity ordering in metadata system and remove redundant entity sorting in CodeGen
- Updated dependencies [c391d7d]
- Updated dependencies [8c412cf]
- Updated dependencies [fbae243]
- Updated dependencies [6ce6e67]
- Updated dependencies [0fb62af]
- Updated dependencies [7d42aa5]
- Updated dependencies [c7e38aa]
- Updated dependencies [7a39231]
  - @memberjunction/core@2.129.0
  - @memberjunction/global@2.129.0
  - @memberjunction/sqlserver-dataprovider@2.129.0
  - @memberjunction/ai-core-plus@2.129.0
  - @memberjunction/ai-prompts@2.129.0
  - @memberjunction/aiengine@2.129.0
  - @memberjunction/ai-provider-bundle@2.129.0
  - @memberjunction/core-entities@2.129.0
  - @memberjunction/core-entities-server@2.129.0
  - @memberjunction/actions-base@2.129.0
  - @memberjunction/actions@2.129.0
  - @memberjunction/ai@2.129.0

## 2.128.0

### Patch Changes

- Updated dependencies [f407abe]
- Updated dependencies [5f70858]
  - @memberjunction/core@2.128.0
  - @memberjunction/ai-prompts@2.128.0
  - @memberjunction/core-entities@2.128.0
  - @memberjunction/ai-provider-bundle@2.128.0
  - @memberjunction/ai-core-plus@2.128.0
  - @memberjunction/aiengine@2.128.0
  - @memberjunction/actions-base@2.128.0
  - @memberjunction/actions@2.128.0
  - @memberjunction/core-entities-server@2.128.0
  - @memberjunction/sqlserver-dataprovider@2.128.0
  - @memberjunction/ai@2.128.0
  - @memberjunction/global@2.128.0

## 2.127.0

### Patch Changes

- Updated dependencies [0e56e97]
- Updated dependencies [c7c3378]
- Updated dependencies [b748848]
  - @memberjunction/ai-core-plus@2.127.0
  - @memberjunction/core@2.127.0
  - @memberjunction/global@2.127.0
  - @memberjunction/core-entities@2.127.0
  - @memberjunction/core-entities-server@2.127.0
  - @memberjunction/aiengine@2.127.0
  - @memberjunction/ai-prompts@2.127.0
  - @memberjunction/actions@2.127.0
  - @memberjunction/actions-base@2.127.0
  - @memberjunction/sqlserver-dataprovider@2.127.0
  - @memberjunction/ai@2.127.0
  - @memberjunction/ai-provider-bundle@2.127.0

## 2.126.1

### Patch Changes

- @memberjunction/ai@2.126.1
- @memberjunction/ai-core-plus@2.126.1
- @memberjunction/aiengine@2.126.1
- @memberjunction/ai-prompts@2.126.1
- @memberjunction/ai-provider-bundle@2.126.1
- @memberjunction/actions-base@2.126.1
- @memberjunction/actions@2.126.1
- @memberjunction/core@2.126.1
- @memberjunction/core-entities@2.126.1
- @memberjunction/core-entities-server@2.126.1
- @memberjunction/global@2.126.1
- @memberjunction/sqlserver-dataprovider@2.126.1

## 2.126.0

### Patch Changes

- Updated dependencies [703221e]
  - @memberjunction/core@2.126.0
  - @memberjunction/core-entities-server@2.126.0
  - @memberjunction/ai-core-plus@2.126.0
  - @memberjunction/aiengine@2.126.0
  - @memberjunction/ai-prompts@2.126.0
  - @memberjunction/actions-base@2.126.0
  - @memberjunction/actions@2.126.0
  - @memberjunction/core-entities@2.126.0
  - @memberjunction/sqlserver-dataprovider@2.126.0
  - @memberjunction/ai-provider-bundle@2.126.0
  - @memberjunction/ai@2.126.0
  - @memberjunction/global@2.126.0

## 2.125.0

### Patch Changes

- Updated dependencies [bd4aa3d]
  - @memberjunction/core@2.125.0
  - @memberjunction/core-entities@2.125.0
  - @memberjunction/ai-core-plus@2.125.0
  - @memberjunction/aiengine@2.125.0
  - @memberjunction/ai-prompts@2.125.0
  - @memberjunction/actions-base@2.125.0
  - @memberjunction/actions@2.125.0
  - @memberjunction/core-entities-server@2.125.0
  - @memberjunction/sqlserver-dataprovider@2.125.0
  - @memberjunction/ai-provider-bundle@2.125.0
  - @memberjunction/ai@2.125.0
  - @memberjunction/global@2.125.0

## 2.124.0

### Patch Changes

- Updated dependencies [75058a9]
- Updated dependencies [cabe329]
- Updated dependencies [629cf5a]
  - @memberjunction/core@2.124.0
  - @memberjunction/core-entities@2.124.0
  - @memberjunction/ai-core-plus@2.124.0
  - @memberjunction/ai-prompts@2.124.0
  - @memberjunction/aiengine@2.124.0
  - @memberjunction/actions-base@2.124.0
  - @memberjunction/actions@2.124.0
  - @memberjunction/core-entities-server@2.124.0
  - @memberjunction/sqlserver-dataprovider@2.124.0
  - @memberjunction/ai-provider-bundle@2.124.0
  - @memberjunction/ai@2.124.0
  - @memberjunction/global@2.124.0

## 2.123.1

### Patch Changes

- @memberjunction/ai@2.123.1
- @memberjunction/ai-core-plus@2.123.1
- @memberjunction/aiengine@2.123.1
- @memberjunction/ai-prompts@2.123.1
- @memberjunction/ai-provider-bundle@2.123.1
- @memberjunction/actions-base@2.123.1
- @memberjunction/actions@2.123.1
- @memberjunction/core@2.123.1
- @memberjunction/core-entities@2.123.1
- @memberjunction/core-entities-server@2.123.1
- @memberjunction/global@2.123.1
- @memberjunction/sqlserver-dataprovider@2.123.1

## 2.123.0

### Patch Changes

- Updated dependencies [0944f59]
  - @memberjunction/ai-core-plus@2.123.0
  - @memberjunction/aiengine@2.123.0
  - @memberjunction/ai-prompts@2.123.0
  - @memberjunction/actions@2.123.0
  - @memberjunction/core-entities-server@2.123.0
  - @memberjunction/sqlserver-dataprovider@2.123.0
  - @memberjunction/ai-provider-bundle@2.123.0
  - @memberjunction/ai@2.123.0
  - @memberjunction/actions-base@2.123.0
  - @memberjunction/core@2.123.0
  - @memberjunction/core-entities@2.123.0
  - @memberjunction/global@2.123.0

## 2.122.2

### Patch Changes

- 81f0c44: Add comprehensive dependency management system with automated detection and fixes, optimize migration validation workflow to only trigger on migration file changes
- Updated dependencies [81f0c44]
  - @memberjunction/ai-prompts@2.122.2
  - @memberjunction/core-entities@2.122.2
  - @memberjunction/core-entities-server@2.122.2
  - @memberjunction/sqlserver-dataprovider@2.122.2
  - @memberjunction/ai-provider-bundle@2.122.2
  - @memberjunction/actions@2.122.2
  - @memberjunction/ai-core-plus@2.122.2
  - @memberjunction/aiengine@2.122.2
  - @memberjunction/actions-base@2.122.2
  - @memberjunction/ai@2.122.2
  - @memberjunction/core@2.122.2
  - @memberjunction/global@2.122.2

## 2.122.1

### Patch Changes

- @memberjunction/ai@2.122.1
- @memberjunction/aiengine@2.122.1
- @memberjunction/ai-provider-bundle@2.122.1
- @memberjunction/actions@2.122.1
- @memberjunction/core@2.122.1
- @memberjunction/core-entities@2.122.1
- @memberjunction/core-entities-server@2.122.1
- @memberjunction/global@2.122.1
- @memberjunction/sqlserver-dataprovider@2.122.1

## 2.122.0

### Patch Changes

- 390070c: Fix CodeGen View Generation for Table-Per-Type Inheritance Pattern
- Updated dependencies [6de83ec]
- Updated dependencies [c989c45]
  - @memberjunction/core@2.122.0
  - @memberjunction/core-entities-server@2.122.0
  - @memberjunction/sqlserver-dataprovider@2.122.0
  - @memberjunction/core-entities@2.122.0
  - @memberjunction/aiengine@2.122.0
  - @memberjunction/actions@2.122.0
  - @memberjunction/ai-provider-bundle@2.122.0
  - @memberjunction/ai@2.122.0
  - @memberjunction/global@2.122.0

## 2.121.0

### Patch Changes

- Updated dependencies [a2bef0a]
- Updated dependencies [7d5a046]
  - @memberjunction/core@2.121.0
  - @memberjunction/ai@2.121.0
  - @memberjunction/aiengine@2.121.0
  - @memberjunction/actions@2.121.0
  - @memberjunction/core-entities@2.121.0
  - @memberjunction/core-entities-server@2.121.0
  - @memberjunction/sqlserver-dataprovider@2.121.0
  - @memberjunction/ai-provider-bundle@2.121.0
  - @memberjunction/global@2.121.0

## 2.120.0

### Patch Changes

- Updated dependencies [3074b66]
- Updated dependencies [60a1831]
- Updated dependencies [5dc805c]
  - @memberjunction/core@2.120.0
  - @memberjunction/aiengine@2.120.0
  - @memberjunction/actions@2.120.0
  - @memberjunction/core-entities@2.120.0
  - @memberjunction/core-entities-server@2.120.0
  - @memberjunction/sqlserver-dataprovider@2.120.0
  - @memberjunction/ai@2.120.0
  - @memberjunction/ai-provider-bundle@2.120.0
  - @memberjunction/global@2.120.0

## 2.119.0

### Minor Changes

- 139fd77: migration

### Patch Changes

- ed2394c: Add sample query generation feature with configurable maxTokens and maxTables options, fix config validation errors for commands that don't need database connection, and update DBAutoDoc documentation
- Updated dependencies [7dd7cca]
  - @memberjunction/core@2.119.0
  - @memberjunction/aiengine@2.119.0
  - @memberjunction/actions@2.119.0
  - @memberjunction/core-entities@2.119.0
  - @memberjunction/core-entities-server@2.119.0
  - @memberjunction/sqlserver-dataprovider@2.119.0
  - @memberjunction/ai@2.119.0
  - @memberjunction/ai-provider-bundle@2.119.0
  - @memberjunction/global@2.119.0

## 2.118.0

### Patch Changes

- Updated dependencies [264c57a]
- Updated dependencies [096ece6]
- Updated dependencies [78721d8]
  - @memberjunction/core-entities@2.118.0
  - @memberjunction/core-entities-server@2.118.0
  - @memberjunction/core@2.118.0
  - @memberjunction/aiengine@2.118.0
  - @memberjunction/actions@2.118.0
  - @memberjunction/sqlserver-dataprovider@2.118.0
  - @memberjunction/ai@2.118.0
  - @memberjunction/ai-provider-bundle@2.118.0
  - @memberjunction/global@2.118.0

## 2.117.0

### Minor Changes

- 24b0734: migration

### Patch Changes

- Updated dependencies [8c092ec]
  - @memberjunction/core@2.117.0
  - @memberjunction/aiengine@2.117.0
  - @memberjunction/actions@2.117.0
  - @memberjunction/core-entities@2.117.0
  - @memberjunction/core-entities-server@2.117.0
  - @memberjunction/sqlserver-dataprovider@2.117.0
  - @memberjunction/ai@2.117.0
  - @memberjunction/ai-provider-bundle@2.117.0
  - @memberjunction/global@2.117.0

## 2.116.0

### Minor Changes

- 85542e4: migration

### Patch Changes

- 723a32d: Handle special characters in sql server connection parameters for sqlcmd on Mac and Windows
- a860a7d: fix(agents): Pass dataSource context to agent execution.

  feat(codegen): Sync SchemaInfo from database schemas with extended properties. CodeGen now automatically synchronizes SchemaInfo records from database schemas, capturing MS_Description extended properties as schema descriptions. This includes a new Description column on SchemaInfo table, vwSQLSchemas view for querying schemas with extended properties, spUpdateSchemaInfoFromDatabase stored procedure for automatic sync, and integration into the CodeGen workflow to run on every execution.

- Updated dependencies [81bb7a4]
- Updated dependencies [a8d5592]
  - @memberjunction/core@2.116.0
  - @memberjunction/global@2.116.0
  - @memberjunction/aiengine@2.116.0
  - @memberjunction/actions@2.116.0
  - @memberjunction/core-entities@2.116.0
  - @memberjunction/core-entities-server@2.116.0
  - @memberjunction/sqlserver-dataprovider@2.116.0
  - @memberjunction/ai@2.116.0
  - @memberjunction/ai-provider-bundle@2.116.0

## 2.115.0

### Minor Changes

- c29e21b: migration

### Patch Changes

- Updated dependencies [2e0fe8b]
  - @memberjunction/aiengine@2.115.0
  - @memberjunction/actions@2.115.0
  - @memberjunction/core-entities-server@2.115.0
  - @memberjunction/sqlserver-dataprovider@2.115.0
  - @memberjunction/ai@2.115.0
  - @memberjunction/ai-provider-bundle@2.115.0
  - @memberjunction/core@2.115.0
  - @memberjunction/core-entities@2.115.0
  - @memberjunction/global@2.115.0

## 2.114.0

### Patch Changes

- 8f91cbe: Bug fixes and logging improvements to codegen
  - @memberjunction/ai@2.114.0
  - @memberjunction/aiengine@2.114.0
  - @memberjunction/ai-provider-bundle@2.114.0
  - @memberjunction/actions@2.114.0
  - @memberjunction/core@2.114.0
  - @memberjunction/core-entities@2.114.0
  - @memberjunction/core-entities-server@2.114.0
  - @memberjunction/global@2.114.0
  - @memberjunction/sqlserver-dataprovider@2.114.0

## 2.113.2

### Patch Changes

- Updated dependencies [61d1df4]
  - @memberjunction/core@2.113.2
  - @memberjunction/aiengine@2.113.2
  - @memberjunction/actions@2.113.2
  - @memberjunction/core-entities@2.113.2
  - @memberjunction/core-entities-server@2.113.2
  - @memberjunction/sqlserver-dataprovider@2.113.2
  - @memberjunction/ai@2.113.2
  - @memberjunction/ai-provider-bundle@2.113.2
  - @memberjunction/global@2.113.2

## 2.112.0

### Patch Changes

- Updated dependencies [e237ca9]
- Updated dependencies [c126b59]
  - @memberjunction/sqlserver-dataprovider@2.112.0
  - @memberjunction/aiengine@2.112.0
  - @memberjunction/global@2.112.0
  - @memberjunction/core-entities-server@2.112.0
  - @memberjunction/actions@2.112.0
  - @memberjunction/ai@2.112.0
  - @memberjunction/core@2.112.0
  - @memberjunction/core-entities@2.112.0
  - @memberjunction/ai-provider-bundle@2.112.0

## 2.110.1

### Patch Changes

- @memberjunction/ai@2.110.1
- @memberjunction/aiengine@2.110.1
- @memberjunction/ai-provider-bundle@2.110.1
- @memberjunction/actions@2.110.1
- @memberjunction/core@2.110.1
- @memberjunction/core-entities@2.110.1
- @memberjunction/core-entities-server@2.110.1
- @memberjunction/global@2.110.1
- @memberjunction/sqlserver-dataprovider@2.110.1

## 2.110.0

### Patch Changes

- 02d72ff: - Sort Zod schema entity field values by sequence in CodeGen for consistent ordering
  - Add unique constraints to QueryCategory and Query tables to prevent duplicates
  - Improve concurrent query creation handling in CreateQueryResolver
  - Fix metadata provider usage in entity server classes
  - Remove automatic error logging from SQLServerDataProvider
- Updated dependencies [02d72ff]
- Updated dependencies [d2d7ab9]
- Updated dependencies [c8b9aca]
  - @memberjunction/core-entities@2.110.0
  - @memberjunction/sqlserver-dataprovider@2.110.0
  - @memberjunction/core-entities-server@2.110.0
  - @memberjunction/aiengine@2.110.0
  - @memberjunction/actions@2.110.0
  - @memberjunction/ai@2.110.0
  - @memberjunction/ai-provider-bundle@2.110.0
  - @memberjunction/core@2.110.0
  - @memberjunction/global@2.110.0

## 2.109.0

### Patch Changes

- Updated dependencies [6e45c17]
- Updated dependencies [a38989b]
  - @memberjunction/core-entities@2.109.0
  - @memberjunction/aiengine@2.109.0
  - @memberjunction/actions@2.109.0
  - @memberjunction/core-entities-server@2.109.0
  - @memberjunction/sqlserver-dataprovider@2.109.0
  - @memberjunction/ai@2.109.0
  - @memberjunction/ai-provider-bundle@2.109.0
  - @memberjunction/core@2.109.0
  - @memberjunction/global@2.109.0

## 2.108.0

### Patch Changes

- Updated dependencies [687e2ae]
- Updated dependencies [656d86c]
  - @memberjunction/aiengine@2.108.0
  - @memberjunction/ai@2.108.0
  - @memberjunction/actions@2.108.0
  - @memberjunction/core-entities@2.108.0
  - @memberjunction/core-entities-server@2.108.0
  - @memberjunction/sqlserver-dataprovider@2.108.0
  - @memberjunction/ai-provider-bundle@2.108.0
  - @memberjunction/core@2.108.0
  - @memberjunction/global@2.108.0

## 2.107.0

### Patch Changes

- @memberjunction/ai@2.107.0
- @memberjunction/aiengine@2.107.0
- @memberjunction/ai-provider-bundle@2.107.0
- @memberjunction/actions@2.107.0
- @memberjunction/core@2.107.0
- @memberjunction/core-entities@2.107.0
- @memberjunction/core-entities-server@2.107.0
- @memberjunction/global@2.107.0
- @memberjunction/sqlserver-dataprovider@2.107.0

## 2.106.0

### Minor Changes

- 3ca1b36: Fix: Database default value handling in CodeGen and MetadataSync This changeset fixes issues with non-nullable fields that have database-defined default values. CodeGen now properly handles NULL parameters for these fields by wrapping them in ISNULL checks in stored procedures, and MetadataSync correctly applies defaults from .mj-sync.json configuration files.

### Patch Changes

- @memberjunction/ai@2.106.0
- @memberjunction/aiengine@2.106.0
- @memberjunction/ai-provider-bundle@2.106.0
- @memberjunction/actions@2.106.0
- @memberjunction/core@2.106.0
- @memberjunction/core-entities@2.106.0
- @memberjunction/core-entities-server@2.106.0
- @memberjunction/global@2.106.0
- @memberjunction/sqlserver-dataprovider@2.106.0

## 2.105.0

### Minor Changes

- f215288: Add Root fkeys via CodeGen Run - migration

### Patch Changes

- dc50349: Add graphql support for datetime2, smalldatetime
- 9b67e0c: This release addresses critical stability issues across build processes, runtime execution, and AI model management in the MemberJunction platform. The changes focus on three main areas: production build reliability, database migration consistency, and intelligent AI error handling.

  Resolved critical issues where Angular production builds with optimization enabled would remove essential classes through aggressive tree-shaking. Moved `TemplateEntityExtended` to `@memberjunction/core-entities` and created new `@memberjunction/ai-provider-bundle` package to centralize AI provider loading while maintaining clean separation between core infrastructure and provider implementations. Added `LoadEntityCommunicationsEngineClient()` calls to prevent removal of inherited singleton methods. These changes prevent runtime errors in production deployments where previously registered classes would become inaccessible, while improving architectural separation of concerns.

  Enhanced CodeGen SQL generation to use `IF OBJECT_ID()` patterns instead of `DROP ... IF EXISTS` syntax, fixing silent failures with Flyway placeholder substitution. Improved validator generation to properly handle nullable fields and correctly set `result.Success` status. Centralized GraphQL type name generation using schema-aware naming (`{schema}_{basetable}_`) to eliminate type collisions between entities with identical base table names across different schemas. These changes ensure reliable database migrations and prevent recurring cascade delete regressions.

  Implemented sophisticated error classification with new `NoCredit` error type for billing failures, message-first error detection, and permissive failover for 403 errors. Added hierarchical configuration-aware failover that respects configuration boundaries (Production vs Development models) while maintaining candidate list caching for performance. Enhanced error analysis to properly classify credit/quota issues and enable appropriate failover behavior.

  Improved model selection caching by checking all candidates for valid API keys instead of stopping at first match, ensuring retry logic has access to complete list of viable model/vendor combinations. Added `extractValidCandidates()` method to `AIModelSelectionInfo` class and `buildCandidatesFromSelectionInfo()` helper to properly reconstruct candidate lists from selection metadata during hierarchical template execution.

  Enhanced error-based retry and failover with intelligent handling for authentication and rate limit errors. Authentication errors now trigger vendor-level filtering (excluding all models from vendors with invalid API keys) and immediate failover to different vendors. Rate limit errors now retry the same model/vendor using configurable `MaxRetries` (default: 3) with backoff delay based on `RetryStrategy` (Fixed/Linear/Exponential) before failing over. Improved log messages with human-readable formatting showing model/vendor names, time in seconds, and clear status indicators. Fixed MJCLI sync commands to properly propagate exit codes for CI/CD integration.

- Updated dependencies [4807f35]
- Updated dependencies [9b67e0c]
  - @memberjunction/core-entities@2.105.0
  - @memberjunction/ai@2.105.0
  - @memberjunction/aiengine@2.105.0
  - @memberjunction/ai-provider-bundle@2.105.0
  - @memberjunction/core-entities-server@2.105.0
  - @memberjunction/sqlserver-dataprovider@2.105.0
  - @memberjunction/actions@2.105.0
  - @memberjunction/core@2.105.0
  - @memberjunction/global@2.105.0

## 2.104.0

### Patch Changes

- 883933e: CodeGen SQL Dependency Ordering and Cascade Delete Fixes Fix critical CodeGen bugs causing SQL dependency errors and preventing cascade delete regeneration for modified entities.
  - Add TempBatchFile utility class for dependency-ordered SQL execution
  - Temp batch files maintain CodeGen log order (correct dependency order) for execution
  - Combined \_all_entities.sql files remain alphabetical for clean git diffs
  - Add SQL Server severity handling with -V 17 flag (only fail on severity ≥17 system errors)
  - Fix EntityField sequence collisions with dynamic offset based on max existing sequence per entity
  - Skip self-referential FKs in cascade delete dependency analysis
    Enhance topological sort to handle circular dependencies gracefully
  - Add proper cleanup of temp files on success and error paths
- 6e7f14a: Fix stored procedure name construction for entities with special characters in
  names. Changed fallback logic to use `BaseTableCodeName` instead of `ClassName`
  when `spCreate`, `spUpdate`, or `spDelete` fields are null. This prevents
  incorrect SP names like `spUpdateMJ_ComponentLibraries` (from ClassName) and
  ensures correct names like `spUpdateComponentLibrary` (from BaseTableCodeName)
  that match actual database stored procedures.
- Updated dependencies [aafa827]
- Updated dependencies [2ff5428]
- Updated dependencies [4567af3]
- Updated dependencies [9ad6353]
- Updated dependencies [6e7f14a]
  - @memberjunction/ai-anthropic@2.104.0
  - @memberjunction/ai-openai@2.104.0
  - @memberjunction/global@2.104.0
  - @memberjunction/core-entities-server@2.104.0
  - @memberjunction/core-entities@2.104.0
  - @memberjunction/sqlserver-dataprovider@2.104.0
  - @memberjunction/actions@2.104.0
  - @memberjunction/ai@2.104.0
  - @memberjunction/aiengine@2.104.0
  - @memberjunction/ai-groq@2.104.0
  - @memberjunction/ai-mistral@2.104.0
  - @memberjunction/core@2.104.0

## 2.103.0

### Patch Changes

- addf572: Bump all packages to 2.101.0
- Updated dependencies [bd75336]
- Updated dependencies [addf572]
- Updated dependencies [3ba01de]
- Updated dependencies [a38eec3]
  - @memberjunction/core@2.103.0
  - @memberjunction/ai-anthropic@2.103.0
  - @memberjunction/sqlserver-dataprovider@2.103.0
  - @memberjunction/ai-mistral@2.103.0
  - @memberjunction/core-entities-server@2.103.0
  - @memberjunction/ai-openai@2.103.0
  - @memberjunction/ai-groq@2.103.0
  - @memberjunction/actions@2.103.0
  - @memberjunction/core-entities@2.103.0
  - @memberjunction/aiengine@2.103.0
  - @memberjunction/global@2.103.0
  - @memberjunction/ai@2.103.0

## 2.100.3

### Patch Changes

- @memberjunction/core-entities@2.100.3
- @memberjunction/aiengine@2.100.3
- @memberjunction/actions@2.100.3
- @memberjunction/core-entities-server@2.100.3
- @memberjunction/sqlserver-dataprovider@2.100.3
- @memberjunction/ai@2.100.3
- @memberjunction/ai-anthropic@2.100.3
- @memberjunction/ai-groq@2.100.3
- @memberjunction/ai-mistral@2.100.3
- @memberjunction/ai-openai@2.100.3
- @memberjunction/core@2.100.3
- @memberjunction/global@2.100.3

## 2.100.2

### Patch Changes

- @memberjunction/ai@2.100.2
- @memberjunction/aiengine@2.100.2
- @memberjunction/ai-anthropic@2.100.2
- @memberjunction/ai-groq@2.100.2
- @memberjunction/ai-mistral@2.100.2
- @memberjunction/ai-openai@2.100.2
- @memberjunction/actions@2.100.2
- @memberjunction/core@2.100.2
- @memberjunction/core-entities@2.100.2
- @memberjunction/core-entities-server@2.100.2
- @memberjunction/global@2.100.2
- @memberjunction/sqlserver-dataprovider@2.100.2

## 2.100.1

### Patch Changes

- @memberjunction/ai@2.100.1
- @memberjunction/aiengine@2.100.1
- @memberjunction/ai-anthropic@2.100.1
- @memberjunction/ai-groq@2.100.1
- @memberjunction/ai-mistral@2.100.1
- @memberjunction/ai-openai@2.100.1
- @memberjunction/actions@2.100.1
- @memberjunction/core@2.100.1
- @memberjunction/core-entities@2.100.1
- @memberjunction/core-entities-server@2.100.1
- @memberjunction/global@2.100.1
- @memberjunction/sqlserver-dataprovider@2.100.1

## 2.100.0

### Patch Changes

- Updated dependencies [5f76e3a]
- Updated dependencies [ffc2c1a]
  - @memberjunction/core@2.100.0
  - @memberjunction/core-entities@2.100.0
  - @memberjunction/aiengine@2.100.0
  - @memberjunction/actions@2.100.0
  - @memberjunction/core-entities-server@2.100.0
  - @memberjunction/sqlserver-dataprovider@2.100.0
  - @memberjunction/ai@2.100.0
  - @memberjunction/ai-anthropic@2.100.0
  - @memberjunction/ai-groq@2.100.0
  - @memberjunction/ai-mistral@2.100.0
  - @memberjunction/ai-openai@2.100.0
  - @memberjunction/global@2.100.0

## 2.99.0

### Patch Changes

- Updated dependencies [eb7677d]
- Updated dependencies [8bbb0a9]
  - @memberjunction/core-entities@2.99.0
  - @memberjunction/core@2.99.0
  - @memberjunction/aiengine@2.99.0
  - @memberjunction/actions@2.99.0
  - @memberjunction/core-entities-server@2.99.0
  - @memberjunction/sqlserver-dataprovider@2.99.0
  - @memberjunction/ai@2.99.0
  - @memberjunction/ai-anthropic@2.99.0
  - @memberjunction/ai-groq@2.99.0
  - @memberjunction/ai-mistral@2.99.0
  - @memberjunction/ai-openai@2.99.0
  - @memberjunction/global@2.99.0

## 2.98.0

### Patch Changes

- @memberjunction/ai@2.98.0
- @memberjunction/aiengine@2.98.0
- @memberjunction/ai-anthropic@2.98.0
- @memberjunction/ai-groq@2.98.0
- @memberjunction/ai-mistral@2.98.0
- @memberjunction/ai-openai@2.98.0
- @memberjunction/actions@2.98.0
- @memberjunction/core@2.98.0
- @memberjunction/core-entities@2.98.0
- @memberjunction/core-entities-server@2.98.0
- @memberjunction/global@2.98.0
- @memberjunction/sqlserver-dataprovider@2.98.0

## 2.97.0

### Patch Changes

- @memberjunction/core-entities@2.97.0
- @memberjunction/aiengine@2.97.0
- @memberjunction/actions@2.97.0
- @memberjunction/core-entities-server@2.97.0
- @memberjunction/sqlserver-dataprovider@2.97.0
- @memberjunction/ai@2.97.0
- @memberjunction/ai-anthropic@2.97.0
- @memberjunction/ai-groq@2.97.0
- @memberjunction/ai-mistral@2.97.0
- @memberjunction/ai-openai@2.97.0
- @memberjunction/core@2.97.0
- @memberjunction/global@2.97.0

## 2.96.0

### Patch Changes

- Updated dependencies [01dcfde]
  - @memberjunction/core@2.96.0
  - @memberjunction/aiengine@2.96.0
  - @memberjunction/actions@2.96.0
  - @memberjunction/core-entities@2.96.0
  - @memberjunction/core-entities-server@2.96.0
  - @memberjunction/sqlserver-dataprovider@2.96.0
  - @memberjunction/ai@2.96.0
  - @memberjunction/ai-anthropic@2.96.0
  - @memberjunction/ai-groq@2.96.0
  - @memberjunction/ai-mistral@2.96.0
  - @memberjunction/ai-openai@2.96.0
  - @memberjunction/global@2.96.0

## 2.95.0

### Patch Changes

- Updated dependencies [a54c014]
  - @memberjunction/core@2.95.0
  - @memberjunction/aiengine@2.95.0
  - @memberjunction/actions@2.95.0
  - @memberjunction/core-entities@2.95.0
  - @memberjunction/core-entities-server@2.95.0
  - @memberjunction/sqlserver-dataprovider@2.95.0
  - @memberjunction/ai@2.95.0
  - @memberjunction/ai-anthropic@2.95.0
  - @memberjunction/ai-groq@2.95.0
  - @memberjunction/ai-mistral@2.95.0
  - @memberjunction/ai-openai@2.95.0
  - @memberjunction/global@2.95.0

## 2.94.0

### Patch Changes

- @memberjunction/core-entities@2.94.0
- @memberjunction/aiengine@2.94.0
- @memberjunction/actions@2.94.0
- @memberjunction/core-entities-server@2.94.0
- @memberjunction/sqlserver-dataprovider@2.94.0
- @memberjunction/ai@2.94.0
- @memberjunction/ai-anthropic@2.94.0
- @memberjunction/ai-groq@2.94.0
- @memberjunction/ai-mistral@2.94.0
- @memberjunction/ai-openai@2.94.0
- @memberjunction/core@2.94.0
- @memberjunction/global@2.94.0

## 2.93.0

### Patch Changes

- 103e4a9: Added comprehensive tracking fields to AI execution entities:
  - **AIAgentRun**: Added `RunName`, `Comment`, and `ParentID` fields for better run identification and hierarchical tracking
  - **AIPromptRun**: Added `RunName`, `Comment`, and `ParentID` fields for consistent tracking across prompt executions
  - **AIAgentRunStep**: Added `Comment` and `ParentID` fields for detailed step-level tracking
  - **Flow Agent Type**: Added support for Chat message handling to properly bubble up messages from sub-agents to users
  - **Action Execution**: Enhanced action execution logging by capturing input data (action name and parameters) in step entities
  - **CodeGen SQL Execution**: Fixed QUOTED_IDENTIFIER issues by adding `-I` flag to sqlcmd execution (required for indexed views and computed columns)
  - **MetadataSync Push Service**: Improved error reporting with detailed context for field processing failures, lookup failures, and save errors
  - Database migration `V202508231445__v2.93.0` adds the new tracking fields with proper constraints and metadata
  - Updated all generated entity classes, GraphQL types, and Angular forms to support the new fields
  - Enhanced error diagnostics in push service to help identify root causes of sync failures

- Updated dependencies [f8757aa]
- Updated dependencies [103e4a9]
- Updated dependencies [7f465b5]
  - @memberjunction/core@2.93.0
  - @memberjunction/sqlserver-dataprovider@2.93.0
  - @memberjunction/core-entities@2.93.0
  - @memberjunction/aiengine@2.93.0
  - @memberjunction/actions@2.93.0
  - @memberjunction/core-entities-server@2.93.0
  - @memberjunction/ai@2.93.0
  - @memberjunction/ai-anthropic@2.93.0
  - @memberjunction/ai-groq@2.93.0
  - @memberjunction/ai-mistral@2.93.0
  - @memberjunction/ai-openai@2.93.0
  - @memberjunction/global@2.93.0

## 2.92.0

### Patch Changes

- Updated dependencies [8fb03df]
- Updated dependencies [5817bac]
  - @memberjunction/core@2.92.0
  - @memberjunction/sqlserver-dataprovider@2.92.0
  - @memberjunction/core-entities@2.92.0
  - @memberjunction/core-entities-server@2.92.0
  - @memberjunction/aiengine@2.92.0
  - @memberjunction/actions@2.92.0
  - @memberjunction/ai@2.92.0
  - @memberjunction/ai-anthropic@2.92.0
  - @memberjunction/ai-groq@2.92.0
  - @memberjunction/ai-mistral@2.92.0
  - @memberjunction/ai-openai@2.92.0
  - @memberjunction/global@2.92.0

## 2.91.0

### Patch Changes

- 70bf265: Fixed CodeGen Database Schema JSON generation errors caused by unescaped control characters
  - Added comprehensive JSON string escaping function to handle all control characters (newlines, tabs, carriage returns, etc.)
  - Fixed null reference errors when dbSchemaJSONOutput configuration is missing or incomplete
  - Applied proper escaping to all string fields in JSON output (entity names, descriptions, field names, types, etc.)
  - Ensures generated JSON files are valid and can be parsed without errors

- Updated dependencies [f703033]
- Updated dependencies [6476d74]
  - @memberjunction/core@2.91.0
  - @memberjunction/core-entities@2.91.0
  - @memberjunction/core-entities-server@2.91.0
  - @memberjunction/aiengine@2.91.0
  - @memberjunction/actions@2.91.0
  - @memberjunction/sqlserver-dataprovider@2.91.0
  - @memberjunction/ai@2.91.0
  - @memberjunction/ai-anthropic@2.91.0
  - @memberjunction/ai-groq@2.91.0
  - @memberjunction/ai-mistral@2.91.0
  - @memberjunction/ai-openai@2.91.0
  - @memberjunction/global@2.91.0

## 2.90.0

### Patch Changes

- Updated dependencies [146ebcc]
- Updated dependencies [d5d26d7]
- Updated dependencies [1e7eb76]
  - @memberjunction/aiengine@2.90.0
  - @memberjunction/core@2.90.0
  - @memberjunction/core-entities@2.90.0
  - @memberjunction/core-entities-server@2.90.0
  - @memberjunction/actions@2.90.0
  - @memberjunction/sqlserver-dataprovider@2.90.0
  - @memberjunction/ai@2.90.0
  - @memberjunction/ai-anthropic@2.90.0
  - @memberjunction/ai-groq@2.90.0
  - @memberjunction/ai-mistral@2.90.0
  - @memberjunction/ai-openai@2.90.0
  - @memberjunction/global@2.90.0

## 2.89.0

### Patch Changes

- Updated dependencies [d1911ed]
- Updated dependencies [34d456e]
  - @memberjunction/core-entities@2.89.0
  - @memberjunction/sqlserver-dataprovider@2.89.0
  - @memberjunction/aiengine@2.89.0
  - @memberjunction/actions@2.89.0
  - @memberjunction/core-entities-server@2.89.0
  - @memberjunction/ai@2.89.0
  - @memberjunction/ai-anthropic@2.89.0
  - @memberjunction/ai-groq@2.89.0
  - @memberjunction/ai-mistral@2.89.0
  - @memberjunction/ai-openai@2.89.0
  - @memberjunction/core@2.89.0
  - @memberjunction/global@2.89.0

## 2.88.0

### Patch Changes

- Updated dependencies [56257ed]
- Updated dependencies [df4031f]
  - @memberjunction/sqlserver-dataprovider@2.88.0
  - @memberjunction/core-entities@2.88.0
  - @memberjunction/core-entities-server@2.88.0
  - @memberjunction/aiengine@2.88.0
  - @memberjunction/actions@2.88.0
  - @memberjunction/ai@2.88.0
  - @memberjunction/ai-anthropic@2.88.0
  - @memberjunction/ai-groq@2.88.0
  - @memberjunction/ai-mistral@2.88.0
  - @memberjunction/ai-openai@2.88.0
  - @memberjunction/core@2.88.0
  - @memberjunction/global@2.88.0

## 2.87.0

### Patch Changes

- Updated dependencies [58a00df]
  - @memberjunction/core@2.87.0
  - @memberjunction/aiengine@2.87.0
  - @memberjunction/actions@2.87.0
  - @memberjunction/core-entities@2.87.0
  - @memberjunction/core-entities-server@2.87.0
  - @memberjunction/sqlserver-dataprovider@2.87.0
  - @memberjunction/ai@2.87.0
  - @memberjunction/ai-anthropic@2.87.0
  - @memberjunction/ai-groq@2.87.0
  - @memberjunction/ai-mistral@2.87.0
  - @memberjunction/ai-openai@2.87.0
  - @memberjunction/global@2.87.0

## 2.86.0

### Patch Changes

- Updated dependencies [7dd2409]
  - @memberjunction/core-entities@2.86.0
  - @memberjunction/core-entities-server@2.86.0
  - @memberjunction/aiengine@2.86.0
  - @memberjunction/actions@2.86.0
  - @memberjunction/sqlserver-dataprovider@2.86.0
  - @memberjunction/ai@2.86.0
  - @memberjunction/ai-anthropic@2.86.0
  - @memberjunction/ai-groq@2.86.0
  - @memberjunction/ai-mistral@2.86.0
  - @memberjunction/ai-openai@2.86.0
  - @memberjunction/core@2.86.0
  - @memberjunction/global@2.86.0

## 2.85.0

### Patch Changes

- Updated dependencies [a96c1a7]
- Updated dependencies [747455a]
  - @memberjunction/ai@2.85.0
  - @memberjunction/core-entities@2.85.0
  - @memberjunction/aiengine@2.85.0
  - @memberjunction/ai-anthropic@2.85.0
  - @memberjunction/ai-groq@2.85.0
  - @memberjunction/ai-mistral@2.85.0
  - @memberjunction/ai-openai@2.85.0
  - @memberjunction/actions@2.85.0
  - @memberjunction/sqlserver-dataprovider@2.85.0
  - @memberjunction/core-entities-server@2.85.0
  - @memberjunction/core@2.85.0
  - @memberjunction/global@2.85.0

## 2.84.0

### Patch Changes

- Updated dependencies [75badca]
- Updated dependencies [0b9d691]
- Updated dependencies [25e3697]
  - @memberjunction/ai-openai@2.84.0
  - @memberjunction/core@2.84.0
  - @memberjunction/sqlserver-dataprovider@2.84.0
  - @memberjunction/aiengine@2.84.0
  - @memberjunction/actions@2.84.0
  - @memberjunction/core-entities@2.84.0
  - @memberjunction/core-entities-server@2.84.0
  - @memberjunction/ai@2.84.0
  - @memberjunction/ai-anthropic@2.84.0
  - @memberjunction/ai-groq@2.84.0
  - @memberjunction/ai-mistral@2.84.0
  - @memberjunction/global@2.84.0

## 2.83.0

### Patch Changes

- Updated dependencies [e2e0415]
- Updated dependencies [1dc69bf]
- Updated dependencies [1eebeda]
  - @memberjunction/core@2.83.0
  - @memberjunction/aiengine@2.83.0
  - @memberjunction/ai-groq@2.83.0
  - @memberjunction/actions@2.83.0
  - @memberjunction/core-entities@2.83.0
  - @memberjunction/core-entities-server@2.83.0
  - @memberjunction/sqlserver-dataprovider@2.83.0
  - @memberjunction/ai@2.83.0
  - @memberjunction/ai-anthropic@2.83.0
  - @memberjunction/ai-mistral@2.83.0
  - @memberjunction/ai-openai@2.83.0
  - @memberjunction/global@2.83.0

## 2.82.0

### Patch Changes

- 2ebf9c7: Fix spDelete stored procedure generation for new tables

  Fixed a bug introduced in PR #1229 where spDelete stored procedures were not being generated for new tables. The condition logic was incorrectly requiring spDeleteGenerated to be true AND other conditions, when it should have been OR. This prevented new tables from getting their delete stored procedures created during CodeGen.

  The fix aligns the spDelete generation logic with spCreate and spUpdate, ensuring new tables properly get all their stored procedures generated.

- Updated dependencies [2186d7b]
- Updated dependencies [975e8d1]
  - @memberjunction/core-entities@2.82.0
  - @memberjunction/core-entities-server@2.82.0
  - @memberjunction/aiengine@2.82.0
  - @memberjunction/actions@2.82.0
  - @memberjunction/sqlserver-dataprovider@2.82.0
  - @memberjunction/ai@2.82.0
  - @memberjunction/ai-anthropic@2.82.0
  - @memberjunction/ai-groq@2.82.0
  - @memberjunction/ai-mistral@2.82.0
  - @memberjunction/ai-openai@2.82.0
  - @memberjunction/core@2.82.0
  - @memberjunction/global@2.82.0

## 2.81.0

### Minor Changes

- 76cf3e3: migration associated with this, change itself is just code

### Patch Changes

- 6d2d478: feat: AI Agent UI improvements and server-side context fixes
  - Enhanced AI Agent dialogs with resizable and draggable functionality
    using Kendo UI Window component
  - Improved dialog positioning with consistent center placement and proper
    container context
  - Fixed prompt selector in AI Agent form for better user experience
  - Added missing contextUser parameter to GetEntityObject calls in
    BaseResolver for proper multi-user isolation
  - Fixed createRecordAccessAuditLogRecord calls in generated resolvers to
    include provider argument
  - Added JSDoc documentation to ViewInfo class properties for better code
    documentation
  - Applied consistent dialog styling across all AI Agent management
    components

- Updated dependencies [6d2d478]
- Updated dependencies [e623f99]
- Updated dependencies [971c5d4]
  - @memberjunction/core@2.81.0
  - @memberjunction/core-entities@2.81.0
  - @memberjunction/core-entities-server@2.81.0
  - @memberjunction/sqlserver-dataprovider@2.81.0
  - @memberjunction/aiengine@2.81.0
  - @memberjunction/actions@2.81.0
  - @memberjunction/ai@2.81.0
  - @memberjunction/ai-anthropic@2.81.0
  - @memberjunction/ai-groq@2.81.0
  - @memberjunction/ai-mistral@2.81.0
  - @memberjunction/ai-openai@2.81.0
  - @memberjunction/global@2.81.0

## 2.80.1

### Patch Changes

- @memberjunction/ai@2.80.1
- @memberjunction/aiengine@2.80.1
- @memberjunction/ai-anthropic@2.80.1
- @memberjunction/ai-groq@2.80.1
- @memberjunction/ai-mistral@2.80.1
- @memberjunction/ai-openai@2.80.1
- @memberjunction/actions@2.80.1
- @memberjunction/core@2.80.1
- @memberjunction/core-entities@2.80.1
- @memberjunction/core-entities-server@2.80.1
- @memberjunction/global@2.80.1
- @memberjunction/sqlserver-dataprovider@2.80.1

## 2.80.0

### Patch Changes

- Updated dependencies [3073dc3]
- Updated dependencies [7c5f844]
- Updated dependencies [d03dfae]
  - @memberjunction/core-entities-server@2.80.0
  - @memberjunction/core@2.80.0
  - @memberjunction/core-entities@2.80.0
  - @memberjunction/sqlserver-dataprovider@2.80.0
  - @memberjunction/aiengine@2.80.0
  - @memberjunction/actions@2.80.0
  - @memberjunction/ai@2.80.0
  - @memberjunction/ai-anthropic@2.80.0
  - @memberjunction/ai-groq@2.80.0
  - @memberjunction/ai-mistral@2.80.0
  - @memberjunction/ai-openai@2.80.0
  - @memberjunction/global@2.80.0

## 2.79.0

### Patch Changes

- Updated dependencies [4bf2634]
- Updated dependencies [907e73f]
- Updated dependencies [bad1a60]
  - @memberjunction/core-entities@2.79.0
  - @memberjunction/core-entities-server@2.79.0
  - @memberjunction/global@2.79.0
  - @memberjunction/ai@2.79.0
  - @memberjunction/ai-anthropic@2.79.0
  - @memberjunction/ai-groq@2.79.0
  - @memberjunction/ai-mistral@2.79.0
  - @memberjunction/ai-openai@2.79.0
  - @memberjunction/actions@2.79.0
  - @memberjunction/aiengine@2.79.0
  - @memberjunction/sqlserver-dataprovider@2.79.0
  - @memberjunction/core@2.79.0

## 2.78.0

### Patch Changes

- d9abd67: feat(codegen-lib): Add cascade delete dependency tracking for
  stored procedures

  When an entity's schema changes (e.g., new columns added), any
  delete stored procedures that reference its update SP via cascade
  operations need to be regenerated to include the new parameters.
  This prevents runtime failures when cascade delete operations
  reference outdated stored procedure signatures.
  - Track cascade delete dependencies during SQL generation
  - Detect entities with schema changes from metadata management
    phase
  - Automatically mark dependent delete SPs for regeneration
  - Ensure SQL logging captures cascade dependency regenerations
  - Respect spDeleteGenerated flag - never modify custom stored
    procedures

- Updated dependencies [ef7c014]
- Updated dependencies [06088e5]
  - @memberjunction/ai@2.78.0
  - @memberjunction/core-entities@2.78.0
  - @memberjunction/aiengine@2.78.0
  - @memberjunction/ai-anthropic@2.78.0
  - @memberjunction/ai-groq@2.78.0
  - @memberjunction/ai-mistral@2.78.0
  - @memberjunction/ai-openai@2.78.0
  - @memberjunction/actions@2.78.0
  - @memberjunction/sqlserver-dataprovider@2.78.0
  - @memberjunction/core-entities-server@2.78.0
  - @memberjunction/core@2.78.0
  - @memberjunction/global@2.78.0

## 2.77.0

### Minor Changes

- d8f14a2: significant changes in all of these

### Patch Changes

- 8ee0d86: Fix: Query parameter validation and cascade delete transaction handling
  - Added validation to ensure query parameters are JSON objects rather than arrays in GraphQL system user client
  - Implemented automatic transaction wrapping for entities with CascadeDeletes enabled
  - For database providers (server-side), delete operations are wrapped in
    BeginTransaction/CommitTransaction/RollbackTransaction
  - For network providers (client-side), deletes pass through as cascade handling occurs server-side
  - Ensures atomicity of cascade delete operations

- Updated dependencies [476a458]
- Updated dependencies [d8f14a2]
- Updated dependencies [8ee0d86]
- Updated dependencies [c91269e]
  - @memberjunction/sqlserver-dataprovider@2.77.0
  - @memberjunction/core@2.77.0
  - @memberjunction/core-entities@2.77.0
  - @memberjunction/core-entities-server@2.77.0
  - @memberjunction/aiengine@2.77.0
  - @memberjunction/actions@2.77.0
  - @memberjunction/ai@2.77.0
  - @memberjunction/ai-anthropic@2.77.0
  - @memberjunction/ai-groq@2.77.0
  - @memberjunction/ai-mistral@2.77.0
  - @memberjunction/ai-openai@2.77.0
  - @memberjunction/global@2.77.0

## 2.76.0

### Patch Changes

- Updated dependencies [4b27b3c]
- Updated dependencies [7dabb22]
- Updated dependencies [ffda243]
  - @memberjunction/core-entities@2.76.0
  - @memberjunction/core-entities-server@2.76.0
  - @memberjunction/core@2.76.0
  - @memberjunction/sqlserver-dataprovider@2.76.0
  - @memberjunction/aiengine@2.76.0
  - @memberjunction/actions@2.76.0
  - @memberjunction/ai@2.76.0
  - @memberjunction/ai-anthropic@2.76.0
  - @memberjunction/ai-groq@2.76.0
  - @memberjunction/ai-mistral@2.76.0
  - @memberjunction/ai-openai@2.76.0
  - @memberjunction/global@2.76.0

## 2.75.0

### Minor Changes

- 9ccd145: migration

### Patch Changes

- 4ee29f2: Fix ordering of emitted validation code
  - @memberjunction/actions@2.75.0
  - @memberjunction/core-entities-server@2.75.0
  - @memberjunction/sqlserver-dataprovider@2.75.0
  - @memberjunction/ai@2.75.0
  - @memberjunction/aiengine@2.75.0
  - @memberjunction/ai-anthropic@2.75.0
  - @memberjunction/ai-groq@2.75.0
  - @memberjunction/ai-mistral@2.75.0
  - @memberjunction/ai-openai@2.75.0
  - @memberjunction/core@2.75.0
  - @memberjunction/core-entities@2.75.0
  - @memberjunction/global@2.75.0

## 2.74.0

### Minor Changes

- b70301e: migrations

### Patch Changes

- Updated dependencies [b70301e]
- Updated dependencies [d316670]
  - @memberjunction/core-entities@2.74.0
  - @memberjunction/core-entities-server@2.74.0
  - @memberjunction/core@2.74.0
  - @memberjunction/aiengine@2.74.0
  - @memberjunction/actions@2.74.0
  - @memberjunction/sqlserver-dataprovider@2.74.0
  - @memberjunction/ai@2.74.0
  - @memberjunction/ai-anthropic@2.74.0
  - @memberjunction/ai-groq@2.74.0
  - @memberjunction/ai-mistral@2.74.0
  - @memberjunction/ai-openai@2.74.0
  - @memberjunction/global@2.74.0

## 2.73.0

### Patch Changes

- Updated dependencies [26c2b03]
- Updated dependencies [e99336f]
- Updated dependencies [eebfb9a]
  - @memberjunction/aiengine@2.73.0
  - @memberjunction/core-entities@2.73.0
  - @memberjunction/ai@2.73.0
  - @memberjunction/actions@2.73.0
  - @memberjunction/core-entities-server@2.73.0
  - @memberjunction/sqlserver-dataprovider@2.73.0
  - @memberjunction/ai-anthropic@2.73.0
  - @memberjunction/ai-groq@2.73.0
  - @memberjunction/ai-mistral@2.73.0
  - @memberjunction/ai-openai@2.73.0
  - @memberjunction/core@2.73.0
  - @memberjunction/global@2.73.0

## 2.72.0

### Patch Changes

- Updated dependencies [636b6ee]
  - @memberjunction/core-entities@2.72.0
  - @memberjunction/aiengine@2.72.0
  - @memberjunction/actions@2.72.0
  - @memberjunction/core-entities-server@2.72.0
  - @memberjunction/sqlserver-dataprovider@2.72.0
  - @memberjunction/ai@2.72.0
  - @memberjunction/ai-anthropic@2.72.0
  - @memberjunction/ai-groq@2.72.0
  - @memberjunction/ai-mistral@2.72.0
  - @memberjunction/ai-openai@2.72.0
  - @memberjunction/core@2.72.0
  - @memberjunction/global@2.72.0

## 2.71.0

### Patch Changes

- 5a127bb: Remove status badge dots
- Updated dependencies [c5a409c]
- Updated dependencies [5a127bb]
  - @memberjunction/global@2.71.0
  - @memberjunction/ai@2.71.0
  - @memberjunction/aiengine@2.71.0
  - @memberjunction/ai-anthropic@2.71.0
  - @memberjunction/ai-groq@2.71.0
  - @memberjunction/ai-mistral@2.71.0
  - @memberjunction/ai-openai@2.71.0
  - @memberjunction/actions@2.71.0
  - @memberjunction/core@2.71.0
  - @memberjunction/core-entities@2.71.0
  - @memberjunction/core-entities-server@2.71.0
  - @memberjunction/sqlserver-dataprovider@2.71.0

## 2.70.0

### Patch Changes

- Updated dependencies [6f74409]
- Updated dependencies [c9d86cd]
  - @memberjunction/global@2.70.0
  - @memberjunction/ai@2.70.0
  - @memberjunction/aiengine@2.70.0
  - @memberjunction/ai-anthropic@2.70.0
  - @memberjunction/ai-groq@2.70.0
  - @memberjunction/ai-mistral@2.70.0
  - @memberjunction/ai-openai@2.70.0
  - @memberjunction/actions@2.70.0
  - @memberjunction/core@2.70.0
  - @memberjunction/core-entities@2.70.0
  - @memberjunction/core-entities-server@2.70.0
  - @memberjunction/sqlserver-dataprovider@2.70.0

## 2.69.1

### Patch Changes

- Updated dependencies [2aebdf5]
  - @memberjunction/core@2.69.1
  - @memberjunction/aiengine@2.69.1
  - @memberjunction/actions@2.69.1
  - @memberjunction/core-entities@2.69.1
  - @memberjunction/core-entities-server@2.69.1
  - @memberjunction/sqlserver-dataprovider@2.69.1
  - @memberjunction/ai@2.69.1
  - @memberjunction/ai-anthropic@2.69.1
  - @memberjunction/ai-groq@2.69.1
  - @memberjunction/ai-mistral@2.69.1
  - @memberjunction/ai-openai@2.69.1
  - @memberjunction/global@2.69.1

## 2.69.0

### Patch Changes

- Updated dependencies [79e8509]
  - @memberjunction/core@2.69.0
  - @memberjunction/global@2.69.0
  - @memberjunction/actions@2.69.0
  - @memberjunction/core-entities-server@2.69.0
  - @memberjunction/aiengine@2.69.0
  - @memberjunction/core-entities@2.69.0
  - @memberjunction/sqlserver-dataprovider@2.69.0
  - @memberjunction/ai@2.69.0
  - @memberjunction/ai-anthropic@2.69.0
  - @memberjunction/ai-groq@2.69.0
  - @memberjunction/ai-mistral@2.69.0
  - @memberjunction/ai-openai@2.69.0

## 2.68.0

### Minor Changes

- 23250f1: Refactored and Changed logic for spDelete proc generation - this PR will include regenerating all \_\_mj Entity spDelete procs too (as of this writing, doesn't have that yet)

### Patch Changes

- Updated dependencies [a6b43d0]
- Updated dependencies [b10b7e6]
- Updated dependencies [0f38a61]
  - @memberjunction/sqlserver-dataprovider@2.68.0
  - @memberjunction/core@2.68.0
  - @memberjunction/core-entities-server@2.68.0
  - @memberjunction/actions@2.68.0
  - @memberjunction/aiengine@2.68.0
  - @memberjunction/core-entities@2.68.0
  - @memberjunction/ai@2.68.0
  - @memberjunction/ai-anthropic@2.68.0
  - @memberjunction/ai-groq@2.68.0
  - @memberjunction/ai-mistral@2.68.0
  - @memberjunction/ai-openai@2.68.0
  - @memberjunction/global@2.68.0

## 2.67.0

### Patch Changes

- Updated dependencies [1fbfc26]
  - @memberjunction/sqlserver-dataprovider@2.67.0
  - @memberjunction/core-entities-server@2.67.0
  - @memberjunction/ai@2.67.0
  - @memberjunction/aiengine@2.67.0
  - @memberjunction/ai-anthropic@2.67.0
  - @memberjunction/ai-groq@2.67.0
  - @memberjunction/ai-mistral@2.67.0
  - @memberjunction/ai-openai@2.67.0
  - @memberjunction/actions@2.67.0
  - @memberjunction/core@2.67.0
  - @memberjunction/core-entities@2.67.0
  - @memberjunction/global@2.67.0

## 2.66.0

### Minor Changes

- 7e22e3e: Child Generated Actions - completed implementation!

### Patch Changes

- Updated dependencies [7e22e3e]
  - @memberjunction/actions@2.66.0
  - @memberjunction/core-entities-server@2.66.0
  - @memberjunction/aiengine@2.66.0
  - @memberjunction/sqlserver-dataprovider@2.66.0
  - @memberjunction/ai@2.66.0
  - @memberjunction/ai-anthropic@2.66.0
  - @memberjunction/ai-groq@2.66.0
  - @memberjunction/ai-mistral@2.66.0
  - @memberjunction/ai-openai@2.66.0
  - @memberjunction/core@2.66.0
  - @memberjunction/core-entities@2.66.0
  - @memberjunction/global@2.66.0

## 2.65.0

### Minor Changes

- b029c5d: Added fields to AIAgent table

### Patch Changes

- Updated dependencies [1d034b7]
- Updated dependencies [619488f]
- Updated dependencies [b029c5d]
  - @memberjunction/ai@2.65.0
  - @memberjunction/global@2.65.0
  - @memberjunction/sqlserver-dataprovider@2.65.0
  - @memberjunction/core-entities@2.65.0
  - @memberjunction/aiengine@2.65.0
  - @memberjunction/ai-anthropic@2.65.0
  - @memberjunction/ai-groq@2.65.0
  - @memberjunction/ai-mistral@2.65.0
  - @memberjunction/ai-openai@2.65.0
  - @memberjunction/actions@2.65.0
  - @memberjunction/core@2.65.0

## 2.64.0

### Patch Changes

- Updated dependencies [e775f2b]
  - @memberjunction/core-entities@2.64.0
  - @memberjunction/aiengine@2.64.0
  - @memberjunction/actions@2.64.0
  - @memberjunction/sqlserver-dataprovider@2.64.0
  - @memberjunction/ai@2.64.0
  - @memberjunction/ai-anthropic@2.64.0
  - @memberjunction/ai-groq@2.64.0
  - @memberjunction/ai-mistral@2.64.0
  - @memberjunction/ai-openai@2.64.0
  - @memberjunction/core@2.64.0
  - @memberjunction/global@2.64.0

## 2.63.1

### Patch Changes

- Updated dependencies [59e2c4b]
  - @memberjunction/global@2.63.1
  - @memberjunction/ai@2.63.1
  - @memberjunction/aiengine@2.63.1
  - @memberjunction/ai-anthropic@2.63.1
  - @memberjunction/ai-groq@2.63.1
  - @memberjunction/ai-mistral@2.63.1
  - @memberjunction/ai-openai@2.63.1
  - @memberjunction/actions@2.63.1
  - @memberjunction/core@2.63.1
  - @memberjunction/core-entities@2.63.1
  - @memberjunction/sqlserver-dataprovider@2.63.1

## 2.63.0

### Patch Changes

- Updated dependencies [28e8a85]
  - @memberjunction/core-entities@2.63.0
  - @memberjunction/aiengine@2.63.0
  - @memberjunction/actions@2.63.0
  - @memberjunction/sqlserver-dataprovider@2.63.0
  - @memberjunction/ai@2.63.0
  - @memberjunction/ai-anthropic@2.63.0
  - @memberjunction/ai-groq@2.63.0
  - @memberjunction/ai-mistral@2.63.0
  - @memberjunction/ai-openai@2.63.0
  - @memberjunction/core@2.63.0
  - @memberjunction/global@2.63.0

## 2.62.0

### Patch Changes

- Updated dependencies [c995603]
  - @memberjunction/ai@2.62.0
  - @memberjunction/core-entities@2.62.0
  - @memberjunction/actions@2.62.0
  - @memberjunction/aiengine@2.62.0
  - @memberjunction/ai-anthropic@2.62.0
  - @memberjunction/ai-groq@2.62.0
  - @memberjunction/ai-mistral@2.62.0
  - @memberjunction/ai-openai@2.62.0
  - @memberjunction/sqlserver-dataprovider@2.62.0
  - @memberjunction/core@2.62.0
  - @memberjunction/global@2.62.0

## 2.61.0

### Patch Changes

- Updated dependencies [51b2b47]
  - @memberjunction/actions@2.61.0
  - @memberjunction/aiengine@2.61.0
  - @memberjunction/sqlserver-dataprovider@2.61.0
  - @memberjunction/ai@2.61.0
  - @memberjunction/ai-anthropic@2.61.0
  - @memberjunction/ai-groq@2.61.0
  - @memberjunction/ai-mistral@2.61.0
  - @memberjunction/ai-openai@2.61.0
  - @memberjunction/core@2.61.0
  - @memberjunction/core-entities@2.61.0
  - @memberjunction/global@2.61.0

## 2.60.0

### Patch Changes

- 6eabd10: Update spCreate generation for uniqueidentifier fields with newid(), newsequentialID() default values
- Updated dependencies [b5fa80a]
- Updated dependencies [e30ee12]
- Updated dependencies [e512e4e]
  - @memberjunction/core@2.60.0
  - @memberjunction/core-entities@2.60.0
  - @memberjunction/aiengine@2.60.0
  - @memberjunction/actions@2.60.0
  - @memberjunction/sqlserver-dataprovider@2.60.0
  - @memberjunction/ai@2.60.0
  - @memberjunction/ai-anthropic@2.60.0
  - @memberjunction/ai-groq@2.60.0
  - @memberjunction/ai-mistral@2.60.0
  - @memberjunction/ai-openai@2.60.0
  - @memberjunction/global@2.60.0

## 2.59.0

### Patch Changes

- @memberjunction/ai@2.59.0
- @memberjunction/aiengine@2.59.0
- @memberjunction/ai-anthropic@2.59.0
- @memberjunction/ai-groq@2.59.0
- @memberjunction/ai-mistral@2.59.0
- @memberjunction/ai-openai@2.59.0
- @memberjunction/actions@2.59.0
- @memberjunction/core@2.59.0
- @memberjunction/core-entities@2.59.0
- @memberjunction/global@2.59.0
- @memberjunction/sqlserver-dataprovider@2.59.0

## 2.58.0

### Patch Changes

- Updated dependencies [def26fe]
- Updated dependencies [db88416]
  - @memberjunction/core@2.58.0
  - @memberjunction/sqlserver-dataprovider@2.58.0
  - @memberjunction/ai@2.58.0
  - @memberjunction/ai-groq@2.58.0
  - @memberjunction/aiengine@2.58.0
  - @memberjunction/actions@2.58.0
  - @memberjunction/core-entities@2.58.0
  - @memberjunction/ai-anthropic@2.58.0
  - @memberjunction/ai-mistral@2.58.0
  - @memberjunction/ai-openai@2.58.0
  - @memberjunction/global@2.58.0

## 2.57.0

### Patch Changes

- Updated dependencies [0ba485f]
  - @memberjunction/core@2.57.0
  - @memberjunction/core-entities@2.57.0
  - @memberjunction/global@2.57.0
  - @memberjunction/sqlserver-dataprovider@2.57.0
  - @memberjunction/aiengine@2.57.0
  - @memberjunction/actions@2.57.0
  - @memberjunction/ai@2.57.0
  - @memberjunction/ai-anthropic@2.57.0
  - @memberjunction/ai-groq@2.57.0
  - @memberjunction/ai-mistral@2.57.0
  - @memberjunction/ai-openai@2.57.0

## 2.56.0

### Patch Changes

- Updated dependencies [bf24cae]
  - @memberjunction/actions@2.56.0
  - @memberjunction/core-entities@2.56.0
  - @memberjunction/sqlserver-dataprovider@2.56.0
  - @memberjunction/aiengine@2.56.0
  - @memberjunction/ai@2.56.0
  - @memberjunction/ai-anthropic@2.56.0
  - @memberjunction/ai-groq@2.56.0
  - @memberjunction/ai-mistral@2.56.0
  - @memberjunction/ai-openai@2.56.0
  - @memberjunction/core@2.56.0
  - @memberjunction/global@2.56.0

## 2.55.0

### Patch Changes

- 9232ce9: Revert to prior method for naming conflicting entities (e.g. where same table name already has an entity in another schema)
- Updated dependencies [c3a49ff]
- Updated dependencies [659f892]
  - @memberjunction/ai@2.55.0
  - @memberjunction/sqlserver-dataprovider@2.55.0
  - @memberjunction/aiengine@2.55.0
  - @memberjunction/core-entities@2.55.0
  - @memberjunction/ai-anthropic@2.55.0
  - @memberjunction/ai-groq@2.55.0
  - @memberjunction/ai-mistral@2.55.0
  - @memberjunction/ai-openai@2.55.0
  - @memberjunction/actions@2.55.0
  - @memberjunction/core@2.55.0
  - @memberjunction/global@2.55.0

## 2.54.0

### Patch Changes

- Updated dependencies [20f424d]
- Updated dependencies [a6f553e]
- Updated dependencies [dfca664]
- Updated dependencies [0f6e995]
- Updated dependencies [1273b07]
- Updated dependencies [0046359]
  - @memberjunction/core@2.54.0
  - @memberjunction/aiengine@2.54.0
  - @memberjunction/sqlserver-dataprovider@2.54.0
  - @memberjunction/actions@2.54.0
  - @memberjunction/core-entities@2.54.0
  - @memberjunction/ai@2.54.0
  - @memberjunction/ai-anthropic@2.54.0
  - @memberjunction/ai-groq@2.54.0
  - @memberjunction/ai-mistral@2.54.0
  - @memberjunction/ai-openai@2.54.0
  - @memberjunction/global@2.54.0

## 2.53.0

### Patch Changes

- Updated dependencies [bddc4ea]
- Updated dependencies [390f587]
- Updated dependencies [b5560c0]
  - @memberjunction/core@2.53.0
  - @memberjunction/core-entities@2.53.0
  - @memberjunction/actions@2.53.0
  - @memberjunction/aiengine@2.53.0
  - @memberjunction/sqlserver-dataprovider@2.53.0
  - @memberjunction/ai@2.53.0
  - @memberjunction/ai-anthropic@2.53.0
  - @memberjunction/ai-groq@2.53.0
  - @memberjunction/ai-mistral@2.53.0
  - @memberjunction/ai-openai@2.53.0
  - @memberjunction/global@2.53.0

## 2.52.0

### Patch Changes

- Updated dependencies [e926106]
- Updated dependencies [760e844]
  - @memberjunction/ai@2.52.0
  - @memberjunction/aiengine@2.52.0
  - @memberjunction/ai-anthropic@2.52.0
  - @memberjunction/ai-groq@2.52.0
  - @memberjunction/ai-mistral@2.52.0
  - @memberjunction/ai-openai@2.52.0
  - @memberjunction/core@2.52.0
  - @memberjunction/core-entities@2.52.0
  - @memberjunction/actions@2.52.0
  - @memberjunction/sqlserver-dataprovider@2.52.0
  - @memberjunction/global@2.52.0

## 2.51.0

### Patch Changes

- Updated dependencies [4a79606]
- Updated dependencies [faf513c]
- Updated dependencies [7a9b88e]
- Updated dependencies [53f8167]
- Updated dependencies [0ddb438]
  - @memberjunction/ai@2.51.0
  - @memberjunction/aiengine@2.51.0
  - @memberjunction/core@2.51.0
  - @memberjunction/core-entities@2.51.0
  - @memberjunction/actions@2.51.0
  - @memberjunction/ai-anthropic@2.51.0
  - @memberjunction/ai-groq@2.51.0
  - @memberjunction/ai-mistral@2.51.0
  - @memberjunction/ai-openai@2.51.0
  - @memberjunction/sqlserver-dataprovider@2.51.0
  - @memberjunction/global@2.51.0

## 2.50.0

### Patch Changes

- @memberjunction/ai@2.50.0
- @memberjunction/aiengine@2.50.0
- @memberjunction/ai-anthropic@2.50.0
- @memberjunction/ai-groq@2.50.0
- @memberjunction/ai-mistral@2.50.0
- @memberjunction/ai-openai@2.50.0
- @memberjunction/actions@2.50.0
- @memberjunction/core@2.50.0
- @memberjunction/core-entities@2.50.0
- @memberjunction/global@2.50.0
- @memberjunction/sqlserver-dataprovider@2.50.0

## 2.49.0

### Minor Changes

- 72cbb2c: Fix code gen field sequencing issues re: migrations, see commit
- 62cf1b6: Removed TypeORM which resulted in changes to nearly every package

### Patch Changes

- Updated dependencies [2f974e2]
- Updated dependencies [cc52ced]
- Updated dependencies [ca3365f]
- Updated dependencies [b5d9fbd]
- Updated dependencies [db17ed7]
- Updated dependencies [62cf1b6]
  - @memberjunction/core-entities@2.49.0
  - @memberjunction/core@2.49.0
  - @memberjunction/global@2.49.0
  - @memberjunction/sqlserver-dataprovider@2.49.0
  - @memberjunction/actions@2.49.0
  - @memberjunction/ai@2.49.0
  - @memberjunction/aiengine@2.49.0
  - @memberjunction/ai-anthropic@2.49.0
  - @memberjunction/ai-groq@2.49.0
  - @memberjunction/ai-mistral@2.49.0
  - @memberjunction/ai-openai@2.49.0

## 2.48.0

### Patch Changes

- Updated dependencies [bb01fcf]
- Updated dependencies [031e724]
  - @memberjunction/core@2.48.0
  - @memberjunction/core-entities@2.48.0
  - @memberjunction/aiengine@2.48.0
  - @memberjunction/actions@2.48.0
  - @memberjunction/sqlserver-dataprovider@2.48.0
  - @memberjunction/ai@2.48.0
  - @memberjunction/ai-anthropic@2.48.0
  - @memberjunction/ai-groq@2.48.0
  - @memberjunction/ai-mistral@2.48.0
  - @memberjunction/ai-openai@2.48.0
  - @memberjunction/global@2.48.0

## 2.47.0

### Minor Changes

- 6e60efe: Clean up code gen bugs and AIEngineBase

### Patch Changes

- 31afe2a: Fix CodeGen view refresh failure when foreign key columns are dropped
  Enhanced the `recompileAllBaseViews()` function to automatically detect and recover from view refresh
  failures. When `sp_refreshview` fails due to dropped foreign key columns, the system now falls back
  to regenerating the view definition using current schema, preventing cascading CodeGen failures and
  metadata corruption.
- Updated dependencies [3f31192]
  - @memberjunction/sqlserver-dataprovider@2.47.0
  - @memberjunction/aiengine@2.47.0
  - @memberjunction/actions@2.47.0
  - @memberjunction/ai@2.47.0
  - @memberjunction/ai-anthropic@2.47.0
  - @memberjunction/ai-groq@2.47.0
  - @memberjunction/ai-mistral@2.47.0
  - @memberjunction/ai-openai@2.47.0
  - @memberjunction/core@2.47.0
  - @memberjunction/core-entities@2.47.0
  - @memberjunction/global@2.47.0

## 2.46.0

### Patch Changes

- @memberjunction/ai@2.46.0
- @memberjunction/aiengine@2.46.0
- @memberjunction/ai-anthropic@2.46.0
- @memberjunction/ai-groq@2.46.0
- @memberjunction/ai-mistral@2.46.0
- @memberjunction/ai-openai@2.46.0
- @memberjunction/actions@2.46.0
- @memberjunction/core@2.46.0
- @memberjunction/core-entities@2.46.0
- @memberjunction/global@2.46.0
- @memberjunction/sqlserver-dataprovider@2.46.0

## 2.45.0

### Patch Changes

- Updated dependencies [21d456d]
- Updated dependencies [556ee8d]
  - @memberjunction/ai@2.45.0
  - @memberjunction/aiengine@2.45.0
  - @memberjunction/core-entities@2.45.0
  - @memberjunction/ai-anthropic@2.45.0
  - @memberjunction/ai-groq@2.45.0
  - @memberjunction/ai-mistral@2.45.0
  - @memberjunction/ai-openai@2.45.0
  - @memberjunction/actions@2.45.0
  - @memberjunction/sqlserver-dataprovider@2.45.0
  - @memberjunction/core@2.45.0
  - @memberjunction/global@2.45.0

## 2.44.0

### Patch Changes

- Updated dependencies [f7aec1c]
- Updated dependencies [fbc30dc]
- Updated dependencies [9f02cd8]
- Updated dependencies [99b27c5]
- Updated dependencies [091c5f6]
  - @memberjunction/aiengine@2.44.0
  - @memberjunction/ai@2.44.0
  - @memberjunction/core@2.44.0
  - @memberjunction/core-entities@2.44.0
  - @memberjunction/actions@2.44.0
  - @memberjunction/sqlserver-dataprovider@2.44.0
  - @memberjunction/ai-anthropic@2.44.0
  - @memberjunction/ai-groq@2.44.0
  - @memberjunction/ai-mistral@2.44.0
  - @memberjunction/ai-openai@2.44.0
  - @memberjunction/global@2.44.0

## 2.43.0

### Minor Changes

- 1629c04: Templates Improvements + EntityField.Status Column added with related changes

### Patch Changes

- Updated dependencies [1629c04]
  - @memberjunction/core@2.43.0
  - @memberjunction/aiengine@2.43.0
  - @memberjunction/actions@2.43.0
  - @memberjunction/core-entities@2.43.0
  - @memberjunction/sqlserver-dataprovider@2.43.0
  - @memberjunction/ai@2.43.0
  - @memberjunction/ai-anthropic@2.43.0
  - @memberjunction/ai-groq@2.43.0
  - @memberjunction/ai-mistral@2.43.0
  - @memberjunction/ai-openai@2.43.0
  - @memberjunction/global@2.43.0

## 2.42.1

### Patch Changes

- @memberjunction/ai@2.42.1
- @memberjunction/aiengine@2.42.1
- @memberjunction/ai-anthropic@2.42.1
- @memberjunction/ai-groq@2.42.1
- @memberjunction/ai-mistral@2.42.1
- @memberjunction/ai-openai@2.42.1
- @memberjunction/actions@2.42.1
- @memberjunction/core@2.42.1
- @memberjunction/core-entities@2.42.1
- @memberjunction/global@2.42.1
- @memberjunction/sqlserver-dataprovider@2.42.1

## 2.42.0

### Patch Changes

- Updated dependencies [5c4ff39]
- Updated dependencies [d49f25c]
  - @memberjunction/sqlserver-dataprovider@2.42.0
  - @memberjunction/ai@2.42.0
  - @memberjunction/aiengine@2.42.0
  - @memberjunction/ai-anthropic@2.42.0
  - @memberjunction/ai-groq@2.42.0
  - @memberjunction/ai-mistral@2.42.0
  - @memberjunction/ai-openai@2.42.0
  - @memberjunction/actions@2.42.0
  - @memberjunction/core@2.42.0
  - @memberjunction/core-entities@2.42.0
  - @memberjunction/global@2.42.0

## 2.41.0

### Patch Changes

- Updated dependencies [3be3f71]
- Updated dependencies [9d3b577]
- Updated dependencies [276371d]
- Updated dependencies [7e0523d]
  - @memberjunction/core@2.41.0
  - @memberjunction/sqlserver-dataprovider@2.41.0
  - @memberjunction/ai@2.41.0
  - @memberjunction/core-entities@2.41.0
  - @memberjunction/aiengine@2.41.0
  - @memberjunction/actions@2.41.0
  - @memberjunction/ai-anthropic@2.41.0
  - @memberjunction/ai-groq@2.41.0
  - @memberjunction/ai-mistral@2.41.0
  - @memberjunction/ai-openai@2.41.0
  - @memberjunction/global@2.41.0

## 2.40.0

### Patch Changes

- Updated dependencies [23d08d8]
- Updated dependencies [b6ce661]
- Updated dependencies [c9a8991]
  - @memberjunction/ai-groq@2.40.0
  - @memberjunction/ai@2.40.0
  - @memberjunction/ai-openai@2.40.0
  - @memberjunction/ai-mistral@2.40.0
  - @memberjunction/aiengine@2.40.0
  - @memberjunction/ai-anthropic@2.40.0
  - @memberjunction/actions@2.40.0
  - @memberjunction/sqlserver-dataprovider@2.40.0
  - @memberjunction/core@2.40.0
  - @memberjunction/core-entities@2.40.0
  - @memberjunction/global@2.40.0

## 2.39.0

### Patch Changes

- Updated dependencies [f73ea0e]
- Updated dependencies [0583a20]
- Updated dependencies [e93f580]
- Updated dependencies [c9ccc36]
  - @memberjunction/ai@2.39.0
  - @memberjunction/ai-anthropic@2.39.0
  - @memberjunction/ai-openai@2.39.0
  - @memberjunction/aiengine@2.39.0
  - @memberjunction/core-entities@2.39.0
  - @memberjunction/ai-groq@2.39.0
  - @memberjunction/ai-mistral@2.39.0
  - @memberjunction/actions@2.39.0
  - @memberjunction/sqlserver-dataprovider@2.39.0
  - @memberjunction/core@2.39.0
  - @memberjunction/global@2.39.0

## 2.38.0

### Patch Changes

- Updated dependencies [c835ded]
- Updated dependencies [e635eaa]
- Updated dependencies [3235b8b]
  - @memberjunction/core-entities@2.38.0
  - @memberjunction/ai-groq@2.38.0
  - @memberjunction/ai-mistral@2.38.0
  - @memberjunction/aiengine@2.38.0
  - @memberjunction/actions@2.38.0
  - @memberjunction/sqlserver-dataprovider@2.38.0
  - @memberjunction/ai@2.38.0
  - @memberjunction/ai-anthropic@2.38.0
  - @memberjunction/ai-openai@2.38.0
  - @memberjunction/core@2.38.0
  - @memberjunction/global@2.38.0

## 2.37.1

### Patch Changes

- @memberjunction/ai@2.37.1
- @memberjunction/aiengine@2.37.1
- @memberjunction/ai-anthropic@2.37.1
- @memberjunction/ai-groq@2.37.1
- @memberjunction/ai-mistral@2.37.1
- @memberjunction/ai-openai@2.37.1
- @memberjunction/actions@2.37.1
- @memberjunction/core@2.37.1
- @memberjunction/core-entities@2.37.1
- @memberjunction/global@2.37.1
- @memberjunction/sqlserver-dataprovider@2.37.1

## 2.37.0

### Patch Changes

- Updated dependencies [1418b71]
  - @memberjunction/core-entities@2.37.0
  - @memberjunction/aiengine@2.37.0
  - @memberjunction/actions@2.37.0
  - @memberjunction/sqlserver-dataprovider@2.37.0
  - @memberjunction/ai@2.37.0
  - @memberjunction/ai-anthropic@2.37.0
  - @memberjunction/ai-groq@2.37.0
  - @memberjunction/ai-mistral@2.37.0
  - @memberjunction/ai-openai@2.37.0
  - @memberjunction/core@2.37.0
  - @memberjunction/global@2.37.0

## 2.36.1

### Patch Changes

- Updated dependencies [d9defc9]
- Updated dependencies [38db5e1]
- Updated dependencies [9d709e2]
- Updated dependencies [577cc6a]
  - @memberjunction/ai@2.36.1
  - @memberjunction/ai-mistral@2.36.1
  - @memberjunction/ai-openai@2.36.1
  - @memberjunction/core@2.36.1
  - @memberjunction/aiengine@2.36.1
  - @memberjunction/ai-anthropic@2.36.1
  - @memberjunction/ai-groq@2.36.1
  - @memberjunction/actions@2.36.1
  - @memberjunction/sqlserver-dataprovider@2.36.1
  - @memberjunction/core-entities@2.36.1
  - @memberjunction/global@2.36.1

## 2.36.0

### Minor Changes

- 920867c: This PR mainly introduces the components to wire up the new Skip Learning Cycle. It also includes the addition of several reasoning models. Changes include:Additions to the AskSkipResolver.ts file: Includes methods to build the necessary entities for a call to the learning cycle API, the actual call to the API, and post-processing of resulting note changes.Addition of a LearningCycleScheduler: This class handles the asynchronous calls to the learning cycle API on an interval that defaults to 60 minutes.Reasoning models from OpenAI and Gemini added to AI Models tableNew field "SupportsEffortLevel" added to AI Models table
- 2e6fd3c: This PR mainly introduces the components to wire up the new Skip Learning Cycle. It also includes the addition of several reasoning models. Changes include:Additions to the AskSkipResolver.ts file: Includes methods to build the necessary entities for a call to the learning cycle API, the actual call to the API, and post-processing of resulting note changes.Addition of a LearningCycleScheduler: This class handles the asynchronous calls to the learning cycle API on an interval that defaults to 60 minutes.Reasoning models from OpenAI and Gemini added to AI Models tableNew field "SupportsEffortLevel" added to AI Models table

### Patch Changes

- Updated dependencies [920867c]
- Updated dependencies [2e6fd3c]
- Updated dependencies [160f24f]
  - @memberjunction/ai-anthropic@2.36.0
  - @memberjunction/sqlserver-dataprovider@2.36.0
  - @memberjunction/ai-mistral@2.36.0
  - @memberjunction/ai-openai@2.36.0
  - @memberjunction/ai-groq@2.36.0
  - @memberjunction/actions@2.36.0
  - @memberjunction/core-entities@2.36.0
  - @memberjunction/aiengine@2.36.0
  - @memberjunction/global@2.36.0
  - @memberjunction/ai@2.36.0
  - @memberjunction/core@2.36.0

## 2.35.1

### Patch Changes

- Updated dependencies [3e7ec64]
  - @memberjunction/core@2.35.1
  - @memberjunction/sqlserver-dataprovider@2.35.1
  - @memberjunction/aiengine@2.35.1
  - @memberjunction/actions@2.35.1
  - @memberjunction/core-entities@2.35.1
  - @memberjunction/ai@2.35.1
  - @memberjunction/ai-anthropic@2.35.1
  - @memberjunction/ai-groq@2.35.1
  - @memberjunction/ai-mistral@2.35.1
  - @memberjunction/ai-openai@2.35.1
  - @memberjunction/global@2.35.1

## 2.35.0

### Patch Changes

- Updated dependencies [989a9b8]
- Updated dependencies [364f754]
  - @memberjunction/ai-openai@2.35.0
  - @memberjunction/sqlserver-dataprovider@2.35.0
  - @memberjunction/ai@2.35.0
  - @memberjunction/aiengine@2.35.0
  - @memberjunction/ai-anthropic@2.35.0
  - @memberjunction/ai-groq@2.35.0
  - @memberjunction/ai-mistral@2.35.0
  - @memberjunction/actions@2.35.0
  - @memberjunction/core@2.35.0
  - @memberjunction/core-entities@2.35.0
  - @memberjunction/global@2.35.0

## 2.34.2

### Patch Changes

- @memberjunction/ai@2.34.2
- @memberjunction/aiengine@2.34.2
- @memberjunction/ai-anthropic@2.34.2
- @memberjunction/ai-groq@2.34.2
- @memberjunction/ai-mistral@2.34.2
- @memberjunction/ai-openai@2.34.2
- @memberjunction/actions@2.34.2
- @memberjunction/core@2.34.2
- @memberjunction/core-entities@2.34.2
- @memberjunction/global@2.34.2
- @memberjunction/sqlserver-dataprovider@2.34.2

## 2.34.1

### Patch Changes

- @memberjunction/ai@2.34.1
- @memberjunction/aiengine@2.34.1
- @memberjunction/ai-anthropic@2.34.1
- @memberjunction/ai-groq@2.34.1
- @memberjunction/ai-mistral@2.34.1
- @memberjunction/ai-openai@2.34.1
- @memberjunction/actions@2.34.1
- @memberjunction/core@2.34.1
- @memberjunction/core-entities@2.34.1
- @memberjunction/global@2.34.1
- @memberjunction/sqlserver-dataprovider@2.34.1

## 2.34.0

### Patch Changes

- Updated dependencies [e60f326]
- Updated dependencies [785f06a]
- Updated dependencies [b48d6b4]
- Updated dependencies [4c7f532]
- Updated dependencies [54ac86c]
  - @memberjunction/core-entities@2.34.0
  - @memberjunction/core@2.34.0
  - @memberjunction/ai@2.34.0
  - @memberjunction/ai-anthropic@2.34.0
  - @memberjunction/ai-groq@2.34.0
  - @memberjunction/ai-mistral@2.34.0
  - @memberjunction/ai-openai@2.34.0
  - @memberjunction/aiengine@2.34.0
  - @memberjunction/actions@2.34.0
  - @memberjunction/sqlserver-dataprovider@2.34.0
  - @memberjunction/global@2.34.0

## 2.33.0

### Patch Changes

- Updated dependencies [02d7391]
- Updated dependencies [efafd0e]
  - @memberjunction/sqlserver-dataprovider@2.33.0
  - @memberjunction/ai@2.33.0
  - @memberjunction/ai-anthropic@2.33.0
  - @memberjunction/ai-groq@2.33.0
  - @memberjunction/ai-mistral@2.33.0
  - @memberjunction/ai-openai@2.33.0
  - @memberjunction/aiengine@2.33.0
  - @memberjunction/actions@2.33.0
  - @memberjunction/core@2.33.0
  - @memberjunction/core-entities@2.33.0
  - @memberjunction/global@2.33.0

## 2.32.2

### Patch Changes

- @memberjunction/ai@2.32.2
- @memberjunction/aiengine@2.32.2
- @memberjunction/ai-anthropic@2.32.2
- @memberjunction/ai-groq@2.32.2
- @memberjunction/ai-mistral@2.32.2
- @memberjunction/ai-openai@2.32.2
- @memberjunction/actions@2.32.2
- @memberjunction/core@2.32.2
- @memberjunction/core-entities@2.32.2
- @memberjunction/global@2.32.2
- @memberjunction/sqlserver-dataprovider@2.32.2

## 2.32.1

### Patch Changes

- @memberjunction/ai@2.32.1
- @memberjunction/aiengine@2.32.1
- @memberjunction/ai-anthropic@2.32.1
- @memberjunction/ai-groq@2.32.1
- @memberjunction/ai-mistral@2.32.1
- @memberjunction/ai-openai@2.32.1
- @memberjunction/actions@2.32.1
- @memberjunction/core@2.32.1
- @memberjunction/core-entities@2.32.1
- @memberjunction/global@2.32.1
- @memberjunction/sqlserver-dataprovider@2.32.1

## 2.32.0

### Patch Changes

- @memberjunction/ai@2.32.0
- @memberjunction/aiengine@2.32.0
- @memberjunction/ai-anthropic@2.32.0
- @memberjunction/ai-groq@2.32.0
- @memberjunction/ai-mistral@2.32.0
- @memberjunction/ai-openai@2.32.0
- @memberjunction/actions@2.32.0
- @memberjunction/core@2.32.0
- @memberjunction/core-entities@2.32.0
- @memberjunction/global@2.32.0
- @memberjunction/sqlserver-dataprovider@2.32.0

## 2.31.0

### Minor Changes

- 946b64e: Added new metadata for Report Versions and Report User States, added plumbing for them and various bug fixes

### Patch Changes

- 45a552e: Update Entity Types to output correct nullable types
- Updated dependencies [67c0b7f]
  - @memberjunction/aiengine@2.31.0
  - @memberjunction/actions@2.31.0
  - @memberjunction/sqlserver-dataprovider@2.31.0
  - @memberjunction/ai@2.31.0
  - @memberjunction/ai-anthropic@2.31.0
  - @memberjunction/ai-groq@2.31.0
  - @memberjunction/ai-mistral@2.31.0
  - @memberjunction/ai-openai@2.31.0
  - @memberjunction/core@2.31.0
  - @memberjunction/core-entities@2.31.0
  - @memberjunction/global@2.31.0

## 2.30.0

### Minor Changes

- a3ab749: Updated CodeGen for more generalized CHECK constraint validation function generation and built new metadata constructs to hold generated code for future needs as well.

### Patch Changes

- 90dd865: Implement prefix/suffix rules for new entity names by schema
- Updated dependencies [97c69b4]
- Updated dependencies [8f71da0]
- Updated dependencies [a3ab749]
- Updated dependencies [63dc5a9]
  - @memberjunction/ai-mistral@2.30.0
  - @memberjunction/actions@2.30.0
  - @memberjunction/aiengine@2.30.0
  - @memberjunction/core-entities@2.30.0
  - @memberjunction/global@2.30.0
  - @memberjunction/sqlserver-dataprovider@2.30.0
  - @memberjunction/ai@2.30.0
  - @memberjunction/ai-anthropic@2.30.0
  - @memberjunction/ai-groq@2.30.0
  - @memberjunction/ai-openai@2.30.0
  - @memberjunction/core@2.30.0

## 2.29.2

### Patch Changes

- 07bde92: New CodeGen Advanced Generation Functionality and supporting metadata schema changes
- 598b9b5: Added physical column order check to determine if underlying base view matches the metadata's sequence in the Entity Field table
- Updated dependencies [07bde92]
- Updated dependencies [64aa7f0]
- Updated dependencies [69c3505]
  - @memberjunction/core@2.29.2
  - @memberjunction/core-entities@2.29.2
  - @memberjunction/sqlserver-dataprovider@2.29.2
  - @memberjunction/actions@2.29.2
  - @memberjunction/ai@2.29.2
  - @memberjunction/ai-anthropic@2.29.2
  - @memberjunction/ai-groq@2.29.2
  - @memberjunction/ai-mistral@2.29.2
  - @memberjunction/ai-openai@2.29.2
  - @memberjunction/global@2.29.2

## 2.28.0

### Patch Changes

- Updated dependencies [8259093]
  - @memberjunction/core@2.28.0
  - @memberjunction/actions@2.28.0
  - @memberjunction/core-entities@2.28.0
  - @memberjunction/sqlserver-dataprovider@2.28.0
  - @memberjunction/ai@2.28.0
  - @memberjunction/global@2.28.0

## 2.27.1

### Patch Changes

- @memberjunction/ai@2.27.1
- @memberjunction/actions@2.27.1
- @memberjunction/core@2.27.1
- @memberjunction/core-entities@2.27.1
- @memberjunction/global@2.27.1
- @memberjunction/sqlserver-dataprovider@2.27.1

## 2.27.0

### Patch Changes

- Updated dependencies [54ab868]
- Updated dependencies [b4d3cbc]
- Updated dependencies [5a81451]
  - @memberjunction/core@2.27.0
  - @memberjunction/ai@2.27.0
  - @memberjunction/core-entities@2.27.0
  - @memberjunction/actions@2.27.0
  - @memberjunction/sqlserver-dataprovider@2.27.0
  - @memberjunction/global@2.27.0

## 2.26.1

### Patch Changes

- 896ada0: Only emit GRANT statements for permissions where MJ Roles have an underlying SQL Role
- a8ff81f: Mark optional input fields as nullable for graphql.

  This adds the `nullable: true` flag for the type-graphql decorators on optional input type fields.
  This allows the field to be `null` or undefined. If not defined, it will not be updated. If defined as
  `null`, then it should set the value of the column to `NULL` (provided that's permitted for the column).
  - @memberjunction/ai@2.26.1
  - @memberjunction/actions@2.26.1
  - @memberjunction/core@2.26.1
  - @memberjunction/core-entities@2.26.1
  - @memberjunction/global@2.26.1
  - @memberjunction/sqlserver-dataprovider@2.26.1

## 2.26.0

### Minor Changes

- 23801c5: Changes to use of TransactionGroup to use await at all times.Fixed up some metadata bugs in the \_\_mj schema that somehow existed from prior builds.Cleaned up SQL Server Data Provider handling of virtual fields in track record changesFixed CodeGen to not emit null wrapped as a string that was happening in some casesHardened MJCore.BaseEntity to treat a string with the word null in it as same as a true null value (in case someone throws that into the DB)

### Patch Changes

- Updated dependencies [23801c5]
  - @memberjunction/core@2.26.0
  - @memberjunction/sqlserver-dataprovider@2.26.0
  - @memberjunction/actions@2.26.0
  - @memberjunction/core-entities@2.26.0
  - @memberjunction/ai@2.26.0
  - @memberjunction/global@2.26.0

## 2.25.0

### Patch Changes

- fd07dcd: Sparse Updates for Create/Update Mutations via CodeGen
- Updated dependencies [0647504]
- Updated dependencies [fd07dcd]
- Updated dependencies [26c990d]
- Updated dependencies [824eca2]
- Updated dependencies [86e6d3b]
  - @memberjunction/sqlserver-dataprovider@2.25.0
  - @memberjunction/core@2.25.0
  - @memberjunction/actions@2.25.0
  - @memberjunction/core-entities@2.25.0
  - @memberjunction/ai@2.25.0
  - @memberjunction/global@2.25.0

## 2.24.1

### Patch Changes

- @memberjunction/ai@2.24.1
- @memberjunction/actions@2.24.1
- @memberjunction/core@2.24.1
- @memberjunction/core-entities@2.24.1
- @memberjunction/global@2.24.1
- @memberjunction/sqlserver-dataprovider@2.24.1

## 2.24.0

### Minor Changes

- 871fa69: Tweaks to CodeGenLib + Migration to fix 2.21.x-2.23.x issues

### Patch Changes

- b5d480c: filter out base views that won't exist immediately after the new entities are created to avoid errors in the initial entity create process
- 93d3ee2: Verbose mode
- Updated dependencies [9cb85cc]
- Updated dependencies [7c6ff41]
  - @memberjunction/global@2.24.0
  - @memberjunction/core-entities@2.24.0
  - @memberjunction/ai@2.24.0
  - @memberjunction/actions@2.24.0
  - @memberjunction/core@2.24.0
  - @memberjunction/sqlserver-dataprovider@2.24.0

## 2.23.2

### Patch Changes

- @memberjunction/ai@2.23.2
- @memberjunction/actions@2.23.2
- @memberjunction/core@2.23.2
- @memberjunction/core-entities@2.23.2
- @memberjunction/global@2.23.2
- @memberjunction/sqlserver-dataprovider@2.23.2

## 2.23.1

### Patch Changes

- @memberjunction/ai@2.23.1
- @memberjunction/actions@2.23.1
- @memberjunction/core@2.23.1
- @memberjunction/core-entities@2.23.1
- @memberjunction/global@2.23.1
- @memberjunction/sqlserver-dataprovider@2.23.1

## 2.23.0

### Patch Changes

- 38b7507: Fixed logic bugs in pluralization functionality in MJ Global and used new flags in CodeGenLib
- Updated dependencies [09d3fa9]
- Updated dependencies [38b7507]
  - @memberjunction/sqlserver-dataprovider@2.23.0
  - @memberjunction/global@2.23.0
  - @memberjunction/ai@2.23.0
  - @memberjunction/actions@2.23.0
  - @memberjunction/core@2.23.0
  - @memberjunction/core-entities@2.23.0

## 2.22.2

### Patch Changes

- Updated dependencies [94ebf81]
  - @memberjunction/core@2.22.2
  - @memberjunction/actions@2.22.2
  - @memberjunction/core-entities@2.22.2
  - @memberjunction/sqlserver-dataprovider@2.22.2
  - @memberjunction/ai@2.22.2
  - @memberjunction/global@2.22.2

## 2.22.1

### Patch Changes

- @memberjunction/ai@2.22.1
- @memberjunction/actions@2.22.1
- @memberjunction/core@2.22.1
- @memberjunction/core-entities@2.22.1
- @memberjunction/global@2.22.1
- @memberjunction/sqlserver-dataprovider@2.22.1

## 2.22.0

### Patch Changes

- 9660275: Improve pluralization in CodeGenLib
- Updated dependencies [a598f1a]
- Updated dependencies [9660275]
  - @memberjunction/core@2.22.0
  - @memberjunction/global@2.22.0
  - @memberjunction/actions@2.22.0
  - @memberjunction/core-entities@2.22.0
  - @memberjunction/sqlserver-dataprovider@2.22.0
  - @memberjunction/ai@2.22.0

This log was last generated on Thu, 06 Feb 2025 05:11:44 GMT and should not be manually modified.

<!-- Start content -->

## 2.21.0

Thu, 06 Feb 2025 05:11:44 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/ai to v2.21.0
- Bump @memberjunction/core to v2.21.0
- Bump @memberjunction/actions to v2.21.0
- Bump @memberjunction/core-entities to v2.21.0
- Bump @memberjunction/global to v2.21.0
- Bump @memberjunction/sqlserver-dataprovider to v2.21.0

## 2.20.3

Thu, 06 Feb 2025 04:34:26 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)

### Patches

- Bump @memberjunction/ai to v2.20.3
- Bump @memberjunction/core to v2.20.3
- Bump @memberjunction/actions to v2.20.3
- Bump @memberjunction/core-entities to v2.20.3
- Bump @memberjunction/global to v2.20.3
- Bump @memberjunction/sqlserver-dataprovider to v2.20.3

## 2.20.2

Mon, 03 Feb 2025 01:16:07 GMT

### Patches

- Bump @memberjunction/ai to v2.20.2
- Bump @memberjunction/core to v2.20.2
- Bump @memberjunction/actions to v2.20.2
- Bump @memberjunction/core-entities to v2.20.2
- Bump @memberjunction/global to v2.20.2
- Bump @memberjunction/sqlserver-dataprovider to v2.20.2

## 2.20.1

Mon, 27 Jan 2025 02:32:09 GMT

### Patches

- Bump @memberjunction/ai to v2.20.1
- Bump @memberjunction/core to v2.20.1
- Bump @memberjunction/actions to v2.20.1
- Bump @memberjunction/core-entities to v2.20.1
- Bump @memberjunction/global to v2.20.1
- Bump @memberjunction/sqlserver-dataprovider to v2.20.1

## 2.20.0

Sun, 26 Jan 2025 20:07:04 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/ai to v2.20.0
- Bump @memberjunction/core to v2.20.0
- Bump @memberjunction/actions to v2.20.0
- Bump @memberjunction/core-entities to v2.20.0
- Bump @memberjunction/global to v2.20.0
- Bump @memberjunction/sqlserver-dataprovider to v2.20.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.19.5

Thu, 23 Jan 2025 21:51:08 GMT

### Patches

- Bump @memberjunction/ai to v2.19.5
- Bump @memberjunction/core to v2.19.5
- Bump @memberjunction/actions to v2.19.5
- Bump @memberjunction/core-entities to v2.19.5
- Bump @memberjunction/global to v2.19.5
- Bump @memberjunction/sqlserver-dataprovider to v2.19.5

## 2.19.4

Thu, 23 Jan 2025 17:28:51 GMT

### Patches

- Bump @memberjunction/ai to v2.19.4
- Bump @memberjunction/core to v2.19.4
- Bump @memberjunction/actions to v2.19.4
- Bump @memberjunction/core-entities to v2.19.4
- Bump @memberjunction/global to v2.19.4
- Bump @memberjunction/sqlserver-dataprovider to v2.19.4

## 2.19.3

Wed, 22 Jan 2025 21:05:42 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.19.3
- Bump @memberjunction/core to v2.19.3
- Bump @memberjunction/actions to v2.19.3
- Bump @memberjunction/core-entities to v2.19.3
- Bump @memberjunction/global to v2.19.3
- Bump @memberjunction/sqlserver-dataprovider to v2.19.3

## 2.19.2

Wed, 22 Jan 2025 16:39:41 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.19.2
- Bump @memberjunction/core to v2.19.2
- Bump @memberjunction/actions to v2.19.2
- Bump @memberjunction/core-entities to v2.19.2
- Bump @memberjunction/global to v2.19.2
- Bump @memberjunction/sqlserver-dataprovider to v2.19.2

## 2.19.1

Tue, 21 Jan 2025 14:07:27 GMT

### Patches

- Bump @memberjunction/ai to v2.19.1
- Bump @memberjunction/core to v2.19.1
- Bump @memberjunction/actions to v2.19.1
- Bump @memberjunction/core-entities to v2.19.1
- Bump @memberjunction/global to v2.19.1
- Bump @memberjunction/sqlserver-dataprovider to v2.19.1

## 2.19.0

Tue, 21 Jan 2025 00:15:48 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/ai to v2.19.0
- Bump @memberjunction/core to v2.19.0
- Bump @memberjunction/actions to v2.19.0
- Bump @memberjunction/core-entities to v2.19.0
- Bump @memberjunction/global to v2.19.0
- Bump @memberjunction/sqlserver-dataprovider to v2.19.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.18.3

Fri, 17 Jan 2025 01:58:34 GMT

### Patches

- Bump @memberjunction/ai to v2.18.3
- Bump @memberjunction/core to v2.18.3
- Bump @memberjunction/actions to v2.18.3
- Bump @memberjunction/core-entities to v2.18.3
- Bump @memberjunction/global to v2.18.3
- Bump @memberjunction/sqlserver-dataprovider to v2.18.3

## 2.18.2

Thu, 16 Jan 2025 22:06:37 GMT

### Patches

- Bump @memberjunction/ai to v2.18.2
- Bump @memberjunction/core to v2.18.2
- Bump @memberjunction/actions to v2.18.2
- Bump @memberjunction/core-entities to v2.18.2
- Bump @memberjunction/global to v2.18.2
- Bump @memberjunction/sqlserver-dataprovider to v2.18.2

## 2.18.1

Thu, 16 Jan 2025 16:25:06 GMT

### Patches

- Bump @memberjunction/ai to v2.18.1
- Bump @memberjunction/core to v2.18.1
- Bump @memberjunction/actions to v2.18.1
- Bump @memberjunction/core-entities to v2.18.1
- Bump @memberjunction/global to v2.18.1
- Bump @memberjunction/sqlserver-dataprovider to v2.18.1

## 2.18.0

Thu, 16 Jan 2025 06:06:20 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.18.0
- Bump @memberjunction/core to v2.18.0
- Bump @memberjunction/actions to v2.18.0
- Bump @memberjunction/core-entities to v2.18.0
- Bump @memberjunction/global to v2.18.0
- Bump @memberjunction/sqlserver-dataprovider to v2.18.0

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)

## 2.17.0

Wed, 15 Jan 2025 03:17:08 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.17.0
- Bump @memberjunction/core to v2.17.0
- Bump @memberjunction/actions to v2.17.0
- Bump @memberjunction/core-entities to v2.17.0
- Bump @memberjunction/global to v2.17.0
- Bump @memberjunction/sqlserver-dataprovider to v2.17.0

## 2.16.1

Tue, 14 Jan 2025 14:12:28 GMT

### Patches

- Fix for SQL scripts (craig@memberjunction.com)
- Bump @memberjunction/ai to v2.16.1
- Bump @memberjunction/core to v2.16.1
- Bump @memberjunction/actions to v2.16.1
- Bump @memberjunction/core-entities to v2.16.1
- Bump @memberjunction/global to v2.16.1
- Bump @memberjunction/sqlserver-dataprovider to v2.16.1

## 2.16.0

Tue, 14 Jan 2025 03:59:31 GMT

### Minor changes

- Bump @memberjunction/ai to v2.16.0
- Bump @memberjunction/core to v2.16.0
- Bump @memberjunction/actions to v2.16.0
- Bump @memberjunction/core-entities to v2.16.0
- Bump @memberjunction/global to v2.16.0
- Bump @memberjunction/sqlserver-dataprovider to v2.16.0

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)

## 2.15.2

Mon, 13 Jan 2025 18:14:29 GMT

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump patch version (craig@memberjunction.com)
- Bump patch version (craig@memberjunction.com)
- Bump @memberjunction/ai to v2.15.2
- Bump @memberjunction/core to v2.15.2
- Bump @memberjunction/actions to v2.15.2
- Bump @memberjunction/core-entities to v2.15.2
- Bump @memberjunction/global to v2.15.2
- Bump @memberjunction/sqlserver-dataprovider to v2.15.2

## 2.14.0

Wed, 08 Jan 2025 04:33:32 GMT

### Minor changes

- Bump @memberjunction/ai to v2.14.0
- Bump @memberjunction/core to v2.14.0
- Bump @memberjunction/actions to v2.14.0
- Bump @memberjunction/core-entities to v2.14.0
- Bump @memberjunction/global to v2.14.0
- Bump @memberjunction/sqlserver-dataprovider to v2.14.0

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)

## 2.13.4

Sun, 22 Dec 2024 04:19:34 GMT

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump @memberjunction/ai to v2.13.4
- Bump @memberjunction/core to v2.13.4
- Bump @memberjunction/actions to v2.13.4
- Bump @memberjunction/core-entities to v2.13.4
- Bump @memberjunction/global to v2.13.4
- Bump @memberjunction/sqlserver-dataprovider to v2.13.4

## 2.13.3

Sat, 21 Dec 2024 21:46:44 GMT

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump @memberjunction/ai to v2.13.3
- Bump @memberjunction/core to v2.13.3
- Bump @memberjunction/actions to v2.13.3
- Bump @memberjunction/core-entities to v2.13.3
- Bump @memberjunction/global to v2.13.3
- Bump @memberjunction/sqlserver-dataprovider to v2.13.3

## 2.13.2

Tue, 03 Dec 2024 23:30:43 GMT

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump @memberjunction/ai to v2.13.2
- Bump @memberjunction/core to v2.13.2
- Bump @memberjunction/actions to v2.13.2
- Bump @memberjunction/core-entities to v2.13.2
- Bump @memberjunction/global to v2.13.2
- Bump @memberjunction/sqlserver-dataprovider to v2.13.2

## 2.13.1

Wed, 27 Nov 2024 20:42:53 GMT

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump @memberjunction/ai to v2.13.1
- Bump @memberjunction/core to v2.13.1
- Bump @memberjunction/actions to v2.13.1
- Bump @memberjunction/core-entities to v2.13.1
- Bump @memberjunction/global to v2.13.1
- Bump @memberjunction/sqlserver-dataprovider to v2.13.1

## 2.12.1

Wed, 20 Nov 2024 19:21:35 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.13.0
- Bump @memberjunction/core to v2.13.0
- Bump @memberjunction/actions to v2.13.0
- Bump @memberjunction/core-entities to v2.13.0
- Bump @memberjunction/global to v2.13.0
- Bump @memberjunction/sqlserver-dataprovider to v2.13.0

## 2.12.0

Mon, 04 Nov 2024 23:07:22 GMT

### Minor changes

- Bump @memberjunction/ai to v2.12.0
- Bump @memberjunction/core to v2.12.0
- Bump @memberjunction/actions to v2.12.0
- Bump @memberjunction/core-entities to v2.12.0
- Bump @memberjunction/global to v2.12.0
- Bump @memberjunction/sqlserver-dataprovider to v2.12.0

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.11.0

Thu, 24 Oct 2024 15:33:07 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.11.0
- Bump @memberjunction/core to v2.11.0
- Bump @memberjunction/actions to v2.11.0
- Bump @memberjunction/core-entities to v2.11.0
- Bump @memberjunction/global to v2.11.0
- Bump @memberjunction/sqlserver-dataprovider to v2.11.0

## 2.10.0

Wed, 23 Oct 2024 22:49:59 GMT

### Minor changes

- Bump @memberjunction/ai to v2.10.0
- Bump @memberjunction/core to v2.10.0
- Bump @memberjunction/actions to v2.10.0
- Bump @memberjunction/core-entities to v2.10.0
- Bump @memberjunction/global to v2.10.0
- Bump @memberjunction/sqlserver-dataprovider to v2.10.0

## 2.9.0

Tue, 22 Oct 2024 14:57:08 GMT

### Minor changes

- Bump @memberjunction/ai to v2.9.0
- Bump @memberjunction/core to v2.9.0
- Bump @memberjunction/actions to v2.9.0
- Bump @memberjunction/core-entities to v2.9.0
- Bump @memberjunction/global to v2.9.0
- Bump @memberjunction/sqlserver-dataprovider to v2.9.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.8.0

Tue, 15 Oct 2024 17:01:03 GMT

### Minor changes

- Bump @memberjunction/ai to v2.8.0
- Bump @memberjunction/core to v2.8.0
- Bump @memberjunction/actions to v2.8.0
- Bump @memberjunction/core-entities to v2.8.0
- Bump @memberjunction/global to v2.8.0
- Bump @memberjunction/sqlserver-dataprovider to v2.8.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.7.1

Tue, 08 Oct 2024 22:16:58 GMT

### Patches

- Bump @memberjunction/ai to v2.7.1
- Bump @memberjunction/core to v2.7.1
- Bump @memberjunction/actions to v2.7.1
- Bump @memberjunction/core-entities to v2.7.1
- Bump @memberjunction/global to v2.7.1
- Bump @memberjunction/sqlserver-dataprovider to v2.7.1

## 2.7.0

Thu, 03 Oct 2024 23:03:31 GMT

### Minor changes

- Bump minor version (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.7.0
- Bump @memberjunction/core to v2.7.0
- Bump @memberjunction/actions to v2.7.0
- Bump @memberjunction/core-entities to v2.7.0
- Bump @memberjunction/global to v2.7.0
- Bump @memberjunction/sqlserver-dataprovider to v2.7.0

## 2.6.1

Mon, 30 Sep 2024 15:55:48 GMT

### Patches

- Bump @memberjunction/ai to v2.6.1
- Bump @memberjunction/core to v2.6.1
- Bump @memberjunction/actions to v2.6.1
- Bump @memberjunction/core-entities to v2.6.1
- Bump @memberjunction/global to v2.6.1
- Bump @memberjunction/sqlserver-dataprovider to v2.6.1

## 2.6.0

Sat, 28 Sep 2024 00:19:40 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v2.6.0
- Bump @memberjunction/core to v2.6.0
- Bump @memberjunction/actions to v2.6.0
- Bump @memberjunction/core-entities to v2.6.0
- Bump @memberjunction/global to v2.6.0
- Bump @memberjunction/sqlserver-dataprovider to v2.6.0

## 2.5.2

Sat, 28 Sep 2024 00:06:03 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.5.2
- Bump @memberjunction/core to v2.5.2
- Bump @memberjunction/actions to v2.5.2
- Bump @memberjunction/core-entities to v2.5.2
- Bump @memberjunction/global to v2.5.2
- Bump @memberjunction/sqlserver-dataprovider to v2.5.2

## 2.5.1

Fri, 20 Sep 2024 17:51:58 GMT

### Patches

- Bump @memberjunction/ai to v2.5.1
- Bump @memberjunction/core to v2.5.1
- Bump @memberjunction/actions to v2.5.1
- Bump @memberjunction/core-entities to v2.5.1
- Bump @memberjunction/global to v2.5.1
- Bump @memberjunction/sqlserver-dataprovider to v2.5.1

## 2.5.0

Fri, 20 Sep 2024 16:17:06 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v2.5.0
- Bump @memberjunction/core to v2.5.0
- Bump @memberjunction/actions to v2.5.0
- Bump @memberjunction/core-entities to v2.5.0
- Bump @memberjunction/global to v2.5.0
- Bump @memberjunction/sqlserver-dataprovider to v2.5.0

### Patches

- Applying package updates [skip ci] (nico.ortiz@bluecypress.io)

## 2.4.1

Sun, 08 Sep 2024 19:33:23 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.4.1
- Bump @memberjunction/core to v2.4.1
- Bump @memberjunction/actions to v2.4.1
- Bump @memberjunction/core-entities to v2.4.1
- Bump @memberjunction/global to v2.4.1
- Bump @memberjunction/sqlserver-dataprovider to v2.4.1

## 2.4.0

Sat, 07 Sep 2024 18:07:40 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v2.4.0
- Bump @memberjunction/core to v2.4.0
- Bump @memberjunction/actions to v2.4.0
- Bump @memberjunction/core-entities to v2.4.0
- Bump @memberjunction/global to v2.4.0
- Bump @memberjunction/sqlserver-dataprovider to v2.4.0

## 2.3.3

Sat, 07 Sep 2024 17:28:16 GMT

### Minor changes

- Applying package updates [skip ci] (craig.adam@bluecypress.io)

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v2.3.3
- Bump @memberjunction/core to v2.3.3
- Bump @memberjunction/actions to v2.3.3
- Bump @memberjunction/core-entities to v2.3.3
- Bump @memberjunction/global to v2.3.3
- Bump @memberjunction/sqlserver-dataprovider to v2.3.3

## 2.3.2

Fri, 30 Aug 2024 18:25:54 GMT

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.3.2
- Bump @memberjunction/core to v2.3.2
- Bump @memberjunction/actions to v2.3.2
- Bump @memberjunction/core-entities to v2.3.2
- Bump @memberjunction/global to v2.3.2
- Bump @memberjunction/sqlserver-dataprovider to v2.3.2

## 2.3.1

Fri, 16 Aug 2024 03:57:15 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v2.3.1
- Bump @memberjunction/core to v2.3.1
- Bump @memberjunction/actions to v2.3.1
- Bump @memberjunction/core-entities to v2.3.1
- Bump @memberjunction/global to v2.3.1
- Bump @memberjunction/sqlserver-dataprovider to v2.3.1

## 2.3.0

Fri, 16 Aug 2024 03:10:41 GMT

### Minor changes

- Bump @memberjunction/ai to v2.3.0
- Bump @memberjunction/core to v2.2.2
- Bump @memberjunction/actions to v2.3.0
- Bump @memberjunction/core-entities to v2.3.0
- Bump @memberjunction/global to v2.3.0
- Bump @memberjunction/sqlserver-dataprovider to v2.3.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.2.1

Fri, 09 Aug 2024 01:29:44 GMT

### Patches

- Bump @memberjunction/ai to v2.2.1
- Bump @memberjunction/core to v2.2.1
- Bump @memberjunction/actions to v2.2.1
- Bump @memberjunction/core-entities to v2.2.1
- Bump @memberjunction/global to v2.2.1
- Bump @memberjunction/sqlserver-dataprovider to v2.2.1

## 2.2.0

Thu, 08 Aug 2024 02:53:16 GMT

### Minor changes

- Bump @memberjunction/ai to v2.2.0
- Bump @memberjunction/core to v2.2.0
- Bump @memberjunction/actions to v2.2.0
- Bump @memberjunction/core-entities to v2.1.6
- Bump @memberjunction/global to v2.2.0
- Bump @memberjunction/sqlserver-dataprovider to v2.2.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.1.5

Thu, 01 Aug 2024 17:23:11 GMT

### Patches

- Bump @memberjunction/ai to v2.1.5
- Bump @memberjunction/core to v2.1.5
- Bump @memberjunction/actions to v2.1.5
- Bump @memberjunction/core-entities to v2.1.5
- Bump @memberjunction/global to v2.1.5
- Bump @memberjunction/sqlserver-dataprovider to v2.1.5

## 2.1.4

Thu, 01 Aug 2024 14:43:41 GMT

### Patches

- Bump @memberjunction/ai to v2.1.4
- Bump @memberjunction/core to v2.1.4
- Bump @memberjunction/actions to v2.1.4
- Bump @memberjunction/core-entities to v2.1.4
- Bump @memberjunction/global to v2.1.4
- Bump @memberjunction/sqlserver-dataprovider to v2.1.4

## 2.1.3

Wed, 31 Jul 2024 19:36:47 GMT

### Patches

- Bump @memberjunction/ai to v2.1.3
- Bump @memberjunction/core to v2.1.3
- Bump @memberjunction/actions to v2.1.3
- Bump @memberjunction/core-entities to v2.1.3
- Bump @memberjunction/global to v2.1.3
- Bump @memberjunction/sqlserver-dataprovider to v2.1.3

## 2.1.2

Mon, 29 Jul 2024 22:52:11 GMT

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.1.2
- Bump @memberjunction/core to v2.1.2
- Bump @memberjunction/actions to v2.1.2
- Bump @memberjunction/core-entities to v2.1.2
- Bump @memberjunction/global to v2.1.2
- Bump @memberjunction/sqlserver-dataprovider to v2.1.2

## 2.1.1

Fri, 26 Jul 2024 17:54:29 GMT

### Patches

- Bump @memberjunction/ai to v2.1.1
- Bump @memberjunction/core to v2.1.1
- Bump @memberjunction/actions to v2.1.1
- Bump @memberjunction/core-entities to v2.1.1
- Bump @memberjunction/global to v2.1.1
- Bump @memberjunction/sqlserver-dataprovider to v2.1.1

## 1.8.1

Fri, 21 Jun 2024 13:15:27 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.8.1
- Bump @memberjunction/core to v1.8.1
- Bump @memberjunction/actions to v1.8.1
- Bump @memberjunction/core-entities to v1.8.1
- Bump @memberjunction/global to v1.8.1
- Bump @memberjunction/sqlserver-dataprovider to v1.8.1

## 1.8.0

Wed, 19 Jun 2024 16:32:44 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.8.0
- Bump @memberjunction/core to v1.8.0
- Bump @memberjunction/actions to v1.8.0
- Bump @memberjunction/core-entities to v1.8.0
- Bump @memberjunction/global to v1.8.0
- Bump @memberjunction/sqlserver-dataprovider to v1.8.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 1.7.1

Wed, 12 Jun 2024 20:13:28 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v1.7.1
- Bump @memberjunction/core to v1.7.1
- Bump @memberjunction/actions to v1.7.1
- Bump @memberjunction/core-entities to v1.7.1
- Bump @memberjunction/global to v1.7.1
- Bump @memberjunction/sqlserver-dataprovider to v1.7.1

## 1.7.0

Wed, 12 Jun 2024 18:53:38 GMT

### Minor changes

- Bump @memberjunction/ai to v1.7.0
- Bump @memberjunction/core to v1.7.0
- Bump @memberjunction/actions to v1.7.0
- Bump @memberjunction/core-entities to v1.7.0
- Bump @memberjunction/global to v1.7.0
- Bump @memberjunction/sqlserver-dataprovider to v1.6.2

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 1.6.1

Tue, 11 Jun 2024 06:50:06 GMT

### Patches

- Bump @memberjunction/ai to v1.6.1
- Bump @memberjunction/core to v1.6.1
- Bump @memberjunction/actions to v1.6.1
- Bump @memberjunction/core-entities to v1.6.1
- Bump @memberjunction/global to v1.6.1
- Bump @memberjunction/sqlserver-dataprovider to v1.6.1

## 1.6.0

Tue, 11 Jun 2024 04:59:29 GMT

### Minor changes

- Bump @memberjunction/ai to v1.6.0
- Bump @memberjunction/core to v1.6.0
- Bump @memberjunction/actions to v1.6.0
- Bump @memberjunction/core-entities to v1.6.0
- Bump @memberjunction/global to v1.6.0
- Bump @memberjunction/sqlserver-dataprovider to v1.6.0

## 1.5.3

Tue, 11 Jun 2024 04:01:38 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.5.3
- Bump @memberjunction/core to v1.5.3
- Bump @memberjunction/actions to v1.5.3
- Bump @memberjunction/core-entities to v1.5.3
- Bump @memberjunction/global to v1.5.3
- Bump @memberjunction/sqlserver-dataprovider to v1.5.3

## 1.5.2

Fri, 07 Jun 2024 15:05:21 GMT

### Patches

- Bump @memberjunction/ai to v1.5.2
- Bump @memberjunction/core to v1.5.2
- Bump @memberjunction/actions to v1.5.2
- Bump @memberjunction/core-entities to v1.5.2
- Bump @memberjunction/global to v1.5.2
- Bump @memberjunction/sqlserver-dataprovider to v1.5.2

## 1.5.1

Fri, 07 Jun 2024 14:26:47 GMT

### Patches

- Bump @memberjunction/ai to v1.5.1
- Bump @memberjunction/core to v1.5.1
- Bump @memberjunction/actions to v1.5.1
- Bump @memberjunction/core-entities to v1.5.1
- Bump @memberjunction/global to v1.5.1
- Bump @memberjunction/sqlserver-dataprovider to v1.5.1

## 1.5.0

Fri, 07 Jun 2024 05:45:57 GMT

### Minor changes

- Update minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v1.5.0
- Bump @memberjunction/core to v1.5.0
- Bump @memberjunction/actions to v1.5.0
- Bump @memberjunction/core-entities to v1.5.0
- Bump @memberjunction/global to v1.5.0
- Bump @memberjunction/sqlserver-dataprovider to v1.5.0

## 1.4.1

Fri, 07 Jun 2024 04:36:53 GMT

### Minor changes

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.4.1
- Bump @memberjunction/core to v1.4.1
- Bump @memberjunction/actions to v1.4.1
- Bump @memberjunction/core-entities to v1.4.1
- Bump @memberjunction/global to v1.4.1
- Bump @memberjunction/sqlserver-dataprovider to v1.4.1

## 1.4.0

Sat, 25 May 2024 15:30:17 GMT

### Minor changes

- Updates to SQL scripts (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v1.4.0
- Bump @memberjunction/core to v1.4.0
- Bump @memberjunction/core-entities to v1.4.0
- Bump @memberjunction/global to v1.4.0
- Bump @memberjunction/sqlserver-dataprovider to v1.4.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 1.3.3

Thu, 23 May 2024 18:35:52 GMT

### Patches

- Bug fix for CodeGen relationships in MJAPI (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.3.3
- Bump @memberjunction/core to v1.3.3
- Bump @memberjunction/core-entities to v1.3.3
- Bump @memberjunction/global to v1.3.3
- Bump @memberjunction/sqlserver-dataprovider to v1.3.3

## 1.3.2

Thu, 23 May 2024 14:19:50 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.3.2
- Bump @memberjunction/core to v1.3.2
- Bump @memberjunction/core-entities to v1.3.2
- Bump @memberjunction/global to v1.3.2
- Bump @memberjunction/sqlserver-dataprovider to v1.3.2

## 1.3.1

Thu, 23 May 2024 02:29:25 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v1.3.1
- Bump @memberjunction/core to v1.3.1
- Bump @memberjunction/core-entities to v1.3.1
- Bump @memberjunction/global to v1.3.1
- Bump @memberjunction/sqlserver-dataprovider to v1.3.1

## 1.3.0

Wed, 22 May 2024 02:26:03 GMT

### Minor changes

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.3.0
- Bump @memberjunction/core to v1.3.0
- Bump @memberjunction/core-entities to v1.3.0
- Bump @memberjunction/global to v1.3.0
- Bump @memberjunction/sqlserver-dataprovider to v1.3.0

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)

## 1.2.2

Thu, 02 May 2024 19:46:38 GMT

### Patches

- Bump @memberjunction/ai to v1.2.2
- Bump @memberjunction/core to v1.2.2
- Bump @memberjunction/core-entities to v1.2.2
- Bump @memberjunction/global to v1.2.2
- Bump @memberjunction/sqlserver-dataprovider to v1.2.2

## 1.2.1

Thu, 02 May 2024 16:46:11 GMT

### Patches

- Bump @memberjunction/ai to v1.2.1
- Bump @memberjunction/core to v1.2.1
- Bump @memberjunction/core-entities to v1.2.1
- Bump @memberjunction/global to v1.2.1
- Bump @memberjunction/sqlserver-dataprovider to v1.2.1

## 1.2.0

Mon, 29 Apr 2024 18:51:58 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.2.0
- Bump @memberjunction/core to v1.2.0
- Bump @memberjunction/core-entities to v1.2.0
- Bump @memberjunction/global to v1.2.0
- Bump @memberjunction/sqlserver-dataprovider to v1.2.0

## 1.1.3

Fri, 26 Apr 2024 23:48:54 GMT

### Patches

- Bump @memberjunction/ai to v1.1.3
- Bump @memberjunction/core to v1.1.3
- Bump @memberjunction/core-entities to v1.1.3
- Bump @memberjunction/global to v1.1.3
- Bump @memberjunction/sqlserver-dataprovider to v1.1.3

## 1.1.2

Fri, 26 Apr 2024 21:11:21 GMT

### Patches

- Bump @memberjunction/ai to v1.1.2
- Bump @memberjunction/core to v1.1.2
- Bump @memberjunction/core-entities to v1.1.2
- Bump @memberjunction/global to v1.1.2
- Bump @memberjunction/sqlserver-dataprovider to v1.1.2

## 1.1.1

Fri, 26 Apr 2024 17:57:09 GMT

### Patches

- Bump @memberjunction/ai to v1.1.1
- Bump @memberjunction/core to v1.1.1
- Bump @memberjunction/core-entities to v1.1.1
- Bump @memberjunction/global to v1.1.1
- Bump @memberjunction/sqlserver-dataprovider to v1.1.1

## 1.1.0

Fri, 26 Apr 2024 15:23:26 GMT

### Minor changes

- Bump @memberjunction/ai to v1.1.0
- Bump @memberjunction/core to v1.1.0
- Bump @memberjunction/core-entities to v1.1.0
- Bump @memberjunction/global to v1.1.0
- Bump @memberjunction/sqlserver-dataprovider to v1.1.0

## 1.0.11

Wed, 24 Apr 2024 20:57:41 GMT

### Patches

- - Created mj-form-field component in the ng-base-forms package which is a higher order way of binding to a given field on an entity and it dynamically selects the needed control. Provides several advantages including the ability to easily upgrade functionality on forms and to conditionally render fields in their entirety only when needed (e.g. not show them at all when read only field and new record). _ Updated CodeGenLib to emit this new style of Angular Code _ Ran Code Gen (97354817+AN-BC@users.noreply.github.com)
- - bug fixes in Skip UI \* added exception handling to ReportResolver (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.0.11
- Bump @memberjunction/core to v1.0.11
- Bump @memberjunction/core-entities to v1.0.11
- Bump @memberjunction/global to v1.0.11
- Bump @memberjunction/sqlserver-dataprovider to v1.0.11

## 1.0.9

Sun, 14 Apr 2024 15:50:05 GMT

### Patches

- Bump @memberjunction/ai to v1.0.9
- Bump @memberjunction/core to v1.0.9
- Bump @memberjunction/core-entities to v1.0.9
- Bump @memberjunction/global to v1.0.9
- Bump @memberjunction/sqlserver-dataprovider to v1.0.9

## 1.0.8

Sat, 13 Apr 2024 02:32:44 GMT

### Patches

- Update build and publish automation (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v1.0.8
- Bump @memberjunction/core to v1.0.8
- Bump @memberjunction/core-entities to v1.0.8
- Bump @memberjunction/global to v1.0.8
- Bump @memberjunction/sqlserver-dataprovider to v1.0.8
