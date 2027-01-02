# Change Log - @memberjunction/core-actions

## 6.3.0-edge.9

### Minor Changes

- de4e013: Add dedicated Agent-owned Unified Inbox accounts (`InboxAccount.AgentID`), canonical normalized unique agent email/phone columns and cross-provider bridge identity constraints, message trust/sanitizer/agent-handled columns, nullable permanent `BodyRetentionDays`, the `SendGridMail` Unified Inbox channel provider, deterministic Tier-0 inbound sanitization, facts-only untrusted summary action, entity/vector/CommunicationLog agent isolation guards, and Unified Inbox enforcement for inbox-backed agent email replies.
- 91c8f10: Add event-driven immediate SMS agent wake handling with atomic routine claiming, scope bare SMS "yes" compliance handling to active non-expired matching suppressions, add atomic out-of-band SMS challenge-word confirmation integrated into inbound SMS routing, support fail-closed Communication Sender email notification delivery, and add an idempotent M365 Exchange RBAC provisioning script.
- dfb7548: Auto-enable Tier-2 AI triage within durable spend caps and governance locks on dedicated Agent-owned Inbox accounts, register the `Get Agent Inbox Briefing` contributor action (`Role: Briefing`) on the `Inbox Management` skill, and inject a bounded owner-only Agent Inbox prompt digest with balanced external-data boundaries, checkpoint scrub, and `CleanContext` suppression.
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

### Patch Changes

- 6a6b684: Document the usage and read limits that are on by default. The MJServer README has a new section, "Usage and read limits", that lists the defaults, what counts toward each one, and which `mj.config.cjs` setting to raise for each refusal message. If `limits.Budgets.PerUserPerDay.MaxCostUsd` is set as well as `usage.DailyCostUsd`, the lower of the two applies to direct AI calls.

  When Send Single Message is refused by a send policy, the server log now gives the reason, such as the daily recipient limit. The caller still sees only "Message could not be authorized", and the log doesn't include recipient addresses.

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
- Updated dependencies [2f3929d]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [ca5e5af]
- Updated dependencies [b744825]
- Updated dependencies [2fb1a39]
- Updated dependencies [e4faf5f]
- Updated dependencies [5db905b]
- Updated dependencies [68dde59]
- Updated dependencies [9031c11]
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
- Updated dependencies [67c25a3]
- Updated dependencies [ae709f5]
- Updated dependencies [d9f9681]
- Updated dependencies [024dae9]
- Updated dependencies [221c32f]
- Updated dependencies [ff750f8]
- Updated dependencies [48ba4c7]
- Updated dependencies [b1ad22f]
- Updated dependencies [9c21173]
- Updated dependencies [fdd066b]
- Updated dependencies [bf182b1]
- Updated dependencies [14c53f6]
- Updated dependencies [50e2c45]
- Updated dependencies [ef89166]
- Updated dependencies [84c62db]
- Updated dependencies [c9e096d]
  - @memberjunction/communication-types@6.3.0-edge.9
  - @memberjunction/communication-engine@6.3.0-edge.9
  - @memberjunction/ai-agents@6.3.0-edge.9
  - @memberjunction/core-entities@6.3.0-edge.9
  - @memberjunction/core-entities-server@6.3.0-edge.9
  - @memberjunction/ai-core-plus@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/notifications@6.3.0-edge.9
  - @memberjunction/actions-base@6.3.0-edge.9
  - @memberjunction/ai-vector-sync@6.3.0-edge.9
  - @memberjunction/content-autotagging@6.3.0-edge.9
  - @memberjunction/export-engine@6.3.0-edge.9
  - @memberjunction/generic-database-provider@6.3.0-edge.9
  - @memberjunction/search-engine@6.3.0-edge.9
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.9
  - @memberjunction/viewing-core@6.3.0-edge.9
  - @memberjunction/record-cloning@6.3.0-edge.9
  - @memberjunction/record-set-processor@6.3.0-edge.9
  - @memberjunction/ai-agent-manager@6.3.0-edge.9
  - @memberjunction/ai-engine-base@6.3.0-edge.9
  - @memberjunction/ai-mcp-client@6.3.0-edge.9
  - @memberjunction/storage@6.3.0-edge.9
  - @memberjunction/ai-diagrams@6.3.0-edge.9
  - @memberjunction/external-change-detection@6.3.0-edge.9
  - @memberjunction/ai-prompts@6.3.0-edge.9
  - @memberjunction/record-cloning-base@6.3.0-edge.9
  - @memberjunction/record-set-processor-base@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/web-search-engine@6.3.0-edge.9
  - @memberjunction/nunjucks-sandbox@6.3.0-edge.9
  - @memberjunction/templates@6.3.0-edge.9
  - @memberjunction/actions@6.3.0-edge.9
  - @memberjunction/credentials@6.3.0-edge.9
  - @memberjunction/lists@6.3.0-edge.9
  - @memberjunction/content-pipeline-base@6.3.0-edge.9
  - @memberjunction/ai@6.3.0-edge.9
  - @memberjunction/ai-bridge-server@6.3.0-edge.9
  - @memberjunction/clustering-engine@6.3.0-edge.9
  - @memberjunction/aiengine@6.3.0-edge.9
  - @memberjunction/integration-engine@6.3.0-edge.9
  - @memberjunction/meeting-providers@6.3.0-edge.9
  - @memberjunction/pii-protection-mj@6.3.0-edge.9
  - @memberjunction/react-linter@6.3.0-edge.9
  - @memberjunction/dashboards-core@6.3.0-edge.9
  - @memberjunction/esignature@6.3.0-edge.9
  - @memberjunction/geo-core@6.3.0-edge.9
  - @memberjunction/code-execution@6.3.0-edge.9
  - @memberjunction/interactive-component-types@6.3.0-edge.9
  - @memberjunction/ai-betty-bot@6.3.0-edge.9
  - @memberjunction/sql-dialect@6.3.0-edge.9
  - @memberjunction/document-parsing@6.3.0-edge.9
  - @memberjunction/lists-base@6.3.0-edge.9
  - @memberjunction/network-utils@6.3.0-edge.9
  - @memberjunction/pii-protection@6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- 29a9a26: Introduce the Universal Binding Request Card (`L0 → L1 → L1R → L2 → L3`) and Pluggable Actionable Commands architecture (`@RegisterClass` server sanitizers/headless handlers + UI card renderers) with the Loop Agent `request:binding` wire protocol (`enableBindingRequests` opt-in gate, default OFF, enabled on Chief of Staff / derived personal agents like Pepper and Sage, plus deterministic tool-error upgrade and GraphQL headless exposure).
- Enable Dashboards Expert conversation-mode dashboard authoring, interactive ECharts `Chart` artifacts, atomic `SwapPanels`, embedded dashboard chrome & performance improvements, and systemic SVG visualization fixes:
  - **Conversation-mode dashboard CoreActions & delegation:** Added `Create Dashboard`, `Update Dashboard`, `Get Dashboard`, `List Dashboards`, and `Search Dashboard Sources` actions; improved specialist artifact persistence and propagation across `Execute Agent`, `TaskGraphAgentRunner`, and `TaskGraphContinuationDeliverer`; force-refresh `DashboardEngine` on cache miss in `DashboardResource` and `DashboardEditorComponent`.
  - **Interactive `Chart` artifact type & ECharts viewer plugin:** Added `Chart` artifact type (`application/vnd.mj.echarts+json`), `Create Interactive Chart` action, shared ECharts option builder, lazy-loaded `EChartsArtifactViewerComponent` with live dark/light `--mj-*` theming and hover tooltips, automatic `Chart` artifact detection and `option.title.text` fallback naming in `AgentRunner`, and ECharts SSR rendering with categorical `ColorField` mapping in `Create SVG Chart`.
  - **Systemic SVG visualization fixes:** Added `SVGUtils.FitViewBox`, WCAG `GetContrastingTextColor`, and unquoted `DEFAULT_FONT_STACK`; fixed viewBox clipping, `start` node coloring, label sizing, and nested `<svg>` ID scoping across `Create SVG Diagram`, `Create SVG Sketch Diagram`, `Create SVG Network`, `Create SVG Word Cloud`, and `Create SVG Infographic`; promoted `Render Architecture Diagram` in `Infographic Agent` and `Dashboards Expert` prompts.
  - **Dashboard UX, performance & `SwapPanels`:** Added `SwapPanels` across `@memberjunction/dashboards-core`, `@memberjunction/ng-dashboard-viewer`, and `dashboard-studio-tools` to swap two Golden Layout panels in place without altering container topology or split percentages; added clean embedded defaults (`ShowHeader`, `ShowExecutionMetadata`, `compact` view mode, embedded toolbar hiding); scoped window/document mouse/pointer/keydown listeners to active drag/resize sessions to eliminate idle dashboard lag.
  - **Chart safety and detection:** `EChartsArtifactViewerComponent` draws tooltips as text and drops HTML toolbox texts and links that are not web addresses; an agent payload is stored as a `Chart` only when its `series` has ECharts chart types and storing the chart does not lose other content or the agent's default type.
  - **Dashboards and queries saved by an agent:** an open dashboard tab shows the agent's save when the run ends, Open buttons in the dashboard's AI pane open the dashboard, and `QueryViewerComponent` finds a query created after `QueryEngine` loaded.
  - **`Update Dashboard` layouts:** `MovePanels` and `ResizePanels` work on Card Grid dashboards and report unknown panels; a change of name, description or category leaves the stored layout as it is, and a layout change on a stored layout that cannot be read is refused with `UNREADABLE_LAYOUT`.
  - **`Search Dashboard Sources`:** searches all artifacts, views, queries and components for the typed text, and lists only the queries that the user may run.
  - **Agent artifacts and follow-up runs:** `Execute Agent` saves artifacts only when `PersistArtifacts` is true, and a follow-up run after a task graph gets the user message that started the graph.

- 6588fbe: Fix delegated OAuth binding/scope denial errors so unbound agents, paused bindings, and scope denials never fall through to misleading "token is currently refreshing or unavailable" messages (including deterministic multi-account denial ranking); emit truthful `AGENT_NOT_BOUND` / `INSUFFICIENT_PROVIDER_SCOPES` errors with ready-to-use `ActionableCommandJSON` 1-click Explorer navigation CTAs across email, calendar, and connected chat actions; preserve explicit `?tab=` deep-link query parameters over saved preferences in My Agents (`ChiefOfStaffGovernanceComponent`); instruct Loop and Chief of Staff agents to emit verified `open:resource` 1-click navigation buttons whenever directing users to MJ Explorer apps or pages; and remove stray third-party brand prefixes from Strategic Planning Coach references.
- c83d105: Fix SVG network and sketch actions (`CreateSVGNetworkAction`, `CreateSVGSketchDiagramAction`) and `SVGUtils.AddTooltipSupport` so `EnableTooltips`, `EnablePanZoom`, and `ShowZoomControls` work accurately after `SVGUtils.SanitizeSVG` strips inline `<script>` elements (#6477). Tooltips now emit native, script-free SVG `<title>` elements alongside `data-tooltip` (removing dead `#mj-tooltip` / `#mj-tooltip-bg` nodes and scripts), pan/zoom now annotates the root `<svg>` with declarative `data-pan-zoom*` / `data-zoom-controls` metadata for host-side viewers, warnings are emitted via `AIDirectives` on `ActionResultSimple` (so they survive `ActionEngine.InternalRunAction` without altering `Message` or shadowing it as the sole `Output` parameter in agent pipelines) as well as `result.warnings`, and `Create SVG Sketch Diagram` parameter descriptions in `metadata/actions/.svg-visualization-actions.json` match the real script-free/host-viewer contract without weakening SVG sanitization.
- 53de261: Fix SQL Server `NCHAR(15)` trailing-space `User.Type` comparisons across Workflow Studio and the monorepo by using the canonical `UserInfo.IsOwner` getter (and trimming role names in `WorkflowReader.IsAdmin()`), add read-only viewer fallback with Safe Preview and Clone-to-Edit in Workflow Studio when a user has `canView` without `canEdit`, and wrap literal Nunjucks syntax examples in `agent-manager.template.md` inside `{% raw %}...{% endraw %}` with a regression test scanning Agent Manager and Workflow prompt templates.
- e8b98e6: Lift user-scoped graph provisioning, extensible private-entity registration, `BaseGraphContributor` registry, structured provenance retraction, and directed federation edge/concept metadata into MJ's single generalized Graph Engine, and enforce Zero-Bypass per-user Inbox RLS while keeping private Inbox messages searchable in scoped `⌘K` Universal Search.
- 0e177fd: Enforce an unbypassable Entity-Layer Agent Inbox Binding Guard alongside the 2-Layer Inbox Action Binding Gate: add browser-safe ambient `AgentExecutionContext` (`@memberjunction/core`) backed by Node `AsyncLocalStorage` (`NodeAsyncAgentExecutionContextTracker` in `@memberjunction/generic-database-provider`) and wired into `BaseAgent.Execute` / `ExecuteSingleAction` / `StartBridgeRealtimeSession` / `AgentPreExecutionRAG.Execute` (`@memberjunction/ai-agents`), partition `ProviderBase.ComputeRunViewDedupContextScope` by active `AgentID`, and guard all 5 personal Inbox entities (`MJ: Inbox Threads`, `MJ: Inbox Messages`, `MJ: Inbox Entity Links`, `MJ: Inbox Accounts`, `MJ: Inbox Rules`) across `BaseEntity.Load`/`InnerLoad`/`Save`/`Delete`, `PreRunView`/`PostRunView`, `RegisterEntitySingleRecordReadChecker`, and `RegisterPostRunViewProtectedEntity` so unbound agents (e.g. `Sage` via `Scoped Search`, `Get Record`, `Get Records`, saved views, or `MJ: Record Changes`) fail closed with `AgentInboxBindingError` while human UI callers, background sync, and bound agents continue unaffected. Remove `IsEnabledForOrg` and `AllowMultiplePerUser` from `metadata/user-connected-account-types/.user-connected-account-types.json` so `mj sync push` never overwrites live org connector toggles, add Microsoft 365 delegated Graph scopes (`User.ReadBasic.All` default + `Mail.ReadWrite.Shared`, `Mail.Send.Shared`, `Chat.ReadWrite`, `ChannelMessage.Send`, `ChatMessage.Send` optional) across metadata, catalogs, allowlists, and `guides/USER_CONNECTED_ACCOUNTS_GUIDE.md`, and restrict the external-recipient confirmation error suffix in `inbox-core` composers so it never appears on permission or provider dispatch errors.
- 5b4b46c: Implement MJ Inbox Front Door (Phase 1 & Phase 2):
  - **Phase 1 (Deterministic Front Door & `MJ: User Views`):** Metadata-driven `ExtendedType = Email` sender matching (`DeterministicT0Resolver`, zero `bizapps-common` coupling), `$0` deterministic `<150ms` sender fact strip, docked `MJRecordPreviewCardController` cards, explicit cross-system discrepancy badges, inline sender disambiguation (`State = Confirmed` persistence), and `MJ: User Views`-backed Inbox views (`Inbox`, `Needs Reply`, `Starred`, `Snoozed`, `Archive`, `Sent`, plus custom Filter Builder / Smart Filters under Advanced).
  - **Phase 2 (User-Scoped Personal Graph, Pre-Filtered Semantic Search & Revocation):** Strict User RLS SQL Server & PostgreSQL migrations (`V202612280600`, `V202612280605`), outbound-only edge invariant, derived `InboxEntityLinkEdgeProvider`, composable `Personal Context Graph` skill + actions (`Query Personal Graph`, `Record Personal Context`, `Traverse User Context`), unbypassable entity-layer `AgentExecutionContext` binding guard on `MJGraphEntityServer` & `MJGraphEdgeEntityServer`, mandatory native pre-filtered zero-prose semantic search with non-`Off` PII redaction & self-contained durable vector deletion, `SpaceGrantRevoked` end-to-end cache/vector/graph/DOM revocation wiring, and the permanent live dual-DB (PostgreSQL & SQL Server) Permission-Revocation Killer integration check.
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
- 326b44a: Holistic security, formatting, lift-and-shift parity, and L0–L5 layering hardening across display, viewing, forms, entity/query viewers, and standards checks.
  - Removed unused pre-release `DrilldownTabsPaneComponent` (`@memberjunction/ng-entity-viewer`) and `LegacyViewRendererBridge` (`@memberjunction/ng-data-viewer`).

- cd5a96a: Add the platform-wide `MJ: Redaction Modes` plugin architecture, `@memberjunction/pii-protection-mj` bridge package, four first-class PII Core Actions (`Detect PII`, `Redact Text`, `Rehydrate Redacted Text`, `Scrub Structured Data`) with declarative actions/skill/prompt metadata, automated Knowledge Hub Feature Pipeline PII scrubbing (spec, engine, and visual builder + config UI), `ContentPipeline` `ScrubPIIStage`, and `.mjdiag` Diagnostics Stage-2 PII scrubbing.
- b968fbe: Security fix in encrypted field handling. `MJ: Credentials.Values` and the other core secret fields (`IsProtectedEncryptedField` in `@memberjunction/core`) are now used only by server-side code, which still reads them decrypted; API callers and sandboxed Runtime actions get the placeholder `[!ENCRYPTED$]`, whatever the field's settings say. Cache-invalidation broadcasts and CloudEvents leave out the row of any entity with an encrypted field the API may not decrypt; CloudEvents carry its key and the names of the changed fields instead. Changing a field's encryption settings on `MJ: Entity Fields` is now Owner-only. The credential form shows that values are stored and replaces them only when asked. An API client that read `MJ: Credentials.Values` has to move that read to the server.
- 43a2a7c: Block zero-relation synthetic SQL across all agents and enforce database query execution grounding on `QueryBuilderAgent` (including `Query Strategist`) and shared agent prompts/skills so agents cannot run fabricated `VALUES` / literal-only SQL or emit ungrounded Data Artifact rows when database queries fail or return zero rows:
  - Add `ClientClauseScreen.IsZeroRelationSyntheticSelect` to block zero-relation read-only `SELECT` / `VALUES` statements across SQL Server and PostgreSQL — including literals, standalone `VALUES`, `AS [NOT] MATERIALIZED` CTE `VALUES`, zero-`FROM` scalar/function queries (`SELECT GETDATE()`, `SELECT now()`, date arithmetic), and standalone built-in row generators (`OPENJSON`, `generate_series`, `unnest`, etc.) — while permitting legitimate `VALUES` / generator joins against real views, user table-valued functions, scalar `FROM` expressions (`EXTRACT`/`TRIM`/`SUBSTRING`), and real `{{query:"..."}}` composition macros in relation slots.
  - Enforce `IsZeroRelationSyntheticSelect` inside `CheckAdhocSQL` (`@memberjunction/core-actions`) so `Run Ad-hoc Query` and `Create List From Query` block zero-relation synthetic SQL for every agent (including Sage, Research Agent, and skill-based callers).
  - Add declarative `BaseAgentNextStep.discardHeldCompletionChange` (`@memberjunction/ai-core-plus`) so step validators can instruct the loop runtime to discard pending/held completion payload changes and report native payload tool calls as rejected (`isError: true`), including when paired with `ask_user` or replaced by execution guardrails.
  - Validate in `QueryBuilderAgent.validateChatNextStep` and `validateSuccessNextStep` that any turn introducing or modifying non-empty `rows`/`tables[].rows`, `computations`, or positive `metadata.rowCount` has at least one succeeded, non-synthetic query execution (`Run Ad-hoc Query`, `Run Stored Query`, or subclass overrides via `QueryBuilderAgent.GetQueryExecutionActionNames()`, directly or inside `Sub-Agent` / `Pipeline` steps) with non-empty results and no failed/synthetic payload SQL; roll back ungrounded payload mutations on retry/failure, forward `chatHandlingOption`, and populate `stepEntity.SubAgentRun` uniformly across child/related/parallel sub-agent paths (so related and parallel sub-agent token and cost totals now roll up into the parent agent run's totals).
  - Configure `Query Strategist` to run under `DriverClass: "QueryBuilderAgent"` and add explicit data-integrity and honest-failure rules to Query Builder, Query Strategist, Database Research Agent, Sage, and the shared Data Analysis & Queries skill.

- 05c4a9f: Introduce the Unified Inbox v3 Core Primitive schema (11 new tables + additive outbox claim/send-auth migration `V202612250200` with paired SQL Server and PostgreSQL migrations), generated entities and RO-3 operation bases, multi-`To` delivery support on communication providers (`@memberjunction/communication-types`, `MSGraphProvider`, `LocalJsonCommunicationProvider`), disk-backed multi-source JSON fixtures across Email, Calendar, Slack, and Teams with in-memory overlay vs. atomic disk write-back modes and Loom continuous-append helpers (`AppendLocalJsonItems`, `.chunks/*.json`, `.append.ndjson`) in `@memberjunction/communication-engine`, `@memberjunction/inbox-server` (4 plugin registries, multi-source `LocalJsonMultiSourceInboxProvider` with per-source capabilities and bidirectional `ApplyAction` write-back, 3-tier monotonic governance engine, Compose/Reply/Forward, `AudienceHash` TOCTOU guardrail, Server Undo Outbox with atomic DB claim & MJServer startup dispatcher, content-bound single-use approvals, deterministic rules, T0 HMAC `TextQuoteAnchor` linking with keyset pagination & live RLS/FLS checks, `PrivateLink` vs. CRLF-safe redacted `SharedSnapshot` promotions, swappable fast AI triage & draft services, 24 RO-3 operations including `Inbox.PreviewAudience`, `Inbox.SetStarred`, `Inbox.SendDraft`, and `Inbox.ListSnapshotsForRecord`, and 7 governance-enforced Actions), strict textbook `L0 -> L5` `Inbox` UI stack (`@memberjunction/inbox-core` L0 headless engines & semantic `--mj-*` CSS + L1 Vanilla DOM controllers, `@memberjunction/inbox-react` L1R React 19 wrappers + live `Inbox` tab in `@memberjunction/react-display-showcase`, `@memberjunction/ng-inbox` L1A Angular wrappers mounting the exact same L1 DOM controllers, `@memberjunction/ng-inbox-workspace` L3A RO-3 connected workspace & `<mj-inbox-record-timeline>`, and `InboxDashboardResourceComponent` L4A Explorer app with default-install persistent top-right icon via `metadata/applications/.inbox-application.json`), dedicated Unified Inbox v3 Integration Test World & deterministic live-DB integration suite, declarative metadata (channel types with local fixture seeded inactive, entity resolvers, promotion sinks, categories, default org governance policy, prompts, polymorphic FK, RLS filters, permissions, `Inbox Management` AI skill), and skill-only attachment to `Chief of Staff`.
- 86708c2: Add the reusable `Data Views & Visualizations` `MJ: AI Skills` entry covering all 13 built-in View Types, User View vs. Saved Query selection, and canonical camelCase `DisplayState` (`IDisplayConfiguration`), wired to `Query Builder` via `metadata/ai-agent-skills/`. Add `Search User Views` and symmetric Saved Query core actions (`Create Saved Query`, `Update Saved Query`, `Get Query Display Schema`) with strict `ContextUser`, permission, and FLS enforcement, harden `Search Query Catalog` with `UserCanRun` and FLS checks, and expand `user-view-validation` FLS field screening to cover `Gantt`, `Graph`, and `Hierarchy`.

### Patch Changes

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
- Updated dependencies [3360bec]
- Updated dependencies [78100ae]
- Updated dependencies [c4d326f]
- Updated dependencies [89b1eeb]
- Updated dependencies [37c534b]
- Updated dependencies [7ac5bb1]
- Updated dependencies [2ede1b6]
- Updated dependencies
- Updated dependencies [83519f0]
- Updated dependencies [40bc8ae]
- Updated dependencies [e1a17be]
- Updated dependencies [fb0e6b1]
- Updated dependencies [2d639a2]
- Updated dependencies [0eed551]
- Updated dependencies [71c6988]
- Updated dependencies [66dc9a0]
- Updated dependencies [7b4afd3]
- Updated dependencies [f32b2cd]
- Updated dependencies [fa1e499]
- Updated dependencies [a62e908]
- Updated dependencies [e1a822c]
- Updated dependencies [2d92085]
- Updated dependencies [23f4e2e]
- Updated dependencies [7870f5f]
- Updated dependencies [0e8dbd5]
- Updated dependencies [f185101]
- Updated dependencies [7feeea1]
- Updated dependencies [e46f23a]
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
- Updated dependencies [eb48f51]
- Updated dependencies [5b4b46c]
- Updated dependencies [3a6128e]
- Updated dependencies [c31fdd7]
- Updated dependencies [85a5a81]
- Updated dependencies [424f1c8]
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
- Updated dependencies [8315c81]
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
- Updated dependencies [77e8490]
- Updated dependencies [e0e6006]
- Updated dependencies [b7002ac]
- Updated dependencies [8618012]
- Updated dependencies [5460078]
- Updated dependencies [1e44a3f]
- Updated dependencies [f8c18e0]
- Updated dependencies [4052286]
- Updated dependencies [5695bf3]
- Updated dependencies [b801051]
- Updated dependencies [9400d64]
- Updated dependencies [c0e888f]
- Updated dependencies [05c4a9f]
- Updated dependencies [a9aeb09]
- Updated dependencies [0d53669]
- Updated dependencies [52f4165]
- Updated dependencies [41dd067]
- Updated dependencies [e0b6b7c]
- Updated dependencies [86708c2]
- Updated dependencies [7d98275]
- Updated dependencies [617a495]
- Updated dependencies [e041051]
- Updated dependencies [311ef47]
- Updated dependencies [6b8ca93]
- Updated dependencies [22a2db3]
  - @memberjunction/ai-agent-manager@6.3.0-edge.8
  - @memberjunction/ai-agents@6.3.0-edge.8
  - @memberjunction/ai-core-plus@6.3.0-edge.8
  - @memberjunction/ai-prompts@6.3.0-edge.8
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/core-entities@6.3.0-edge.8
  - @memberjunction/core-entities-server@6.3.0-edge.8
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/ai@6.3.0-edge.8
  - @memberjunction/record-set-processor-base@6.3.0-edge.8
  - @memberjunction/record-set-processor@6.3.0-edge.8
  - @memberjunction/viewing-core@6.3.0-edge.8
  - @memberjunction/ai-mcp-client@6.3.0-edge.8
  - @memberjunction/generic-database-provider@6.3.0-edge.8
  - @memberjunction/aiengine@6.3.0-edge.8
  - @memberjunction/network-utils@6.3.0-edge.8
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.8
  - @memberjunction/ai-bridge-server@6.3.0-edge.8
  - @memberjunction/meeting-providers@6.3.0-edge.8
  - @memberjunction/dashboards-core@6.3.0-edge.8
  - @memberjunction/react-linter@6.3.0-edge.8
  - @memberjunction/export-engine@6.3.0-edge.8
  - @memberjunction/ai-vector-sync@6.3.0-edge.8
  - @memberjunction/search-engine@6.3.0-edge.8
  - @memberjunction/communication-types@6.3.0-edge.8
  - @memberjunction/communication-engine@6.3.0-edge.8
  - @memberjunction/ai-engine-base@6.3.0-edge.8
  - @memberjunction/sql-dialect@6.3.0-edge.8
  - @memberjunction/clustering-engine@6.3.0-edge.8
  - @memberjunction/integration-engine@6.3.0-edge.8
  - @memberjunction/actions-base@6.3.0-edge.8
  - @memberjunction/actions@6.3.0-edge.8
  - @memberjunction/pii-protection@6.3.0-edge.8
  - @memberjunction/pii-protection-mj@6.3.0-edge.8
  - @memberjunction/interactive-component-types@6.3.0-edge.8
  - @memberjunction/storage@6.3.0-edge.8
  - @memberjunction/content-autotagging@6.3.0-edge.8
  - @memberjunction/templates@6.3.0-edge.8
  - @memberjunction/code-execution@6.3.0-edge.8
  - @memberjunction/notifications@6.3.0-edge.8
  - @memberjunction/content-pipeline-base@6.3.0-edge.8
  - @memberjunction/credentials@6.3.0-edge.8
  - @memberjunction/external-change-detection@6.3.0-edge.8
  - @memberjunction/lists@6.3.0-edge.8
  - @memberjunction/record-cloning-base@6.3.0-edge.8
  - @memberjunction/record-cloning@6.3.0-edge.8
  - @memberjunction/web-search-engine@6.3.0-edge.8
  - @memberjunction/esignature@6.3.0-edge.8
  - @memberjunction/geo-core@6.3.0-edge.8
  - @memberjunction/ai-betty-bot@6.3.0-edge.8
  - @memberjunction/document-parsing@6.3.0-edge.8
  - @memberjunction/ai-diagrams@6.3.0-edge.8
  - @memberjunction/lists-base@6.3.0-edge.8

## 6.3.0-edge.7

### Minor Changes

- 22fe5de: Upgraded the Communications workspace and supporting backend capabilities to the unified Communications compliance infrastructure:
  - **Communication Types, Engine & SendGrid**: Extended `CreateDomainAuthParams` with `AutomaticSecurity`, `CustomDkimSelector`, `CustomSpf`, and `Default`, updated `SendGridProvider` to forward all DNS provisioning options and map manual-security records (`mail_server`, `dkim`, `subdomain_spf`), and exposed `CommunicationLogID` on `MessageResult`.
  - **CoreActions (`Send To Audience`)**: Extended `SendToAudienceAction` and its metadata parameters to support `SendingEnvelope` + `MessagePayload` dispatch (`SenderID`, `PreferenceID`, `MessageClass`, `ChannelID`, `ProviderID`, `TemplateID`, `ExcludeSources`, `ScheduledAt`, `IsDryRun`, `DeliveryGuarantee`, `HTMLBody`) alongside redacted `PreviewRecipients` and compliance outcome outputs.
  - **MJCoreEntitiesServer (`MJJurisdictionMemberEntityServer`)**: Added server-side DAG integrity validation on `MJ: Jurisdiction Members` saves to prevent self-membership, duplicate edges, and multi-hop cycles.
  - **MJServer (`Communications.EraseEndpointPII`, `Communications.SendTestMessage`, `Communications.InspectJurisdiction`, `Communications.GetLogAggregates`, `Communications.TransitionPrincipalPreference`, Sending Domain DNS, Sandboxed Test Preview Routes)**: Exposed `Communications.EraseEndpointPII` (dry-run preview + live GDPR PII erasure), `Communications.SendTestMessage` (Preview, DryRun, and live single-recipient test sends with template rendering, optional FLS-projected Preview-as-Person hydration, automatic sandboxed preview unsubscribe/preference URLs, and optional compliance gate), `Communications.InspectJurisdiction` (authoritative transitive rollup, effective regimes, active rule counts, and quiet-hours IANA timezones), `Communications.GetLogAggregates` (server-side `count_only` aggregations for Monitor, Providers, and Bulk Runs), `Communications.TransitionPrincipalPreference` (atomic preference state transition + consent audit log write inside `RunInEntityTransaction`), non-mutating `preview` / `preview-<senderId>` token support on `/comms/unsubscribe/:token` and `/comms/preferences/:token` (returning allowlisted sender branding and static sample preferences without querying `MJ: Communication Preferences`), forwarded full DNS provisioning options in `Communications.CreateSendingDomain`, and added live DNS verification fallback (`VerifyDnsRecordsLive`) for custom/manual DNS records in `Communications.VerifySendingDomain`.
  - **Generic Communications (`@memberjunction/ng-communications`)**: Added `PreviewMode` test-send banner and simulated save/unsubscribe messaging to `CommsPreferenceCenterComponent` so test-send links render the real hosted preference center without mutating consent records.
  - **Explorer Dashboards (`Communication`)**: Upgraded New Message (with Audience vs. Single/Test Email mode and HTML body support), Monitor, Logs & Threads, Providers & Ingress (with Test Send modal), Templates (with Send Test Email modal), Bulk Runs, and Compliance & Admin (with full Sending Domains & DNS inline editor, provisioning options, custom DNS record CRUD, DMARC helper, copy buttons, validation error diagnostics, revoke confirmation modal, and Hybrid Jurisdictions & Hierarchy inspector with vanilla-form New/Edit links, parent/child membership management, transitive effective regimes/timezones rollup, and Gate Simulator handoff).
  - **Sending domain, erasure and audience-send hardening**: `MJCommunicationSendingDomainEntityServer` puts a saved sending domain back to `Pending` (clearing `VerifiedAt` and DNS record validation) when its domain name, provider, credential or provider domain ID changes; `Communications.VerifySendingDomain` and `Communications.CreateSendingDomain` refuse a `Revoked` domain, and live-DNS verification of hand-entered records is refused for a provider that issues its own domain-authentication records; `BaseEngine.StartLog` records `RecipientAddress`, and erasure also finds older classic-send logs by the `To` value in `MessageContent`; a templated `SendToAudience` loads and stores only the record fields its template references; Communication tabs embedded in the shell ignore other tabs' query-param changes.
  - **Sending domain status rules and reinstate**: `MJCommunicationSendingDomainEntityServer` now refuses a save that creates or changes a row to `Verified` outside `Communications.VerifySendingDomain`, refuses any change to a `Revoked` row, resets a row to `Pending` when its DNS records change, and clears a provider domain ID left over from a changed domain name, provider or credential. Added `Communications.ReinstateSendingDomain` (Communications admins only), which moves a `Revoked` domain back to `Pending` with its earlier verification and provider domain ID cleared, and a Reinstate action in the Sending Domains tab; settings and DNS records of a revoked domain are locked there. `Communications.DeleteSendingDomain` reports success for a domain that is already revoked.

- cefd3c7: Extract Section 2 P1–P2 reusable templates (agent tool documentation, diagram spec references, realtime identity verification email, comms confirmation page, MCP OAuth consent page, and skill activation refused note) into declarative `metadata/templates/` records backed by `TemplateEngineServer` with exact built-in fallbacks and parity/XSS-escaping unit tests.
- 7a6fce5: Extract 10 P1 runtime prompt/directive/judge sites (12 `MJ: AI Prompts` records and Nunjucks `.template.md` files, including `OutputExample` JSON for `Content Pipeline - Answer Eval Pairwise Judge`) into declarative `metadata/prompts/` with a shared synchronous `AIEngine` lookup/render helper (`RenderMetadataPromptTemplate` / `ResolveActivePromptTemplate`), minimal DB-less fallbacks, and byte-for-byte parity unit tests. Four architecturally constrained items (`ai-bridge-base`, `ai-bridge-server`, `ai-openai`, and Layer-1 `computer-use` default header) are documented as intentionally deferred.
- 2bbabad: Add governed `RuntimeActionBridge` support to `Execute Code` with declared action metadata parameters, explicit language/bridge validation, and `AbortSignal` propagation; wire `actorJwt` verification into `MCPServer` `AuthGate`; and add the typed `includeRuntimeMeter` trailing-message readout backed by `AgentTreeBudget`, `ResolveEffectiveWorkflowCostCap`, `ResolveCumulativeWorkflowCostUsd`, and per-turn conversation context token accounting.
- 40b434c: Add optional `HTMLBody` input parameter support to the `Send Single Message` action (`__SendSingleMessage`) and its metadata definition in `metadata/actions/.actions.json`, forwarding it to `Message.HTMLBody` so providers deliver HTML content instead of treating it as plain text. Fixes #6761.

### Patch Changes

- e6e8007: Add multi-tenant Canon extension seams:
  - Add `ReplacesAppLayerRoleFilter` on `ServerSecurityPredicateOptions` (`@memberjunction/core`) and support it in `GenericDatabaseProvider.shouldSkipAppLayerRoleRLS()` (`@memberjunction/generic-database-provider`) so trusted `PreRunView` security hooks enforcing a non-trivial SQL predicate can replace allow-listed stock app-layer `ReadRLSFilter`s when native DB RLS is off on the entity (failing closed on trivial predicates, non-allowlisted custom role filters, active native DB RLS, materialized targets, and always keeping API-key row filters).
  - Export `GRAPH_PERMISSION_PROVIDER_KEY`, `GetGraphPermissionProvider()` (with runtime `instanceof GraphPermissionProvider` guard), and `HasCustomGraphPermissionProvider()` in `@memberjunction/core-entities`, route all 16 `GraphPermissionProvider` instantiations across `MJCoreEntities`, `MJCoreEntitiesServer`, `CoreActions`, and `ContentPipeline` through `ClassFactory`, and bypass the 3 stock RLS-equivalence fast-paths in `GraphEngine` and `CanonGraphEngine` whenever a custom `GraphPermissionProvider` is registered so host `PreRunView` security hooks always run.
  - Export all 5 stock Graph Read-RLS filter ID constants (`UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID`, `UI_ACCESSIBLE_GRAPH_LINKS_RLS_FILTER_ID`, `GRAPH_ACCESSIBLE_CONCEPTS_RLS_FILTER_ID`, `GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID`, `GRAPH_ACCESSIBLE_CONTRADICTION_SWEEP_VERDICTS_RLS_FILTER_ID`) and frozen `GRAPH_SUBSUMED_READ_RLS_FILTER_IDS` in `@memberjunction/core-entities`.
  - Support opt-in dynamic multi-tenant graph narrowing on non-global scopes (`ScopeConfig.graphIdDimension` requiring `trust: 'ServerDerived'` / `restricts: true` in `SearchContextConfig`, `ScopeConfig.tenantScopedGraphs` / `includeGlobalGraphs`, and `ScopeConfig.graphEntityNames`) in `SearchEngine` and `GraphSearchProvider` with fail-closed defaults, `ExplainScope` diagnostics, and strict intersection against governed `MJ: Search Scope Graphs` rows.
  - Pass graph IDs (instead of non-unique graph names) from `CanonContextResolver` to `ResolveConceptsSemantic`, support optional `ExplicitCitedConceptIDs` in `RecordCitedCanonConcepts` (strictly intersected with `InjectedConcepts`), and scope `RunCanonRetrospectiveProposals` (with `SkippedContextItemBatchCount`) and `CanonScorecard` (`LoadGraphContextItemMetrics`) context-item queries in SQL using deduplicated 200-ID batched `[GraphConceptID] IN (...)` `RunViews` calls.

- bc3a0b8: Adopt synchronous `defuddle` (`^0.19.13`) backed by `linkedom` (`^0.18.15`) for selector-free HTML main-content extraction (#7825, #7826):
  - **`@memberjunction/core-actions`**: Update `TransformHtml` to run synchronous `new Defuddle(document, { url, useAsync: false }).parse()` on `linkedom` when `ExtractMainContent: true`, falling back to the legacy selector cascade when output is empty or under 100 trimmed characters on a non-trivial body; preserve all raw `<title>`/`<meta>`/`canonical` metadata keys and layer normalized `author`, `published`, `siteName`, and `description` (preferring structured `<meta>`/OpenGraph/JSON-LD) while keeping `ExtractMainContent: false` output unchanged; pass `Url` from `WebPageContentAction.processHtml()`; opt `SummarizeContentAction` into `ExtractMainContent: true`.
  - **`@memberjunction/ai-segmentation`**: Add optional `URL?: string` to `ContentCleaningParams` (keeping `BaseContentCleaner.CleanCore()` 100% synchronous) and register opt-in `AutoHtmlContentCleaner` (`'AutoHtml'`) using synchronous `defuddle` + `linkedom` with fallback to `HtmlContentCleaner`.
  - **`@memberjunction/content-pipeline`**: Forward the item's HTTP(S) `record.Identity.EphemeralID` into `ContentCleaningParams.URL` in `SegmentStage.clean()`.
  - **`@memberjunction/server-bootstrap`**: Regenerate `mj-class-registrations.ts` so `AutoHtmlContentCleaner` is registered for `ClassFactory` resolution.

- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [a9792ef]
- Updated dependencies [08ca097]
- Updated dependencies [d489c8b]
- Updated dependencies [1670552]
- Updated dependencies [602d647]
- Updated dependencies [64cfd03]
- Updated dependencies [4d21f51]
- Updated dependencies [e6e8007]
- Updated dependencies [fa8f4e4]
- Updated dependencies [22fe5de]
- Updated dependencies [820e9c0]
- Updated dependencies [ab2d896]
- Updated dependencies [1e799b1]
- Updated dependencies [931edf2]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [1056b62]
- Updated dependencies [6856ece]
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
- Updated dependencies [300cb66]
- Updated dependencies [bdedecb]
- Updated dependencies [0d93e87]
- Updated dependencies [f1a0831]
- Updated dependencies [20453db]
- Updated dependencies [7702655]
- Updated dependencies [e87e567]
- Updated dependencies [3c97651]
- Updated dependencies [a8a7f80]
- Updated dependencies [6ca8d5d]
- Updated dependencies [3668d44]
- Updated dependencies [a6f9b2d]
- Updated dependencies [786c6fe]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [42f4c6a]
- Updated dependencies [f64e92d]
- Updated dependencies [5b7ece6]
- Updated dependencies [e2c3f43]
- Updated dependencies [40f3897]
- Updated dependencies [c4c466c]
- Updated dependencies [ae3ac16]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [ae0b66c]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [65c2745]
- Updated dependencies [29987c6]
- Updated dependencies [d374cd5]
- Updated dependencies [87740c8]
- Updated dependencies [8dfd21b]
- Updated dependencies [b1eeae8]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/ai@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/aiengine@6.3.0-edge.7
  - @memberjunction/ai-prompts@6.3.0-edge.7
  - @memberjunction/ai-core-plus@6.3.0-edge.7
  - @memberjunction/code-execution@6.3.0-edge.7
  - @memberjunction/ai-engine-base@6.3.0-edge.7
  - @memberjunction/ai-vector-sync@6.3.0-edge.7
  - @memberjunction/clustering-engine@6.3.0-edge.7
  - @memberjunction/core-entities-server@6.3.0-edge.7
  - @memberjunction/generic-database-provider@6.3.0-edge.7
  - @memberjunction/search-engine@6.3.0-edge.7
  - @memberjunction/ai-agents@6.3.0-edge.7
  - @memberjunction/communication-types@6.3.0-edge.7
  - @memberjunction/communication-engine@6.3.0-edge.7
  - @memberjunction/interactive-component-types@6.3.0-edge.7
  - @memberjunction/notifications@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/credentials@6.3.0-edge.7
  - @memberjunction/ai-mcp-client@6.3.0-edge.7
  - @memberjunction/actions@6.3.0-edge.7
  - @memberjunction/ai-agent-manager@6.3.0-edge.7
  - @memberjunction/templates@6.3.0-edge.7
  - @memberjunction/integration-engine@6.3.0-edge.7
  - @memberjunction/sql-dialect@6.3.0-edge.7
  - @memberjunction/record-set-processor@6.3.0-edge.7
  - @memberjunction/ai-bridge-server@6.3.0-edge.7
  - @memberjunction/actions-base@6.3.0-edge.7
  - @memberjunction/content-autotagging@6.3.0-edge.7
  - @memberjunction/content-pipeline-base@6.3.0-edge.7
  - @memberjunction/external-change-detection@6.3.0-edge.7
  - @memberjunction/lists@6.3.0-edge.7
  - @memberjunction/storage@6.3.0-edge.7
  - @memberjunction/meeting-providers@6.3.0-edge.7
  - @memberjunction/react-linter@6.3.0-edge.7
  - @memberjunction/record-cloning-base@6.3.0-edge.7
  - @memberjunction/record-cloning@6.3.0-edge.7
  - @memberjunction/record-set-processor-base@6.3.0-edge.7
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.7
  - @memberjunction/viewing-core@6.3.0-edge.7
  - @memberjunction/web-search-engine@6.3.0-edge.7
  - @memberjunction/esignature@6.3.0-edge.7
  - @memberjunction/geo-core@6.3.0-edge.7
  - @memberjunction/ai-betty-bot@6.3.0-edge.7
  - @memberjunction/export-engine@6.3.0-edge.7
  - @memberjunction/document-parsing@6.3.0-edge.7
  - @memberjunction/ai-diagrams@6.3.0-edge.7
  - @memberjunction/lists-base@6.3.0-edge.7
  - @memberjunction/network-utils@6.3.0-edge.7

## 6.3.0-edge.6

### Minor Changes

- 9455f9c: Add scalable clustering capabilities for MemberJunction (#6543):
  - **Deterministic seeding, sampled silhouette & Auto-K** (`@memberjunction/ai-vectors-memory`, `@memberjunction/clustering-engine`): seeded Mulberry32 PRNG across K-Means++, DBSCAN tie-breaking, Elbow/Silhouette `SuggestK`, X-Means BIC splitting (`AutoK`), bounded sampled silhouette evaluation (`SilhouetteSampled`), and per-stage latency instrumentation (`StageTimingsMs`).
  - **Pluggable cluster driver seam** (`@memberjunction/clustering-engine`, `@memberjunction/server-bootstrap`, `@memberjunction/server-bootstrap-lite`): `IClusterAlgorithmDriver` / `BaseClusterAlgorithm` registered via `ClassFactory`, default `InProcessClusterDriver`, automatic driver selection by config and corpus size, and regenerated server bootstrap class manifests.
  - **Large-corpus streaming & remote e-means driver** (`@memberjunction/clustering-engine`): keyset-paged `AfterKey` `StreamVectors` on `EntityDocumentVectorSource`, L2 cosine normalization (`VectorNormalization`), bounded reservoir sampling (`StreamingSampling`), sampled UMAP projection (`UmapSampleSize`), centroid-nearest representative selection, `RemoteEMeansClusterDriver` with SSRF/redirect protections, and optional standalone Python Faiss e-means service (`packages/AI/Clustering/services/emeans/`).
  - **API & Action wiring** (`@memberjunction/server`, `@memberjunction/core-actions`): expose optional `AutoK`, `Seed`, `SilhouetteSampleSize`, `UmapSampleSize`, `MaxVectors`, and `DriverKey` on `RunClusterAnalysis` GraphQL mutation and `AutoK`, `Seed`, `MaxVectors`, and `DriverKey` on the `Run Cluster Analysis` action while preserving small-corpus defaults.

- 2e1e780: Disable the hardcoded core `Betty` agent (including `ExposeAsAction: false`) and `Betty` action in MJ metadata (preserving their stable UUIDs so existing run history and foreign keys remain intact), refuse inactive agents up front in `Execute Agent` (`AGENT_NOT_ACTIVE`), decouple `Knowledge Base Research Agent` onto `Scoped Search`, and mark `@memberjunction/ai-betty`, `@memberjunction/ai-betty-bot`, and `BettyAction` as `@deprecated` for removal in MemberJunction 7.x.

  **Upgrade note:** Installations that use Betty should install the standalone Betty Local Open App (`mj app install https://github.com/BlueCypress/betty-open-app`) when upgrading.

- 1f4ce82: Documents keep their structure through the content pipeline, and agents can navigate it.
  - **Pages and headings survive extraction.** PDF text keeps its pages (joined by a form feed) and a trustworthy bookmark outline becomes Markdown headings (`ParsePdfPages`, `BuildStructuredPdfText`, `AssessPdfOutline`); Word keeps headings, lists and tables (`ParseWordToStructuredText`). Set `PreserveStructure: false` in the extractor options for the old flat text.
  - **Page-aware chunks.** Segments are split at page breaks, so no chunk crosses a page and each chunk records its `PageNumber`. With no segmenter configured, Segment splits headed text by structure and paged text by page; HTML is split by its headings.
  - **Outlines, section reading, and automatic search hints.** `BuildDocumentOutline`, `LoadDocumentOutline` and `ReadDocumentSection` in `@memberjunction/content-pipeline-base` turn an item's chunks into a numbered section tree with heading paths and page ranges and read it as the calling user. New actions `Get Document Outline` and `Read Document Section` expose them to agents and are granted to the Research, Database Research and File Research agents. `Search` and `Scoped Search` automatically attach optional advisory `DocumentOutline` hints on hits from long/multi-section documents (handling IS-A subtypes and explicit-metadata vector hits, skipped under `Audience`, fail-soft) while leaving the call decision to the agent.
  - **Section summaries (opt-in, status-driven stage).** Added `SummaryStatus` and `LastSummarizedAt` columns (SQL Server + PostgreSQL) on `MJ: Content Item Chunks`, pluggable `BaseSectionSummarizer` contract and layered `ResolveSectionSummaryConfig` in `@memberjunction/content-pipeline-base`, and `@RegisterClass(BaseSectionSummarizer, 'ManagedPrompt')` `ManagedPromptSectionSummarizer`. `SegmentStage` leaves `SummaryStatus` `NULL` unless `SectionSummaries.Enabled` is `true`, in which case headed chunks start `'Pending'`; `SectionSummaryStage` (`StatusField = 'SummaryStatus'`) writes `Description` + `LastSummarizedAt` on each section's first chunk and settles continuation/short/empty chunks to `'Skipped'`; `Content Pipeline — Section Summary` polls `(SummaryStatus = 'Pending') AND (DeleteStatus IS NULL) AND (RetryAfter IS NULL OR RetryAfter <= GETUTCDATE())`.
  - **Per-content-source Document Structure graphs.** A new derived `Contains` edge type and `EnsureContentSourceDocumentStructureGraph` (`@memberjunction/content-pipeline`) provision per-content-source (or multi-source) `Knowledge` graphs walking item → sections → subsections from `ContentItemID` and `ParentChunkID` so graph permissions follow source ownership. `ForeignKeyEdgeProvider` gains `ExtraFilter` and cross-dialect parent-entity `ScopeFilter` (`ForeignKeyScopeFilter`).
  - Graph extraction now gets each chunk's full heading path ("Policies > Retention") instead of only its nearest heading.

### Patch Changes

- 910f3e1: Raise four dependency floors to the versions that fix open security advisories: `form-data` to `^4.0.6` (doc-utils), `unzipper` to `^0.12.5` (core-actions), `lodash` to `^4.18.1` (ai-agents, code-execution, global; `4.18.1` exactly in mobile-app), and the `esbuild` development dependency to `^0.28.1` (excel-addin, realtime-widget, work-queue-aws, work-queue-azure, work-queue-gcp).
- cb8024b: Teams Webhook action: accept Teams Workflows webhook URLs (`*.environment.api.powerplatform.com`) and treat `202 Accepted` as success. Retired Office 365 connector URLs (`webhook.office.com`) are now rejected; Microsoft disabled them in May 2026. Message bodies are unchanged: `Card` sends an Adaptive Card and `Message` sends a MessageCard, which Workflows accepts without buttons.
- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [fb4c0ed]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [b93aba7]
- Updated dependencies [e028032]
- Updated dependencies [d953084]
- Updated dependencies [9455f9c]
- Updated dependencies [8a0ffcb]
- Updated dependencies [57a3e8c]
- Updated dependencies [8ba47da]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [57a3e8c]
- Updated dependencies [9db0caf]
- Updated dependencies [d8116b5]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [4763f00]
- Updated dependencies [f0507b7]
- Updated dependencies [303c70b]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [eaa1a53]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [bcdf4ca]
- Updated dependencies [2e247ea]
- Updated dependencies [57a3e8c]
- Updated dependencies [efc5416]
- Updated dependencies [7764e64]
- Updated dependencies [910f3e1]
- Updated dependencies [a82ac1f]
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
  - @memberjunction/ai-engine-base@6.3.0-edge.6
  - @memberjunction/ai-prompts@6.3.0-edge.6
  - @memberjunction/aiengine@6.3.0-edge.6
  - @memberjunction/core-entities-server@6.3.0-edge.6
  - @memberjunction/communication-engine@6.3.0-edge.6
  - @memberjunction/ai-core-plus@6.3.0-edge.6
  - @memberjunction/ai-agents@6.3.0-edge.6
  - @memberjunction/content-pipeline-base@6.3.0-edge.6
  - @memberjunction/clustering-engine@6.3.0-edge.6
  - @memberjunction/communication-types@6.3.0-edge.6
  - @memberjunction/integration-engine@6.3.0-edge.6
  - @memberjunction/ai-betty-bot@6.3.0-edge.6
  - @memberjunction/document-parsing@6.3.0-edge.6
  - @memberjunction/ai-bridge-server@6.3.0-edge.6
  - @memberjunction/credentials@6.3.0-edge.6
  - @memberjunction/export-engine@6.3.0-edge.6
  - @memberjunction/notifications@6.3.0-edge.6
  - @memberjunction/meeting-providers@6.3.0-edge.6
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.6
  - @memberjunction/code-execution@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/ai-agent-manager@6.3.0-edge.6
  - @memberjunction/ai-mcp-client@6.3.0-edge.6
  - @memberjunction/ai-vector-sync@6.3.0-edge.6
  - @memberjunction/actions-base@6.3.0-edge.6
  - @memberjunction/actions@6.3.0-edge.6
  - @memberjunction/content-autotagging@6.3.0-edge.6
  - @memberjunction/external-change-detection@6.3.0-edge.6
  - @memberjunction/interactive-component-types@6.3.0-edge.6
  - @memberjunction/lists@6.3.0-edge.6
  - @memberjunction/storage@6.3.0-edge.6
  - @memberjunction/react-linter@6.3.0-edge.6
  - @memberjunction/record-cloning-base@6.3.0-edge.6
  - @memberjunction/record-cloning@6.3.0-edge.6
  - @memberjunction/record-set-processor-base@6.3.0-edge.6
  - @memberjunction/record-set-processor@6.3.0-edge.6
  - @memberjunction/search-engine@6.3.0-edge.6
  - @memberjunction/viewing-core@6.3.0-edge.6
  - @memberjunction/web-search-engine@6.3.0-edge.6
  - @memberjunction/esignature@6.3.0-edge.6
  - @memberjunction/geo-core@6.3.0-edge.6
  - @memberjunction/sql-dialect@6.3.0-edge.6
  - @memberjunction/ai-diagrams@6.3.0-edge.6
  - @memberjunction/lists-base@6.3.0-edge.6
  - @memberjunction/network-utils@6.3.0-edge.6

## 6.3.0-edge.5

### Minor Changes

- cdbe74b: Remove version numbers (`V2`/`V1`) from Communication framework source files, exported classes, types, methods, integration test check classes/keys, metadata descriptions, docs, and environment variables before `6.3.0` release:
  - Rename files `V2Types.ts` → `DispatchTypes.ts`, `V2Drivers.ts` → `DispatchDrivers.ts`, `V2SendService.ts` → `CommunicationSendService.ts`, `checks/comms-v2-*.ts` → `checks/comms-*.ts`, and `guides/COMMUNICATIONS_V2_GUIDE.md` → `guides/COMMUNICATIONS_GUIDE.md`.
  - Rename exported symbols: `V2SendService` → `CommunicationSendService`, `V2DispatchConfig` → `CommunicationDispatchConfig`, `SendV2Result` → `CommunicationSendResult`, `SendV2RecipientOutcome` → `SendRecipientOutcome`, `SendV2OutcomeStatus` → `SendOutcomeStatus`, `ConfigureV2Dispatch` → `ConfigureDispatch`, `CheckV1ComplianceGate` → `CheckComplianceGate`, `CheckV1ComplianceGateBatch` → `CheckComplianceGateBatch`, `EntityCommunicationParams.UseV2` → `EntityCommunicationParams.UseCompliancePipeline`, `ConfigureCommsV2WorkQueue` → `ConfigureCommsWorkQueue`, `CommsV2*Checks` → `Comms*Checks` (`comms-v2-*` → `comms-*`), and `MJ_COMMS_V1_COMPLIANCE_GATE` → `MJ_COMMS_COMPLIANCE_GATE`.
  - **Breaking pre-release switch renames (`6.3.0-edge.2`–`edge.4`):** `MJ_COMMS_V1_COMPLIANCE_GATE` and `Message.ContextData.UseV2` are no longer read; update edge deployments to `MJ_COMMS_COMPLIANCE_GATE` and `Message.ContextData.UseCompliancePipeline` (or `EntityCommunicationParams.UseCompliancePipeline`).

- 8bd7a1d: Deliver the platform-wide User Views, Data Explorer, cross-stack viewing, and Explorer consolidation capabilities (with zero SQL migrations and declarative `metadata/` additions for view types, viewing components, User Views actions, Query Builder agent integration, and consolidated Explorer applications):
  - Extract the framework-agnostic L0 `@memberjunction/viewing-core` runtime (`ViewerQueryPlanner`, `FilterPillAdapter`, `GridEditSessionCore`, `WorkspaceDraftState`, `DataExplorerLayoutPrefsV1`, `ViewTypeRegistryCore`, `KanbanGroupingEngine`, `PivotAggregatorEngine`, `ChartSeriesEngine`, `CalendarPlacement`, and field/column/card formatters).
  - Upgrade `<mj-view-workspace>`, `DataExplorerDashboardComponent`, `UserViewResource`, and `<mj-entity-data-grid>` with `<mj-split-pane>`, `UserInfoEngine` preference persistence, FLS/RLS/concurrency-gated inline editing, FK lookup editor, context menus, `TransactionGroup` bulk edits, visual filter pills, `<mj-ai-filter-bar>` + `SmartFilterPreviewResolver` (`PreviewSmartFilter`), Alternate Base View selector, and the zero-cycle tabbed `RichRecordInspectorDrawerComponent`.
  - Add pluggable Kanban, Chart, and Pivot view types, `<mj-view-sharing-panel>` (`MJ: Resource Permissions` + `IsShared` sync), User View Categories, Pin to Home, Add to Dashboard, and columnar/keyset (`AfterKey`) query planning.
  - Support pure-TS utility parts (`language: "ts"`, `type: "utility"`), host `utilities.views` + `callbacks.OpenUserView` with default-deny `dataRequirements.views` allowlist and host FLS scrubbing, reusable viewing TSX/TS `ComponentSpec`s (`UserViewViewer`, `EntityDataGrid`, `FilterPillBar`, `KanbanBoard`, `PivotMatrix`, `RecordCardGrid`, `ViewingQueryHelpers`, `ViewingFilterHelpers`), Query Builder `Create User View` / `Update User View` / `List User Views` actions, and consolidated Explorer application routing (`MOVED_NAV_ITEMS`).

- 1084584: Add optional `DelegateEntityName`, `DelegateRecordID`, `LinkToRecord`, and `LinkRole` parameters (and `RecordArtifactID` output) to `GovernedArtifactService.CreateGovernedArtifact` and the `Create Governed Artifact` CoreAction, backed by fail-closed `ArtifactPermissionEngine.ResolveDelegatedRecordPermissions` checks prior to artifact creation (requiring a registered `IArtifactPermissionDelegate` or `MJ: Artifacts` parent for non-system callers, matching `MJArtifactEntityServer.Save`) and best-effort rollback if `LinkArtifactToRecord` fails.
- ff4f26e: Reads of per-user data now follow the records they describe. A read of one record by ID, through GraphQL, REST, the MCP entity tools or the A2A entity operations, runs the same read hooks as a view read, and a record the hooks remove is reported as not found; an update or delete of such a record through any of these paths, or as an item of a transaction group, changes nothing and is reported as not found. A mapped list of records leaves out each record the hooks remove. When `MJ: Files` is not already row-filtered for a caller, a file linked to records is readable only when the caller can read at least one of those records; files with no links and callers whose `MJ: Files` read is already row-filtered are unchanged. Record attachments store the full key of a record with a composite key. Peer sync refuses to page the change history of an entity unless the sync user is the system user or can read every record of that entity; a run records that refusal as a failure of that entity and continues with the other entities. The UI role metadata permissions scope reads to the caller's own diagnostic session chunks, agent run media, prompt run media, and own or shared agent examples, scope updates to the caller's own agent run media, and remove read access to diagnostic sender registrations. New core helpers `ParseStoredRecordKey`, `RecordKeyText`, `UserReadsEveryRecord`, `ReadableRecordKeyTexts`, `RecordPassesReadHooks`, `RowsPassingReadHooks` and `LoadRecordPassingReadHooks` check which stored record keys a user can read.
- c61bb75: Add `Create User View`, `Update User View`, and `List User Views` actions in `@memberjunction/core-actions` with caller `ContextUser` and `MJ: User Views` RLS enforcement, owner-only `CustomWhereClause` gating, field-level security (`GetDeniedReadFields`) scrubbing/blocking across columns/filter/sort/display state, mandatory dry-run `RunView` validation prior to save, read-only agent policy ceiling handling with `DraftViewSpec` emission, Data Explorer deep-link/`OpenResourceCommand` outputs, and declarative action, Query Builder agent, and prompt decision-matrix metadata.
- c72a3e3: Approved saved queries that read a reporting view or a table function no longer fail for non-Owner users (#7624). The saved-query relation gate added in 6.3 refused every FROM/JOIN object that is not a registered entity, so `vwAIUsageFacts` (all AI Analytics queries), the System-category `flyway_schema_history` and `sys.columns` queries, and BizApps queries over `fnBusinessToday()` returned "does not exist or you do not have permission to run it".

  A package that ships such a view or function now declares it, schema-qualified, with `RegisterDeclaredQueryRelation({ SchemaName, ObjectName, ReadsEntities })` from `@memberjunction/core`. The gate admits a declared object and treats it as reading the entities it lists: the user must be able to read each of them, and a user denied any field on one of them is refused, because the object can return that field under another name. It still refuses an object that is not declared, an unqualified reference, a declaration that names an unknown entity, and a declaration that reads an entity filtered by a server read hook (such as `MJ: Record Changes`). Declarations apply to saved queries only; caller-written SQL, such as an agent's ad-hoc query, is checked exactly as before.

  A declaration that reads an entity whose base table row-level security protects is admitted only when the database catalog shows the object reads nothing but base views of the entities it declares. At startup the server reads each declared object's direct references (`sys.sql_expression_dependencies` on SQL Server, `pg_depend` on PostgreSQL). An object that reads a protected base table, another view or a function, or whose references the server cannot read, stays refused; so does one whose catalog reading does not show each declared protected entity read through its base view. On PostgreSQL the view must also be created `WITH (security_invoker = true, security_barrier = true)`. On SQL Server the server login needs database `VIEW DEFINITION` and `SELECT` on `sys.sql_expression_dependencies` for this. When the catalog was read, every declared object is checked against it, so an object later edited to read an entity its declaration does not list, or a protected base table, is refused. A failed catalog refresh forgets the earlier reading. The agent data-policy guard resolves stored queries over declared objects the same way `RunQuery` does. When the calling agent's policy denies a field, the guard refuses a stored query that reads a declared object, because output masking matches column names and the object can rename a column.

  The new migration rewrites `vwAIUsageFacts` to read `vwAIPromptRuns`, `vwAIAgentRunSteps` and `vwAIAgentRuns` instead of their base tables, so AI Analytics works for non-Owner users under the default `sensitive` RLS rollout, with those entities' row-level security applied. Its columns are unchanged. On PostgreSQL the view is created with `security_invoker` and `security_barrier`. Column-level `DENY`s on the base views do not reach through it (SQL Server ownership chaining), so field-level security for these queries is the server check above.

  The AI Analytics dashboard now shows an error banner that names each query that failed and the server's message, instead of showing zeros; a section's errors clear when the user moves to another section, and a failed execution drill-down no longer adds to the banner. The agent data-policy guard now logs why a stored query's entity references could not be resolved instead of dropping the error.

- 3efcd0c: Raise the minimum versions of `body-parser` (2.4.0, and 1.20.9 for the copy that Express 4 uses), `ws` (8.23.0), `express-rate-limit` (8.2.2) and `@modelcontextprotocol/sdk` (1.32.2). The root `pnpm.overrides` keeps older copies out of the workspace lock file.

  From `@modelcontextprotocol/sdk` 1.32.0, MCP HTTP/SSE client transports only follow redirects that stay on the same origin; configure MCP server URLs with their final host and port.

  Each WebSocket server that MJAPI creates now sets an explicit message size limit, and closes the socket with code 1009 when a client sends a larger message: 1 MiB on the GraphQL subscriptions socket, 2 MiB on the realtime proxy tunnel (the same limit as the realtime relay), and 64 KiB on the Twilio and Vonage media sockets.

  The MCP Server hands `POST /mcp/messages` requests straight to the SDK transport, which refuses a body larger than 4 MB as soon as that much has arrived. Vonage media socket log lines show the claimed call id as printable ASCII, cut to 100 characters.

- 69ab07b: Action run authorization is now shared code in `@memberjunction/actions-base` (`EvaluateActionRunAuthorization`, `CheckActionRunAuthorization`, `ActionClassAuthorizesCaller`).

  Task graphs check who may run each action:
  - An agent runs the actions bound to it (its active agent actions and the actions of its active steps) for any user who may run the agent. A sub-agent also runs the actions bound to the agents of its parent runs in the same run tree, when those runs belong to the same user and the user may run their agents. An action bound to no agent in that chain runs only when the user is authorized for it (an Owner, a linked authorization, or an action that checks its caller itself).
  - A durable entity action runs its bound action for the user who saved the record. Any other action in that graph needs an authorization of the user.
  - Host apps that submit workflows for a non-Owner through `HostGrantedWorkflowSubmitter` now require an Action Authorization for each action the workflow runs.
  - `TaskGraph.Submit` refuses a graph that names an action the user may not run: as a node, as a node's compensation action, or as the compensation action in the action's metadata. Magic Link sessions cannot call `TaskGraph.Submit`.
  - The dispatcher checks again before it runs each action: action steps, loop body actions and the steps of multi-step loops. It reads the authorization rows as its own server user.

  `TaskGraph.Cancel` and `TaskGraph.GetStatus` accept only a UUID as the workflow run ID and only from the run's owner or an Owner-type user.

  Test Runtime Action tests only Runtime actions the caller may run. Inline code needs an Owner: anyone else gets `OWNER_REQUIRED` and nothing runs. An Owner's supplied `allowAny*` permissions are kept; outbound network access is always off.

- 57852d7: Server code now validates caller values before it puts them into RunView filters. MCP connection IDs, agent spec IDs, entity action list IDs, scheduling and list action IDs, cluster analysis document and entity IDs, merge tag IDs and seed taxonomy source IDs must be UUIDs. A watched entity filter of a user routine and the cluster analysis Filter must pass the data provider's client clause screen for the acting user before they run. These paths no longer return data provider error text to the caller.

  RunView refuses a ViewID that is not a UUID when it looks up the entity of a view, and escapes a ViewName in that lookup.

  The Add Records to List, Remove Records from List, Update List Item Status, Get List Records and Get Record List Membership actions refuse a ListID, EntityID or UserID that is not a UUID, and escape record IDs, status values and entity names in their filters. The MCP tool lookup escapes the tool name, and the Agent Architect reports an action ID that is not a UUID as not valid.

- 8894a30: World-class User Views v2 across all 10 built-in ViewTypes, unified L0/L1 Kanban, Next-Gen Pivot & Chart Studio, Universal Live/Frozen Embeds in MJ Docs/Sheets/Slides, strongly-typed Agent Actions, Just Ask multi-view intelligence, and general-purpose ComponentSpec API documentation:
  - **L0 `@memberjunction/viewing-core`**: Added strongly-typed `ViewDisplayState` config contracts (`*ViewConfigSpec`), `VIEW_TYPE_CONFIG_SCHEMAS`, `ValidateTypedViewConfig()`, `EmbedContractSpec`, Kanban swimlanes/summaries/optimistic move state machine, Pivot multi-level hierarchies/subtotals/`% of Row|Col|Total`/heatmap bounds/matrix export, Chart dual-axis Combo Bar+Line + Scatter OLS trendlines, Calendar continuous multi-day span-bar lane packing & Agenda mode, Timeline Gantt engine, Grid conditional formatting & footer summaries, TagCloud aggregator, Cluster 2D convex hull & k-NN geometry, and Map spatial lasso utilities.
  - **Unified Kanban (`@memberjunction/ng-kanban` + `KanbanViewRenderer`)**: Upgraded `<mj-kanban-board>` with `ng-template` slots, calm-surface stage dots, WIP limits, column summaries, 44px collapsed rails, horizontal collapsible swimlanes, hover multi-select + Shift+click range, keyboard moves, inline quick-add, and cancelable `BeforeCardMove`/`AfterCardMove` (paired with `bizapps-tasks` migration).
  - **Next-Gen Pivot & Chart Studio (`@memberjunction/ng-charts` + `ng-entity-viewer`)**: Added L1 `<mj-combo-chart>` and `<mj-scatter-chart>`, 9-type visual Chart Gallery, floating Studio popover, interactive legend series toggling, PNG/SVG export, Pivot multi-level collapsible hierarchies, Heatmap/Data Bars, Excel/CSV matrix export, collapsible Field Wells drawer, and compact Home Dashboard card mode.
  - **Universal Live & Frozen Embeds (`DocumentLiveBlockEngine` + `@memberjunction/ng-artifacts`)**: Built `<mj-artifact-embed-frame>` and `<mj-universal-embed-picker>` wired into MJ Docs (`/embed` + live blocks), MJ Sheets (floating widgets + Saved View live tables), and MJ Slides (16:9 canvas + auto-freeze in Presentation Mode) with HMAC-signed `ViewTypeID + DisplayState` snapshots, viewer-scoped FLS scrubbing, and cycle protection.
  - **All 7 Remaining ViewTypes (10/10 Registry Coverage) & Unified Gantt**: Registered new `TagCloudViewType` (`<mj-word-cloud>` + drill-down), enabled `Cards` configuration (`SupportsConfiguration: 1`, Magazine/Masonry/Compact + field-role mapping), upgraded Map (floating mode bar, spatial lasso drill-down, geocoding health), Grid (sticky totals footer, conditional formatting, inline quick-add, column pinning, TSV copy), Timeline (unified onto `@memberjunction/ng-gantt` `<mj-gantt-chart>` shared with `bizapps-tasks`, DST-safe drag reschedule, `cursor: pointer`), Calendar (Agenda mode, multi-day spanning bars, `+N more` popover, mini-month, DST-safe drag), and Cluster (convex hulls, semantic labels, 2-sigma outliers, Save Cluster as List).
  - **Metadata-Driven `MJ: View Types.Configuration` Studio & Overview Previews**: Added `ViewType.Configuration` (`NVARCHAR(MAX) NULL`, `JSONType: ViewTypeConfiguration`, SQL Server + PostgreSQL migrations), upgraded `<mj-view-config-panel>` to support unified metadata-driven tab lists, per-tab pluggable `DriverClass` components, full custom prop-sheet takeover (`PropertySheetMode: 'custom'`), non-destructive ViewType switching, and `RequiresVisibleColumns` validation, and replaced hardcoded Data Explorer Overview card motifs with metadata-driven tokenized SVGs sanitized via strict allowlist `SanitizePreviewSvg`.
  - **Actions, Just Ask, Query Builder & Docs**: Added `ViewTypeConfigJson` validation to `Create/Update User View`, added `Get View Type Schema` action, extended `PreviewSmartFilter` Just Ask + Query Builder prompts across all 10 ViewTypes, and published `guides/VIEWING_COMPONENTS_API_GUIDE.md` + updated `guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`.

### Patch Changes

- eab6c5c: Add per-user delegated OAuth sending support (`SendingEnvelope.DelegatedSender`) to `CommunicationSendService` via an acyclic `CommunicationDispatchConfig.ResolveDelegatedToken` callback wired in `MJServer` (`ConfigureCommsWorkQueue`), enforcing fail-closed caller authorization (self-send or System caller with explicit `AgentID`), per-provider send-scope enforcement (including `Token.GrantedScopes` pre-checks), mailbox `From` override, `SaveToSentItems` forwarding, asynchronous work-queue refusal across `CommunicationSendService.Send`, `TemplatedCommunicationService.RenderAndSend`, and `CommsDispatchWorkHandler`/`CommsRenderWorkHandler`, and strict non-replay guarantees on delegated logs.
- e8ca954: Failed entity saves and deletes no longer hand the executed SQL to the caller. Before, a caller not restricted by field-level security received the provider's full error, including the generated statement, its literal values and the audit-trail JSON; the SQL is now removed for every caller (the server log keeps the original). Unique-key and foreign-key violations become plain messages built from metadata, for example "A User with this Email already exists." (with the key fields in `LatestResult.Errors`, so a form can highlight them) and "This Role can't be deleted because other records still reference it (User Roles via Role).", on the direct, delete and transaction-group paths. In a failed transaction group only the item a violation concerns is told about it; the others read that their change was rolled back. MJServer's Apollo server also removes provider SQL from any GraphQL error message as a last line of defence.

  Code that reacts to a violation now reads a typed field instead of the message: `BaseEntityResult.ConstraintViolation` (`{ Kind: 'unique' | 'referenced' | 'missing-reference', EntityName, FieldNames, RelatedEntityName }`, no constraint name, value or SQL), checked with `IsUniqueViolation()` / `IsConstraintViolation()`. It reaches browser code through the GraphQL error's `extensions.constraintViolation`, a transaction group's serialized result and a remote graph save. The unique-key race recoveries (OAuth connected accounts and tokens, note promotion links, artifact version restore, inbound mailbox de-duplication), the integration engine's `DUPLICATE_KEY` / `FK_CONSTRAINT_VIOLATION` classification, the CRUD and scheduled-job delete actions, metadata-sync's troubleshooting tips and the credential and Theme Studio duplicate-name checks all use it.

- Updated dependencies [d1ee189]
- Updated dependencies [0d6674c]
- Updated dependencies [fb118b7]
- Updated dependencies [cdbe74b]
- Updated dependencies [eab6c5c]
- Updated dependencies [7bb2acf]
- Updated dependencies [fda9063]
- Updated dependencies [c3d8b49]
- Updated dependencies [8d98e72]
- Updated dependencies [a5ca48e]
- Updated dependencies [8bd7a1d]
- Updated dependencies [0dff249]
- Updated dependencies [1084584]
- Updated dependencies [8032d59]
- Updated dependencies [dfbd950]
- Updated dependencies [d0917fe]
- Updated dependencies [26f4e93]
- Updated dependencies [b2d3c8e]
- Updated dependencies [f1a1e37]
- Updated dependencies [a49cb28]
- Updated dependencies [57852d7]
- Updated dependencies [1ec9030]
- Updated dependencies [ff4f26e]
- Updated dependencies [30e7f45]
- Updated dependencies [c61bb75]
- Updated dependencies [7ef1ce4]
- Updated dependencies [f683a69]
- Updated dependencies [95a8dfe]
- Updated dependencies [e8ca954]
- Updated dependencies [83d9aea]
- Updated dependencies [d445f8c]
- Updated dependencies [7ba0ca6]
- Updated dependencies [c72a3e3]
- Updated dependencies [8ac2001]
- Updated dependencies [3d22d7c]
- Updated dependencies [3efcd0c]
- Updated dependencies [5623123]
- Updated dependencies [3889157]
- Updated dependencies [ed2e38b]
- Updated dependencies [0d6674c]
- Updated dependencies [69ab07b]
- Updated dependencies [529da2b]
- Updated dependencies [57852d7]
- Updated dependencies [20fe755]
- Updated dependencies [57852d7]
- Updated dependencies [8894a30]
  - @memberjunction/core@6.3.0-edge.5
  - @memberjunction/integration-engine@6.3.0-edge.5
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/generic-database-provider@6.3.0-edge.5
  - @memberjunction/communication-types@6.3.0-edge.5
  - @memberjunction/communication-engine@6.3.0-edge.5
  - @memberjunction/core-entities@6.3.0-edge.5
  - @memberjunction/ai@6.3.0-edge.5
  - @memberjunction/document-parsing@6.3.0-edge.5
  - @memberjunction/record-set-processor-base@6.3.0-edge.5
  - @memberjunction/record-set-processor@6.3.0-edge.5
  - @memberjunction/core-entities-server@6.3.0-edge.5
  - @memberjunction/interactive-component-types@6.3.0-edge.5
  - @memberjunction/react-linter@6.3.0-edge.5
  - @memberjunction/viewing-core@6.3.0-edge.5
  - @memberjunction/ai-agents@6.3.0-edge.5
  - @memberjunction/actions-base@6.3.0-edge.5
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.5
  - @memberjunction/lists@6.3.0-edge.5
  - @memberjunction/storage@6.3.0-edge.5
  - @memberjunction/ai-core-plus@6.3.0-edge.5
  - @memberjunction/ai-prompts@6.3.0-edge.5
  - @memberjunction/content-autotagging@6.3.0-edge.5
  - @memberjunction/ai-mcp-client@6.3.0-edge.5
  - @memberjunction/actions@6.3.0-edge.5
  - @memberjunction/record-cloning@6.3.0-edge.5
  - @memberjunction/notifications@6.3.0-edge.5
  - @memberjunction/ai-agent-manager@6.3.0-edge.5
  - @memberjunction/clustering-engine@6.3.0-edge.5
  - @memberjunction/ai-engine-base@6.3.0-edge.5
  - @memberjunction/aiengine@6.3.0-edge.5
  - @memberjunction/ai-bridge-server@6.3.0-edge.5
  - @memberjunction/ai-vector-sync@6.3.0-edge.5
  - @memberjunction/code-execution@6.3.0-edge.5
  - @memberjunction/credentials@6.3.0-edge.5
  - @memberjunction/external-change-detection@6.3.0-edge.5
  - @memberjunction/meeting-providers@6.3.0-edge.5
  - @memberjunction/record-cloning-base@6.3.0-edge.5
  - @memberjunction/search-engine@6.3.0-edge.5
  - @memberjunction/web-search-engine@6.3.0-edge.5
  - @memberjunction/esignature@6.3.0-edge.5
  - @memberjunction/geo-core@6.3.0-edge.5
  - @memberjunction/ai-betty-bot@6.3.0-edge.5
  - @memberjunction/sql-dialect@6.3.0-edge.5
  - @memberjunction/ai-diagrams@6.3.0-edge.5
  - @memberjunction/lists-base@6.3.0-edge.5
  - @memberjunction/export-engine@6.3.0-edge.5
  - @memberjunction/network-utils@6.3.0-edge.5

## 6.3.0-edge.4

### Minor Changes

- 7df23fc: Fix 3-level agent template routing, template-owner primary-instance isolation, L2 template fallbacks, and multi-level UI onboarding suppression (Slice 1 of metadata overrides & agent instantiation):
  - Prevent template agents (`InstantiationMode !== 'None'`) from auto-promoting or persisting `IsPrimaryInstance = true` in `MJAIAgentEntityServer.Save()`, `findActiveSiblingsForOwnerAndRoot`, and `clearOtherPrimaryInstances`, paired with a SQL Server + PostgreSQL cleanup migration (`V202612071253__v6.3.x__Cleanup_Template_IsPrimaryInstance`).
  - Exclude templates from `BaseAIEngine.GetUserDerivedAgents` (by default) and `ResolvePrimaryUserAgentInstance`, traverse full multi-hop inheritance chains, and add `ResolveNearestTemplateFallback` to prevent bypassing L2 org templates to raw L1 roots.
  - Update `AgentWakeTriggerService`, `InboundCommsWakeRouter`, `UserRoutineDispatcherDriver`, `DefaultAgentResolver`, `SendInterAgentRequestAction`, `AgentChannelAction`, `ListAvailableRhythmsAction`, `ManageMyAgentInstanceAction`, and `AgentSubAgentExecutionHelper` for full 3+ level template hierarchies and L2 fallbacks.
  - Fix `MyAgentsSectionComponent`, `SelectableAgentsForGovernance`, `PartitionAgentRoster`, `BaseChiefOfStaffPage`, and `ConversationAgentPickerComponent` so L2 templates are offered over superseded L1 roots, both disappear after L3 onboarding, and admin-owned L2 templates stay in Shared/Catalog rather than My Agents.

- 5ef6e11: Add `AIAgentPermission.CanInstantiate` schema column (SQL Server + PostgreSQL migrations and RLS filter update), RBAC helper/engine/server/action enforcement, and UI permission toggles with a public-root lockdown safeguard offering an automatic `UI` baseline (`View + Run`, `CanInstantiate = Off`) row.
- 5a7e203: Polish agent model routing, native implicit scratchpad/inline-write ergonomics, and Mermaid diagram action clarity:
  - Normalize UUID case in `BaseModelRunner.sortPromptModelsForSpecificStrategy` and `AIEngineBase.GetConfigurationChain`, treat falsy `ConfigurationID` consistently as universal fallback in `BaseModelRunner.filterPromptModelsByConfiguration`, inherit `ModelSelectionMode` from prompt-owning ancestors for derived personal instances carrying the untouched SQL default `'Agent Type'`, and copy `ModelSelectionMode` in `Manage My Agent Instance`.
  - Allow zero-turn inline write tools (`scratchpad_write`, `memory_write`, `emit_ui_commands`) to execute inline on the same turn as `ask_user` and `complete_task` in strict `NativeImplicit` mode (while continuing to reject Actions, Sub-Agents, Loop controls, `payload_change_request`, and inline read tools alongside them), and proactively instruct multi-step Loop agents to maintain a scratchpad `taskList` and working `data`.
  - Clarify in `Create Mermaid Diagram` metadata and runtime output (while populating the declared `SVG` output parameter) that the action returns raw SVG text for server/pipeline/file use and does not display in chat UI, directing agents to use fenced ` ```mermaid ` blocks or governed artifacts for chat display.

- b1d94ee: Add base-agent-declared `UserPolicySettingsSchema` inside `AIAgent.Configuration` JSON, nullable `AIAgentUserPolicy.Settings` JSON column (`IAgentUserPolicySettings` / `UserPolicySettings` bag) with SQL Server and PostgreSQL migrations, schema validation/default inheritance in `AgentUserPolicyEngine` / `BaseAIEngine` / `MJAIAgentUserPolicyEntityServer` / prompt context, starter Chief of Staff settings schema metadata, and a redesigned dynamic Governance Policy UI that mixes standard and agent-specific settings with grouping, customization indicators, visibility gating, and reset-to-defaults controls.
- e0a9b18: Retire the seven unused `canon.autonomy.*` Knowledge Hub application settings via `deleteRecord`, seed all active runtime `canon.*` switches and limits with defaults and operator documentation, move the remaining hard-coded limits (`canon.learning.maxDreamSampleScanRows`, `canon.memoryTools.maxCallsPerTurn`, `canon.nearDuplicate.maxDirectDbscanConcepts`, `canon.nearDuplicate.maxSharedTokenFrequencyRatio`) into settings that report cap hits (clamping code overrides downward only and preserving the 50-concept shared-token floor), and add seed-to-code parity tests.

  ### Retired `canon.autonomy.*` Key Mapping
  - `canon.autonomy.policyApprovalEnabled` → replaced by per-graph `MJ: Graph Decision Classes` (`Mode`, subject to D32 hard floors; no host-wide auto-approval flag).
  - `canon.autonomy.aiReviewerApprovalEnabled` → replaced by per-graph `MJ: Graph Decision Classes` (`Mode`) and AI reviewer calibration (`canon.autonomySuggestion.minDecisionCount`, `canon.autonomySuggestion.minAgreementRate`).
  - `canon.autonomy.randomHoldoutEnabled` → `canon.randomHoldout.enabled` (with `canon.randomHoldout.rate`).
  - `canon.autonomy.dreamingEnabled` → `canon.learning.dreamingEnabled` (with `canon.learning.maxDreamCycleCostUSD`, `canon.learning.maxDreamSampleScanRows`).
  - `canon.autonomy.harnessRefinerEnabled` → `canon.learning.harnessRefinerEnabled`.
  - `canon.autonomy.contextResolverEnabled` → `canon.contextResolver.enabled` (and `MJ_CANON_CONTEXT_RESOLVER_ENABLED`).
  - `canon.autonomy.retrospectiveProposalsEnabled` → `canon.retrospective.enabled`.

- 44c3aa4: Canon Follow-Up Slice 2 (Wave 6 learning — reachable, costed, and through the prompt runner):
  - Added first-class MJ Actions (`Build Canon Concept Profiles`, `Propose Canon Usage Measures`, `Run Canon Dreaming Cycle`, `Run Canon Harness Refiner`) with active action metadata and four disabled scheduled jobs.
  - Migrated `CanonConceptProfileBuilder`, `CanonDreamingCycleService`, and `CanonHarnessRefinerService` off caller-supplied model callbacks onto managed prompts executed via `AIPromptRunner`, deriving cost and model IDs from `MJ: AI Prompt Runs` and recording `PromptRunIDs` on ledger proposals (`GeneratorMetadata` / `ProposedPayload`).
  - Added `canon.learning.maxHarnessRefinerCostUSD` setting and pre-call cost-cap enforcement (with Q6 one-call overshoot semantics and stop reporting) plus D33 same-model refusal when falsifier/judge equals proposer.
  - Enforced per-graph `Use` (`Execute`) permission on `CanonConceptProfileBuilder` and `CanonUsageMeasuresProposer` writes, replaced whole-graph `IgnoreMaxRows: true` scans with keyset-paged reads (`AfterKey`), checked `.Success` on every read across all four Wave 6 services and `MemoryToolManager`, and updated `IT225` + added `IT232` live-model verification.
  - Fixed `ExecuteActionWithMiddlewareHooks` to construct a real `RunActionParams` on block and inject governing-policy messages once per action per run.

- 2ae81c7: Canon follow-ups Slice 3 (Wave 7 evidence): persist real extraction evaluation runs from `RealPipelineExtractionRunner` with non-null prompt/config/effort/hash metadata and authoritative `MJ: AI Prompt Runs` totals (removing the fallback hash), give Canon Scorecard measures real DB sources (`MJ: Test Runs` `IT211` for visibility leaks, graph-scoped `MJ: AI Agent Context Items`) or explicit non-ownership markers, load stored concept embeddings for D67 near-duplicate grouping and report post-filtering `EvaluatedConceptCount`, clear `GraphScorecardRun.ExtractionEvaluationRunID` before deleting evaluation runs (S20), align Wave 7 evidence entity metadata (`TrackRecordChanges: false` + descriptions), remove the test-only `_concepts` fallback from `GraphEngine`, and strengthen A62/S20/A68 integration checks.
- d9e5bb0: Implement Canon post-merge Slice 4 (metric triggers that tell someone): seed the `Canon Metric Trigger` notification type, enforce Metric-only concepts on create and update in `MJGraphMetricTriggerEntityServer`, forward scheduler `Context.ScheduledJobRunID` into trigger events, dispatch graph-`Read`-gated breach notifications (skipping non-readers and recording notified/skipped recipients and action execution as `RunAsUserID` on event details), confirm `MJ: Record Changes` graph `Read` isolation on trigger events, and expand unit + `IT228` integration coverage across SQL Server and PostgreSQL.
- 24fdcd5: Canon Wave 4 (scope, ledger, retrieval, and instance precedence) plus Wave 3 access-control release notes:
  - **Wave 3 access-control behavior note (Finding 399)**: After Wave 3, a Developer who is not an Owner cannot rename, edit, or delete an existing `MJ: Graphs` record until granted `Approve` on that graph. Shipped graphs keep `Read` for the `UI` role and `Use` for `Developer` and `Integration`; newly created graphs grant `Approve` to their creator and nothing to other users or roles until granted.
  - **Slice 4.1 (U4 / D8) — Behavior Change & Migration Note (Finding 410)**: `GraphSearchProvider` now declares `ConsumesLaneKinds = ['Graph']` (previously it consumed `Entity` and `ExternalIndex` lanes and fell back to `defaultGraphNames`). An existing non-global search scope that listed `GraphSearchProvider` with no `MJ: Search Scope Graphs` rows and no `ScopeConfig.graphNames` now reaches **no graph** until rows are added. **How to migrate**: add one `MJ: Search Scope Graphs` row per target graph (setting `Priority` and optional per-graph `MaxResults`); creating the first governed row automatically removes any legacy `ScopeConfig.graphNames` entry in the same transaction so deleting the last governed row later never resurrects legacy names.
  - **Slice 4.1 security & enforcement tightenings (Findings 400–411)**:
    - Removed the `Graph: Approve Edges` shortcut in `GraphRecordChangesReadSecurityHook`, added live-edge endpoint lookup (failing closed if missing), and stripped `ParentID` alongside `Parent` on hidden-parent concept change rows.
    - Refused `RunQuery` execution (for non-Owner, non-system callers) on any saved query whose declared entities or rendered SQL reference a `PostRunView`-protected entity (`MJ: Graph Concepts`, `MJ: Record Changes`, `MJ: Search Scope Graphs`, etc.).
    - Switched `CoreVisibilityRules` paging to keyset `AfterKey` on `ID` and propagated the 100k row-limit reason onto `VisibilityDecision` (`D38`).
    - Added `MJSearchScopeGraphEntityServer` read security (visible only to readers of the bound graph or `Manage` administrators of the scope) and transactional legacy `ScopeConfig.graphNames` cleanup; filtered `ExplainScope` / `ScopeDecisionJSON` Graph lanes by `CanUserReadGraph`; passed graph IDs (not names) to expansion; loaded `MJ: Search Scope Graphs` cache as the system user with fail-closed `SearchResult.Notices` diagnostics; and enforced per-graph `MaxResults` with cap notices.
  - **Slice 4.2 (Proposal Ledger, Materializer, D43 Source-Retraction Review, Frozen Test #8)**: Unified `CanonProposalLedger` and `LearningCycleProposalMaterializer`, non-waking `MJ: AI Agent Requests` settlement in `MJAIAgentRequestEntityServer`, ledger-backed `EntityGraphOverlayStore` & `DomainProposalWriter` (refusing direct `Approved`/`Provisional` proposer writes), transactional D43 source-retraction review requests in `GraphEvidenceRetractor`, and entity-layer Frozen Test #8 enforcement (`MJAIAgentLearningCycleProposalEntityServer`).
  - **Slice 4.2 Behavior Note — Content Pipeline Graph Stage Permission Requirement (Finding 420 / A36)**: Content Pipeline runs writing to a target graph now require `Use` permission on that target graph for the pipeline run user with no bypass (a user lacking `Use` receives a plain refusal message). `Developer` and `Integration` roles already hold `Use` on shipped graphs (A27); custom pipeline service principals targeting non-shipped graphs must be granted `Use` in `MJ: Graph Permissions`.
  - **Findings 427 & 439–441 (`RunView` Server Security Predicate Channel)**: Added unforgeable server-only `AttachServerSecurityPredicate` / `GetServerSecurityPredicates` Symbol channel in `@memberjunction/core`, disabled `runViewCacheEligible` / `shouldAutoCache` when server security predicates are attached, quoted bare column names in `BuildUuidInScopeClause` per platform, and removed `docs-slides-sheets-library-client.DSLC14` from `.github/integration-known-failures/postgresql.json`.
  - **Wave 3 carry-over hardenings**: Closed findings 382, 385–388, 395–398, and Wave 3 Review 3 non-blocking items (allow-list edge record-change endpoint visibility, dropping redacted concept hits from vector/external-index lanes, audience `IsRedacted` propagation, keyset-paged visibility provenance reads past 5,000 rows, batched admin graph permission checks, hidden parent `ParentID` scrubbing, and fail-closed system-user and write-check handling).
  - **Canon Governance Request Creation & Withdrawal Behavior Note (Findings 541 & 561)**: All Canon governance request types (`Canon Proposal Review`, `Canon Source Retraction Review`, `Canon Judged Precision Audit`, `Canon Instance Constraint Conflict`, `Canon Constraint Dispute Review`) and requests targeting `Canon Reviewer` now require server-authorized workflow creation, which stamps authoritative `serverCreated: true` and `raisedByUserId` metadata into `ResponseSchema`. Pre-existing `D69` `Canon Judged Precision Audit` requests created before this release lack that stamp, so their original raiser can no longer withdraw them directly; graph `Approve` holders, Owners, and the system user can still withdraw them.

- 1b0908b: Canon Wave 5 (Promotion & Evidence — Slices 5.1–5.6, Frozen Tests #9–#12) and Wave 4 carry-over closures:
  - **Promotion & Evidence (Slices 5.1–5.6, Frozen Tests #9–#12):** deterministic Impact & Confidence scoring (D29); independent AI Reviewer with strict model separation, structured Review Briefs with D41 blind-recommendation sampling & overrule calibration (D33/D41); promotion routing with `Provisional` status, D32 hard auto-approval floor, D30/D41 human-only `MJ: Graph Decision Classes` governance (`MJGraphDecisionClassEntityServer`), D31/D42 approval stamps, D54 canonical note promotion, D61 source-kind defaults; Stewards' Review Queue with D67 `ClusteringEngine` grouping, D41 counts-only Fleet View & D43 sole-source pre-delete warning in Graph Explorer; D34 counterfactual AB/BA replay verification & random holdout; and D37/D63 vector-neighbour contradiction sweep.
  - **Wave 4 carry-over closures & compatibility notes:**
    - `CanonicalizeUndirectedEdgeEndpoints` and `CanonicalGraphEdgeEndpoints` moved from `@memberjunction/core-entities-server` to `@memberjunction/core-entities` (shared by `MJGraphEdgeEntityServer` and `EntityGraphOverlayStore` with no re-exports); hosts importing those symbols from `@memberjunction/core-entities-server` should import them directly from `@memberjunction/core-entities`.
    - Brand-new graph proposals now derive their target graph strictly from the relational `PrimaryScopeEntityID = MJ: Graphs` + `PrimaryScopeRecordID` columns (the `ProposedPayload.graphId` fallback is removed). Legacy proposals recorded before this change with only `ProposedPayload.graphId` and no `MJ: Graphs` scope can no longer be settled or withdrawn by a graph `Approve` holder (no shipped metadata or migration seeds any `AIAgentLearningCycleProposal` rows).
    - `CanonContextResolver.Resolve` now resolves its default provider via `params.Provider ?? GraphEngine.Instance.ProviderToUse`, logs once and fails closed when absent, and records `'entity_match_question_truncated'` in `BudgetStats.CapsHit` when the host-configured `canon.contextResolver.maxEntityMatchQuestionLength` cap (default `2000`) is hit.
    - `SettleProposalFromAgentRequest` now verifies the narrow `GRAPH_PROPOSAL_AGENT_REQUEST_SAVE_SETTLEMENT_OPERATION` scope and computes the settlement decision strictly from the row-locked stored `MJ: AI Agent Requests` row in the active transaction.
    - Pre-A42 `Canon Judged Precision Audit` requests lacking `serverCreated: true` resolve their creator from `MJ: Record Changes` (`Type = 'Create'`) so original raisers can withdraw them.
    - Documented Owner-only access under A39 in descriptions of `Predictive Studio Schema Fingerprint` and `Server Installed Version History`.

- 825c48c: Add generic folder/label include and exclude filtering (`IncludeFolders`, `ExcludeFolders`, `FolderID`, `FolderName`, and `MessageRetrievalCapabilities.FilterByFolder`) across MemberJunction's Communication layer (MS Graph, Gmail, and Local JSON Mock providers), and expose `IncludeFolders`, `ExcludeFolders`, and the `ListFolders` operation on `Manage My Email Inbox and Drafts`.
- f7bacaf: Add Google Chat work surface support (`GoogleChatSurface`) with Google Chat read-only OAuth scopes, add provider-agnostic on-demand connected chat read actions (`List My Connected Chat Channels` and `Read Connected Chat Messages`) across Microsoft Teams, Slack, and Google Chat, add the bounded `WorkSurfacePollScheduledJob` (`ScheduledJobWorkSurfacePoll`) driver and metadata, and bind meeting transcript, meeting provider, and connected chat actions to Chief of Staff.
- b09a7c5: Implement Wave 5 inbound communication channels on MJ Comms: fail-closed `/comms/inbound/:providerKey/:credentialId` ingress and `comms.inbound` WorkQueue processing with CTIA SMS STOP/HELP/START compliance, `CommunicationSubscriptionRenewalDriver`, server-guarded endpoint verification (`MJCommunicationEndpointPrincipalEntityServer`) and channel-policy widening protection (`MJAIAgentUserPolicyCommunicationChannelEntityServer`), pluggable `IInboundSenderResolver` routing into the user's home thread, normalized Messaging channel policy enforcement in `BaseMessagingAdapter`, and the governed `Reply To Inbound Message` action.
- f262f8e: Add the core `BaseTranscriptSource` framework (`ZoomTranscriptSource`, `TeamsTranscriptSource`, `GoogleMeetTranscriptSource`, `AttachedFileTranscriptSource`) and `Get Meeting Transcript` action in `@memberjunction/core-actions`, reusing `@memberjunction/ai-bridge-server`'s `ClassifyJoinUrl`, preferring per-user OAuth over org-wide credentials, enforcing base-class host/attendee authorization under org credentials, retrying with capped backoff, and persisting idempotent private transcripts into `MJ: Transcripts`, `MJ: Transcription Runs`, and `MJ: Transcript Segments`.
- 2226ab6: Add `MeetingDriverClass` to `MJ: Meeting Providers`, introduce `BaseMeetingProvider` and `ZoomMeetingProvider` (supporting per-user OAuth first and organization-wide Server-to-Server OAuth with organizer-as-host fallback), and register the thin `Create Platform Meeting` core action.
- 5dbb9bf: Add `MJ: Meeting Provider Accounts` (`__mj.MeetingProviderAccount`, SQL Server + PostgreSQL) and extract meeting platform infrastructure into a dedicated `@memberjunction/meeting-providers` package (`MeetingProviderEngine`, 4-tier credential resolution precedence, Zoom/Teams/Google Meet recording catalog & bounded SSRF-validated downloads, deterministic path/naming templates, and `MeetingRecordingSyncService` with MJStorage upload & `MJ: Files` registration). Refactor `@memberjunction/core-actions` meeting actions into thin wrappers (`Create Platform Meeting`, `Get Meeting Transcript` with optional `DownloadRecordings`, and new `Sync Meeting Recordings` action) with declarative metadata.
- f0e2e42: Add generic email folder creation and batch mailbox organization, standardized structured permission/scope errors across communication providers and user-scoped actions, server-side incremental OAuth consent (`requestedScopes`), and a generic pluggable `invoke:handler` actionable command primitive with an inline chat popup OAuth consent handler (`connected-accounts:oauth-consent`).
- 311bca9: Harden inbound communication channels, reply governance, endpoint verification, turn provenance, and proactive research delegation:
  - Enforce untrusted-sender action gating in code across wake routing, routine dispatch, agent action execution (`AgentActionExecutionHelper` + `CheckTaintedEgress`), sub-agent/handoff/checkpoint/task-graph propagation, native artifact tools, durable memory writes (`MemoryWriteManager` + `AgentTurnToolsAndFinishIfHelper` + `AgentNativeToolsAndPrefixCacheHelper`), and governed actions (`Reply To Inbound Message`, `Send Single Message`, field suggestion actions), while keeping owner-approved `Reply With Approval` flows working end-to-end via server-verified, single-use cryptographically bound `ApprovedRequestID` tokens consumed with optimistic concurrency enforcement (`ConcurrencyCheck: 'enforce'`).
  - Restrict untrusted-sender action allowlist strictly to local read-only actions with zero outbound network/URL reach (removing `Summarize Content` and `Web Search` from the untrusted allowlist and marking `Summarize Content` with `Config.disallowWhenTainted = true`).
  - Implement per-channel non-owner inbound message policy (`Settings.untrustedSenders`: `'Ignore'` [default] | `'NotifyOnly'` | `'DraftForApproval'`, `ResolveUntrustedSendersPolicy`) across server inbound routing (`CommsWorkQueueHandlers` + `InboundCommsWakeRouter`) and the My Agents Governance UI (`ChiefOfStaffGovernanceComponent`), ensuring non-owner senders never trigger autonomous replies even when a channel's `Mode` is `Reply Autonomous`.
  - Preserve durable untrusted external provenance on persisted `MJ: Conversation Details` rows (`ExternalID` prefix `untrusted_external:`) so reloaded conversation history (`ConversationEngine.AssembleContextWindow`) retains `<untrusted_external_data>` wrapping on untrusted turns, withholds raw untrusted external content from subsequent trusted owner turns' LLM history, and excludes untrusted rows from offline Memory Manager extraction (`GetConversationsForMemoryManager` + `ExcludeUntrustedMessagesForMemoryExtraction`).
  - Strip raw sender-controlled text (`subject`, `bodyPreview`, `senderAddress`, `messageID`, unwrapped coalesced summaries/pending events) from untrusted wake reasons and run payloads, framing untrusted inbound data strictly inside `<untrusted_external_data>`.
  - Add `MJCommunicationLogEntityServer` (`Save` and `Delete` guards), trusted server ingress scope and attestation (`InboundCommsIngressGuard`), `Reply To Inbound Message` ingress attestation verification, and Sending-only `CreateRLSFilterID`/`UpdateRLSFilterID`/`DeleteRLSFilterID` permissions for non-System roles on `MJ: Communication Logs`.
    - **Upgrade note (existing inbound logs):** Pre-existing `Direction = 'Receiving'` rows in `MJ: Communication Logs` created before this change do not carry server ingress attestation, so `Reply To Inbound Message` refuses them fail-closed with `UNVERIFIED_INBOUND_LOG`.
    - **Attestation & verification signing keys:** Configure `MJ_COMMS_ATTESTATION_SECRET` (fallback `MJ_COMMS_HMAC_SECRET` / `MJ_INGRESS_HMAC_SECRET`) for HMAC-SHA256 signing of `ComplianceDecision` attestations, and `MJ_COMMS_VERIFICATION_SECRET` (fallback `MJ_COMMS_ATTESTATION_SECRET` / `MJ_COMMS_HMAC_SECRET` / `MJ_INGRESS_HMAC_SECRET` / ephemeral CSPRNG key with startup warning) for keyed HMAC-SHA256 verification-code digests.
    - **Upgrade note (pending verification codes):** Because verification-code digests upgraded to keyed HMAC-SHA256 (`v2:`), any pending pre-upgrade (`v1:` or unprefixed) verification codes must be re-sent after upgrading.
  - Add `MJCommunicationEndpointEntityServer` ensuring channel-canonical server-computed `ValueHash`, immutable endpoint identity fields for non-System callers, transactional (or fail-safe revoke-before-save) revocation of linked principal verifications on System address updates or erasure, and stored-row baseline enforcement in `ResolverBase` for communication entities.
  - Fail closed on endpoint query errors in `IsEndpointSuppressedForChannel`, restrict pre-auth webhook validation handshakes to documented providers with `text/plain` + `no-store` headers and token bounds, and enforce a serialized, concurrency-checked 5-attempt lockout on keyed HMAC-SHA256 6-digit endpoint verification challenges.
  - Ensure `ApplyTurnSourceProvenanceToRun` always prepends the server's authoritative `[Source: <Name>] ` label regardless of message prefix content, and verify `ResolverBase` provenance refusal via unit tests.
  - Harden `DefaultProactiveSubAgentRunner` and attention-pass proactive policy resolution so the server hard allowlist applies directly to target sub-agents, delegated runs receive `SecurityEnvelope` (`IsRunTainted: true`, `UntrustedExternalSender: true`), and transient policy lookup errors fail closed to `Off`.

- 8e8b713: Add inline chat approval cards bridging `MJ: AI Agent Requests` with `AgentResponseForm` (`variant: "approval"`), server-side `agentRequestId` stamping and untrusted-ID sanitization, Chief of Staff action approval matching for user-derived agent instances, Loop Agent system prompt guidance, and a distinct `mj-agent-approval-card` conversation UI that persists approvals as the authenticated user and emits `ConfirmedApprovalRequestID`.
- 8713092: Seed the built-in `Notetaker: Enhance Meeting Notes` AI Prompt and wire `Standard Notetaker.EnhancementPromptID` (with graceful name-lookup fallback), add a PCM16 WAV silence gate (`IsSilentPcm16Wav`) in `BaseNotetaker.FinalizeAndTranscribe` to eliminate Whisper hallucinations on silent tracks, and have `List My Connected Chat Channels` automatically honor the caller's `IncludeDirectMessages` Work Surface preference when omitted.
- 33cdef4: Rename user-facing agent "Home Thread" / "Home Conversation" terminology to "Primary Thread" / "Primary Conversation" across conversation UI badges/actions/modals (also replacing the `fa-house` icon with `fa-star`), Chief of Staff prompts and metadata descriptions, server/agent/action status and error messages, and documentation guides to avoid confusion with MemberJunction's Home application. Underlying database columns (`HomeConversationID`), GraphQL operations, Remote Operation payload keys (`DeleteHomeThreadNotes`), and exported TypeScript symbols are preserved unchanged for backwards compatibility.
- 93c92f6: Add metadata-driven `MJ: User Connected Account Types`, migrate `MJ: User Connected Accounts` to mandatory `TypeID` + `Label`, introduce owner-only polymorphic `MJ: User Connected Account Bindings` with fail-closed enforcement across resolvers, and add the top-level "My Connected Accounts" Explorer app plus mirrored agent Connected Accounts tab.

### Patch Changes

- 029bb81: Canon follow-ups Slice 7 (scale & measurements): switch `GraphEngine` lazy concept and `Preload` edge sweeps to `AfterKey` keyset pagination (`SkipTotalRowCount: true`, `BypassCache: true`, returning `null` on pagination stall so traversals fall back cleanly to on-demand reads) with joinless base-table `PRELOAD_STORED_EDGE_FIELDS` and low-cardinality string interning, add ranked adaptive hop-visibility batching in `GraphEngine.traverse` and `SkipTotalRowCount: true` on node visibility reads, resolve `GraphConceptVisibilityRule` graph Canon flags via `ctx.Provider` (preserving parity on per-request providers while short-circuiting `SourcedFrom` scans for human-approved active Canon concepts), and centralize Canon citation-share math (`CanonCitationShare.ts`, shared by `canon-scorecard.sources.ts`). Commits reproducible D38 real-database benchmark scripts/results (`7.80s` PG 16 / `16.52s` SQL Server 2022 first load; `23–65ms` p95 queries), post-Slices-2&3 extraction/answer re-measurements against Q1 (explicitly reporting the smaller 10-Q/1-graph/1-Draft-run scope and `20%` `IT197` loss rate), and programmatic Canon citation share (`80.0%` per-answer / `44.44%` `Cited/(Injected+Cited)` / `0%` unapproved-as-Canon).
- 568b9e2: Canon: fixes from the post-merge audit.
  - Metric triggers: a breach that outlasts its cooldown stays one open event (`StillBreached`) instead of failing on the open-breach unique index and reporting an Error on every sweep. A failed read of triggers or prior events, and invalid `QueryParameters` JSON, are reported as errors instead of being treated as "none".
  - Scorecards: a run is never Green while a measure that holds the merge is unmeasured, and the summary lists those measures. When a run is computed as the system user for another caller, concept names and synonyms are withheld from the returned near-duplicate report.
  - Workflow health: a check whose read failed is reported as a warning with the reason, not as a pass with a count of zero, and the readable-graph count no longer falls back to the count of all graphs.
  - Usage `Measures` proposer: audited query runs are matched by audit log type, so real runs are counted.

- bed927d: Add shared content-bound, single-use, concurrency-safe approval verification (`P2`) and enforce approval verification across all caller paths including non-agent callers (`P3`) for Chief of Staff email and calendar communication actions.
  - Persist canonical HMAC-SHA256 content-binding digests on email and calendar approval requests (including `ProviderName` and `IsHTML`) and verify them in constant time against invocation parameters before execution.
  - Atomically claim single-use approval consumption with per-request locking and conditional database `UPDATE` (`DECLARE @Claimed ... OUTPUT INSERTED.[ID] INTO @Claimed; SELECT [ID] FROM @Claimed` on SQL Server, `RETURNING "ID"` on PostgreSQL), with a server-authority-scoped `BaseEntity.Save()` fallback for non-SQL providers.
  - Enforce `VerifyAndConsumeBoundApprovalRequest` whenever policy evaluates to `RequireApproval` regardless of whether a calling agent context is present and across personal, utility, and organization mailboxes.
  - Persist server-bound pending approval requests during active agent turns and attach inline approval cards in `AgentFeedbackCoordinator` directly to that pending server-bound row without creating unbound duplicates.
  - Harden `MJAIAgentRequestEntityServer` validation to require server authority for creating bound approval requests, refuse direct creation in `Approved` status, and freeze `Request`, `Comments`, `Status`, and `ResponseData` once a request has left `Requested` status (permitting `ResponseData` consumption marks solely under server consumption authority).

- 8953400: Implement durable per-(user, agent) home threads across server routing, long-running compaction, provenance stamping, GraphQL API, and Explorer UX:
  - Add built-in `ConversationDetailSourceType` constants/cache, O(tail) `LoadWindowRowsFromLatestBoundaryFresh`, opt-in `capTailAfterBoundary`, and `[Source: <Type>]` turn attribution in `@memberjunction/core-entities`.
  - Validate `AIAgentUserPolicy.HomeConversationID` ownership and non-archived status in `MJAIAgentUserPolicyEntityServer`.
  - Add serialized `ResolveOrCreateHomeConversation`, `SetHomeConversation`, and `GetHomeConversation` in `@memberjunction/ai-agents` and expose scope-guarded `HomeConversationResolver` + `GraphQLConversationClient` methods.
  - Stamp turn provenance in `AgentRunner.RunAgentInConversation`, `CreateAgentReplyDetail`, and `CreateBridgeSessionTranscriptSink`, switch post-turn compaction to O(tail) boundary reads, and wire `UserRoutineDispatcherDriver`, `ManageMyAgentInstance`, `ScheduleNextAgentWake`, `BaseMessagingAdapter`, `TelephonyCallSessionStarter`, and Explorer `OnStartChatWithAgent` onto durable home threads.
  - Add home-thread list/header badges, "Make this my home conversation" actions, "Change home conversation" agent settings selector, thread source filters (`All` / `Only my chats` / `Only proactive items`), and per-turn provenance badges in `@memberjunction/ng-conversations`.
- 879b310: Add governed Field Suggestions actions (Suggest Field Change, Accept/Reject/Undo Field Suggestion, atomic Accept/Reject Suggestion Group), server-side provenance/grouping/evidence/undo lifecycle enforcement, fail-closed own-task auto-apply policy evaluation and non-widening guards, and multi-suggestion UI coalescing with permission-checked evidence chips and undo controls (tracking #7139).
- 23f0b1d: Harden meeting transcript sources, meeting providers, and notetaker server operations (F22–F26):
  - **F22**: Enforce verified identity matching and invited-attendee authorization across Zoom (manual-approval registrants only, paginated; excluding auto-approval self-registrants, PMI, and unpinned recurring series), Microsoft Teams, and Google Meet (authoritative joined-participant Calendar lookup with ±2h occurrence window); derive Google delegation subject strictly server-side from `contextUser` and connected accounts; enforce non-Owner immutability on `MJ: Users.Email`; export `RunHostOwnedScheduledTranscriptFetch` library entry point ready for scheduled-job wiring.
  - **F23**: Expose `Notetaker.*` lifecycle entry points (`StartSession`, `IngestShard`, `AppendScratchpadAnchor`, `FinalizeAndTranscribe`, `GenerateEnhancedNotes`, `PublishNoteToArtifact`) as typed `BaseRemotableOperation` Remote Operations (`RequiredScope = 'entity:update'`, `DisallowMagicLinkScope = true`, sanitized non-policy errors), register them in `ServerBootstrap` and `ServerBootstrapLite`, and restrict transitions past `'Preparing'` to authorized server operations. `Notetaker.StartSession` is the sole create path for new `MJ: Notetaker Sessions` records.
  - **F24**: Protect `OwnerUserID`, `AudioRetentionPolicy`, and `VisibilityScope` on `MJNotetakerSessionEntityServer`, fail closed when user context is missing on `MJNotetakerRecordingShardEntityServer`, enforce entity server guards independent of provider type, and add an opt-in `EnforceSyncValidateOnTransactionVariable` hook on `BaseEntity` (enabled only on `MJUserEntityServer`, `MJNotetakerSessionEntityServer`, and `MJNotetakerRecordingShardEntityServer`) so `TransactionVariable` substitution cannot bypass synchronous server invariants without adding repo-wide transaction-group overhead.
  - **F25**: Verify `contextUser` Read permission on target `(HostEntityID, HostRecordID)` records using shared `BuildValidatedHostRecordWhereClause` in `@memberjunction/core` before linking transcripts or starting notetaker sessions (validating initial participants prior to persisting a `'Recording'` session).
  - **F26**: Validate `LocalWhisperSpeechToText` loopback hosts at call time and label local STT runs accurately; bound client-supplied `DisclosurePostedAt`, shard `RecordedAt`, and `AudioDeleteAfterAt` (90-day ceiling) against server time; redact raw upstream HTTP error bodies from caller-facing errors; withhold `StartURL` when an Owner creates a meeting on behalf of another host; deduplicate attached-file transcript imports; consolidate shared provider parsing and retry helpers into base classes.

- 5a9518a: Add comprehensive hierarchical README documentation across `@memberjunction/core-actions`, including an updated root Table of Contents, branch-level READMEs for all 24 `src/custom/` domains, and focused provider/subsystem leaf docs (including Zoom, Microsoft Teams, Google Meet, and Attached File/Persistence guides under `meetings/docs/`).
- 628b0c5: Restore the `BettyAction` barrel export in `@memberjunction/core-actions` (omitted in `60d92ca53a`) and regenerate the `@memberjunction/server-bootstrap` and `@memberjunction/server-bootstrap-lite` class-registration manifests so `ClassFactory` resolves `DriverClass = "BettyAction"`.
- ed086a0: Fix Microsoft Teams connected chat Graph `/me/joinedTeams` (`$top`) and `/me/chats` (`$filter`) HTTP 400 errors, decouple Teams/non-mailbox delegated OAuth connect & token resolution and capability reports from `EmailChannelMode='SendAsAgent'` / `UtilityMailboxesOnly` mailbox gates, improve redacted Graph API error diagnostics, and prevent unchanged agent payload artifacts (including reordered JSON keys) from creating duplicate `ConversationDetailArtifact` links or re-rendering identical cards on subsequent chat turns.
- 312ea76: Fix geocoding writing `RecordGeoCode.RecordID` in two letter cases for GUID keys, and the scheduler re-running a crashed job every lease period (MJ#7316). Save-time geocoding wrote the lower-case in-memory ID while the Scheduled Geocoding job read upper-case IDs from SQL Server and compared them case-sensitively, so every save-time row looked "missing", the INSERT hit `UQ_RecordGeoCode_EntityRecordLocation` on every run, an already-settled row was geocoded again, and the run still counted it as a success.
  - `GeoCodeSyncService.BuildRecordID` is now the only RecordID builder (save path, scheduled job, delete cleanup). UUID key values are lower-cased — the form PostgreSQL's view join (`uuid::text`) needs — and other keys keep their exact case.
  - `GeoCodeSyncService.IndexExistingGeoCodes` / `HasExistingGeoCode` build and query the job's lookup map with canonical keys, so legacy upper-case rows still match. No data migration is needed.
  - New `GeoCodeSyncService.Sync` returns a `GeoSyncOutcome` (`geocoded` / `skipped` / `not_geocodable` / `failed`). The scheduled job counts `failed` as a failure. `SyncIfChanged` keeps its signature.
  - A settled row found by the duplicate-key fallback is no longer geocoded again.
  - The scheduled job stops processing an entity, with a logged error, when its existing RecordGeoCode rows cannot be loaded, instead of treating every record as missing.
  - The job's orphan-cleanup step no longer loads every RecordGeoCode row to find which entities have geocode rows. That read was cacheable, so the server widened it to every column (about 330k full rows), which ran MJAPI out of heap and blocked the event loop for about 24 s. It now reads one distinct `EntityID` per query (an index seek, `BypassCache`), and a failed read is logged instead of silently skipping cleanup.
  - Scheduler: when a process wins a job's lock and the job still has a run marked `Running`, the previous holder died mid-run. That run is closed as `Failed`, counted as a failed run, the job moves to its next occurrence and is not started again now. Before, a run that killed its process was started again every time its lease ran out, with no limit. The failure is counted before the run is closed, so a failed count leaves the run for the next tick to retry instead of re-opening the loop. The same recovery runs when a `MissedRunPolicy='Skip'` job skips missed occurrences, and before an on-demand `ExecuteScheduledJob` run (which then still runs). A job whose swept run is still being closed is not dispatched until that finishes. Only a run of the job's current occurrence (started at or after `NextRunAt`) counts as that crash. A `Running` record from an earlier occurrence (for example, one left by a crash before this release) is closed as stale, not counted as a failure, and the job runs as scheduled. Concurrent-mode jobs are not affected.
  - A save that fails on a duplicate key is logged as one line naming the entity and constraint, not with the whole save batch. New protected `DatabaseProviderBase.UniqueKeyViolationConstraint` hook, implemented by the SQL Server (error 2627/2601) and PostgreSQL (SQLSTATE 23505) providers. Every other save failure is still logged in full.

- a02f882: Harden field suggestion governance and documentation:
  - Enforce structured positional-locator validation on `EvidencePassageRef` (and evidence pair integrity) on create and whenever evidence fields are modified, while preserving saveability of existing legacy rows when only non-evidence fields change.
  - Require server-stamped `SuggestionGroupID` scopes on create, require explicit `confidenceVerified: true` (failing closed when omitted or false) with target-bound server-verified confidence provenance and `FieldName`/`ChangeType` correspondence for own-task auto-apply, and refuse executing agents from directly accepting suggestions unconditionally.
  - Add `TransactionVariable` `'Use'` guards on `MJ: Conversations`, `MJ: Comments`, and `MJ: Field Suggestions` (across the IS-A chain) refusing non-System deferred assignments to governed anchor, comment, and suggestion fields — including `LinkedRecordID` on anchored comments created in the same transaction group.
  - Require `ContextCurrentUser` on Database-provider saves and deletes for `MJ: Field Suggestions` (and `TransactionVariable` checks on `MJ: Comments`), removing fallback to `provider.CurrentUser`.
  - Remove the `ReplayOnly` authorization bypass from `MJFieldSuggestionEntityServer.Delete`.
  - Register `mj: comments` and `mj: field suggestions` in `ResolverBase` `ENTITIES_THAT_ALWAYS_LOAD_STORED_ROW`, tighten group-verification reads to avoid unnecessary System-user lookups and compare ID sets, and pin Update-permission (Accept/Reject/Undo, including target-record Update-RLS) and non-agent-accept rules with unit tests.
- 07f49b8: Add Calendly-style per-user delegated OAuth 2.0 connect/callback/disconnect routes (`/oauth/connected-accounts/*`) with PKCE S256, HMAC-SHA256 signed single-use state, org-level availability checks, and `System`-only encrypted vault storage in `MJ: User Connected Accounts` / `MJ: User Connected Account Tokens`. Add user-token-first delegated Bearer execution (`/v1.0/me` in `MSGraphProvider`, per-request `accessToken` in `GmailProvider`, and automatic refresh in `BaseUserScopedCommunicationAction`), and wire Connect/Disconnect buttons into the Chief of Staff What Is Followed surface.
- Updated dependencies [7df23fc]
- Updated dependencies [5ef6e11]
- Updated dependencies [7bbef32]
- Updated dependencies [662eb16]
- Updated dependencies [5a7e203]
- Updated dependencies [b1d94ee]
- Updated dependencies [2206a9d]
- Updated dependencies [cf964fe]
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
- Updated dependencies [d14a61c]
- Updated dependencies [bed927d]
- Updated dependencies [de214d8]
- Updated dependencies [f7bacaf]
- Updated dependencies [9c7c6f9]
- Updated dependencies [8d49a6c]
- Updated dependencies [8953400]
- Updated dependencies [879b310]
- Updated dependencies [b09a7c5]
- Updated dependencies [05b3c73]
- Updated dependencies [23f0b1d]
- Updated dependencies [dbba158]
- Updated dependencies [8092e61]
- Updated dependencies [b473051]
- Updated dependencies [67d5c39]
- Updated dependencies [6e30e7a]
- Updated dependencies [7322840]
- Updated dependencies [0a2afc0]
- Updated dependencies [2226ab6]
- Updated dependencies [eb9ec88]
- Updated dependencies [c42ab64]
- Updated dependencies [32469cb]
- Updated dependencies [1cab9bb]
- Updated dependencies [145b3d3]
- Updated dependencies [5dbb9bf]
- Updated dependencies [e384333]
- Updated dependencies [a1b86fd]
- Updated dependencies [b122654]
- Updated dependencies [26982e7]
- Updated dependencies [ada1a82]
- Updated dependencies [d764d60]
- Updated dependencies [5553c61]
- Updated dependencies [89009c8]
- Updated dependencies [87241a9]
- Updated dependencies [191bae5]
- Updated dependencies [b770f6c]
- Updated dependencies [a116cdc]
- Updated dependencies [7394157]
- Updated dependencies [8a333a1]
- Updated dependencies [f6745b1]
- Updated dependencies [1bcdb52]
- Updated dependencies [2e9a707]
- Updated dependencies [6f3880c]
- Updated dependencies [01848f5]
- Updated dependencies [e82070d]
- Updated dependencies [f5cef60]
- Updated dependencies [3d6d905]
- Updated dependencies [41f9a49]
- Updated dependencies [1aa7a89]
- Updated dependencies [31b3b9c]
- Updated dependencies [ed086a0]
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
- Updated dependencies [070a396]
- Updated dependencies [840d915]
- Updated dependencies [0107be8]
- Updated dependencies [d8eb1cf]
- Updated dependencies [f0cea80]
- Updated dependencies [8755efd]
- Updated dependencies [b063e05]
- Updated dependencies [10e23d3]
- Updated dependencies [e7dcc1d]
- Updated dependencies [611f4a4]
- Updated dependencies [8d1a878]
- Updated dependencies [9745fa2]
- Updated dependencies [25291eb]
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
- Updated dependencies [684ee11]
- Updated dependencies [93c92f6]
- Updated dependencies [4abeff5]
  - @memberjunction/core@6.3.0-edge.4
  - @memberjunction/core-entities-server@6.3.0-edge.4
  - @memberjunction/ai-engine-base@6.3.0-edge.4
  - @memberjunction/aiengine@6.3.0-edge.4
  - @memberjunction/ai-agents@6.3.0-edge.4
  - @memberjunction/core-entities@6.3.0-edge.4
  - @memberjunction/ai-core-plus@6.3.0-edge.4
  - @memberjunction/ai-agent-manager@6.3.0-edge.4
  - @memberjunction/ai-prompts@6.3.0-edge.4
  - @memberjunction/clustering-engine@6.3.0-edge.4
  - @memberjunction/communication-engine@6.3.0-edge.4
  - @memberjunction/sql-dialect@6.3.0-edge.4
  - @memberjunction/generic-database-provider@6.3.0-edge.4
  - @memberjunction/search-engine@6.3.0-edge.4
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.4
  - @memberjunction/communication-types@6.3.0-edge.4
  - @memberjunction/ai@6.3.0-edge.4
  - @memberjunction/meeting-providers@6.3.0-edge.4
  - @memberjunction/geo-core@6.3.0-edge.4
  - @memberjunction/actions-base@6.3.0-edge.4
  - @memberjunction/storage@6.3.0-edge.4
  - @memberjunction/lists@6.3.0-edge.4
  - @memberjunction/notifications@6.3.0-edge.4
  - @memberjunction/react-linter@6.3.0-edge.4
  - @memberjunction/ai-mcp-client@6.3.0-edge.4
  - @memberjunction/ai-bridge-server@6.3.0-edge.4
  - @memberjunction/ai-vector-sync@6.3.0-edge.4
  - @memberjunction/code-execution@6.3.0-edge.4
  - @memberjunction/actions@6.3.0-edge.4
  - @memberjunction/content-autotagging@6.3.0-edge.4
  - @memberjunction/credentials@6.3.0-edge.4
  - @memberjunction/external-change-detection@6.3.0-edge.4
  - @memberjunction/integration-engine@6.3.0-edge.4
  - @memberjunction/interactive-component-types@6.3.0-edge.4
  - @memberjunction/record-cloning-base@6.3.0-edge.4
  - @memberjunction/record-cloning@6.3.0-edge.4
  - @memberjunction/record-set-processor-base@6.3.0-edge.4
  - @memberjunction/record-set-processor@6.3.0-edge.4
  - @memberjunction/web-search-engine@6.3.0-edge.4
  - @memberjunction/esignature@6.3.0-edge.4
  - @memberjunction/ai-betty-bot@6.3.0-edge.4
  - @memberjunction/ai-diagrams@6.3.0-edge.4
  - @memberjunction/document-parsing@6.3.0-edge.4
  - @memberjunction/lists-base@6.3.0-edge.4
  - @memberjunction/export-engine@6.3.0-edge.4
  - @memberjunction/global@6.3.0-edge.4
  - @memberjunction/network-utils@6.3.0-edge.4

## 6.3.0-edge.3

### Minor Changes

- a47d519: Wave 0b Slice 0.7 (Canon Gap Alerts): seeds `Graph Context No Match` and `Graph Context Ambiguous Concept` `MJ: Audit Log Types` metadata (`metadata/audit-log-types/.canon-gap-alert-audit-types.json`) and updates `GetGraphContextAction` (`Get Graph Context`) to emit fault-isolated, non-blocking `MJ: Audit Logs` entries on `NO_MATCH` and `AMBIGUOUS_CONCEPT` resolutions capturing `graphName`, `question`, `resolution`, `candidates`, and `userId` for steward triage.
- 3d45d8d: Enforce strict graph-scoped concept lookups across `CanonGraphEngine`, `CanonGraphExpansionService`, `GraphFindPathServerOperation`, and CoreActions (`Get Graph Context`, `Find Graph Path`, `Get Entity Details`): zero Draft/Proposed/unreadable shadowing, fail-closed unknown/inactive/blank graph handling, and owning-graph seed expansion in `CanonContext`.

  Decision D52 (no preferred graph):
  - **Breaking (public method):** `CanonGraphEngine.ExplainConcept` now returns `ExplainConceptResult` (`Status: 'Matched' | 'Ambiguous' | 'NoMatch'`, `Explanation`, `Candidates`) instead of a single explanation or `null`. A name that matches in more than one visible graph, or several concepts in one graph, returns `Ambiguous` with every match, its graph, and its status; an exact concept ID still wins.
  - With no graph named, `CanonGraphEngine.ResolveReadableActiveGraphs` centralizes the default scope to the active Canon graphs the caller can read (never preferring `MJ Canon` and never naming unnamed or unreadable graphs in `Get Graph Context`, `Find Graph Path`, `ExplainEntity`, or `Graph.FindPath`); the `GraphName` action and remote-operation descriptions no longer default to `MJ Canon`.
  - `CanonGraphEngine.FindPathAcrossGraphs` resolves each named endpoint once across all readable graphs in scope and classifies once (consistent with `ResolveConcepts`), returning `AmbiguousEndpoint` with candidate `GraphName`, `GraphID`, and `Status` across both `Find Graph Path` and `Graph.FindPath`.
  - `Graph.FindPath` fails closed with `GraphNotFound` on present-but-blank `GraphName`, and `Find Graph Path` / `Get Graph Context` ambiguity messages direct callers to pass the chosen candidate's `RecordID` or specify `GraphName`.
  - CoreActions helper `ResolveRequestedGraphScope` (returns `{ Explicit, Names }`) replaces `ResolveRequestedGraphNames`; action and remote-op candidates include `GraphName`, `GraphID`, and `Status`.
  - `Get Graph Context` records an ambiguity gap alert against the graph of its first candidate.
  - IT199 checks cover the no-graph, multi-graph ambiguity, and candidate-ID retry paths.
  - The graph readability gate behind every lookup by name fails closed: a provider that cannot run the row-level check (not a graph data provider), or metadata without `MJ: Graphs`, yields no readable graphs rather than every graph.

- c0a0ef2: Canon Wave 1b (Findings 116–183, Slice 6.1, Slice 1b.2, Slice 1b.3, Slice 1b.4, D68, D69):
  - Isolated `GraphStage` done/retry/fatal/skipped state (`GraphOverlay:State`, `GraphOverlay:RetryCount`, `GraphOverlay:RetryNotBefore`, `GraphOverlay:RetryDelaySeconds`, `GraphOverlay:FatalReason`, `GraphOverlay:SkipReason`, `GraphFatal:<section>`, `GraphSkipped:<section>` keyed on content hash + full prompt/model/driver-capability fingerprint) with failure-only bounded retries (`canon.graph.maxRetries`, never charging retries on cancellation before section 1 or external batch cap stops while still bounding item-own unknown embedding cost), unified `IsGraphBuildingEnabled` + dirty-only server-side `MJContentSourceEntityServer`/`MJContentSourceTypeEntityServer` validation, non-persisted run-level overrides, PostgreSQL < 16 clear refusal in `GraphStage`, and `ISJSON`-guarded `Content Pipeline — Graph` `ScopeFilter` without touching `ContentItem.RetryAfter`/`RetryCount`.
  - `@memberjunction/postgresql-dataprovider`: **behavior change for all callers** — `TransformExternalSQLClause` now translates `ISJSON(...)` (using PostgreSQL 16+ `pg_input_is_valid(..., 'jsonb')` with object/array guard, matching SQL Server `ISJSON`), `JSON_VALUE(...)` (using `jsonb_typeof(... #> ARRAY[...])` + `#>> ARRAY[...]` so JSON scalars return text, JSON objects, arrays, and `null` return SQL `NULL`, and malformed text returns `NULL` on PostgreSQL for all callers whereas SQL Server raises without an `ISJSON` guard; note that on SQL Server the `CASE WHEN ISJSON(...) = 1 THEN JSON_VALUE(...)` guarded form requires a column operand and still raises at compile time on a malformed string literal), and ISO-8601 `CONVERT(..., 126|127)` in every `ExtraFilter` and `OrderBy` clause on PostgreSQL (linear-time single-pass quote scanning, zero `TRY_CAST`, zero regex JSON parsing, no version branch in SQL translation); also adds pool- and connection-target-memoized `SHOW server_version_num` detection (`ServerMajorVersion: number | null`, logging at most once per pool/connection target on failure without defaulting unknown to 14). Note also that rejected-concept name trimming in `CanonEmbeddingConfig.LookupRejectedConceptsByNameOrSynonym` uses SQL Server `TRIM(chars FROM [Name])`, which requires SQL Server compatibility level 140+ (SQL Server 2017+).
  - `@memberjunction/ai-gemini`: expanded `GeminiLLM.GetFileCapabilities()` to declare support for `audio/mpeg`, `audio/flac`, `video/mpeg`, and `video/quicktime` for all callers.
  - `@memberjunction/ai-core-plus` & `@memberjunction/ai-prompts`: report `StrippedMediaAttachments` on `AIPromptRunResult` when `AIPromptRunner` strips unsupported media blocks, and add opt-in media payload omission in persisted `AIPromptRun.Messages` via `AIPromptParams.OmitMediaPayloadsInRunLog` (opt-in and enabled by Canon only; default `AIPromptRunner` behavior unchanged).
  - Slice 6.1 (D14, D15, D37, D44, D63–D65): mandatory Canon embedding configuration (`Canon Embedding` prompt + Knowledge Hub settings + fail-closed admin notification via `NotificationEngine`), shared chunk+concept vector space with stored chunk vector reuse, in-run concept vector visibility, single-embed concept sync with full embedding spend tracking, post-extraction `Graph Concept Resolution` model verdicts (`same`/`broader`/`narrower`/`distinct`/`conflicts`, rejected suppression, `proposedSynonym` edge attribute), delete vector cleanup, zero whole-graph loads, and D44 `CoverageScore`.
  - Slice 1b.2 (D49, D57, D59): configuration-driven `Canon Extraction Strong`, `Canon Extraction Draft`, and cross-vendor `Canon Extraction Judge` tiers, corrected `REAL_DOCS_GOLD_CORPUS` v1.2.0 (29 edits + 15 approved additions), committed baseline/6.1/1b.4 producer rigs, live STRONG/DRAFT baselines, 5-run DRAFT variance, D49 judged precision, and deterministic Finding 20 exact replay verification (`IT202`/`IT203`).
  - Slice 1b.3 (D60): multi-graph per-source routing with single-extraction fan-out, strict cross-graph reader isolation, Explorer `GraphOverlayConfigurationPanel` admin UI, and dual-DBMS `IT204`.
  - Slice 1b.4 (D66): multimodal non-text extraction (images, PDFs, audio, video) with metadata-first size gating, single-call-per-media-file grouping, driver capability enforcement, untrusted media boundaries, and dual-DBMS `IT205`.
  - D68: added `'Rejected'` lifecycle status to `MJ: Graph Concepts` (`GraphConcept.Status`) with end-to-end enforcement across candidate selection, concept matching, vector sync, and reader queries so rejected concepts are never offered for reuse or surfaced as active canon.
  - D69: added the `Canon Reviewer` agent and blind human spot-audit workflow via `MJ: AI Agent Requests`, wired through `@memberjunction/server`, `@memberjunction/server-bootstrap`, and `@memberjunction/server-bootstrap-lite`.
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

- 313d7a2: Canon Wave 3 access control: unified `ResolveVisibility` resolver in `@memberjunction/core` shared by SearchEngine and GraphEngine, batched non-blocking `Visibility Evaluation` audit logging, per-graph `Read`/`Use`/`Approve`/`None` enforcement across RLS filters, `GraphEngine`, `MJGraphEntityServer` (atomic creator `Approve` grant), `MJGraphPermissionEntityServer`, `MJGraphConceptEntityServer`, `MJGraphEdgeEntityServer`, `MJGraphLinkEntityServer`, `GraphRecordChangesReadSecurityHook` + `DatabaseProviderBase.GetRecordChanges`, server-side `GraphConceptReadSecurityHook` (D7/D31/D43), and live dual-DB integration suite `IT211`.
- 09041a8: The Html extractor decodes a page by its byte-order mark, else the charset it was served with (`ExtractRequest.ContentType`, new), else its own `<meta>` declaration (a declared UTF-16 means UTF-8, per the HTML standard; a declaration in a comment or inside another attribute's text does not count), else UTF-8, so a windows-1252 page keeps its accented letters. `ExtractorOptions.Html.TitleSelector` takes the title from an element instead of `<title>` when the site's `<title>` is the same on every page; a selector that is not valid CSS is reported. `network-utils` gains `KnownCharset` and `CharsetOfContentType`, the one charset reader the HTTP client, the Html extractor and the website crawl share.

  The content-type helpers (`IsImageContentType`, `IsTextContentType`, `IsPdfContentType`, `IsSpreadsheetContentType`, `IsWordContentType`) move from `@memberjunction/document-parsing`, which never used them itself, to `@memberjunction/network-utils` (no dependencies), with a new `IsDocumentContentType` built from them. **document-parsing no longer exports them: code that imported them from `@memberjunction/document-parsing` must import them from `@memberjunction/network-utils`** (Get File Content now does).

  The `<meta>` prescan reads a tag to its first `>` outside a quoted value, drops a self-closing slash from an unquoted value (`charset=iso-8859-1/`), lets a blank `charset=""` defer to the tag's `http-equiv`, and, like `CharsetOfContentType`, takes `charset` only as a parameter of its own (not `x-charset=`).

- 1ff8a97: Fix `List Workspace Artifacts` (`__ListWorkspaceArtifacts`) circular `Socket` JSON serialization failure and enable `Sage` scoped search access (`SearchScopeAccess: "All"`):
  - **`@memberjunction/ai-agents`**: Stop attaching live `MJArtifactTypeEntity` (`BaseEntity`) instances (`typeEntity`) to `WorkspaceArtifactListItem` DTOs returned by `GovernedArtifactService.ListWorkspaceArtifacts()`, preventing live database provider / `Socket` handles from leaking into serializable list outputs.
  - **`@memberjunction/core-actions`**: Project `ListWorkspaceArtifactsAction` (`__ListWorkspaceArtifacts`) output items into plain JSON-safe DTOs before writing the `Artifacts` output parameter and serializing the action `Message`, preventing circular structure `JSON.stringify` crashes.
  - **Metadata (`metadata/agents/.sage-agent.json`)**: Set `SearchScopeAccess: "All"` on `Sage` (matching `Chief of Staff`) so `Sage` can invoke `Scoped Search` while preserving per-user RLS/FLS, scope permissions, and active skill boundaries.

### Patch Changes

- 00cb061: Adversarial review hardening, documentation suite, and live integration coverage (`IT195`) for the BaseAgent refactor:
  - Enforce monotonic narrow-only configuration resolution across all tiers (`AgentType` → parent/child `Category` → `BaseAgentID` chain), stricter-of-two JSON vs. legacy column semantics, prototype-pollution guards (`__proto__`/`constructor`/`prototype` rejected and stripped), full enum/range/seam validation, and bidirectional `Save()` sync (including explicit null/key-removal reset).
  - Enforce multi-hop `BaseAgentID` ancestor ceilings (treating `null` on derived creates/edits as inherit while rejecting dirty null-clears of previously bounded limits), lock `CategoryID`/`TypeID` changes and `helperPlugins` edits/clears for non-admins, and expand code-only helper seams (`limits`, `actionPolicy`, `setup`, `steps`, `actions`, `subAgents`) across save-time and run-time checks.
  - Wire `AgentLivenessWatchdog` across sub-agent delegation, long-running actions, realtime sessions, progress callbacks, and `HarnessAgentBase` / custom `executeAgentInternal` overrides; honor subclass `DefaultAgentTimeoutMS` overrides; disable streaming-heartbeat auto-promotion when `Liveness.Enabled === false`; and scope long-running `undici` `fetch` timeouts (`ConfigureLongRunningAIFetch`) to AI provider SDK calls (`OpenAILLM`, `AnthropicLLM`) without replacing the host's process-global dispatcher or crashing on `ProxyAgent`.
  - Harden `AgentStuckDetector` to defer directives during native tool-calling turns, reset on changing poll results or intervening mutating calls/sub-agent delegations, age out injected directive fingerprints, exempt Flow agents, and incorporate action metadata (`Verb`, `DisallowWhenTainted`) alongside refined read-only token classification.
  - Fail closed on custom `BaseAgentStepHandler` `AllowedInUnapprovedPlanMode` (`false` default, `row && handler` evaluation, `row || handler` budget), prevent disabling built-in step types, add Flow `Custom` step dispatch (rejecting built-in keys), preserve Plan Mode approval and caller-requested `planMode` across checkpointed resume (`ctx.AgentRun.LastRunID` / `AgentRun.PlanMode`), clamp `MaxIterationsPerRun` across the `BaseAgentID` ancestor chain at runtime, and wire `DefaultPromptEffortLevel`, `MaxExecutionsPerRun`, `MessageMode`/`MaxMessages`, `ScopeConfig`, `RecordingDefault`, `ConversationSummaryPromptID`, and `SkillActivationMode` through `SafeResolveEffectiveAgentProperties` / `ResolveEffectiveAgentProperties` (`payload.*`, `InlineStorageThresholdBytes`, `MinExecutionsPerRun`, `DefaultArtifactTypeID`, `ChatHandlingOption`, retention/archive keys, and `AgentRunner.ts`'s `ArtifactCreationMode` persist decision remain direct-column reads tracked for follow-up).
  - **Behavioral & TypeScript notes:**
    - `BaseAgent.Execute<C = unknown, R = unknown>` default type arguments changed from `<C = any, R = any>` to `<C = unknown, R = unknown>` for strict typing; callers reading `.payload` untyped should provide explicit type parameters or narrow `result.payload`.
    - Default hard wall-clock ceiling moves from 2 h to 72 h when liveness supervision is active (paired with the 15-minute sliding inactivity timeout); subclass `DefaultAgentTimeoutMS` overrides continue to be honored, and setting `limits.Liveness.Enabled: false` restores fixed-wall-clock non-streaming behavior.
    - Derived agents now enforce narrow-only semantics across `SearchScopeAccess` (chain minimum), `AllowMemoryWrite` (monotonic `AND`), and nearest non-default for `InjectNotes`/`DeclareActionsAsNativeTools`. Existing derived non-instantiable rows with `SearchScopeAccess = 'None'` are backfilled with `{"scope":{"searchScopeAccess":"None"}}` in `V202611271804` to preserve pre-PR restriction on upgrade.
    - **Admin-only Category & Agent Type governance (`MJ: AI Agent Categories`, `MJ: AI Agent Types`):** Because these tables now carry org-wide narrow-only policies and `helperPlugins` (`DefaultConfiguration` / `DefaultAgentConfiguration`), `MJAIAgentCategoryEntityServer` and `MJAIAgentTypeEntityServer` restrict create, update, and delete to administrator roles (`Owner`, `System Administrator`, `Administrator`, `Admin`, `Administration`, `Agent Administrator`) and system contexts — `Developer` and `Integration` roles can no longer mutate agent categories or agent types directly. Stock `Agent Administrator` permissions in `metadata/entity-permissions/.agent-instance-permissions.json` now include `CanRead` on `MJ: AI Agent Permissions` and full CRUD (`CanRead`/`CanCreate`/`CanUpdate`/`CanDelete`) on `MJ: AI Agent Categories` and `MJ: AI Agent Types`.
  - Deepen all per-helper unit test suites, narrow `@memberjunction/ai-agents` barrel exports to exclude `@internal` compat/sub-helper classes, add `IT195` live integration checks, upgrade `file-line-limit` to per-file ratchet caps, and publish the four canonical agent guides and README overhauls.

- 66c73a9: Harden AI agent memory scope isolation, BaseAIEngine AgentNotes cache preloading and in-place mutations, MemoryManagerAgent maintenance/scope/pending/concurrency/rating integrity, MJActionEntityServer code approval stamping and invalidation for Generated and Runtime actions, Find Candidate Actions approval filtering, and RuntimeActionExecutor memory/network sandbox limits.
- 005b4e6: AI Skill instructions can be a Nunjucks template. Instructions that start with `{# mj:template #}` are rendered when the skill activates, with `params.data`, the payload (`_CURRENT_PAYLOAD`), `agentName` / `agentDescription`, and the system placeholders that need only the acting user (`_CURRENT_DATE`, `_USER_NAME`, …). Unmarked instructions are used exactly as stored, and a render error falls back to the stored text (the template engine logs the error, and a warning names the skill). New protected hooks `resolveSkillInstructions` and `buildSkillTemplateData` on `BaseAgent`; `buildSkillActivationMessage` takes an optional map of resolved text per skill. `Get Skill Details` adds `InstructionsAreTemplate`. New `SystemPlaceholderManager.ResolveAvailablePlaceholders` returns the placeholders resolvable outside a prompt run. New integration check AS22 (ai-skills bundle) covers rendering through the real activation path and template engine.
- Updated dependencies [574531f]
- Updated dependencies [a7b17a7]
- Updated dependencies [00cb061]
- Updated dependencies [746f69d]
- Updated dependencies [8cf37fa]
- Updated dependencies [4984822]
- Updated dependencies [a122940]
- Updated dependencies [f493540]
- Updated dependencies [1be3deb]
- Updated dependencies [f1c190c]
- Updated dependencies [bed80a1]
- Updated dependencies [87d85c0]
- Updated dependencies [b399524]
- Updated dependencies [d1db07c]
- Updated dependencies [bc966ce]
- Updated dependencies [2ec5505]
- Updated dependencies [42f4bda]
- Updated dependencies [66ef76e]
- Updated dependencies [758370f]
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
- Updated dependencies [4a27c7b]
- Updated dependencies [09041a8]
- Updated dependencies [09041a8]
- Updated dependencies [0c36252]
- Updated dependencies [290aa17]
- Updated dependencies [a944b44]
- Updated dependencies [09041a8]
- Updated dependencies [bd20bab]
- Updated dependencies [77de7d0]
- Updated dependencies [be86b49]
- Updated dependencies [ac297da]
- Updated dependencies [f386d68]
- Updated dependencies [a8b1649]
- Updated dependencies [5f12dcd]
- Updated dependencies [b628e28]
- Updated dependencies [44fb6a6]
- Updated dependencies [71817de]
- Updated dependencies [45773bc]
- Updated dependencies [1ff8a97]
- Updated dependencies [497b754]
- Updated dependencies [22ed572]
- Updated dependencies [619fbbd]
- Updated dependencies [005b4e6]
- Updated dependencies [20ae080]
- Updated dependencies [09041a8]
  - @memberjunction/core-entities@6.3.0-edge.3
  - @memberjunction/ai-core-plus@6.3.0-edge.3
  - @memberjunction/ai-engine-base@6.3.0-edge.3
  - @memberjunction/aiengine@6.3.0-edge.3
  - @memberjunction/core-entities-server@6.3.0-edge.3
  - @memberjunction/ai-agents@6.3.0-edge.3
  - @memberjunction/core@6.3.0-edge.3
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/ai@6.3.0-edge.3
  - @memberjunction/code-execution@6.3.0-edge.3
  - @memberjunction/actions-base@6.3.0-edge.3
  - @memberjunction/actions@6.3.0-edge.3
  - @memberjunction/generic-database-provider@6.3.0-edge.3
  - @memberjunction/ai-prompts@6.3.0-edge.3
  - @memberjunction/content-autotagging@6.3.0-edge.3
  - @memberjunction/sql-dialect@6.3.0-edge.3
  - @memberjunction/search-engine@6.3.0-edge.3
  - @memberjunction/network-utils@6.3.0-edge.3
  - @memberjunction/document-parsing@6.3.0-edge.3
  - @memberjunction/lists-base@6.3.0-edge.3
  - @memberjunction/lists@6.3.0-edge.3
  - @memberjunction/interactive-component-types@6.3.0-edge.3
  - @memberjunction/react-linter@6.3.0-edge.3
  - @memberjunction/integration-engine@6.3.0-edge.3
  - @memberjunction/ai-agent-manager@6.3.0-edge.3
  - @memberjunction/clustering-engine@6.3.0-edge.3
  - @memberjunction/ai-mcp-client@6.3.0-edge.3
  - @memberjunction/ai-vector-sync@6.3.0-edge.3
  - @memberjunction/communication-types@6.3.0-edge.3
  - @memberjunction/communication-engine@6.3.0-edge.3
  - @memberjunction/credentials@6.3.0-edge.3
  - @memberjunction/external-change-detection@6.3.0-edge.3
  - @memberjunction/storage@6.3.0-edge.3
  - @memberjunction/record-cloning@6.3.0-edge.3
  - @memberjunction/record-set-processor@6.3.0-edge.3
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.3
  - @memberjunction/web-search-engine@6.3.0-edge.3
  - @memberjunction/esignature@6.3.0-edge.3
  - @memberjunction/geo-core@6.3.0-edge.3
  - @memberjunction/record-cloning-base@6.3.0-edge.3
  - @memberjunction/record-set-processor-base@6.3.0-edge.3
  - @memberjunction/ai-betty-bot@6.3.0-edge.3
  - @memberjunction/ai-diagrams@6.3.0-edge.3
  - @memberjunction/export-engine@6.3.0-edge.3

## 6.3.0-edge.2

### Minor Changes

- 2f41586: Default new AI agent user policies (`AIAgentUserPolicy`) to `Autonomous` coordination mode, `DraftOnly` email, `ProposeWithApproval` calendar changes requiring approval, and `Disabled` (Off) phone channel across database schema defaults, stored procedures, `AgentUserPolicyEngine`, `MJAIAgentUserPolicyEntityServer`, Chief of Staff actions, UI draft builders, and agent prompts, and verify the complete Epic 3 acceptance suite.
- 03e803d: Semantic graph: path finding, ambiguity reporting, and deterministic domain proposals (minor because it adds action, agent-binding and remote-operation metadata).
  - `GraphEngine.FindPath` returns the fewest-hop path between two nodes that the caller may see, using the same permission-checked traversal as `Subgraph`; `DescribePathForPrompt` renders it. A hidden endpoint gets the same answer as an unconnected one.
  - `CanonGraphEngine.ResolveConcepts` classifies concept matches as `Matched`, `Ambiguous` or `NoMatch` (`ClassifyConceptMatches`). A fragment or shared name that fits several concepts is ambiguous; a question that names several concepts is not. `FindConcepts` is unchanged.
  - `CanonGraphEngine.ResolveGraphEndpoint` and `FindPathBetween` resolve a record or concept endpoint and stop with `AmbiguousEndpoint` or `EndpointNotFound` before searching.
  - New action `Find Graph Path` and remote operation `Graph.FindPath` (server body `GraphFindPathServerOperation`) both run `FindPathBetween`.
  - `Get Graph Context` now returns `AMBIGUOUS_CONCEPT` (with `Candidates`) and `NO_MATCH` instead of a plain `SUCCESS`, plus a `Resolution` output. Callers that treated every success as `SUCCESS` should accept the two new codes, which both have `Success: true`.
  - `ProposeEntityDomains` / `CanonGraphEngine.ProposeDomainConcepts` group entities into candidate business domains with Louvain community detection over foreign-key and IS-A links (deterministic, no AI). New action `Propose Canon Domains` returns them (dry run by default) or writes them as `Proposed` `Domain` concepts with `Inferred` + `Proposed` `Describes` edges via `SaveDomainProposals`.
  - `Database Research Agent` and `Query Strategist` gain `Get Graph Context` and `Find Graph Path`.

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

- 916fe91: Add the extensible Chief of Staff skills platform, typed core actions, offered rhythms, suggestions, and Agent Channels (`V202611201630`):
  - **Schema & CodeGen (`V202611201630`)**: Add `AISkillAction.Role` (`Tool` | `Briefing` | `Both`), `AIAgentSkill.AllowMetadataSyncUpdate`, `RowLevelSecurityFilter.PlatformVariants` (SQL Server + PostgreSQL dialect RLS), `MJ: AI Agent Rhythm Templates`, `MJ: AI Agent Suggestions`, `ConversationType` `AGENT_CHANNEL`, `MJ: Agent Channels` (IS-A `MJ: Conversations`), and `MJ: Agent Channel Participants`.
  - **Policy & Briefing Engine**: Introduce `TypedActionPolicyGuard` in `@memberjunction/ai-core-plus` with sub-agent policy ceiling propagation across `BaseAgent` and `AgentUserPolicyEngine`, plus `AIEngine.GetBriefingActionsForAgent` / `GetSkillBriefingActionIDs` for dynamic cross-app briefing fan-out.
  - **Core Typed Actions & Agent Channels**: Replace all raw SQL / generic CRUD actions on Chief of Staff with 13 scoped typed actions (including `Assemble My Briefing`, Offered Rhythms, Suggestions, Memory, and Agent Channel actions), add `AgentChannelConversationDriver` with loop-guard and hourly wake rate limits, and enforce recurring routine confirmation in `Schedule Next Agent Wake`.
  - **Inbound Utility Mailbox Adapter**: Add `InboundUtilityMailboxIngestionService` and `EmailUtilityMailboxExtension` (`BaseServerExtension`) in `@memberjunction/messaging-adapters`.
  - **Governance, Standards & UI**: Add `agent-skill-governance` repo standard, `ChiefOfStaffAgentChannelsComponent` and Governance `InstructionsOverride` size monitor in `@memberjunction/ng-dashboards`, and `IT157` (`COS9–COS12`) integration checks.

- e6b15b9: Harden Chief of Staff security, governance, email ingestion, agent channels, wake policy enforcement, and briefing resilience:
  - **Chief of Staff skill governance & SQL isolation (`@memberjunction/standards`, Chief of Staff metadata)**: Switched Chief of Staff `AcceptsSkills` from `All` to `Limited`, explicitly granted safe core skills (`Web Research`, `Data Visualization`, `Document Builder`) while excluding `Data Analysis & Queries`, and attached `Query Builder` as an explicit sub-agent bounded by the user's policy ceiling. Extended the `agent-skill-governance` repo standard to flag non-allow-listed agents setting `AcceptsSkills: 'All'` (or explicitly granting an SQL-bundling skill) when an active skill bundles `Run Ad-hoc Query`.
  - **Server-verified approval & rhythm validation (`@memberjunction/core-actions`)**: Added `VerifyApprovedAgentRequest` and `VerifyActiveRhythmTemplate` helpers; hardened `ScheduleNextAgentWakeAction`, `EnableAgentRhythmAction`, and `SendInterAgentRequestAction` so agent-context execution rejects self-attested `ConfirmedByUser = true` and unverified/inactive/wrong-agent `RhythmTemplateID` values, requiring a server-verified `Approved` `MJ: AI Agent Requests` row (`ConfirmedApprovalRequestID`). Direct human/UI calls continue to work without requiring an approval request.
  - **MS Graph & Gmail inbound mailbox ingestion + durable dedup (`@memberjunction/messaging-adapters`)**: Added `CommunicationProviderInboundMailboxFetcher` (supporting Microsoft Graph and Gmail via `CommunicationEngine`) and `InMemoryInboundMailboxFetcher`, auto-registered when `PollIntervalMs > 0`. Added native `POST <root>/inbound/msgraph` (including `validationToken` handshake) and `POST <root>/inbound/gmail` (Pub/Sub base64 payload) webhook normalizers and routes on `EmailUtilityMailboxExtension`. Added durable DB-backed deduplication in `InboundUtilityMailboxIngestionService` via `MJ: User Settings` under the System User so deduplication survives restarts and multi-instance concurrency.
  - **Human replies in Agent Channels wake peer agents (`@memberjunction/core-entities-server`, `@memberjunction/ai-agents`, `@memberjunction/ng-dashboards`)**: Added a decoupled `GetGlobalObjectStore()` hook (`RegisterAgentChannelHumanPostWakeHandler`) invoked by `AgentChannelConversationDriver.HandleHumanMessagePosted` and registered by `AgentWakeTriggerService`, ensuring human replies reopen paused channels and wake peer participant agents. Updated `ChiefOfStaffAgentChannelsComponent` to show clear resumed/notified confirmation banners.
  - **Active policy enforcement for workstream wakes (`@memberjunction/ai-agents`)**: Updated `AgentWakeTriggerService.TriggerWakeForWorkstream` to require an `Active` `MJ: AI Agent User Policies` row for `(AgentID, UserID)`, cleanly suppressing wakes (`POLICY_DENIED`) for users who have not onboarded.
  - **Briefing timeout/truncation & rhythm staggering (`@memberjunction/core-actions`, Chief of Staff metadata)**: Added per-contributor timeout (`ContributorTimeoutMs`, default 10s) and serialized payload truncation (`MaxContributorChars`, default 32,768 chars) to `AssembleMyBriefingAction`, and staggered the `Daily Calendar Guard & Conflict Check` rhythm template to `15 7 * * 1-5`.

- 17406fc: Epic 4a Slice 2: add `Growth Coach` (`RequestedOnly`) core skill, biweekly `High`-tier `growth-coaching` rhythm template, bounded multi-source retrieval with budget/period deduplication writing private `ParentID` coaching side conversations, and conditional `Team` section in Chief of Staff briefings for managers with direct reports.
- 9499d4b: Lists made in a conversation now keep themselves current.
  - `ListOperations.MaterializeFromQuery` creates a list from a saved query's rows, linked to the query with its parameters, key column, refresh mode and current fingerprint; `CreateListFromRecords` creates a list with no source.
  - `ListFromQuery` (shared by the action and the mutation) links a list to a saved query, or saves SQL written in a conversation as a Pending query in the user's own "User Lists" query category and links the list to it. When the user can't save queries, the list is still made and says why it won't refresh. When no list comes of a query just saved, the query is deleted. `UserListQueries` does the saving, without embeddings.
  - Saved-query discoverability follows status: Approved queries are canon, Pending ones are drafts that still run (so a list refreshes from one) but are not offered on shared surfaces. The Query Builder's `ALL_QUERIES` data source is now Approved only and no longer retrieves SQL, and `#query` mentions offer Approved queries only. This is a discovery boundary, not access control: every run is still bounded by the user's entity permissions and field-level security.
  - New action **Create List From Query**, added to the Lists & Audiences skill with instructions on when to offer a list and what to ask. SQL gets the same checks as Run Ad-hoc Query; those checks now live in a shared `CheckAdhocSQL`.
  - New GraphQL mutation `CreateListFromQuery` (client: `GraphQLListsClient.CreateListFromQuery`), with the ExecuteAdhocQuery checks for SQL.
  - The Data artifact has a **Save as List** button, offered when the result's rows are records.
  - The list form's source badge reads "Definition unchanged" (it said "Matches approved version", which read as the query's own approval when the query is Pending).
  - New "User Lists" query category in core metadata.
  - Integration bundle IT179 (`list-from-query`).

- a5dbc84: Add DefaultAgentConfigurationID on MJ: AI Agent Rhythm Templates and AgentConfigurationID on MJ: User Routines to assign default model tiers (Draft/Fast, Standard, High/High Power) per rhythm, seed routines from their template defaults, and pass resolved configuration overrides into agent wake runs.
- 9fa004a: Enforce fail-closed Active coordination policy wake gating via batched Simple RunView lookups across all event-driven and scheduled wake paths, coalesce per-(UserID, ApplicationID) event wakes into single bounded wake keys within configurable coalescing windows, and add an AIDP server startup/deployment guard watermark preventing spurious startup or retroactive wakes while preserving recovery of pre-existing pending routines.

### Patch Changes

- ea470d1: The Agent Channel actions (open, post, read) now fail with `Entity <name> not found in metadata or could not be created` when they cannot create an `MJ: Agent Channels`, `MJ: Agent Channel Participants` or `MJ: Conversation Details` object, for example on a database whose migration for it has not run. Before, `GetEntityObject` logged that and returned null, and the action failed with "Cannot read properties of null (reading 'NewRecord')", which hid the cause.
- 4d51997: Add personal and shared AI Agent instances via multi-level prototype inheritance (`AIAgent.BaseAgentID`, `MaxDepth = 5`), `InstantiationMode` (`None | Optional | Required`), `AdditionalInstructions`, exclusive `IsPrimaryInstance` sibling sync, 2x2 RBAC with SQL Row-Level Security (`UserAccessibleAIAgents`), ancestor policy/limit ceiling intersection, unified text + Realtime voice personas with audience-aware tone framing, `Manage My Agent Instance` action, `LocalJsonCommunicationProvider` for local JSON-backed Email & Calendar testing, Frecency + FK-style Smart `@Mention` autocomplete, per-user Default Chat Agent (`chat.defaultAgentId`), and the unified **My Agents** Explorer application (`Overview`, `Agents`, `Agent Channels`).
- dfc0449: Add strongly-typed 5-tier `LimitsConfigResolver` with approved backstop defaults (`DEFAULT_MJ_LIMITS_CONFIG` / `CODE_FALLBACK_LIMITS`) in `@memberjunction/core`, migrate `RunawayGuard`, `ResourceGuard`, and `Tuning` work bounds across AI/TaskGraph/Actions/Bridge/Server to resolve through `LimitsConfigResolver.Instance`, commit the categorized `docs/limits-sweep-inventory.csv` sweep inventory, and enforce the `limits-literals` CI/Standards guard.
- 346795c: Tests only: widen tight wall-clock ceilings added since v6.3.0-edge.1 so the publish gate's single shared runner doesn't flake. Pathological-input checks get 2 s; the fast-judge early-return and microtask coalescing checks stay below the timings they prove (500 ms).
- c63e493: Optimize search, agent, and prompt hot paths and harden multi-tenant RunView deduplication:
  - Partition `ProviderBase` RunView in-flight deduplication and linger cache keys by `contextUser` per-request isolation state (`TenantContext`, `MagicLinkScope`, `APIKeyActingContext`, `APIKeyRowFilters`, `WidgetGuestContext`, `AnonymousVisitorID`, and `IsMagicLinkAnonymous` roles) via an overridable `ComputeRunViewDedupContextScope(contextUser)` hook, preserving case sensitivity for non-UUID tenant IDs and bypassing dedup when unknown nested `TenantContext` object shapes are present.
  - Add bounded 30s user-scoped LRU metadata caches (`UserScopedCacheKey`, max 100 entries) for `MJ: Vector Indexes` and `MJ: Vector Databases` plus non-colocated `VectorDBBase` client pooling in `VectorSearchProvider` with entity-mutation invalidation.
  - Add `SearchParams.SkipNameEnrichment` and skip tag hydration in `FullTextSearchProvider` when no tag filter is active.
  - Combine lane `ExtraFilter` and reader RLS into a single-pass `RunView` in `SearchEngine` using a non-serializable Symbol verification stamp while preserving `VerifyOriginRecords`, FLS projection, and per-reader audience isolation.
  - Resolve Agent and Skill principals from `AIEngine.Instance` before falling back to `GetEntityObject.Load` in `ScopedSearchAction`.
  - Coalesce and background intermediate `ConversationDetail.Save()` progress writes in `AgentRunner.RunAgentInConversation`, pass explicit `inputArtifacts: []` from `BaseAgent` sub-agent delegation to skip redundant `hydrateConversationArtifacts` scans without affecting realtime delegation, and defer `'System Only'` internal payload-only artifact persistence off the reply critical path when no `artifactDirective` is present (leaving `artifactInfo` undefined so no client artifact notification fires for internal payload state).
  - Inherit `modelSelectionPrompt.ModelSpecificResponseFormat` in `AIPromptRunner` when `effectiveResponseFormat` is active and the executing prompt leaves `ModelSpecificResponseFormat` unset.
- d498eb9: Security hardening across MCP Server, MJServer resolvers/dev-auth, eSignature webhooks, CoreActions, API keys, and Docker configurations.
  - MCP Server: auth mode `none` is refused when `NODE_ENV=production` and binds strictly to `127.0.0.1` otherwise; session IDs are logged as truncated prefixes; API keys in URL query parameters log a warning and are ignored; API-key scope lookup escapes `apiKeyId` and passes `systemUser` as `contextUser`; OAuth `user_not_found` / `user_inactive` resolutions return a generic 403 `Access denied` without echoing the probed email.
  - MJServer: `CheckEntityPermissionsSystemUser` is gated with `@RequireSystemUser()`; `UserFavoriteResolver` verifies that the requested `UserID` matches the caller (system user excepted); `SqlLoggingConfigResolver` rejects `fileName`s containing path separators or `..` and validates containment with `path.relative`; `localDevAuth` trusts Docker bridge source IPs only when `MJ_DEV_AUTH_ALLOW_DOCKER_BRIDGE=true` is explicitly set (never inferred from `/.dockerenv`).
  - eSignature: webhooks where `VerifyWebhookSignature === 'NotConfigured'` are refused by default unless `MJ_ESIGNATURE_ALLOW_UNVERIFIED_WEBHOOKS=true` is explicitly enabled.
  - CoreActions & APIKeys: `URLLinkValidatorAction.checkSSL` routes through `SafeFetch` for SSRF protection on redirects; `APIKeyEngine` escapes `apiKey.UserID` in its `RunView` filter.
  - Angular AI Test Harness: `RenderMarkdown` restricts anchor emission to `http:`, `https:`, and `mailto:` URLs with `rel="noopener noreferrer"` before `bypassSecurityTrustHtml`.
  - Docker: MJAPI image no longer bakes `root:Docker!` into image layers (set at container startup only when `WEBSITE_INSTANCE_ID` starts Azure App Service `sshd`); regression compose binds test SQL Server port `11433` to `127.0.0.1`.

- 447f7fa: Security hardening sweep: Data Mapper refuses templates that reach JavaScript internals (SSTI defense) and drops nunjucks function globals; HTTP Request action strips credential headers on cross-origin redirects; /media serves only passive content types inline (attachment otherwise) and adds Referrer-Policy: no-referrer; /media/upload-stage verifies the upload token before buffering the request body; REST transport now enforces API-key scopes (entity:create/update/delete, view:run, view:batch) like GraphQL, including on the entity list route; multi-tenancy header mode rejects requests that omit the tenant header instead of degrading to an unscoped session (admin roles and the system user exempt); MCP server stops accepting API keys from query strings and compares the system key in constant time; CSV export neutralizes leading formula characters in text cells (signed numbers stay as they are); user-search terms refuse structural SQL characters when a UserSearchParamFormatAPI format splices the term outside a string literal.
- 93dbc99: Implement Sub-Epic S3 runtime and configuration seams (zero SQL migrations): add structural `ScopeCommonReach` Audience mode for O(1) start without reader-list enumeration (`@memberjunction/ai-core-plus`, `@memberjunction/ai-agents`, `@memberjunction/actions-base`, `@memberjunction/actions`), enforce and document invite-only external `userHandling` safeguards (`@memberjunction/server`), carry originating scope attribution on `SearchResultItem` across RRF fusion and deduplication (`@memberjunction/search-engine`, `@memberjunction/ai-agents`), and add deterministic query unquoting/normalization in the Scoped Search action (`@memberjunction/core-actions`).
- Updated dependencies [4d51997]
- Updated dependencies [c6b3913]
- Updated dependencies [f41ea95]
- Updated dependencies [0360f3f]
- Updated dependencies [3c70bf7]
- Updated dependencies [2f41586]
- Updated dependencies [061fa06]
- Updated dependencies [03e803d]
- Updated dependencies [30460b0]
- Updated dependencies [4fe5106]
- Updated dependencies [2463948]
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
- Updated dependencies [17406fc]
- Updated dependencies [c799eea]
- Updated dependencies [a1ed57b]
- Updated dependencies [d6c032f]
- Updated dependencies [7df9dfd]
- Updated dependencies [4feb8ad]
- Updated dependencies [d7a630c]
- Updated dependencies [31f66b3]
- Updated dependencies [f3e942f]
- Updated dependencies [59afb5f]
- Updated dependencies [b428089]
- Updated dependencies [3b2cd33]
- Updated dependencies [9499d4b]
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
- Updated dependencies [d498eb9]
- Updated dependencies [447f7fa]
- Updated dependencies [96bf010]
- Updated dependencies [b7ee801]
- Updated dependencies [93dbc99]
- Updated dependencies [193d979]
- Updated dependencies [49a5866]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
- Updated dependencies [9fa004a]
  - @memberjunction/ai-agents@6.3.0-edge.2
  - @memberjunction/ai-core-plus@6.3.0-edge.2
  - @memberjunction/ai-engine-base@6.3.0-edge.2
  - @memberjunction/aiengine@6.3.0-edge.2
  - @memberjunction/communication-engine@6.3.0-edge.2
  - @memberjunction/core-entities@6.3.0-edge.2
  - @memberjunction/core-entities-server@6.3.0-edge.2
  - @memberjunction/core@6.3.0-edge.2
  - @memberjunction/ai@6.3.0-edge.2
  - @memberjunction/communication-types@6.3.0-edge.2
  - @memberjunction/ai-agent-manager@6.3.0-edge.2
  - @memberjunction/lists@6.3.0-edge.2
  - @memberjunction/actions@6.3.0-edge.2
  - @memberjunction/generic-database-provider@6.3.0-edge.2
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.2
  - @memberjunction/integration-engine@6.3.0-edge.2
  - @memberjunction/react-linter@6.3.0-edge.2
  - @memberjunction/lists-base@6.3.0-edge.2
  - @memberjunction/ai-prompts@6.3.0-edge.2
  - @memberjunction/global@6.3.0-edge.2
  - @memberjunction/ai-vector-sync@6.3.0-edge.2
  - @memberjunction/search-engine@6.3.0-edge.2
  - @memberjunction/record-set-processor@6.3.0-edge.2
  - @memberjunction/record-set-processor-base@6.3.0-edge.2
  - @memberjunction/sql-dialect@6.3.0-edge.2
  - @memberjunction/esignature@6.3.0-edge.2
  - @memberjunction/export-engine@6.3.0-edge.2
  - @memberjunction/actions-base@6.3.0-edge.2
  - @memberjunction/clustering-engine@6.3.0-edge.2
  - @memberjunction/content-autotagging@6.3.0-edge.2
  - @memberjunction/ai-mcp-client@6.3.0-edge.2
  - @memberjunction/credentials@6.3.0-edge.2
  - @memberjunction/external-change-detection@6.3.0-edge.2
  - @memberjunction/storage@6.3.0-edge.2
  - @memberjunction/record-cloning@6.3.0-edge.2
  - @memberjunction/web-search-engine@6.3.0-edge.2
  - @memberjunction/geo-core@6.3.0-edge.2
  - @memberjunction/code-execution@6.3.0-edge.2
  - @memberjunction/interactive-component-types@6.3.0-edge.2
  - @memberjunction/record-cloning-base@6.3.0-edge.2
  - @memberjunction/ai-betty-bot@6.3.0-edge.2
  - @memberjunction/ai-diagrams@6.3.0-edge.2
  - @memberjunction/document-parsing@6.3.0-edge.2
  - @memberjunction/network-utils@6.3.0-edge.2

## 6.3.0-edge.1

### Minor Changes

- 44b885a: Harden governed artifacts, live collaboration, public guest sharing, and agent artifact tools (`NW-1` through `NW-6` plus adversarial security & correctness fixes):
  - **Server & Database Read/Write Security**: Register `PostRunView`-protected artifact, collection, and anchored conversation entities at module load (`MJCoreEntitiesServer`, `MJServer`) and in `agent-data-policy-guard`; fail closed on non-system SQL `Aggregates` and smart-cache/differential/fast-path bypasses in `MJCore` (`ProviderBase`) & `GenericDatabaseProvider`; harden `MJCollectionEntityServer` reparenting (`CanDelete` + `oldParentId`/`newParentId` `CanEdit`), collection ancestry cascading, grantee self-delete ("Leave shared item"), owner-scoped `ListArtifactGuestShareLinks` query (with `artifact:read` API key scope enforcement), and `RealtimeClientSessionResolver` `AuthorizeSessionAccess` magic-link IDOR enforcement.
  - **Public Guest Sharing & Viewer Sandboxing (`NW-1`)**: Add `MJArtifactGuestShareLink` migration (`V202611161958`) binding Frozen `ArtifactVersion` records to native anonymous `resource-share` `MagicLinkInvite` records (`MagicLinkService`, `POST /magic-link/redeem`, RS256 JWKS `#token=` + `ResolveGuestArtifactSnapshot`, with dormant `PublicLink` marked `@deprecated` via metadata), fail-closed HMAC frozen snapshot verification (`SnapshotVerified === true` required for `.pptx` export), `ComponentArtifactViewerPlugin` server + client fail-closed gates in `GuestSnapshotMode`, dual-field `EmbeddedArtifacts` inspection/scrubbing, nonce-scoped `PrintHtmlInSandboxedIframe` (`allow-modals allow-scripts` without `allow-same-origin`), raster image/whiteboard sandboxed print, URL scheme validation in `LibraryRemoteDrivePane`, and `[GuestSnapshotMode]` offline viewer isolation across Docs, Slides, and Sheets.
  - **Agent Artifact Tools (`create_artifact` `InitialOperations` & `NW-3`–`NW-6`)**: Forward and atomically execute `initialOperations` / `InitialOperations` in `ArtifactToolManager.handleCreateArtifactTool` (both persisted and in-memory modes); enforce `ValidateEmbeddedArtifactAccess` when accepting document suggestions; wire production `RegisterServerArtifactFileBytesLoader` / `RegisterClientArtifactFileBytesLoader` and preserve `File`-mode `.xlsx` configuration metadata across suggestion/comment edits; enforce most-restrictive `ProtectedRanges` evaluation; and fix `NW-3` suggestion anchors/tabs and `NW-6` viewer initialization races (`ViewMode`, `NavigationAnchor`, Whiteboard selection/navigation).
  - **CI, Standards, Documentation & Test Coverage**: Resolve all `check:guards`, `check:standards`, `check:dynamic-replace`, `check:codegen-tail`, `check:esm`, and `mj sync validate` checks; sync Docs/Slides/Sheets tool counts (`26 / 29 / 47`); and expand unit, HappyDOM, and live integration (`IT170`, `IT171`) coverage.

- a9e640a: Lists: refresh from a saved view or query, safely and on a schedule.
  - Queries and User Views store a `DefinitionFingerprint` on every save. A list stores the fingerprint of the source it was linked against (`SourceFingerprint`); a refresh whose source changed since then applies nothing, returns `SOURCE_CHANGED` and pauses the list's routine until the owner approves the change (`ApproveListSource`). Approving, and linking a source, fill the list straight away.
  - A list can refresh from a saved query (`SourceQueryID`, `SourceQueryParameters`, `SourceQueryKeyField`).
  - "Refresh automatically" (`List.AutoRefresh`) creates a User Routine that runs "Refresh List From Source" on the Lists app's default schedule (application settings `Lists.Refresh.DefaultCron` and `Lists.Refresh.DefaultTimezone`). Only the list's owner can link a source or turn it on.
  - `RefreshFromSource` (and so linking, approving and scheduled refreshes) no longer signs a delta token, so it works on a server without `MJ_LIST_DELTA_SECRET`; previews and `ApplyDelta` still need the secret.
  - New list operations `PreviewRefreshFromSource` / `ApplyRefreshPreview` (GraphQL `PreviewListRefresh` / `ApplyListRefresh`) preview a refresh from any source before applying it. Each refresh that changes a list writes a "List Refreshed" audit row; source changes and approvals write their own.
  - The List form gains a Source & refresh card, a source-change review with a SQL or filter diff from Record Changes, a link-source dialog and a Refresh history section. The Lists app gains refresh status on the browse page and a Refreshes page.
  - New deterministic integration test IT175 (`list-refresh` bundle, LR1–LR7) covers the fingerprint stamp, fill on link, the routine's lifecycle, a stopped refresh on a changed source, and approval.

- cdcbfd1: Unify governed artifact tools and real-time collaborative workspaces across agents and Explorer viewers:
  - Add governed artifact CoreActions and realtime channel / client-tool integrations (`ArtifactWorkspaceChannel`, live Explorer workspace actions, and realtime delegation routing) alongside updated Sage, Query Builder, and Loop agent prompts.
  - Add multi-agent live collaboration presence indicators and cursor/region overlays across Markdown, Slide Deck, Whiteboard, and Spreadsheet viewers plus server Yjs relay awareness (`ArtifactCollaborationServer`).
  - Resolve session-scoped alpha short IDs (e.g. `"D"`) to canonical `MJ: Artifacts` UUIDs in `ResolveEmbeddedArtifactId` and across `ArtifactToolManager`, `DocumentToolLibrary`, `SlideDeckToolLibrary`, and `SpreadsheetToolLibrary`, with frontend UUID guards before SQL `RunView` lookups.
  - Add on-sheet floating charts (`Placement: 'sheet' | 'dock'`), drag/resize handles, comma-separated non-contiguous chart ranges and row/column orientation controls, a full Chart & Range Properties editor modal, and persisted horizontal chart-pane splitter height (`WorkbookSpec.PreferredObjectsPaneHeightPx`) synced across Yjs CRDT, XLSX metadata, and server room checkpoints.
  - Add shared `<mj-context-menu>` overlay component and Docs/Slides/Sheets context-menu helpers with full keyboard navigation, viewport clamping, and mobile long-press support.
  - Fix Explorer conversation chat change-detection (`NG0100`), suppress redundant `"Open Document"` action chips when an artifact is already opened inline, and prevent duplicate prompt emissions.

### Patch Changes

- 49731ee: Actions run outside an agent run now carry that run's scope (#5624): realtime direct tools and delegated target-agent runs get the session's server-built scope (an unscoped run's when it has none), and Test Runtime Action passes its caller's `RunScope` and `Audience` to the action under test. A nested Scoped Search then refuses a tenant or skill the run does not carry.
- f064047: Support `model` and `effort` in `HarnessAgentBase` `TypeConfiguration` (with fallback from `AIPromptParams.effortLevel` / `AIPrompt.EffortLevel`), persist `EffortLevel` and accurate `configuredModel` attribution, forward `SetEffort(...)` to `AntigravityCliAdapter` and `AntigravityCloudAdapter`, add `Gemini 4 Hydrogen (Medium)` and `Gemini 4 Hydrogen (High)` to the AI model catalog with proper rank calibration and cost metadata, and point `Google Antigravity (CLI)` and `(Cloud)` at `Gemini 4 Hydrogen (High)`. Also add Git Blob API (`> 1 MiB`) and PR file pagination support in `GitHubRestClient`.
- f53f828: Saved-query metadata is no longer loaded into the metadata object by default. Providers skip the query items of the `MJ_Metadata` dataset (no SQL runs for them, and their status stays constant), so saving a query no longer refreshes metadata on every server and client. The deprecated `Queries`, `QueryFields`, `QueryCategories`, `QueryPermissions`, `QueryEntities`, `QueryParameters`, `QueryDependencies`, `SQLDialects` and `QuerySQLs` getters return empty arrays and log one warning; set `LoadQueryMetadata: true` on the provider configuration (`databaseSettings.loadQueryMetadata` on MJAPI) to restore them until 7.0. Use the same setting on every server that shares a metadata cache. Every MJ consumer of those getters now reads `QueryEngine`.

  The typed-query API (`DefineTypedQuery`, `TypedQuery`, `ComputeTypedQuerySignature`, `SetTypedQueryDriftMode`, …) moved from `@memberjunction/core` to `@memberjunction/core-entities`, and signature drift is checked against `QueryEngine`. Projects that generated typed queries for their own schema on a 6.3.0 edge build must re-run CodeGen, which now emits the new import.

  The server's metadata build no longer edits the `MJ_Metadata` dataset rows it reads: it assembles from copies, and the dataset cache freezes those rows like every other dataset's. The edited rows were being served to every client, so each cold boot downloaded every entity's fields, permissions and relationships twice (43 MB instead of 23 MB raw on a 455-entity schema). With a Redis cache configured, the two-tier cache froze those rows before the build edited them, so the server started with no metadata.

- 346a8d6: Content parsers read their input in linear time (CodeQL js/polynomial-redos, part of #5571). SKILL.md frontmatter, pipeline `{{ }}` templates, ContextCrush signature and whitespace passes, sentence and cell-range parsing, Loop templates, RSS/Atom item and permalink-guid extraction, vector template fields, Component Studio headings, realtime transcript markdown, whiteboard markdown export, SVG detection, React runtime error context and rgb() parsing, and connection-string redaction no longer use regexes that take quadratic time on crafted input. Results for well-formed input are unchanged.
- 2b4969f: Replace backtracking regexes (CodeQL `js/polynomial-redos`) with linear scans: new `TrimTrailingChars`, `TrimLeadingChars`, `TrimChars` and `IsEmailShaped` helpers in `@memberjunction/global`, used for URL, path and base64 trims and email-shape checks, plus index scans for Markdown fences and Slack link conversion. Results are unchanged for every input.
- 31c2439: The Web Page Content action no longer blocks the server while it converts a page. HTML-to-Markdown/text conversion (jsdom + turndown) and PDF text extraction (pdf-parse) now run on a worker thread, so a large page no longer holds every HTTP request and WebSocket on the process (MJ #5510); on an 870KB page the worst `/healthcheck` wait dropped from about 0.6s to 15ms. The output is unchanged. If the worker cannot start or keeps crashing, conversion runs in-process as before; set `MJ_WEB_CONTENT_IN_PROCESS=true` to force that. Also fixes PDF extraction that failed with "bad XRef entry" or "Command token too long" for some PDFs, depending on their size and the Node version: the bytes now reach pdf-parse as a plain `Uint8Array`, the one input shape its bundled pdf.js 1.10 reads correctly everywhere.
- Updated dependencies [13a71da]
- Updated dependencies [d4350c0]
- Updated dependencies [1be3915]
- Updated dependencies [ae69eec]
- Updated dependencies [2b07be4]
- Updated dependencies [019fd49]
- Updated dependencies [8e41e43]
- Updated dependencies [1618217]
- Updated dependencies [a1d83dc]
- Updated dependencies [367a259]
- Updated dependencies [49731ee]
- Updated dependencies [b5c4a3c]
- Updated dependencies [11f5574]
- Updated dependencies [2f64a46]
- Updated dependencies [e5a392f]
- Updated dependencies [5c0fba9]
- Updated dependencies [2d938cf]
- Updated dependencies [a1c367b]
- Updated dependencies [2006748]
- Updated dependencies [7a3333e]
- Updated dependencies [0f4d357]
- Updated dependencies [1351528]
- Updated dependencies [236ecf3]
- Updated dependencies [3abebb3]
- Updated dependencies [b076358]
- Updated dependencies [4ba5642]
- Updated dependencies [44b885a]
- Updated dependencies [e768fd4]
- Updated dependencies [e912249]
- Updated dependencies [804537f]
- Updated dependencies [acd082e]
- Updated dependencies [e73f729]
- Updated dependencies [8c2b0d0]
- Updated dependencies [8c2b0d0]
- Updated dependencies [7b84db6]
- Updated dependencies [8c2b0d0]
- Updated dependencies [c5a5197]
- Updated dependencies [8c2b0d0]
- Updated dependencies [0fdcb51]
- Updated dependencies [880a114]
- Updated dependencies [fa811cc]
- Updated dependencies [c75494d]
- Updated dependencies [bc39181]
- Updated dependencies [09cdf29]
- Updated dependencies [c67470e]
- Updated dependencies [16a66fc]
- Updated dependencies [1f24d8a]
- Updated dependencies [c51c6f3]
- Updated dependencies [35bffba]
- Updated dependencies [86326f2]
- Updated dependencies [a9e640a]
- Updated dependencies [4761d50]
- Updated dependencies [46173bd]
- Updated dependencies [31c2439]
- Updated dependencies [9d82caa]
- Updated dependencies [4262206]
- Updated dependencies [0aff9f9]
- Updated dependencies [0fcfce3]
- Updated dependencies [f53f828]
- Updated dependencies [be80954]
- Updated dependencies [12ac0f8]
- Updated dependencies [eb27e92]
- Updated dependencies [cd8e5e5]
- Updated dependencies [346a8d6]
- Updated dependencies [2b4969f]
- Updated dependencies [dc30912]
- Updated dependencies [116cb9a]
- Updated dependencies [1864853]
- Updated dependencies [d1bf1c9]
- Updated dependencies [c17c7be]
- Updated dependencies [442014c]
- Updated dependencies [0af123e]
- Updated dependencies [cdcbfd1]
- Updated dependencies [05100bd]
- Updated dependencies [fff3a52]
- Updated dependencies [f5ccd44]
- Updated dependencies [38ca94f]
- Updated dependencies [6ea73e6]
- Updated dependencies [4f15ace]
- Updated dependencies [7ad8b8a]
- Updated dependencies [9066253]
- Updated dependencies [e781aec]
- Updated dependencies [1197598]
- Updated dependencies [ce32cbf]
- Updated dependencies [64cc6f4]
- Updated dependencies [7747b73]
- Updated dependencies [3e9d745]
- Updated dependencies [31c2439]
- Updated dependencies [687393c]
  - @memberjunction/actions-base@6.3.0-edge.1
  - @memberjunction/actions@6.3.0-edge.1
  - @memberjunction/communication-types@6.3.0-edge.1
  - @memberjunction/core-entities-server@6.3.0-edge.1
  - @memberjunction/storage@6.3.0-edge.1
  - @memberjunction/ai-core-plus@6.3.0-edge.1
  - @memberjunction/ai-agents@6.3.0-edge.1
  - @memberjunction/core@6.3.0-edge.1
  - @memberjunction/integration-engine@6.3.0-edge.1
  - @memberjunction/core-entities@6.3.0-edge.1
  - @memberjunction/ai-prompts@6.3.0-edge.1
  - @memberjunction/ai-agent-manager@6.3.0-edge.1
  - @memberjunction/global@6.3.0-edge.1
  - @memberjunction/ai@6.3.0-edge.1
  - @memberjunction/ai-engine-base@6.3.0-edge.1
  - @memberjunction/ai-vector-sync@6.3.0-edge.1
  - @memberjunction/search-engine@6.3.0-edge.1
  - @memberjunction/generic-database-provider@6.3.0-edge.1
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.1
  - @memberjunction/content-autotagging@6.3.0-edge.1
  - @memberjunction/record-set-processor-base@6.3.0-edge.1
  - @memberjunction/record-set-processor@6.3.0-edge.1
  - @memberjunction/credentials@6.3.0-edge.1
  - @memberjunction/aiengine@6.3.0-edge.1
  - @memberjunction/interactive-component-types@6.3.0-edge.1
  - @memberjunction/react-linter@6.3.0-edge.1
  - @memberjunction/lists-base@6.3.0-edge.1
  - @memberjunction/lists@6.3.0-edge.1
  - @memberjunction/export-engine@6.3.0-edge.1
  - @memberjunction/document-parsing@6.3.0-edge.1
  - @memberjunction/communication-engine@6.3.0-edge.1
  - @memberjunction/esignature@6.3.0-edge.1
  - @memberjunction/clustering-engine@6.3.0-edge.1
  - @memberjunction/ai-mcp-client@6.3.0-edge.1
  - @memberjunction/code-execution@6.3.0-edge.1
  - @memberjunction/external-change-detection@6.3.0-edge.1
  - @memberjunction/record-cloning-base@6.3.0-edge.1
  - @memberjunction/record-cloning@6.3.0-edge.1
  - @memberjunction/web-search-engine@6.3.0-edge.1
  - @memberjunction/geo-core@6.3.0-edge.1
  - @memberjunction/ai-betty-bot@6.3.0-edge.1
  - @memberjunction/sql-dialect@6.3.0-edge.1
  - @memberjunction/ai-diagrams@6.3.0-edge.1
  - @memberjunction/network-utils@6.3.0-edge.1

## 6.3.0-edge.0

### Minor Changes

- 18bb8fa: Add Work Bus & Software Factory MJ Core layers: generalized always-on agent policies, inter-agent requests, and coalesced workstream wake scheduling (`TriggerWakeForWorkstream` + `Trigger Agent Wake`), action-level RLS/FLS enforcement, declarative `SubtypeSelector` extensions (`AutoEnsureOnSave`, `OnSubtypeChange: 'Refuse' | 'Replace'`, `Driver`, `UIDriver`, `FoldIntoForm`, `EntitySubtypeDriverBase`, `<mj-folded-subtype-section>`), `MJ: Conversation Types`, `MJ: Comments` (IS-A `Conversation`), `MJ: Comment Types`, and `MJ: Field Suggestions` (IS-A `Comment`) with server-side accept/reject/supersede drivers, `PostSave` hooks, RLS/FLS anchored-view filtering, and generated-form Notes & Suggestions UI.
- 3f95ef5: Add first-class GitHub integration across Actions, AgentHarness CLI sandboxes, MCPClient, and Credentials, along with large-scale AI Skill semantic discovery and hybrid catalog prioritization:
  - **GitHub Credential Types & Resolver (`@memberjunction/credentials`, `@memberjunction/core-actions`)**:
    - Add `GitHub App` (`GitHubAppCredentialValues`) and `GitHub Personal Access Token` (`GitHubPATCredentialValues`) credential schemas and TypeScript interfaces.
    - Add `GitHubCredentialResolver`, `GitHubAppAuth` (zero-dependency RS256 JWT signing and repo-scoped installation token exchange), and resilient `GitHubClient` with retry/backoff, repository allowlists, protected-branch enforcement, and App-Token-Never-Merges guardrails.
    - Support 4-tier credential resolution: explicit `CredentialID`/`CredentialName`, per-user 3LO OAuth (`UserOAuth3LO:GitHub:<userId>` when `UseUserDelegatedAuth=true`), default `GitHub App` / `GitHub Personal Access Token` credential, and environment variable fallback.
  - **14 Native GitHub Actions & Portable Skill (`@memberjunction/core-actions`, `metadata/`)**:
    - Add 6 read-only discovery actions (`GitHub: Get Repository Context`, `GitHub: Search Code`, `GitHub: Read File Content`, `GitHub: List Issues and PRs`, `GitHub: Get Issue or PR Details`, `GitHub: Get Workflow Runs and Logs`) and 8 governed write actions (`GitHub: Create or Update Issue`, `GitHub: Add Issue or PR Comment`, `GitHub: Commit Files and Create PR`, `GitHub: Commit Files to Branch`, `GitHub: Submit PR Review`, `GitHub: Merge Pull Request`, `GitHub: Trigger Workflow Dispatch`, `GitHub: Re-run Failed Workflow`).
    - Seed the `GitHub Engineering & Repository Steward` skill (`MJ: AI Skills`) and grant read-only GitHub discovery actions to `Research Agent`, `ActionSmith`, and `SkillSmith`.
  - **Agent Harness CLI & MCP GitHub Auth (`@memberjunction/ai-agent-harness`, `@memberjunction/ai-mcp-client`)**:
    - Add `HarnessCredentialResolver` routing sandbox credential lookups through `CredentialEngine.Instance.getCredential()` (preserving audit logs, `LastUsedAt`, and expiry checks), extracting scalar tokens from encrypted JSON values, minting short-lived installation tokens for `GitHub App` credentials without exposing private keys in containers, mirroring `GH_TOKEN`/`GITHUB_TOKEN`, and enforcing per-user 3LO isolation (`GH_TOKEN_USER_3LO`) with `GIT_AUTHOR_*`/`GIT_COMMITTER_*` attribution.
    - Update `MCPClientManager` to mint short-lived installation tokens when an MCP server connection uses a `GitHub App` credential.
  - **AI Skill Semantic Discovery & Hybrid Prioritization (`@memberjunction/core-actions`, `@memberjunction/ai-agents`, `metadata/`)**:
    - Add the `"AI Skills Search"` `MJ: Entity Documents` Nunjucks template for vector indexing `MJ: AI Skills`.
    - Add `Find Candidate Skills`, `Find Best Skill`, and `Get Skill Details` actions for hybrid vector + lexical skill discovery and progressive-disclosure inspection.
    - Add `maxSkillsInPrompt` and `maxSkillDecisionCandidates` to `LoopAgentPromptParams` and implement two-stage hybrid skill catalog narrowing (`RankSkillsByHybridRelevance` + `PreFilterSkillCandidatesForDecision` + `NarrowSkillsWithDecision`) combining query relevance (`0.55`), agent/global run-step usage frequency (`0.25`), and 7-day exponential recency decay (`0.20`), while pinning active/requested skills and surfacing discovery guidance in `BuildCatalogNarrowingNote`.

- 63636e0: Semantic graph runtime review fixes: every graph node is checked as the caller and every audience reader at the hop it is reached (row-level security applies; no Owner bypass), query permission uses `UserCanRun().canRun`, edge approval requires `Graph: Approve Edges` and fails closed, unknown or inactive graphs return nothing, `GraphEngine` loads lazily and caches stored edges for Preload graphs only, per-step reads are bounded and ordered, and the graph search lane ranks by hop-attenuated RRF. Ships the "MJ Canon" graph and its metadata providers, the `Graph: Approve Edges` authorization, the `Semantic Graph` search provider and the `Get Graph Context` action metadata, and registers the graph expansion service at MJAPI startup. The Content Pipeline Graph stage keeps auto-approving the Inferred edges its content source's GraphOverlay policy approves, through a server operation scope API callers cannot enter; every other edge that starts Approved, of any origin, requires `Graph: Approve Edges`. Graph seeds pass the same caller-and-audience check as expanded nodes; only Approved concepts seed or appear unless proposed content is asked for; node labels, edge text and concept matches use only fields every principal may read; editing, demoting or deleting an Approved edge needs the authorization and the review stamp is server-written; Preload graph edges load lazily and reload per graph.
- 31cc053: Add durable HITL feedback and agent tree budgets, `AgentContextAssembler`, `AgentStepDispatcher`, `DurableEntityA2ATaskStore`, `TaskSecurityEnvelope` least-privilege and taint enforcement, TaskGraph saga compensation with idempotent retries, `GraphEngine` and `CanonGraphEngine` semantic graph runtime with server entity validation, `GetGraphContextAction`, `GraphSearchProvider` RRF search lane, `graphExpand` pipeline stage, and Predictive Studio shadow scoring with PSI drift detection.

### Patch Changes

- 3c4de2b: Fix escaping order in string handling flagged by CodeQL: Google Drive queries escape backslashes before quotes, and folder lookups, file-type filters and provider-specific values are escaped too (a name with a quote no longer breaks the query), skill frontmatter and `WWW-Authenticate` descriptions escape backslashes, Component Studio emits valid accessors for non-identifier display fields and quotes field names as string literals, HTML entity decoders decode each entity once (`&amp;lt;` stays `&lt;`), the mobile HTML renderer drops out-of-range numeric entities instead of throwing, new-user domain patterns treat regex metacharacters literally, and two no-op replaces in the LinkedIn article action are removed.
- 5850233: Replace regex HTML/SVG sanitizing that CodeQL flagged as bypassable: `SVGUtils.SanitizeSVG` (and the deprecated `sanitizeSVG`, so every chart, diagram, network, word cloud, sketch, infographic, Mermaid and architecture action) now uses DOMPurify on jsdom, keeps `dominant-baseline`, `pointer-events` and caller-supplied ids, still empties external links, and throws if DOMPurify is unsupported; pan/zoom scripts are built from a new `GeneratePanZoomScriptBody` instead of stripping `<script>` tags from a string; `TextExtractor.ExtractFromHTML` removes script and style elements in one linear walk that also catches end tags with spaces or attributes; RSS and storage-search tag stripping loops to a fixed point.
- a0079ce: Check hosts by parsed hostname instead of substring, as CodeQL flagged: the Teams webhook action accepts only https URLs on `webhook.office.com` or its subdomains (a URL with that text in its path or query no longer passes), and Azure AD issuer, Azure SQL host and Azure Blob upload detection match the host name itself.
- 36ddd08: Define `ordered-list` decimal numbering in `RenderDocxFromSections`, add `FolderEditLabel` and cancelable `BeforeFolderEdit` / `AfterFolderEdit` outputs on `ConversationListComponent` (forwarded by `ConversationSidebarComponent`), and add cancelable `BeforeArtifactPanelOpen` / `AfterArtifactPanelOpen` outputs on `ConversationChatAreaComponent`.
- Updated dependencies [2cc0cb9]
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
- Updated dependencies [3c4de2b]
- Updated dependencies [5850233]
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
- Updated dependencies [3615622]
- Updated dependencies [4884a47]
- Updated dependencies [5c3d369]
- Updated dependencies [d466c22]
- Updated dependencies
- Updated dependencies [b2789ee]
- Updated dependencies [31cc053]
- Updated dependencies [d693139]
- Updated dependencies [2641e47]
- Updated dependencies [0693b9b]
- Updated dependencies [b332459]
- Updated dependencies [100b9c2]
- Updated dependencies [6bd8271]
- Updated dependencies [6c6f0dc]
- Updated dependencies [6fd9fb7]
- Updated dependencies [2aa1c10]
- Updated dependencies [8bd2fab]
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
- Updated dependencies [2b349b9]
- Updated dependencies [07b7840]
- Updated dependencies [d87bb40]
- Updated dependencies [c889b72]
  - @memberjunction/ai-agents@6.3.0-edge.0
  - @memberjunction/core@6.3.0-edge.0
  - @memberjunction/core-entities@6.3.0-edge.0
  - @memberjunction/global@6.3.0-edge.0
  - @memberjunction/generic-database-provider@6.3.0-edge.0
  - @memberjunction/storage@6.3.0-edge.0
  - @memberjunction/search-engine@6.3.0-edge.0
  - @memberjunction/aiengine@6.3.0-edge.0
  - @memberjunction/record-cloning-base@6.3.0-edge.0
  - @memberjunction/record-cloning@6.3.0-edge.0
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.0
  - @memberjunction/core-entities-server@6.3.0-edge.0
  - @memberjunction/actions@6.3.0-edge.0
  - @memberjunction/ai-mcp-client@6.3.0-edge.0
  - @memberjunction/credentials@6.3.0-edge.0
  - @memberjunction/ai-core-plus@6.3.0-edge.0
  - @memberjunction/integration-engine@6.3.0-edge.0
  - @memberjunction/lists@6.3.0-edge.0
  - @memberjunction/ai@6.3.0-edge.0
  - @memberjunction/sql-dialect@6.3.0-edge.0
  - @memberjunction/react-linter@6.3.0-edge.0
  - @memberjunction/ai-engine-base@6.3.0-edge.0
  - @memberjunction/ai-agent-manager@6.3.0-edge.0
  - @memberjunction/record-set-processor@6.3.0-edge.0
  - @memberjunction/clustering-engine@6.3.0-edge.0
  - @memberjunction/ai-prompts@6.3.0-edge.0
  - @memberjunction/ai-vector-sync@6.3.0-edge.0
  - @memberjunction/actions-base@6.3.0-edge.0
  - @memberjunction/code-execution@6.3.0-edge.0
  - @memberjunction/communication-types@6.3.0-edge.0
  - @memberjunction/communication-engine@6.3.0-edge.0
  - @memberjunction/content-autotagging@6.3.0-edge.0
  - @memberjunction/external-change-detection@6.3.0-edge.0
  - @memberjunction/interactive-component-types@6.3.0-edge.0
  - @memberjunction/record-set-processor-base@6.3.0-edge.0
  - @memberjunction/web-search-engine@6.3.0-edge.0
  - @memberjunction/esignature@6.3.0-edge.0
  - @memberjunction/geo-core@6.3.0-edge.0
  - @memberjunction/ai-betty-bot@6.3.0-edge.0
  - @memberjunction/ai-diagrams@6.3.0-edge.0
  - @memberjunction/document-parsing@6.3.0-edge.0
  - @memberjunction/lists-base@6.3.0-edge.0
  - @memberjunction/export-engine@6.3.0-edge.0
  - @memberjunction/network-utils@6.3.0-edge.0

## 6.2.0

### Minor Changes

- ff00d60: Image generation now runs through a new `AIImageGenerationRunner`, which records every call as an AI Prompt Run and fails over between the image models that the new `Default Image Generation` prompt binds. Each run records the images it returned, so the models' existing `Per Image` cost rows price it. Run rows also record the calling agent. The Generate Image action uses the runner. With no Model named, the prompt's bindings choose; their first choice is the model the action picked before, and failover can reach the other vendor with the run's own key. A named Model is pinned, and fails over only between its own vendors. The action's key now ranks as it does for chat prompts: a credential binding, or a default credential of the vendor's credential type, wins over it. A call with no key the action can resolve now reaches the runner, where a binding may still apply. If none does, it fails with `GENERATION_FAILED` instead of `ACTION_FAILED`.
- cc36de5: Add Alternate Base Views (MJ Canon Layer 1): allow entities to register governed SQL views (`MJ: Entity Alternate Base Views`) that maintain 100% column parity with the canonical `BaseView` while returning curated row subsets (such as `Active` members or `Open` orders), with full support across `RunView`, `RunViews`, `BaseEngine`, `LocalCacheManager`, `CodeGen` column-parity validation, `QueryEntity.AlternateBaseViewID` lineage extraction, `QueryGen`, `Lists`, `DataContext`, `GetEntityDetails`, and `MJExplorer` Data Explorer / Entity Viewer.
- 666c4e6: Add a Brave Search action and give Perplexity Search a structured `search` mode.

  Google discontinues the Custom Search JSON API on 2027-01-01 and has already closed it to new
  customers, so MJ needs a web-search provider that is not Google's and not a proxy for Google's.
  Brave serves from its own index, returns the same `title`/`url`/`snippet` shape the Google action
  returns, and therefore fails independently of it.
  - **New `Brave Search` action** (`braveApiKey` in `mj.config.cjs`, or `BRAVE_SEARCH_API_KEY`).
    Supports `Count`, `Offset`, `Country`, `SearchLang`, `SafeSearch`, `Freshness` and
    `ExtraSnippets`; clamps out-of-range paging rather than letting Brave reject the request;
    reports zero results as success.
  - **`Perplexity Search` gains a `Mode` parameter, defaulting to `search`.** It previously always
    called `/chat/completions` — the Sonar chat models — which bills per token, takes seconds, and
    returns prose plus a flat citation list. `Mode: 'search'` calls the raw `/search` endpoint
    instead: structured results, sub-second, flat-priced per query. `Mode: 'answer'` preserves the
    previous behaviour exactly. `Citations` is still emitted in `search` mode, so callers reading
    only the URL list are unaffected.
  - Corrects the `config.ts` guidance that recommended Perplexity as the Google successor; Gemini
    grounding is documented there as non-viable for this use (expiring redirect URLs, no snippets,
    and terms that forbid caching or analysing results).

- b14c72f: Add the personal Chief of Staff (`Chief of Staff`) AI agent, per-user narrowed governance (`MJ: AI Agent User Policies` + `AgentUserPolicyEngine`), 3-Tier Wake Gate on `MJ: User Routines` (`RoutineType = 'AgentWake'`), user-scoped calendar/email/availability actions (`EnterpriseMailboxSecurityGate`), and Communication Dashboard enterprise governance cards.
- cc41d33: Chief of Staff Phase 2: Executive Cockpit, event-driven agent wakes, and a per-user OAuth prototype.
  - **Executive Cockpit (`ChiefOfStaffDashboardComponent`, `@memberjunction/ng-dashboards`).** A new Explorer surface registered as `ChiefOfStaffDashboard` with four tabs: an overview of counts, Priorities & OKRs built from `MJ_BizApps_Tasks: Tasks` when that OpenApp is installed, Approvals & Wakes (one-click Approve/Reject on pending `MJ: AI Agent Requests`, Wake Now / pause / resume on `MJ: User Routines` of type `AgentWake`), and a Governance tab that edits the user's `MJ: AI Agent User Policies` row. Tab, health filter and search round-trip through query params. The cockpit publishes read-only agent context and navigation tools; approvals, policy saves, wakes and task edits are deliberately not exposed to the agent. Metadata adds an opt-in `Chief of Staff` application whose only nav item is the cockpit.
  - **Event-driven agent wakes (`AgentWakeTriggerService`, `@memberjunction/ai-agents`).** When an action-created `MJ: AI Agent Requests` row moves from `Requested` to `Approved`, `Rejected` or `Responded`, or a new inter-agent request is created, `MJAIAgentRequestEntityServer.Save()` upserts a one-shot `AgentWake` routine with the resolved request in `resumeState`, so the owning user's agent runs on the dispatcher's next sweep instead of waiting for its cron. A routing method for inbound utility-mailbox email is included but has no ingestion caller yet.
  - **Per-user OAuth 2.0 (3LO) prototype (`CommunicationUserOAuthService`, `@memberjunction/core-actions`; `@memberjunction/credentials`).** PKCE S256 authorization flow with four enterprise gates (admin opt-in, allowed email domains, allowed tenant IDs, strict principal match) and owner-bound credential storage: `CredentialEngine.StoreUserDelegatedCredential` / `GetUserDelegatedCredential` / `RevokeUserDelegatedCredential`, with `CredentialOwnerMismatchError` thrown when a delegated credential is resolved by a different user. Off by default: the administrator gates (`AllowUserDelegatedOAuth`, `AllowedEmailDomains`, `AllowedOAuthTenantIDs`) live on `MJ: Communication Providers` and credentials are stored through `CredentialEngine`; there are no API routes or token transport implementation yet, and no communication provider consumes the stored token.
  - **Chief of Staff actions.** Approval requests created by the calendar/email, inter-agent and outbound-call actions now carry the `Approval` request type. The agent prompt template and action descriptions name the BizApps entities correctly (`MJ_BizApps_Tasks: Tasks`, `MJ_BizApps_Issues: Issues`) and warn against querying system catalogs.
  - **Review follow-ups.** The approval-creating actions resolve the `Approval` type through `AIEngine.Instance.ResolveAgentRequestTypeID` (the request-type cache shipped with the CRUD key-shape fix) instead of a hardcoded id (new result code `REQUEST_TYPE_NOT_FOUND`); the cockpit resolves the agent by name too. The inter-agent and outbound-call actions are renamed after what they do: `Send Inter-Agent Request` (`SendInterAgentRequestAction`, envelope type `InterAgentCoordinationEnvelope`, delivery mode `InterAgent`; the previous `InterAgentCoS` value is still accepted on in-flight rows) and `Prepare Outbound Call Brief` (`PrepareOutboundCallBriefAction`, `OutboundCallBrief`). `AgentWakeTriggerService` resolves inbound-mailbox senders through `UserCache` (roles loaded) and serializes wake upserts per user, agent and workstream. `CredentialEngine` hides `UserOAuth3LO:*` rows from the shared accessors (`Credentials`, `GetCredentialById`, `GetCredentialByName`, `GetDefaultCredentialForType`), checks the stored owner before overwriting a delegated row, and serializes the delegated create path.

- 281724a: Round 2 Citizen Agent Builder feedback fixes and local development JWT auth provider (`local`):
  - **Local Development Mock/Test JWT Auth (`local`)**: Added `LocalDevProvider` in `@memberjunction/auth-providers`, `/auth/dev-login` and `/auth/dev-users` endpoints in `@memberjunction/server` backed by `MagicLinkKeyManager` RS256 signing, `MJLocalDevProvider` in `@memberjunction/ng-auth-services`, and `AuthProvider: "local"` support in `@memberjunction/installer`. Enforced strict security guards: server startup refuses to boot if `MJ_DEV_AUTH_ENABLED=true` when `NODE_ENV=production`, and `/auth/dev-login` / `/auth/dev-users` reject any non-localhost request (`X-Forwarded-For`, `Forwarded`, `X-Real-IP`, `CF-Connecting-IP`, `Sec-Fetch-Site: cross-site`, `Host`, `Origin`, `Referer`, and socket remote address).
  - **Single-Tarball OpenApp Archive Download**: Updated `GitHubClient` in `@memberjunction/open-app-engine` to download and extract `.sql` migrations from a single repository `.tar.gz` archive stream (`downloadTarballArchive`) instead of per-directory and per-file Contents/Blob API calls, avoiding anonymous GitHub API rate limits and large-file truncation.
  - **Flow Agent & CLI Execution Fixes**: Enabled in-process `inRun` execution for Flow agents when no `AgentStepNode` task handler is registered, populated `userMessage` and `payload` in Flow prompt step context, supported multiple starting steps and join deferral, added `--prompt-file` (`-f`) to `mj ai agents run`, and wired `ClientClauseScreen` entity-view authorization for ad-hoc queries in `@memberjunction/ai-cli`.
  - **Query Action Output & Truncation**: Updated `RunStoredQueryAction` and `RunAdhocQueryAction` in `@memberjunction/core-actions` to populate structured `Results`, `RowCount`, and `TotalRowCount` output parameters, raised default `ColumnMaxLength` to `500`, and appended `...[truncated]` when values are truncated.
  - **Citizen Builder Template & Turbo Pass-Through**: Updated `citizen-builder` starter template to default to `Loop` agents, bind Docker host ports to `127.0.0.1`, pass `AI_VENDOR_API_KEY__*` and `MJ_*` through `turbo.json`, auto-select free host ports and unique `COMPOSE_PROJECT_NAME` in `mj agent init`, and added `AI_TURBO_ENV_PASSTHROUGH` doctor check in `@memberjunction/installer`.

- 1090caa: Add the content pipeline framework: Discover, Extract, Tag, Segment, Embed and Delete stages that run over
  Content Sources, Items and Chunks through Record Set Processing's new `Pipeline Stage` work type. One
  working record passes between stages, each well-known field carrying a confidence score so stages resolve
  a shared field on merit. Only the hydrator and committer touch the database, so a test run is the same
  code with commits withheld.

  The stages reuse what MJ already has. Discover and Extract call the Content Source Type's existing driver
  (new optional `Discover` and `Fetch` on `AutotagBase`); file-type detection reads `MJ: Content File Types`
  (new `ByteSignature`, `IsText`, `ExtractorKey` columns, seeded in metadata); durable copies go through
  `FileStorageEngine.UploadFile`; Tag, Embed and Delete share the autotagger's prompt helpers and its new
  `ContentVectorInfrastructure`, which also routes a source or content type that names only a `VectorIndexID`
  (with no `EmbeddingModelID`) to that index using the index's own `EmbeddingModelID`. Document parsing moves
  into `@memberjunction/document-parsing`, used by Get File Content (which now trims extracted PDF and Word
  text) and the pipeline. Record Set Processing gains a per-work-type tracker pairing, so scheduled and
  on-change runs record the same detail rows as manual ones. Additionally, `AutotagLocalFileSystem` skips
  symbolic links and recurses into subfolders during tagging; `AutotagCloudStorage` normalizes extensions
  written with or without a leading dot and prefers the provider's first configured `MJ: File Storage Accounts`
  row over environment variables; `NormalizeAutotagKeywords` in `@memberjunction/content-autotagging` drops blank
  tag names; and `ContentItemTagBridge` in `@memberjunction/tag-engine` delegates `MJ: Tagged Items` creation to
  `TagEngine.CreateTaggedItem` (updating the stored weight on re-tagging).

- 9ce7cf4: PR 1 (6.2-safe fixes) for the Always-On Agent Harness & Core Primitives plan:
  - **MessagingAdapters**: Messages on one Slack/Teams thread are handled one at a time, in arrival order (`inFlightThreadPromises`), so a rapid burst reuses the conversation the first message created instead of starting one conversation and one agent run per message.
  - **Primitive 2 v1 (Metadata-Driven Trust & Taint Tracking)**:
    - Add `IActionConfiguration` (`JSONType` on `MJ: Actions.Config`, exposed as `MJActionEntity.Config_Object`) with `outputTrustLevel?: 'Trusted' | 'SemiTrusted' | 'Untrusted'`, and mark external-content ingestion actions (`Web Search`, `Web Page Content`, `Brave Search`, `Perplexity Search`, `Tavily Search`, `Google Custom Search`, `Manage My Email Inbox and Drafts`, `HTTP Request`, `URL Metadata Extractor`, `Read RSS Feed`, `Execute MCP Tool`) with `outputTrustLevel: "Untrusted"` in `/metadata/actions/`.
    - Add `ActionOutputTrustLevel` (`'Trusted' | 'SemiTrusted' | 'Untrusted'`) to `ActionResultSummary`, `ClientToolMetadata`, and `ClientToolResultSummary`, resolved in `BaseAgent.resolveActionTrustLevel` from `Action.Config_Object?.outputTrustLevel` with optional per-agent/per-run overrides in `LoopAgentTypePromptParams` (`actionTrustLevels`, `trustedActionNames`, `untrustedActionNames`).
    - Escape closing `</untrusted_external_data>` tags and wrap `Untrusted`/`SemiTrusted` action and client-tool outputs in the `<untrusted_external_data source="..." trust="..." warning="...">` envelope in `BaseAgent.formatActionResultsAsMarkdown` and `FormatClientToolResults`.
    - Strip `AIDirectives` from `Untrusted` action outputs and track `_taintedSources` / `IsRunTainted` on `BaseAgent`; a parent run absorbs its sub-agents' sources (`ExecuteAgentResult.taintedSources`), and client-tool trust comes from the same `ResolveClientTools` list the prompt offered.
    - Land memory notes written during tainted runs with `Status = 'Pending'` and taint provenance in `Comments` (`MemoryWriteManager`).
  - **Lesson 6 Remainder (Structured Error Recovery & Fuzzy Matching)**:
    - Add `ActionErrorRecovery` (`Retryable`, `RecoverySuggestion`, `SuggestedValues`, `InvalidParams`, `ValidParameterExample`, `SuggestedNextActions`) to `ActionResultSimple` and `ActionResult`, propagate to `ActionResultSummary`, and render in `BaseAgent.formatActionResultsAsMarkdown`.
    - Classify `PERMISSION_DENIED`, `RUN_SCOPE_UNSUPPORTED`, and `ErrorRecovery.Retryable === false` as `'non-retryable'` (`[CRITICAL/NON_RETRYABLE_FAILURE]`) in `BaseAgent.classifyActionFailure` and `formatActionFailureDirective`.
    - Add fuzzy entity and field suggestions (`SuggestedValues` and `ErrorRecovery`) to `BaseRecordMutationAction` on `ENTITY_NOT_FOUND`, `INVALID_FIELD_NAMES`, and `PERMISSION_DENIED`.
  - **Lesson 1 Vectors 2 & 5 (Prompt Cache Stability)**:
    - Gate mid-loop `CompactAnsweredToolCallArguments` and `pruneAndCompactExpiredMessages` on the configured compaction trigger (`CompactionTriggerPercent`, resolved to `TriggerTokens`) instead of rewriting earlier turns, and the cached prompt prefix with them, on every step.
    - Stage Phase 2 parallel injections (`InjectContextMemory`, `InjectPreExecutionRAG`, `InjectDecisionDiscovery`) into isolated arrays and unshift into `conversationMessages` in a fixed deterministic order after `Promise.all` settles (the ordering half of vector 5; follow-up turns still place new retrieved context ahead of turn 1).

- 0fb3649: Follow-ups to host-assigned search scopes (#6234), from review:
  - **Scoped Search's `ScopeID` description** (the text the model reads) now states the host rule: in a run whose host assigned search scopes, only those can be searched, the host's first is used when no ScopeID is given, and any other scope is refused.
  - **A host-assigned Global scope in a tenant-scoped run** is still refused, now with a message that says the host assigned it, instead of advising a ScopeID that would be refused too.
  - **`ExecuteAgentParams.SearchScopeIDs`** documents that an empty list means not assigned; to forbid search, remove Scoped Search with `actionChanges`.
  - **`ActionRunScope.SearchScopeIDs`** is typed `string[]`, which is what BaseAgent produces (the key is absent when nothing was assigned).

- 861cbf0: Follow-ups from the image runner review:
  - **Prompt model pinning**: Set `RequireSpecificModels: true` on the `Default Image Generation` carrier prompt (`metadata/prompts/.default-image-generation-prompt.json`), ensuring `AIImageGenerationRunner` only selects models explicitly bound to the prompt with supported drivers rather than falling back to unbound image models.
  - **`ResolveImageGenerationAPIKey` JSDoc**: Marked `ResolveImageGenerationAPIKey` in `@memberjunction/core-actions` as `@deprecated` with updated documentation clarifying it is retained for backwards compatibility, pointing callers to `BuildImageGenerationAPIKeys`.

- 4c0eaec: Local embeddings move to `@huggingface/transformers` 4.3.1 and can switch models safely; EmbeddingGemma 2 is available as an opt-in model.
  - `MJ_DEFAULT_LOCAL_EMBEDDING_MODEL` names the local model every process embeds with (default: the highest-PowerRank active local model). Agent note, example, tag and query indexes leave out vectors from other models, a save re-embeds such a row, and the new "Re-embed Local Vectors" action moves them all.
  - Embedding calls take an optional `inputType` (`'query' | 'document'`); Cohere and Bedrock map it natively, and catalog prefixes come from `ModelConfiguration.Embedding`. `LocalEmbedding` batches, honors `dimensions`, truncates to the catalog's `MaxInputTokens`, and sizes ONNX Runtime's thread pool to the CPUs the process may use (in a 2-CPU container, queries were about 10× faster).
  - A failed embed now returns `null` from `AIEngine.EmbedText` instead of an empty vector.

  **Upgrade notes:**
  - After upgrading, run `mj ai actions run -n "Re-embed Local Vectors" --param "Force=true"`, then restart the MJ server processes. The new runtime changes all-mpnet-base-v2's vectors (about 0.95 cosine on Linux x64) under the same model ID, and long texts are now truncated at `MaxInputTokens` (256 tokens for all-MiniLM-L6-v2, matching sentence-transformers).
  - A `MJ_DEFAULT_LOCAL_EMBEDDING_MODEL` that names no active local model turns local embedding off, with an error. An inactive model is no longer picked as the default.
  - TagEngine embeds with the default local model whenever one exists, even if the "Tag Semantic Matching" prompt names a hosted model.
  - `LocalEmbedding` honors a vector index's `Dimensions`: a value above the model's size now fails instead of being ignored.
  - The GraphQL `EmbedText` mutation's `modelSize: 'medium'` now means the default local model.
  - `LocalEmbedding` no longer reads the `useQuantized` / `localURL` settings or `TRANSFORMERS_LOCAL_URL`; it always loads the 8-bit weights.

- 0a27507: `Create Mermaid Diagram` now actually renders, and the Research Report Writer is told to use it.
  - **The action never worked on the server.** It called `mermaid.render()` in plain Node, which throws `document is not defined`: Mermaid lays diagrams out by measuring rendered text, so it needs a real DOM. A jsdom shim was tried and still fails on flowcharts and ER diagrams. Rendering now runs in headless Chromium through Playwright (new `MermaidRenderer` singleton in `custom/visualization/shared/mermaid-renderer.ts`). The browser is launched once, lazily, and shared. Renders run on a pool of at most four warm pages with Mermaid preloaded and every network request blocked, so concurrent renders can't grow the browser without bound and a render no longer reloads the 3 MB bundle. A page that crashed or timed out is closed, never reused, and each render is capped at 20 seconds. Mermaid's strict security level and the requested theme cannot be overridden by `Config`. The SVG is still sanitized before it is returned.
  - **New result codes.** `BROWSER_UNAVAILABLE` (no Chromium could be launched, or it failed mid-render — don't retry; use an SVG action instead) and `TIMEOUT`. Only Mermaid syntax errors return `DIAGRAM_GENERATION_FAILED`. The input check now flags event handlers only inside a tag, so a label like `online = true` renders.
  - **The page is locked down, because the diagram source is model output.** No network (a CSP plus every request blocked), Mermaid's `strict` security level, `htmlLabels: false`, and `Config` passes through an allow-list. Mermaid's `secure` list stops a `%%{init}%%` directive in the diagram code from turning HTML labels, theme CSS or fonts back on. Renders reuse up to four warm pages; a page that crashed or timed out is closed.
  - **Hosts need a Chromium build to use this action.** `@memberjunction/core-actions` now depends on `playwright` (`^1.58.1`), which installs no browser. The MJAPI Docker image now installs one (about 650 MB; build with `--build-arg INSTALL_CHROMIUM=false` to leave it out). Elsewhere, install one with `npx playwright install chromium`, or point `MJ_CHROMIUM_EXECUTABLE_PATH` at an existing binary. Without one, the action returns `BROWSER_UNAVAILABLE`; nothing else changes.
  - **Research Report Writer prompt.** It recommended `Create Mermaid Diagram` in one section and banned Mermaid ("not supported in our HTML reports") in another. It now recommends Mermaid for most diagrams, says to embed the action's SVG and never paste Mermaid source into HTML, and falls back to `Create SVG Diagram` on `BROWSER_UNAVAILABLE`.

- e69634e: Add interactive architecture diagrams. `@memberjunction/ai-diagrams` validates an MJ Diagram spec (workflow, lifecycle, sequence, dataflow), renders a self-contained SVG whose colors come from `--mj-*` design tokens, and mounts a click-to-inspect viewer with path tracing. New CoreActions `Render Architecture Diagram` and `Get Architecture Diagram Reference`, with `Data Visualization` skill and `Research Report Writer` agent metadata. `@memberjunction/ng-markdown` upgrades embedded diagrams in place, and the `@memberjunction/ng-artifacts` SVG viewer shows every SVG artifact sanitized with `MarkdownService.SanitizeHtml` and inside a shadow root, so the artifact's own CSS stays in the preview. The viewer's `SafeSvgContent` property is removed.
- ce758af: Feature Pipelines: keyed, versioned Feature Values and honest runs (migration `V202610201100__v6.2.x__Feature_Value_Key_And_Versions.sql`).
  - Feature Values upsert on a key (record, feature, pipeline version, prompt version, primary model, parameters, input); a value a person entered (`Source='Human'`) is never overwritten unless the run sets `overwriteHumanValues`. Child write-back can `reconcile` rows on a key.
  - `MJ: Feature Pipeline Versions` registers each pipeline pin; a gated pipeline runs only under a version whose golden-set result meets its threshold. The `Steward Feature Pipeline Version` Action (`StewardFeaturePipelineVersionAction`) and `Feature Pipeline Version Steward` Record Process (`WorkType='Action'`, scheduled via `RecordProcessScheduledJobDriver`) evaluate and backfill changed versions; golden sets carry a label-quality record, `Required` and `ExpectAbstain` cases.
  - New `@memberjunction/feature-pipelines-engine` package houses server-side Feature Pipeline execution (`InferProcessor`, `BaseFeaturePipelineDriver`, `LLMFeaturePipelineDriver`, `DecisionFeaturePipelineDriver`, `FeaturePipelineEscalation`, `FeaturePipelineHumanValueGuard`, `FeaturePipelineErrors`), golden-set testing (`FeaturePipelineGoldenSetDriver`, `golden-set-scoring`, `golden-label-quality`), and version stewardship (`FeaturePipelineVersionSteward`, `StewardFeaturePipelineVersionAction`, `RegisterInferRecordProcessor`), keeping `@memberjunction/record-set-processor-base`, `@memberjunction/record-set-processor`, `@memberjunction/scheduling-engine`, and `@memberjunction/testing-engine` free of Feature Pipeline dependencies.
  - Outputs are checked against `lookup` constraints (per item with `ItemRef`); an output below its `MinConfidence` is withheld (`OnLowConfidence: 'null'`); `Context.RecordAsUserMessage` sends the record as a JSON user turn.
  - Dry runs write nothing, preview only what the real write would change, cap at 25 records and report `WouldRefuse`; a Feature Pipeline run with a failed record ends `Failed` with a `FeaturePipelineRunResult` summary; the breaker counts attempted records.
  - An output may omit its write target (builder target mode `Feature value only (no write-back)`): the answer is stored in `MJ: Feature Values` only, typed by its constraint (`numeric`/`money`, `boolean`, `date`), and no entity field is written. The Bulk Operations dry-run dialog shows each as a `<Feature> (feature value)` row with the previous and proposed value, and loads only the non-skipped details so a large scope counts every changed record.
  - A Feature Values panel on every record form shows the latest answer per pipeline and feature (Source, Confidence, version, Computed, Reasoning) and expands to its history; a latest answer that withheld its value reads "no value". `@memberjunction/ng-base-forms` re-resolves the form chrome when a panel mounts after first render, so a late panel gets its left-nav entry.
  - The Version Steward beats on a timer while its backfill runs, defers a backfill while a run is Running, marks only a clean run as backfilled, and ignores a Running Process Run not checkpointed for 30 minutes. A Feature Value insert that loses the race on its key to an equal value is `Unchanged`.
  - Bedrock sends a configured temperature of 0 as 0 (F-FP-13).
  - `AIPromptParams.templateAutoescape` (set by the Feature Pipeline drivers) renders a prompt template without HTML escaping; a Feature Pipeline run reads its prompt's template from the database at run start, so a template edit takes effect on the next run.
  - API moves & PascalCase standardization: `WriteBackResult`, `TagWriteBackPreview`, `FieldRulesResultPayload`, and `MetadataProviderCapabilities` live in `@memberjunction/record-set-processor-base`; `FeaturePipelineRunResults` lives in `@memberjunction/feature-pipelines`; `RunRecordProcessOptions`, `RecordProcessorContext`, `RecordSetProcessOptions`, `ProcessRunSummary`, and `WriteBackValuePreview` use `PascalCase` properties across `@memberjunction/record-set-processor-base` and `@memberjunction/record-set-processor`.

- e78341e: Add the `Clone Record` and `Clone Records` actions, thin wrappers over the record-cloning engine. `Clone Records` requires the `Clone Records: Batch` authorization, clones each root in its own transaction, and reports per-record results (`PARTIAL` when only some succeed). Both honor `DryRun`.
- 808c8c8: Add the `Run Decision` action, which lets agents and flows answer typed decision questions (Likelihood, Choice, Score) about a state as a step, through `AIDecisionRunner` and the `Default Decision` prompt. It returns the answers, the model, the resolved model version and the prompt-run ID as output params.
- bb33c77: Loop agents can now suggest the agent to delegate to before their first prompt: with the new `decisionDiscovery` prompt param on (off by default), one decision over the agents the user may run and the host allows adds a `<suggested_agent>` message when it is confident, and Sage's prompt delegates to that agent directly instead of calling Find Candidate Agents first. It asks only about a conversation's opening request, and only when at least three agents are left to choose from. The agent run-permission filter the Find Candidate Agents actions use now lives on `AIAgentPermissionHelper` (`FilterRunnableAgents`, `IsDirectlyDiscoverable`), so both offer the same agents.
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

- 5b41d48: fix: the SQL a prompt is asked to write, and the connection its result is re-executed on, are both chosen from `provider.PlatformKey`

  MemberJunction assumed SQL Server wherever an agent touched SQL. Two faces of the same problem, fixed together.

  **The prompts taught T-SQL unconditionally.** `sql-query-writer` opened with "you are the world's greatest expert in Microsoft SQL Server and T-SQL"; the shipped query-generation prompts taught `ISNULL`, `DATEADD`, `GETDATE` and `[bracketed]` identifiers with no dialect token anywhere under `metadata/prompts`. A PostgreSQL tenant's agent burned LLM turns writing T-SQL, failing, retrying and failing again.

  The dialect now reaches templates as a **system placeholder**, not a registry of TemplateIDs: `_SQL_DIALECT`, `_SQL_DIALECT_NAME` and `_SQL_DIALECT_RULES` resolve on every prompt render from the request's own provider (falling back to `Metadata.Provider`, then to SQL Server). Any template that references them is parameterised — nothing has to be registered, so a template added later cannot be left off a list. `_SQL_DIALECT_RULES` is composed by `SQLDialect.PromptGuidance` from the dialect's own primitives (`QuoteIdentifier`, `LimitClause`, `IsNull`, `DateAddExpression`, `NewUUID`, …), so implementing a dialect is sufficient to get correct guidance — there is no second per-dialect prose table to maintain.

  **The ad-hoc read-only path reached for an mssql pool.** `AdhocQueryResolver.ExecuteAdhocQuery` required a SQL Server `ConnectionPool` from `context.dataSources` before it would run anything. A PostgreSQL provider never populates one, so every ad-hoc query on PG returned "No read-only data source available for ad-hoc query execution" — rendered downstream as "Showing cached data" — even though the `GetReadOnlyProvider` call directly beneath it already knew the tenant was PostgreSQL. Both questions (which dialect to render, and what to execute on) now come from the same read-only provider, and execution goes through `provider.ExecuteSQL`, which every platform implements.

  Also fixed: `Run Ad-hoc Query` resolved `{{query:"..."}}` composition macros against a hardcoded `'sqlserver'`, and `QueryBuilderAgent` re-formatted every tenant's SQL with `sql-formatter`'s `tsql` language.

  **The SQL safety allowlists were T-SQL vocabularies.** `ALLOWED_SQL_FUNCTIONS` (`@memberjunction/global`) and `ALLOWED_SQL_KEYWORDS` (`@memberjunction/core`) listed only SQL Server's read-only names, so an ordinary PostgreSQL expression was refused before it ever reached a database that would have run it: `DATE_TRUNC('month', CreatedAt)` came back as "Function 'DATE_TRUNC' is not allowed", and `ARRAY_AGG(Name)` failed both the function allowlist and the "an aggregate context must contain an aggregate" rule. Both lists now carry the UNION of the supported dialects' read-only vocabulary — deliberately, and documented in the code: these are deny-by-default SAFETY screens, not dialect grammars, and a PostgreSQL name that reaches a SQL Server tenant is rejected by the SQL Server parser on its own. Nothing that writes, escalates, or reaches outside the statement was added, and `DANGEROUS_SQL_KEYWORDS` is still checked first, so a name on the allowlist can never unblock one that is denied.

  **The row cap's safety net still emitted `TOP`.** `ensureRowLimit`'s AST path (`QueryPagingEngine.WrapWithMaxRows`) was already dialect-aware, but the `catch` arm beneath it rewrote `SELECT` to `SELECT TOP n` unconditionally. That arm is reached precisely when the AST path could not understand the SQL — so on a PostgreSQL tenant a query that merely confused the parser came back as SQL that could not parse at all. The fallback now asks the same `resolvePlatform()` seam as the rest of the action, appends `LIMIT n` on PostgreSQL, and treats an existing `LIMIT` as already capped.

  New in `@memberjunction/core`: `ResolvePlatformKey`, `DEFAULT_DATABASE_PLATFORM`, `DescribeSQLDialectForPrompt`, `DescribeSQLDialectName`, `ResolveSQLFormatterLanguage`. New in `@memberjunction/sql-dialect`: `SQLDialect.DisplayName`, `SQLDialect.FormatterLanguage`, `SQLDialect.PromptGuidance`, `IsSupportedPlatform`, `SupportedPlatforms`.

  Behaviour on SQL Server tenants is unchanged: every fallback resolves to `sqlserver`, the historical default.

- b0b2cc9: Add Video Studio (`@memberjunction/video-studio-core`, `@memberjunction/video-studio`, `@memberjunction/video-studio-render-worker`), including the Video Studio orchestrator agent and its Pre-Production, Render, Critic, and Repair stages, deterministic G1–G6 quality gates and rubric scoring, optional spoken voiceover narration (`VideoNarrationSpec.Enabled`) with automatic `<audio>` track injection in `BuildRenderBundle`, the isolated HyperFrames render worker and `LocalWorker`, `Remote`, and `Docker` render drivers, the Video Studio application (`Productions`, `Brand Kits`, `Archetypes`) with a built-in `ng-conversations` right-side slide-in copilot pinned to the Video Studio agent, the `Video Production` artifact type and viewer plugin, the `Produce Video` action, and the `VideoStudio.SetupHealth` remote operation and setup health card. Add general `MJ: Brand Kits` (`@memberjunction/ng-brand-kits`) for shared palette, typography, logo, voice, and generation policy management. The Video Studio pages share one right-side slide-in (chat from the first open, the brief above the composer, Iterate on the same conversation), pages can hide the floating chat bubble with `SuppressChatOverlay` in their agent context, and `@memberjunction/ng-brand-kits` adds a brand kit creator with a live preview. Add video generation (`BaseVideoGenerator`, `AIVideoRunner`, the Black Forest Labs FLUX 3 video driver, the `Generate Video` action, and `Per Second` pricing unit support), pre-call generation spend-cap enforcement, and FLUX.2 Pro endpoint, polling, and reported-cost recording fixes. Generated assets are always disclosed in the viewer, inline preview, review notes, and manifest provenance, never stand in for data or `NeverInvent` items, and any integrity criterion failure or synthetic person violation blocks delivery even when repair rounds are exhausted.

  Add the `Consult` sub-agent chat-handling channel (`AIAgent.ChatHandlingOption`, `AIAgent.MaxSubAgentConsultRounds`, `AIAgentRelationship.ChatHandlingOption`), caller-chosen sub-agent configuration presets (`AIAgentRelationship.ConfigurationPresetID`), sub-agent consultation and `resumeRunId` resumption across child, related, parallel, and native sub-agent paths, and root escalation to `MJ: AI Agent Requests` when consult rounds are exhausted. Add peer-to-peer Sage transfers (`Handoff` step type, inline `mj-agent-handoff-card`, conversation ownership chrome, and `FollowHandoffs` messaging-adapter support). `SaveAgentRunMedia` now persists `FileID` on `MJ: AI Agent Run Medias` rows, the artifact viewer registers dedicated Video and Audio plugins, and `AgentScheduledJobDriver` forwards `ConfigurationID` when starting scheduled agent runs.

  Task graphs opted in through agent metadata (`enableTaskGraphs`) now run through `LoopAgentType` with merged prompt parameters and parent hierarchy cycle guards. Explicit `@Sage` mentions or clicking Return to Sage ends specialist agent continuity in every conversation. Follow-up messages to a continued specialist agent resolve that agent's own configuration preset rather than forwarding the conversation manager's preset. Typing a reply in the conversation thread resumes an open sub-agent consult escalated to the user, matching the requests dashboard flow. `ChatHandlingOption = 'Retry'` re-prompts the loop and returns a sub-agent's question to the parent as a result rather than ending the run, capped by the unproductive-retry limit. Claude Opus 5.5, Claude Fable 5.1, Claude Sonnet 5.5, and Gemini 3.8 Flash now declare Image and File (and Gemini also Audio and Video) input modalities; Computer Use auto-select now picks Claude Opus 5.5 or Claude Fable 5.1 instead of the text-only fallback, which can change that feature's cost, and chat file attachments turn on for agents using these models. Also harden regex parsing in `@memberjunction/ai-form-builder` and `@memberjunction/database-designer-core` against polynomial backtracking (ReDoS).

  The Video Studio render worker requires Node >= 22 and system `ffmpeg` on `PATH`; the `Docker` render driver is recommended for production deployments.

- 666c4e6: Add `@memberjunction/web-search-engine` — metadata-driven web search with provider failover.

  Google discontinues the Custom Search JSON API on 2027-01-01 and Microsoft retired the Bing Search
  APIs in 2025. MJ had four independent web-search Actions with three incompatible output contracts,
  so nothing could transparently fall back and swapping vendors meant editing every agent that named
  one. This makes the vendor a row in a table.
  - **New `__mj.WebSearchProvider` table** — `DriverClass`, `Status`, `Priority`, `CredentialID`,
    `ProviderConfig`, `MaxResultsOverride`, `AllowResultCaching`. A near-mirror of `SearchProvider`,
    deliberately, so the two are learnable together.
  - **New `WebSearchEngine`** — orders providers by `Priority` and serves from the first Active,
    available one. Failover is conditional: a transient failure (rate limit, 5xx, timeout, a
    rejected credential) moves to the next provider; a permanent one — the query itself rejected —
    stops, because every other vendor will reject it too. That distinction is drawn from the
    response body rather than the status code alone, since Google answers an invalid API key with
    HTTP 400 while Perplexity uses 401. An explicitly named `Provider` never falls back, and
    fails with a code that distinguishes never-configured, parked, uncredentialed and incapable.
  - **Five drivers** — Brave (own index, default primary), Tavily, Perplexity (`/search`, not the
    chat models), Google Custom Search (retiring), DuckDuckGo (keyless last resort).
  - **`Web Search` Action is now a provider-neutral router**, so agents bind to one stable tool and
    never make the vendor decision. DuckDuckGo becomes one driver behind it rather than the
    implementation. Its HTML-scraping fallback was **removed**, not carried over: CodeQL flagged
    polynomial ReDoS and incomplete sanitization in the parser's regexes over remote HTML, and for a
    fallback inside a last-resort provider the capability was not worth the exposure. The driver now
    answers only what DuckDuckGo's Instant Answer API returns, which is a minority of queries. The
    regression test was removed with the code it tested. No regex runs over remote input anywhere in
    the package.
  - **`WebSearch.Query` Remote Operation** — metadata, the `websearch:execute` scope, and the server
    implementation, so browser clients get the same capability without API keys leaving the server.
  - **Agents and skills rebound.** Every agent and skill that does web lookups now binds the
    provider-neutral `Web Search` Action and leaves `Provider` unset so the engine can fail over.
    `Google Custom Search` and `Perplexity Search` remain registered for direct or manual execution
    but carry no agent or skill bindings, and the rows removed from metadata are annotated for
    deletion so existing databases lose them too.

### Patch Changes

- abf8778: Actions inside an agent run now receive the run's runtime API keys, so a run on a customer's key generates its images on that key too.

  `ExecuteAgentParams.apiKeys` already reaches every prompt (`AIPromptRunner` → `GetAIAPIKey(driverClass, apiKeys)`), but `BaseAgent` never handed it to actions, and `Generate Image` called `GetAIAPIKey(driverClass)` with no second argument — so a run whose prompts used a customer's OpenAI key still generated images on the platform's.
  - `BaseAgent.ExecuteSingleAction` hands each action a SCOPED RESOLVER on the new `RunActionParams.RuntimeAPIKeyResolver` (a `RuntimeAPIKeyResolver` from `@memberjunction/actions-base`) when the run has runtime keys — one driver class in, one key out. Per dispatch, not on `Context`: the context is one object shared by every action in the run and copied into sub-agent runs, so the resolver is bound to the action it was handed to even under parallel dispatch. The key list itself is never handed to an action, so none can enumerate the run's credentials; a new `actionMayUseRuntimeAPIKey(action, driverClass, params)` hook (default: allow) lets an agent refuse a class to an action, a refusal being the platform key, not an error. Every resolution is logged by action and driver class (never the key). Absent when the run has no keys, so no action has to special-case it.
  - `Generate Image` asks the resolver for its own driver class and falls back to `GetAIAPIKey(driverClass)` — per driver class, exactly as prompts do. Also fixes the vendor-name fallback, which found a key and then passed the empty one to the generator.
  - `@memberjunction/actions-base`: `RunActionParams.RuntimeAPIKeyResolver` + the `RuntimeAPIKeyResolver` type; `RunActionParams.Context` documents the well-known keys BaseAgent stamps.

  No behaviour change for a run with no runtime keys.

- 622f166: An agent run can fix some of an action's input parameters so the model can neither see nor change them (`ExecuteAgentParams.boundActionParams`, A16 of #4789).
  - **`boundActionParams`** is `Record<actionID, Record<parameterName, value>>`. A bound parameter is left out of the action's description in the prompt catalog (including a narrowed catalog), out of its native tool schema, out of the result echoed to the model, out of the model-facing invocation record, and out of what Find Candidate Actions / Find Best Action report (they read the bindings from the action `Context` as `BoundActionParams`). At dispatch the bound value replaces whatever the model (or a Flow step's input mapping) sent under that name; the override is logged with the run and step IDs, and the model's value is never passed on. Bindings reach every sub-agent run and the realtime delegation target, as `actionChanges` do.
  - **Refusals.** A required parameter bound to `null`/`undefined`, or a binding that names no input parameter of the action, refuses the call before it reaches the engine: the reason is logged for the operator, the model is told only that the action is unavailable, and the action is locked out for the rest of the run like a fatal configuration failure (the circuit breaker short-circuits later calls). A binding keyed by anything other than a known Action ID fails the run at its start. An optional parameter bound to nothing is hidden and the action receives no value for it.
  - **Fail closed.** A run with bindings has task graphs withheld (`enableTaskGraphs` is ignored and a graph the model emits anyway fails the step), because a graph's action nodes are dispatched outside the agent's binding gate.
  - **Audit.** `ActionParam` gains an optional `Bound` marker that the action execution log's `Params` keeps (through redaction too), and the agent run step's `InputData` lists the bound names.
  - **Nothing changes without bindings:** the catalog, the tool schema, the dispatched parameters and the action context are byte-for-byte what they were. `ExecuteSingleActionOptions.StepID` is new and optional.
  - **Limits, documented on the field:** a run stores its bindings on `MJ: AI Agent Runs.BoundActionParams`, and a run that continues another (`lastRunId`, including a resume from a stored request) applies them when its caller passes none (`actionChanges` are not persisted, so a resumed run starts without them); the realtime client-direct action path and the `Execute Agent` action (along with Loop, Conditional, Retry and Parallel Execute when run without a `RunScope` that refuses them) dispatch without forwarding `boundActionParams`; an action's own message text may mention a bound value.
  - Two deterministic integration checks (`agent-loop-standin` ALS12, ALS13) cover the dispatched bound value with its `Bound` log marker and the refusal lockout.

  New exports from `@memberjunction/ai-agents`: `BindingsForAction`, `UnboundParams`, `IsBoundParamName`, `ApplyBoundActionParams`, `BoundParamsApplication`, `ActionBindings`. New type in `@memberjunction/ai-core-plus`: `BoundActionParams`.

- 54f6563: Always-On Agent Harness plan, wave 1 (Lessons 6, 4 and the small Lesson 1 fixes):
  - Action failures keep their own result code and `AIDirectives` instead of a bare `ERROR` (the execution log keeps it too), and a refusal by the user's agent policy gets a policy directive rather than "adjust your parameters and retry", even when the call is repeated.
  - `Run Ad-hoc Query` and `Run Stored Query` no longer repeat the rows in `Message`, and render `FormattedResults` only when a `DataFormat` / `OutputFormat` is asked for; with no format the rows travel once, in `Results`.
  - Every action result is tagged `messageType: 'action-result'`, so context recovery and post-run compaction can see it.
  - `_HAS_CONVERSATION_CONTEXT` and `_CONVERSATION_LENGTH` count as volatile child-prompt placeholders; native tool declarations, their parameters and sub-agent tools are emitted in a fixed name order.
  - OpenAI streaming requests ask for the trailing usage chunk (`stream_options.include_usage`), so streamed calls record prompt tokens, cache reads and cost.
  - Anthropic requests place a cache breakpoint on the last tool declaration when one of the four breakpoints is spare.

- 1419ba7: Host-assigned search scopes for agent runs, and `actionChanges` that remove every action are now honored.
  - **`ExecuteAgentParams.SearchScopeIDs`:** the search scopes a host (for example a collaboration space) assigns to a run. They are stamped on every action dispatch as `RunActionParams.RunScope.SearchScopeIDs` and passed to every agent the run starts: sub-agents, `Execute Agent`, realtime delegation and runtime actions. Scoped Search then searches only those scopes (the first when the model names none). The host's assignment stands in for the calling agent's own `SearchScopeAccess` and assigned-scope list, so any agent a host runs can search what the host allows. It never grants: the user's own permission on the scope (`SearchScopePermissionResolver`, new `HostAssigned` input), skill rules, the scope's dimension rules and row-level security still apply. It is read only from the parameter, never from `data`. In such a run the plain Search action refuses (it would search past the host's scopes) and task graphs are withheld (their nodes run without the scopes).
  - **Remove-all `actionChanges`:** `BaseAgent` treated an empty effective action (or sub-agent) list as "not computed" and fell back to the agent's configured set, so a host that limited an agent to zero actions gave all of them back. A computed empty list is now authoritative; a non-empty or uncomputed one behaves as before.

- 0cc6b08: Review fixes for agent run audiences and run scope. No migration, no metadata change.
  - **Audience validation.** A `Mode` naming something `Object.prototype` carries (`'toString'`, `'constructor'`, `'__proto__'`...) passed validation and added no reader, so every gate was skipped. It now fails the run like any unknown mode.
  - **Task graphs in a tenant-scoped run.** A graph's action and agent nodes run with no `RunScope` and no run context, so a Scoped Search node searched outside the run's tenant. Graphs are now withheld, and a model-written graph refused, when the audience adds a reader or the run's validated scope carries a tenant or a secondary dimension. The predicate is `ActionRunScopeIsBounded`, new in actions-base.
  - **The Search action in a tenant-scoped run** is refused (`RUN_SCOPE_UNSUPPORTED`) and the model is pointed at Scoped Search. Search takes no tenant, so it would search across tenants.
  - **One scope for the whole run.** Notes and examples, pre-execution RAG, scoped prompt parts and scoped prompt configs read the scope `initializeAgentRun` validated. That is the scope on the run row and on every action dispatch: trimmed, with `ScopeConfig` defaults applied. A `SecondaryScopes` value that is not a plain object is logged and ignored, not cast.
  - **More paths under an audience.** Client tools are not offered and a client-tools step is refused. The caller's app context is not injected. Memory writes are not saved. Scoped Search's streamed `ProgressEvents`, and the RAG streaming trace, carry no provider counts. No `MJ: AI Agent Requests` row is raised for a Chat or Plan step: answered on the dashboard or the API, it would resume the run without the audience, and no existing field can carry the audience without misusing one the UI shows. The room still answers in the conversation.
  - **Lockout wording.** An action refused for the audience (`AUDIENCE_UNSUPPORTED`) is locked out under a new `'audience'` circuit-breaker reason. The model is told it is unavailable in a shared conversation, not that it hit a configuration or credential error.
  - **Malformed audiences on actions.** `ActionEngine.CheckAudience` refuses every action under a malformed audience. Search and Scoped Search test `!== undefined`, so a `null` audience no longer runs an unbounded search or returns `SourceCounts`.
  - **Execute Agent** passes the calling run's `RunScope` and audience to the nested run as first-class fields. It still does not declare `SupportsAudience`, so it is refused under an audience.
  - **Sub-agent template parameters** also lose the host-only browser, conversation and realtime keys (`HOST_ONLY_AGENT_RUN_DATA_KEYS`, `WithoutHostOnlyAgentRunDataKeys` in ai-core-plus): `clientTools`, `sessionID`, `appContext`, `applicationId`, `conversationId`, `targetAgentID`, `agentSessionId`, `recording` and `realtime*`.
  - **Smaller fixes.**
    - Hydrated readers are cleared when the run ends.
    - Dispatch readers exclude the user the action actually runs as.
    - Inactive users are documented as accepted readers.
    - `Forbidden` rows for a refused reader name the reader's ID and the verdict `Source` only.
    - The `ActionRunScopeValue` drift-guard TSDoc is corrected.
    - Scoped Search's `INVALID_PARAM` messages say exactly what to pass.
  - **Tests.** Unit tests in each package, and `agent-run-audience` (IT119) gains AU8 (prototype-name mode) and AU9 (Search refused in a tenant-scoped run).

  Follow-up: the Scoped Search parameter descriptions in `metadata/actions/.scoped-search.json` are stale. They describe the tenant as supplied per call and say malformed `SecondaryScopes` are skipped. Update them in a metadata PR (a `minor` changeset).

- 0cc6b08: Agent runs bounded by an audience (A6, run level). `ExecuteAgentParams.Audience` (`{ Mode: 'Caller' | 'Intersection', UserIDs }`) names everyone besides the caller who will see a run's output — a shared conversation's other participants — and the run then shows only what the caller **and** every reader may see. It is server-only: a typed field, never read from `data`, so no GraphQL, MCP or A2A client can set it.
  - **Validation and hydration.** `BaseAgent` validates the audience and loads each reader from the server's `UserCache` right after the permission check, refreshing the cache once for an unknown ID. A malformed audience, or an ID no user has, fails the run before any prompt, as a refused permission does. An `'Intersection'` whose only reader is the caller behaves exactly as `'Caller'`. Sub-agents and realtime delegation targets inherit the audience and hydrate it again. `ResolveAudienceUsers` is the override point. Adds a dependency on `@memberjunction/generic-database-provider` (for `UserCache`).
  - **Pre-execution RAG** runs the scope-permission gate for every reader (the reader as `User`, the caller as `ContextUser`); a refused reader skips the scope and writes a `Forbidden` search-log row naming them. Both `Search` and `streamSearch` carry `SearchParams.Audience`.
  - **Notes and examples**: under an audience only shared ones (`UserID` empty) are injected, via a new `SharedOnly` option on `AgentContextInjector` that filters `UserID == null` explicitly on the cache and semantic paths (an undefined `userId` does not mean "shared only" to `AIEngine`'s base filter).
  - **Skipped or refused**: agent data-source preloading and the previous turn's tool-result carry-forward are skipped; task graphs are withheld (a copy of the cached prompt params) and a model-written graph is refused; session-driven (realtime / voice / bridge) runs are refused.
  - **Actions**: `RunActionParams.Audience` is set per dispatch (never on the shared `Context`). `ActionEngineServer.RunAction` refuses, with result code `AUDIENCE_UNSUPPORTED` and without running the action or writing an execution log row, every action whose class does not declare `BaseAction.SupportsAudience` (new, default `false`) and every runtime-defined or deferred action, and normalizes the audience for an action it lets through. `BaseAgent` locks a refused action out for the run. The Search and Scoped Search actions declare support: they pass the audience to the search, Scoped Search runs the per-reader scope gate, and both withhold `SourceCounts`. New in `@memberjunction/actions-base`: `ActionRunAudience`, `ActionAudienceReaders`, `ActionAudienceAddsReader`, `AUDIENCE_UNSUPPORTED_RESULT_CODE`, and `ActionResult.ResultCode` (the raw result code, set whether or not it matches a metadata result code).

  Deferred and documented (TSDoc, `guides/SEARCH_SCOPES_AND_RAG_GUIDE.md`): per-reader scope expansion queries (`ScopeDimensionResolver` binds one `UserID`); `Union`, anchor and narrowing modes (use `PrimaryScope*` / `SecondaryScopes`); a resumed run (`MJAIAgentRequestEntityServer.resumeAgent`) runs as the responder with no audience, because persisting the audience needs a column — an open design point shared with bound action parameters; conversation history and artifacts remain the host's to choose. Agents whose work needs actions other than the two search actions are refused those actions in shared rooms, by design.

  Tests: unit suites for each package, and a new deterministic integration bundle `agent-run-audience` (IT119, AU1–AU6). No migration.

- 0cc6b08: Behaviour change: an agent run now reads its scope and agent-type parameters from `data` only when the server says it may, whatever started the run. The reserved keys are `PrimaryScopeEntityName`, `PrimaryScopeEntityID`, `PrimaryScopeRecordID`, `SecondaryScopes` and `__agentTypePromptParams`. `BaseAgent.Execute` removes them from every run's `data` unless the params set the new server-only `ExecuteAgentParams.TrustReservedRunData`. It logs the removed key names, never the values. The GraphQL resolvers used to strip these keys themselves; the Execute Agent action, MCP (`Run_Agent`, `Execute_*_Agent`), A2A and the Runtime Action bridge (`utilities.agents.Run`) passed them through. That let any user, or a model calling Execute Agent inside a run, choose a run's tenant or turn on task graphs. Now:
  - **Who loses a scope in `data`.** A browser, an Execute Agent action call (from `RunAction`, a user routine or a model), an MCP or A2A request, and a Runtime Action script. Their other `data` keys are unchanged.
  - **Who keeps it.** MJServer's agent-run resolvers set `TrustReservedRunData` for the system user and for API keys holding the `agent:trusted` scope, never for a browser or a widget guest; they now forward `data` as sent. A sub-agent and a realtime delegation target inherit their parent's marker. The model-authored template parameters merged into a sub-agent's `data` still lose the reserved keys either way.
  - **What server code does instead.** It sets the first-class `PrimaryScopeEntityName` / `PrimaryScopeRecordID` / `SecondaryScopes` fields, or sets `TrustReservedRunData` when `data` comes from a caller it trusts.
  - **Shared rule.** `WithAgentRunDataTrustApplied` in ai-core-plus is the one implementation. `AgentRunner`'s returning-visitor scope and `ExecuteSingleAction` called outside a run use it too, so an untrusted data scope no longer suppresses a widget guest's derived visitor scope.
  - **Tests.** Tests that pass `__agentTypePromptParams` as a per-run override now set the marker. The agent memory scoping doc states the rule.

- 660ef45: Add a `RunDecision` GraphQL mutation and `GraphQLAIClient.RunDecision`, so browser code can run a typed decision in one round trip, under the same authorization as `RunAIPrompt`: the API-key `prompt:execute` scope is checked against the ID of the prompt that runs. The mutation refuses scope-limited sessions, and bounds the state and question sizes and the model-call timeout on the server. The `Run Decision` action's question validation moves unchanged to `ParseDecisionQuestions` in `@memberjunction/ai-prompts`, which the action and the mutation now share.
- d26183d: Fix CodeQL insecure-randomness and filesystem-race findings in runtime code (#5574).
  - **Open App installs** download migration and teardown SQL into a fresh private temp directory (`mkdtempSync`) instead of a predictable `mj-app-<name>-<timestamp>` path that reused any directory already there.
  - **Password generation** picks and shuffles characters with `crypto.randomInt`, removing the modulo bias of `randomBytes % length`.
  - **Number pool `Random` selection** and the **Pi harness session id** use `node:crypto` instead of `Math.random`.
  - **SQL log reads** drop the existence check before reading; a missing file is still reported through the existing `ENOENT` handling.

- 0cc6b08: Final review fixes for retrieval scoping. Inside a tenant-scoped agent run, Scoped Search refuses the Global scope and
  a search with no scope; runtime actions hand the run's scope (and audience) to the actions and agents they call
  (`BridgeContext.runScope`/`audience`). Loop, Parallel Execute, Conditional and Retry refuse inside any agent run,
  scoped or not, since the actions they run cannot carry the run's scope. A Scoped Search dispatch that carries the
  run's `RunScope` but not its context (a runtime action's bridge call) counts as a run with no active skill, so a named
  `AISkillID` is refused. The legacy `CreateFile`
  upload needs Write on the storage account and gets the tracked-file rule before it signs an upload URL. The GraphQL
  clients throw when `ExecuteAgentParams` carries the server-only `Audience` or `TrustReservedRunData`. Record Set
  Processor agent runs are trusted for reserved run data, since it comes from the admin-configured input mapping.
- 0cc6b08: Storage permissions: close the gaps a review found around `StorageAccessEvaluator`. The rules, in one place:
  - **Account gate everywhere.** Every path that acts on a storage account for a user asks `StorageAccessEvaluator` first — the GraphQL storage routes, and now the File Storage core actions (Get Download URL, Get Object, Get File Content, Get Metadata, List Objects, Search Storage Files, Object/Directory Exists need `Read`; Get Upload URL, Copy, Move, Delete Object, Create/Delete Directory need `Write`), `List Storage Accounts` (lists only accounts the caller may read) and `BaseFileHandlerAction` (`Write` on the account a save lands in; reads go through the file-ID gate). These actions are reachable by any user through `RunAction` and by any agent. An unknown account name and a refused account return the same `ACCESS_DENIED` result. Zero permission rows on an account still means open (the current product rule, unchanged).
  - **File-ID routes gate the account the row resolves to.** `FileStorageEngine.ResolveFileObject` (new) resolves an `MJ: Files` row's provider to its account, requires the caller's access on it, and applies the tracked-file rule to the row's object. `DownloadUrl`, `GetFileContents`, `CreateMediaAccessToken`, `DeleteFile` and the `UpdateFile` rename (`Write`), `ArtifactFileDownloadUrl`, the conversation-attachment blob store, the agent file handler and `ReadRealtimeRecordingFile` use it, so a row whose `ProviderKey`/`Name` aliases another row's object is refused.
  - **Tracked-file rule.** An object backing an `MJ: Files` row may be read, signed, listed, returned by search, overwritten, moved, copied or deleted only when the caller can read that row (the minimum for a write; `CanWrite` is still required). Applied to the Get Object / Get File Content / Get Metadata / Get Download URL / Get Upload URL / Copy / Move / Delete Object actions, `CreatePreAuthDownloadUrl`/`CreatePreAuthUploadUrl`, `DeleteStorageObject`, `MoveStorageObject` and `CopyStorageObject` (source and destination), `CopyObjectBetweenAccounts` (both ends), `UploadFile` (before `PutObject`), and as a filter on `ListStorageObjects`, `SearchAcrossAccounts`, the List Objects / Search Storage Files actions and `SearchEngine`'s storage hits.
  - **Key canonicalization.** Client and stored keys go through one canonicalizer, `FileStorageBase.NormalizeObjectKey` (default: trim, collapse repeated `/`, strip leading/trailing `/`; S3 overrides it to strip its key prefix the way it addresses keys), and are compared case-insensitively (`LOWER(...)` in SQL). Keys with a `.`/`..` segment, a backslash, a percent-encoded `/`, `\`, `.` or control character, or a raw control character are refused outright.
  - **One object-key rule.** `StorageObjectKeyOf` (new) resolves an `MJ: Files` row to `ProviderKey`, or `Name` when `ProviderKey` is null or empty; the tracked-file lookup, `ResolveFileObject`, the file resolver and the conversation-attachment blob store all use it, so a row stored with an empty `ProviderKey` is checked under the same key it is served from.
  - **Cache refresh on a miss runs as the system user.** `FileStorageEngine.RefreshAfterMiss` (new) reloads the account cache as the MJ system user; `ResolveFileObject`, `GetDriver`, `UploadFile`, the file resolver and the realtime recording store use it instead of a forced `Config` as the caller, which emptied the shared cache for everyone when the caller could not read `MJ: File Storage Accounts`. `GetFileContents` reads a row with no `ProviderKey` from its `Name`, as the other file routes do.
  - **No truncation.** Every evaluator read sets `IgnoreMaxRows`, so the entity row cap can no longer drop an account's rows (which read as "zero rows → open") or a tracked file's row; lookups are batched.
  - **Azure pre-authenticated URLs** are blob-scoped service SAS tokens (`r` to download, `cw` to upload) instead of account-wide SAS tokens; expiry is unchanged (10 minutes).
  - **`MJ: Files` storage location is server-owned on existing rows.** `MJFileEntityServer` refuses a save that changes `ProviderID` or `ProviderKey` on an existing row (including `ReplayOnly`) unless trusted server code sets `AllowStorageLocationChange` (registered in both server-bootstrap class manifests). A new row may still carry a client-chosen `ProviderKey` (Explorer's direct-upload path registers its upload that way); the routes' gate above is what makes such a row harmless.
  - **Search details.** `SearchAcrossAccounts` reports accounts in request order and withholds `totalMatches`/`nextPageToken` once hits are dropped; under an `Audience` storage hits are dropped (re-checked for the caller only; per-reader storage checks are a follow-up). `ListStorageObjects` reads the typed `Configuration` property.

  Also fixed: the `List Storage Providers` action could never run. Its class was registered as `List Storage Accounts`, which no metadata row names; it is now registered under the shipped action's `DriverClass`, `List Storage Providers`.

- b1a656b: Chief of Staff fixes found on a clean install:
  - **Wake results read as text.** An Agent-target routine's run summary, and so its notification, is now the agent's final message instead of the payload JSON (which showed as escaped `&quot;` text). The payload still drives OnChange hashing. An `AgentWake` run no longer turns the wake state it was handed into a "<Agent> Payload" artifact; generated files and media are still saved.
  - **Event-driven wakes are named like the others.** An approval or inter-agent wake routine is named `<Agent> — Wake (<key>)` from the user's policy, instead of `AgentWake (<key>)`.
  - **`Schedule Next Agent Wake` parameters match the code.** The action now declares `WorkstreamKey`, `Timezone`, `WakeAtISO`, `WakeInMinutes`, `WatchedEntities` and `WakeGate`, accepts the already-declared `NextWakeAt` and `DelayMinutes` as the same values, and returns `ScheduledWakeTime`. An agent that sent only the declared names lost the time zone and the workstream key.
  - **Prompt (metadata).** The Chief of Staff prompt lists the columns of the core views, filters every query to the current user, excludes `Information` requests from pending approvals, passes the user's time zone with a recurring wake, and reuses an existing routine's `WorkstreamKey` to change it.

- 953086f: Chief of Staff cockpit: the Priorities & OKRs tab failed with `Invalid column name 'PersonID'` as soon as the signed-in user had a linked `MJ_BizApps_Common: People` record. `ResolvePersonTaskScope` now matches `MJ_BizApps_Tasks: Task Assignments` on the polymorphic assignee pair (`AssigneeEntityID` = the People entity, `AssigneeRecordID` = the person) and takes the People entity ID as a parameter; the cockpit resolves it through its provider and reports no linked person when the BizApps Common app is not installed.

  The cockpit also falls back to an exact, case-insensitive match on the user's email when no People record is linked to their user, so an administrator-entered person works without a manual link.

  The task scope now covers the whole tree of every root objective the person owns: milestones added under their objective by an administrator, a teammate or the agent load with it, whoever created them. Children of a task the person is only assigned to are not pulled in.

  Chief of Staff prompt (metadata): the agent resolves the user's People record (`LinkedUserID`, then email) before reading or writing tasks, sets `CreatedByPersonID` on every task or issue it creates so the cockpit can show them, and, when no person exists, says so and offers to create one, deferring to an administrator on `PERMISSION_DENIED`. The built-in agents guide documents the People record as a setup step. The prompt also tells the user that a scheduled wake reports in the routine's own conversation and a notification rather than in the chat it was asked from, and no longer creates new recurring routines on its own at the end of a wake; the guide documents where wake output lands.

  Chat area: a reply whose row had already settled could stay in the in-flight list, so the composer kept showing "<agent> is working" with a running timer and a Stop button long after the run finished (seen in the overlay after Regenerate-as-fork). Every reconcile path scanned the rows for `In-Progress`, so nothing ever looked at that ID again. The chat area now drops any in-flight ID whose row has settled: after a completion is handled, whatever the context check said after the row was loaded; when a settled row arrives through `OnMessageSent`; and before the reconnect scan.

  A routine run's output is now reachable by click. The dispatcher's in-app notification carries the routine's `conversationId`; clicking it opens that conversation in the Chat app (a notification written before the field existed reads it off the routine, and a routine with no conversation opens in the Routines app). The Routines app's "Conversation" button, which Explorer never handled, deep-links into the Chat app the same way. The Chat app's Conversations resource loads a selected conversation the sidebar does not list (an application-scoped one, such as a wake thread) through the engine, so the title and pinned agent show.

  Chief of Staff cockpit: every wake routine card has "Read Briefing", which opens the routine's conversation in a slide-in reader inside the cockpit (read-only, the embedded chat area), and "Open in Chat", which deep-links into the Chat app. Both are disabled until the routine has run once, since the conversation is created on the first run. The Overview tab's routine list gets the same "Read" button.

  Chief of Staff cockpit: reloads itself when something it shows changes. MJAPI broadcasts every entity save and delete to browsers (a wake run creating an approval request included) as a `remote-invalidate` event; the cockpit now listens for its own entities, reloads once per burst, and defers the reload while its tab is detached.

  Chief of Staff cockpit: a person assigned to a milestone now sees the objective it belongs to. The task scope adds the root above every assigned milestone (read off `RootParentID`), so the assignee's Priorities tab shows the objective card. The objective is shared context, the milestone list is not: the objective's owner (its creator, or a person assigned to the objective itself) sees every milestone, while anyone else sees only the milestones assigned to them, with a "Yours: n of m" note; progress always counts all milestones. Each objective card names its owner (the creator, from the Tasks view's `CreatedByPerson`) beside the people assigned to it. Objective cards and milestone rows show who is assigned, from `MJ_BizApps_Tasks: Task Assignments`, with the signed-in person's own rows highlighted.

  Chief of Staff: to-dos and reminders. The prompt turns a request like "remind me to call Mom on Wednesday" into a General task with a due date (no objective fields) plus a one-shot wake at that time whose reply is the reminder itself. The cockpit Overview gets a "To-dos & Reminders" panel listing open root tasks of to-do types (General, Action Item, Follow-up, Reminder) soonest due first, with overdue and due-today marking and a tick control that marks the task Completed through the `Update Record` action.

  Chief of Staff for regular users: a user with only the `UI` role could not complete onboarding because that role was read-only on `MJ: AI Agent User Policies`, so Configure Agent User Policy failed and the agent claimed to have kept the preferences "in durable memory", which nothing did. The same role could not create `MJ: AI Agent Requests`, so no approval could be raised for such a user. New metadata grants the UI role Create + Update on both entities (`metadata/entity-permissions/.chief-of-staff-permissions.json`). Two server-side entity subclasses keep the rows private: `MJAIAgentUserPolicyEntityServer` (new, in core-entities-server) lets a non-Owner user save only their own policy and defaults `UserID` to the context user on first save; `MJAIAgentRequestEntityServer` now lets a non-Owner user create requests only for themselves and update only requests that were already theirs, judged by the pre-save `RequestForUserID`. Owner-type users and the scheduler's system user are exempt. The prompt tells the agent to report a failed policy save plainly and never to claim the preferences were stored elsewhere.

  Wake routines: "Wake Now" no longer spends a one-shot. It used to set `NextRunAt` to now, which made the dispatcher claim the routine on its next sweep, and a claimed one-shot is Disabled after it runs, so a reminder wanted tomorrow fired today and never again. The scheduling engine gains `UserRoutineDispatcherDriver.RunRoutineNow`, a manual-run path that skips the claim and the wake gate, and a `Run User Routine Now` action (metadata in `metadata/actions/.user-routine-actions.json`) that the cockpit's Wake Now now calls; the caller must own the routine, bookkeeping runs as the scheduler's system user and the target as the owner. The cockpit shows a spent one-shot as "Fired" with the time it ran instead of "Disabled", sorts it below the live schedule, hides Pause/Resume on it, and keeps fired wakes behind a "Show fired" toggle.

  Chief of Staff email: a new outbound email could never become an approval. `Manage My Email Inbox and Drafts` had no send operation (only draft, reply and forward), the prompt named operations the action did not recognise, and the approval request was queued only after a mail provider and the mailbox gate had passed, so a blocked mailbox silently prevented the approval and the agent pasted a draft into the chat instead. The action gains `Send`, accepts the older operation names, and for any sending operation under a sending mode with `RequireApprovalForExternalComms` queues the approval before touching a provider (`APPROVAL_REQUIRED`); on the approved request it is called again with `ConfirmedApprovalRequestID` and only then resolves the provider, failing honestly (`NO_EMAIL_PROVIDER`) when none can act. Metadata declares `Send`, `ConfirmedApprovalRequestID`, `ApprovalRequestID` and the two result codes. The prompt tells the agent to send through the action rather than pre-empt it with a draft when the mailbox preflight looks blocked, and how to act on the approved request.

  Chief of Staff cockpit: an approval request that carries an outbound email can be opened on its card. "View draft" shows To, CC, From, Subject and the body inline, read from the request's `Comments` JSON, and "Copy" puts the draft on the clipboard as plain text (headers, a blank line, the body) for pasting into a mail client. Requests that are not emails are unchanged.

  Chief of Staff email: the provider chooser took the first Active provider named Gmail or Microsoft Graph and gave up when that provider's class was not loaded in the server, so a database with Gmail Active but only Graph and SendGrid installed could never draft or send ("No active communication provider is configured"). Active providers are now tried in preference order, skipping those this server cannot load, and the failure message names what was tried.

  Agent user policies: the `AgentUserPolicyEngine` cache now follows the entity layer. A policy saved anywhere in the process (the cockpit's Governance tab through GraphQL, a script) replaces the cached copy, a delete evicts it, and a remote invalidation from another server clears the cache. Before this the agent kept running on the policy it first loaded until the API restarted, so a Governance edit (DraftOnly to Send on Behalf of User, say) showed on the page but never reached the agent.

  User routines: a one-shot routine created through the entity layer with an explicit `NextRunAt` lost it when a schedule field had been written twice before the first save (for example a default cron cleared to null). After `NewRecord()` a field's first write also becomes its old value, so the cron read dirty while `NextRunAt` did not; the entity server recomputed the time, which for a one-shot with no cron is null, and the dispatcher then disabled the routine after its next run. On an unsaved record a non-null `NextRunAt` now counts as explicit. Found by the new IT22 check. `Run User Routine Now` also returns `ROUTINE_NOT_FOUND` instead of throwing when the caller cannot read the routine.

  Review follow-ups: `Manage My Email Inbox and Drafts` returns `INVALID_OPERATION` for an operation it does not recognise instead of silently listing messages. In the cockpit the to-do done control is an `mjButton` icon button and the "Show fired" toggle is an `mj-filter-chip`.

- 142d524: Record CRUD actions accept every primary-key shape and fail fast on unknown fields; agent request types are cached on the AI engine.
  - `Get Record`, `Update Record` and `Delete Record` now accept the `PrimaryKey` parameter as a plain key-column map, the `CompositeKey` `{ KeyValuePairs }` shape, a JSON string of either, or (single-column keys only) the bare key value, which is mapped onto the entity's key column whatever it is called. A bare value for a composite key is rejected with the required columns listed, and a partial key reports every missing column at once.
  - `Create Record` and `Update Record` return `INVALID_FIELD_NAMES` (with the valid updatable field names) when `Fields` names a field the entity does not have, instead of dropping it and reporting success. Field names resolve case-insensitively against entity metadata, which also covers dynamic entities without a generated class.
  - `AIEngineBase` caches `MJ: AI Agent Request Types` and exposes `AgentRequestTypes`, `GetAgentRequestTypeByName` and the async `ResolveAgentRequestTypeID(name, contextUser)` (ensures the engine is loaded, returns the ID or `null`); `AIEngine` delegates to them and `BaseAgent` resolves a request's type through `ResolveAgentRequestTypeID` instead of a private per-run query.

- 3023468: Durable Execute Agent steps complete: the action's `AgentResult` output carries the field values of the agent run and of any injected memory notes and examples instead of the live entities, which could not be serialized onto the Task row ("Converting circular structure to JSON"). The task-graph action runner now refuses any unstorable output param with a message naming the action and the param.
- 0d61b53: Fix vectorization into a colocated vector database (SQL Server 2025 `VECTOR`, pgvector colocated) when the syncer is built without a provider (#4910).

  `VectorBase.Provider` fell back to the `Metadata` wrapper instead of a real `IMetadataProvider`. The wrapper fails `IsColocatedVectorHost`, so `TryWireColocatedHost` never wired a host and every upsert failed with "requires a host connection". The fallback is now `Metadata.Provider`, and the `as unknown as` casts are gone.

  The callers that build an `EntityVectorSyncer` now pass the provider they already hold: `VectorizeEntityResolver` (the request's provider), `KnowledgeAgent` (the tool call's provider, also for `DuplicateRecordDetector`), the `Vectorize Entity` and `Autotag and Vectorize Content` actions (`params.Provider`), and `KnowledgePipeline`, which gains an optional constructor provider.

- 914e6ff: Field-level security close-out: a denied value never reaches anyone the rule does not entitle.

  The rule is no longer "API output is the perimeter". A denied value may sit in server memory, but must never reach a principal the rule does not entitle: an API caller, an LLM's context, a message recipient, or a reader of a stored artifact such as an embedding, tag or log. See the rewritten `guides/FIELD_LEVEL_SECURITY_GUIDE.md`, including its new §6 developer checklist, the `.claude/rules/field-security.md` rule and the `mj-field-security` skill.

  **An entity object never holds a value its user is denied.** Every hydration path (`Load`, `LoadFromData`, `Hydrate`, RunView `entity_object`, the IS-A parent merge, `SaveEntityGraph` results and the re-read after `Save()`) leaves a restricted user's denied fields `NotLoaded`. So does `NewRecord()`: a new record holds no default for a field its user may not read, so a browser graph create or a new related row no longer sends one. Setting `ContextCurrentUser` on an object that already holds a record narrows it (and its IS-A parent, embedded records and the children of its loaded related-record collections) to the new user; nothing is widened. A read-only cache collection is deliberately not narrowed: its children are the engine's shared objects, which keep engine width and are never serialized to a client. `LoadFromData` given an entity object reads that object's own `GetAll()`, and `CopyFrom` skips the fields its user may not read instead of stopping at the first one. `GetAll()`, `To()`, `GetDataObject(JSON)`, `Fields[].Value` and `JSON.stringify(entity)` are therefore correct without changes. System-user and unrestricted objects keep the zero-copy fast path; shared cache rows are never modified. New: `ProjectEntityValuesForUser` / `ProjectEntityValueRowsForUser` (the one output projection every transport uses), `AssertClientInputWritableForUser`, and `BaseEntity.IsFieldReadableByActiveUser`.

  **Work on behalf of a user runs as that user.**
  - Entity communication previews and sends read recipients and related data as the sender (previously the system user, which bypassed row-level security, entity permissions and field security). A merge field the sender cannot read renders empty.
  - Templates render with the user of each render instead of the first caller's. Callers must pass that user as `ContextUser` (the Entity Document parser, vector sync and duplicate detection now do). A render with no user still runs, but an extension that needs a user (an `{% AIPrompt %}` tag) fails it with an error instead of hanging or falling back to whichever caller first configured the engine. A template error after an `{% AIPrompt %}` tag now fails the render instead of leaving it waiting forever, and a non-string `AIModel` parameter fails it with a clear message.
  - Entity actions load their record as the caller; `execute-agent` and the agent context injector project engine-cached notes and examples for the run's user.
  - A2A builds each task's entity and agent handlers as the authenticated caller, refuses to run with no resolvable user (or a caller whose cached user record is inactive) instead of picking the first cached user, and keeps each task private to its caller.
  - New `UserScopedCacheKey` (`@memberjunction/global`). The agent data-source cache, the Entity Document placeholder cache and the IS-A subtype lookup cache key on the user, so one user's rows are never served to another. The Entity Document placeholder cache is bounded at 10,000 entries, evicted least-recently-used, since its key changes with every record edit. The in-memory vector index is cached per permission class (entity read, effective row filter, denied vector columns), bounded and evicted least-recently-used, and a save reaches a row-filtered class only if that class can read the row.

  **Every transport projects its output and gates its input:** GraphQL CRUD (including the row `DeleteRecord` returns), transaction groups (including the update delta), `SaveEntityGraph`, File, Query and User View resolvers, entity-action results, agent-run and test-run streams, REST, MCP and A2A. Embedded-record request input and `MergeRecords` field maps reject denied and unknown keys with the same message.

  **Behaviour changes to be aware of:**
  - **Client input naming a field the caller cannot read, or no field at all, is rejected** (`Field 'X' cannot be written on entity 'Y'.`), for callers denied anything on the entity. It was silently dropped before. Well-behaved clients never send such keys.
  - **REST `runView` / `runViews` always return `simple` rows**, whatever `ResultType` the request asks for.
  - **CloudEvents and the debug log carry only the primary key and changed field names** for an entity with field security, never values (save events now carry the changed names captured before the save resets dirty state, so the list is no longer empty). Cache-invalidation broadcasts never carry row data for such an entity, and `MJ: Record Changes` rows never ride the record-data broadcast or CloudEvents.
  - **Entity status messages over the websocket go only to the session whose user owns the object**, and never carry a record payload for a delete, for an entity with field security, or for Record Changes. Previously one subscription per entity relayed every event, deletes included with the whole old row, to whichever session subscribed first.
  - **A field-security refusal throws a `FieldSecurityError` from the provider's RunView path** instead of returning `Success: false`. One refused view in a `RunViews` batch fails only that view: it comes back `Success: false` with the refusal's message, and the other views run.
  - **`RunViewsWithCacheCheck` checks entity Read for every item before anything can be answered from the server cache** (an item sent without `cacheStatus` used to be served another user's cached rows unchecked); view-only requests skip the server cache.
  - **Ad-hoc SQL is restricted for every entity, not only those with field security.** For any caller except the system user, every table the statement reads must be an entity base view the caller can read with no row-level filter and no denied field, because raw SQL applies neither. The system user is exempt only when passed explicitly: ad-hoc SQL with no user is refused instead of running as the process user. The provider checks the rendering it executes on every path, including `ExecuteQueryFromSpec` (`TestQuerySQL` used to check one render and execute another).
  - **An ordinal `OrderBy` item (`OrderBy: "3"`) is refused for callers denied anything on the entity**, since it sorts by a column of `SELECT *` that may be denied. Named sorts are checked as before.
  - **Query templates refuse the non-deterministic `random` filter**, since the SQL a caller is checked against and the SQL that runs are rendered separately.
  - **Saved queries without a role list check entity Read on every entity the SQL reads**, for every caller, with the entities derived from the SQL rather than `QueryEntities`. SQL that cannot be read is refused for a user who cannot read every entity.
  - **For a user carrying any field denial, a saved query without a role-list grant is refused when it reads a relation that is not a CTE or an entity's base view or base table**: custom views, synonyms, table-valued functions, temp tables, names in another database, and `EXEC`/`CALL`. What those read cannot be checked. A query whose role list includes the user still runs. This can break existing saved queries over custom reporting views for restricted users; grant them through `MJ: Query Permissions` after reviewing their SQL.
  - **MCP `Run_*_View` and A2A `QueryEntity` run the client clause screen** on caller filters and sorts, as GraphQL and REST do.
  - **Data Context SQL and query items always re-run**, and entity items whose entity has field security (or for which the reader has a row filter) ignore saved `DataJSON` and re-run for the reader.
  - Non-canonical Access spellings (`'deny'`, `'ALLOW'`) are normalized on save.
  - **An `{% AIPrompt %}` tag whose model is missing or whose model call fails now fails the render**, with a user as without one. It used to write "Error: …" into the output, so a communication that used to send with an error in its body now does not send at all.
  - **An entity communication skips a recipient whose address field the sender cannot read**, reporting `Recipient skipped: the sender cannot read the address field` for that recipient (new `Skipped` / `SkipReason` on each result item) and still sending to the others; the run reports `Success: false` when any recipient was skipped. `RunEntityCommunicationByViewID` refuses a view that does not belong to the requested entity.
  - **The A2A agent card is minimal when `a2aServerSettings.userEmail` is not set**: no entity or agent lists (it was previously built as the system user). Set `userEmail` to a service user to advertise what that user may see. When `userEmail` is set but matches no user, `/a2a/agent-card` answers **503** instead of building the card as someone else.
  - **MCP Create/Update entity tool schemas leave out fields the session user may not write or read**, shared per set of denials. For a caller who is denied at least one field on the entity, the MCP Create and Update tools refuse a key that names a field the caller cannot read, or no field at all, with the same message GraphQL and REST use. For a caller denied nothing, unknown keys are ignored, as REST does. A field the caller can read but not create is accepted on Create and left out by the save, so the column takes its default, as at GraphQL and REST; on Update a field the caller can read but not update is rejected by the save.
  - **External vector index results (`FetchEntityVectors`) are filtered by row-level security**: a match is returned only when the caller can read its record; a match without `RecordID` metadata is dropped.
  - The MCP client's OAuth token cache is keyed by connection and user.
  - **`RunAction` output and the action execution log (`Params`, `ResultParams`) are projected** with the new `ProjectActionParamValuesForUser` (`@memberjunction/actions-base`): for the caller on `RunAction`, for the user the action ran for in the log. An entity object in an output parameter is now sent as its projected field values when the user may read its entity (it was dropped from `RunAction` output, and serialized as internal state in the log); one of an entity the user cannot read stays dropped from `RunAction` output and is logged as `null`. A plain object shaped like a row of an entity the user is denied fields on (it carries the primary key and at least 80% of its keys are that entity's fields) loses the denied keys. That heuristic is a backstop. These are not projected: rows without their primary key or with more extra keys, entity objects and rows nested more than 6 levels deep (`ACTION_PARAM_PROJECTION_MAX_DEPTH`), objects with a `toJSON()` method, instances of other classes (dropped from `RunAction` output, but serialized into the log), JSON-string values and `ActionResult.Message`. The log's `UserID` is the user the action ran for, not the engine's configured user.

  **One parse-based gate on every clause a view runs.** New `FieldSecuritySQLGate` resolves identifiers from the dialect-aware SQL scanner, so names in strings and comments are ignored and quoted, bracketed or look-alike spellings are caught. The provider applies it to `ExtraFilter`, `OrderBy`, aggregates, `OverrideExcludeFilter`, search terms spliced into SQL, and a saved view's stored `WhereClause`/`OrderByClause` (including `CustomWhereClause` views and `ViewID`-only requests; the pre-gate reads a saved view's stored sort through its typed `OrderByClause` property). Entities on an external data source get the same gates on the clauses handed to their driver, and their rows are projected for the caller, `ViewID`-only requests included. A saved view's typed properties may not filter a field the caller cannot read (IS-A included), and the refusal throws `FieldSecurityError`. Whole-row constructs (`SELECT *`, `alias.*`, `FOR JSON/XML`, `CHECKSUM(*)`, `NATURAL JOIN`) and unreadable SQL are refused only for callers denied something. For those callers a column that does not exist produces the same error as a denied one, and a name holding a control, format or default-ignorable character is refused (SQL Server still resolves `[Salary]` with a U+2060 word joiner typed after `Sal` to the real column). `SELECT *` inside `EXISTS (…)` stays allowed only without a set operation (`UNION`/`INTERSECT`/`EXCEPT`) or row-picking `ORDER BY`/`OFFSET`/`FETCH`/`LIMIT`. PostgreSQL `U&"…"` identifiers (any case, optional `UESCAPE`) are decoded and checked as the name they spell; a malformed escape makes the text unreadable, so it is refused. This closes the saved-view filter residual.

  **Saved queries enforce field security.** The SQL a run will execute is checked against the caller's denials in every clause, with the entities taken from the SQL rather than `QueryEntities`; `SELECT *` and untraceable columns fail closed. A query's role list (`MJ: Query Permissions`) still authorizes on its own. Agent SQL artifacts and Data Context SQL items go through the ad-hoc SQL authorizer on the read-only connection.

  **Caches.** Server RunView cache slots are segmented by field-security fingerprint, like row-level security, and read-time projection checks every row. Every server path builds the slot key with one method, `ProviderBase.ComputeRunViewCacheFingerprint`. A browser's cached view results are answered "stale" when the user's field-security key has changed.

  **Datasets** keep one full-width shared cache slot per item: a caller denied fields never has them selected, such a narrowed read is not written to the shared slot, rows are projected for the caller on hits and misses, and item filters are gated. **Record Changes** payloads on `ViewID`-only RunViews are projected per row. A restricted user's own saves and deletes now store full-width Record Change payloads: when the saving object is narrower than the entity, the provider reads the stored row once (on the save's connection) and builds `FullRecordJSON` and the old-values side from it, so the audit trail and recycle-bin restores keep the columns the user could not read; `ChangesJSON` still lists only what changed. The snapshot read selects only the columns the saver may not read, runs only when such a column is missing, and inside a transaction group uses the group's own connection; PostgreSQL deletes snapshot old values the same way as SQL Server. A create no longer records a value for a field the user was not allowed to supply.

  **Derived indexes.** Entity Document template data, vector display metadata, Entity Record Document text, duplicate-detection text and reasoning, the record-process inference default mapping and autotagging content leave out any field not readable by every role: one with a `Deny` or `No Access` read rule, no rules at all, or no `Allow` read rule for a role that can read the entity. The rule is `GetIndexRestrictedFieldNames` in `@memberjunction/core`, shared by every consumer; it returns each field under its `Name` and its `CodeName`, since a row selected with an explicit field list is keyed by code name. Related rows an Entity Document pulls in with `Relationship()` leave out the same fields of the related entity and any field the render's user may not read (the join field is kept, under its name and code name). The record-process inference context document (`Context.EntityDocumentID`) renders without the record's own index-restricted fields (unless `Context.Fields` names the fields) and without the run user's denied fields. The Entity Document placeholder cache keys on a hash of the record values (strings JSON-quoted) as well as the user, so a stripped render never gets back a value cached by an unstripped one. Search results, external vector metadata and duplicate candidates are projected per reader. **Admins must re-index** after upgrading: re-vectorize Entity Documents on FLS entities (rebuild external stores such as Pinecone), re-run Entity autotagging, and review tags produced from restricted text.

  **IS-A children inherit their ancestors' field rules.** `EntityInfo.FieldLevelSecurityApplies` (new) is true when the entity's own flag or any ancestor's is on, and every runtime gate uses it, including the Angular form field's read and write checks. Denied sets inherit, but only on the child's mirrors of parent fields. `ParentChain` caches only a complete chain. A subtype selector reaching a denied field gives "no subtype" instead of throwing.

  **Denied-set memo** keys on per-entity generations (self and ancestors) and the user's roles instead of counts; `EntityInfo.InvalidateFieldSecurityCache()` (new) is for in-place rule edits.

  **Configuration guards.** Re-pointing a rule's `RoleID` or `EntityFieldID` is judged against the target it leaves as well as the one it lands on; `MJ: User Roles` updates that move a system-user assignment run the removal guard; the reconciler skips a refused orphan delete instead of aborting. The guards read the system user's roles and the relevant rules from the database instead of caches, the role-assignment guard runs on every save (including `ReplayOnly`), the role-removal guard also judges entities with field security switched off, and a transaction group holding more than one guarded write that concerns the system user is refused (save them one at a time). Parallel guarded saves in one group are refused after the first: the place is reserved when the check passes and given back when the save is refused, returns false or throws. `BaseEngine` logs once when it loads an entity with field security.

  **Source guard.** `check:guards` gains `FieldSecurityEgressCompliance`, which flags `.GetAll(`, `.GetDataObject(`, `.GetDataObjectJSON(`, `.To(`, `JSON.stringify(<entity or rows>)`, `.Fields.map(f => f.Value)` and view results written straight to an HTTP response, in MJServer (resolvers, REST, `generic`, agent sessions, realtime, services, `index.ts`), the MCP and A2A servers, `AI/Agents`, and the Actions, Communication, Templates, SearchEngine and MessagingAdapters packages, unless the `//` comment directly above the line carries `// fls-guard: <reason>` on a line of its own (a marker trailing code does not count).

  **Integration checks can report Skipped mid-run** (`SkipCheck` in `@memberjunction/testing-integration`); an early return used to score as a pass. The new bundles IT133–IT135, and IT92's FC1–FC6, skip instead of passing when a precondition is missing. A new integration-job step (`.github/scripts/check-fls-wire-bundles-ran.mjs`) fails the job when any IT92 or IT134 check skipped or either bundle ran nothing, and their shared fixture reloads metadata before checking the field-security flag and after its teardown, so a stale flag no longer makes it refuse to run.

  **Upgrading.**
  - **Flush RunView cache keys in a persistent shared cache (Redis) when you deploy.** Before this release a restricted user's cache miss could write narrowed rows into the slot unrestricted users read. Unrestricted users' keys do not change, so those rows would keep being served, missing columns, until a save or eviction cleared them. During a rolling deploy older servers keep writing them, so flush once every server runs this release. Browser (IndexedDB) slots for restricted users re-key on their own; the old ones are simply never read again.
  - **Upgrade clients with the server.** Older `@memberjunction/graphql-dataprovider` builds send every field, denied ones included at their defaults, when a transaction group creates a record, and this server refuses that input for a restricted user. Open browser tabs need a reload, and pinned consumers need the matching client release.

- 542795b: Memory-leak audit round 19 fixes.
  - **Ollama**: a request carrying a cancellation token no longer leaves abort listeners on that (long-lived) token. Each request adds one listener, removed when the call or stream ends, and early stream termination safely invokes `iterator.return()` without masking stream errors.
  - **Client tools & Realtime session signals**: `ClientToolRequestManager` session tool definitions are now an LRU with a 6 h idle TTL, capped at 1,000 sessions and 200 tools per session. `RealtimeClientSessionService.combineSignals` now pairs its combined `AbortSignal` with a `Dispose` callback called in `finally` so reused caller signals do not accumulate abort listeners across relayed tool calls.
  - **MCP client**: a failed `connect` now closes the transport it created (falling back to `transport.close()` directly if the client has no attached transport), so a stdio server's child process or an SSE/HTTP stream is no longer orphaned.
  - **Timers**: `ParallelExecuteAction` and the conversation-naming helper clear their timeout timer when the work finishes first.
  - **Dev Tools**: `EventMonitorComponent` and the 7 sibling DevTools `BaseResourceComponent` subclasses call `super.ngOnInit()` / `super.ngOnDestroy()`.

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

- 57096ab: Follow-ups from the review of #5063.
  - A rejected model call that carries an `errorMessage` but no `errorInfo` keeps the classification its message implies (`RateLimit`, `Authentication`, `ContextLengthExceeded`). #5063 made it read as `Unknown`/`Transient`, because the raw result has no `message` for `ErrorAnalyzer` to read. Only out-of-tree drivers reject this way.
  - Run Ad-hoc Query no longer drops a failed analysis. With `ReturnType` `analysis only` it now fails (`ANALYSIS_FAILED`, with the reason) instead of returning `SUCCESS` with no analysis; with `data and analysis` it returns the data plus an `AnalysisError` and says why there is no analysis. The analysis fails by design under a `'RuntimeOnly'` credential scope.

- bea2386: A run can now be restricted to the credentials its caller supplied, so a customer's work never silently runs on the platform's AI keys.

  Key resolution matched per driver class and fell back to the platform for any class the run did not key. A host running work on a customer's own key had no way to say "only these keys": when the customer's Google key was rejected, failover moved to Vertex, found no customer key, and finished the run on the platform's account — reporting success. Internal prompts that dropped `apiKeys` (AI JSON repair, the parallel result selector) reached the platform key the same way with no failover at all.
  - **`CredentialScope: 'Any' | 'RuntimeOnly'`** (`AICredentialScope` in `@memberjunction/ai`) on `ExecuteAgentParams` and `AIModelRunParams` (so `AIPromptParams`). Omitting the parameter means `'Any'`, which resolves keys as before (the fixes below change some defaults regardless). `'RuntimeOnly'` allows only `apiKeys` and a prompt's per-request `credentialId`: every platform source — `AICredentialBinding`s, the vendor's default credential and `AI_VENDOR_API_KEY__*` — is skipped.
  - Every scope decision goes through `CredentialScopeAllows(scope, source)` in `@memberjunction/ai`, where `source` is an `AICredentialSource` — `'Runtime'`, `'PlatformCredential'` or `'Environment'`. Its exhaustive switch makes a new scope value a compile error until it is answered, and an unknown value at runtime throws rather than falling back to the platform.
  - Enforced in `BaseModelRunner.HasCredentialsAvailable` and `ResolveCredentialForExecution`, which every runner shares. Because candidate selection uses the first, failover stays on vendors the caller keyed; a run they do not cover fails with "No suitable model found … credential scope is RuntimeOnly" instead of running on the platform's key.
  - `BaseAgent` carries the scope to every prompt, sub-agent, action, realtime delegate and realtime session in the run. `GetAIAPIKey` and `MakeAIAPIKeyResolver` take an optional `scope`; `RealtimeClientSessionService` drops its `getAPIKeyForDriver` seam under `'RuntimeOnly'`; image and media runner params gain `CredentialScope`.
  - `@memberjunction/actions-base`: `RunActionParams.CredentialScope` (`RuntimeCredentialScope`). Under `'RuntimeOnly'` the `RuntimeAPIKeyResolver`'s answer is final. `Generate Image` honours it, and Summarize Content, Run Ad-hoc Query, Execute AI Prompt and Execute Agent forward it to the prompt or agent they run — they are not handed the run's keys, so under `'RuntimeOnly'` they fail rather than spend the platform's.
  - Decision calls (FinishIf, decision requests, discovery, catalog narrowing, the payload change check) carry the run's execution scope through `AgentDecisionService` (`AgentDecisionAskParams.ExecutionScope`) to `AIDecisionRunner`, and `LLMDecision`'s own chat prompt runs under it (`LLMDecision.ExecutionScope`). Self-check rubrics do too: `ProviderRubricEngine`, `ProviderPromptService` and `ProviderDecisionService` take an optional execution scope, and the rubric evaluation agent runs under it.
  - A model driver is never constructed without a key under a scope that rules out environment keys: the OpenAI and Anthropic SDKs read `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` themselves when handed none, which parallel prompt tasks could reach.
  - Not covered by the scope: retrieval reranking and embeddings outside a prompt run (platform infrastructure), and agent-harness credential grants.
  - **Prompts started on a run's behalf now run under its scope** — user, provider, configuration, `apiKeys`, `credentialId`, `CredentialScope` — via the new `PickPromptExecutionScope` / `AIPromptExecutionScope`: AI JSON repair, the parallel `PromptSelector` judge, `BaseAgent`'s summarize-range and message-compaction sub-calls, conversation compaction (`CompactIfNeededInput.ExecutionScope`) and conversation naming. Each forwarded `contextUser` at most, so each ran on platform keys and the default configuration inside a customer's run. This applies whatever the scope.
  - `ErrorAnalyzer` classifies Google's invalid-key and expired-key responses ("API key not valid" / `API_KEY_INVALID`, "API key expired" / `API_KEY_EXPIRED`, HTTP 400) as `Authentication`. It fell through to `VendorValidationError`, so an invalid key failed over to another vendor instead of failing.
  - **A failed streaming call keeps its driver's classification.** `BaseLLM` rejects a failed stream with its `ChatResult`, not an `Error`. The prompt runner analyzed that object afresh, so an invalid key the driver classified `Authentication`/`Fatal` became `Unknown`/`Transient` with no message: failover continued onto the same dead key, agents retried the step up to their consecutive-failure limit, and every run recorded "Unknown error". `ErrorAnalyzer` now returns an `errorInfo` the value already carries, and the runner records a rejected `ChatResult` as an `Error` with its real message; any other rejected value is classified as itself before it is wrapped. Affects any streamed prompt with a non-retryable error, whatever the credential scope.

- 9a2d7cc: RunView's `TotalRowCount` contract is now explicit: a number is always a real total, and `undefined` means the caller passed `SkipTotalRowCount: true`.

  **Contract change.** `RunViewResult.TotalRowCount` is now optional (`TotalRowCount?: number`). With `SkipTotalRowCount: true` it is always `undefined`, including on a page that was not full, where it used to be the number of rows returned. A caller that needs a total must not pass the flag. Strict TypeScript consumers that read the field will see a compile error; a call without the flag always gets a number, so `?? 0` is safe there. `ResultType: 'count_only'` ignores the flag and always counts.

  `MaxRows: 1` is no longer special-cased: a full page of one row now runs the same count as any other full page and reports the real total. Callers that only read `Results` should pass `SkipTotalRowCount: true` to avoid that second query; about 270 such reads in this repo now do. `SkipTotalRowCount` is now sent over GraphQL, so browser callers can use it too.

- 0cc6b08: The Scoped Search action takes its tenant from the agent run, not from the model (A12.14).

  **Behaviour change.** Inside an agent run, the run's scope is authoritative for Scoped Search. A `PrimaryScopeRecordID` the run does not carry (a different tenant, or any tenant when the run has none) is refused with `INVALID_PARAM` and a `Forbidden` search-log row; with no `PrimaryScopeRecordID` the action searches the run's tenant. `SecondaryScopes` may restate a dimension the run sets only with an equal value; a dimension the run does not set is still added. The host sets the run's scope (`ExecuteAgentParams.PrimaryScopeEntityName` / `PrimaryScopeRecordID` / `SecondaryScopes`), never the model. The resolved tenant goes into both the permission decision and the search, so omitting it no longer drops tenant-scoped deny rows from the decision. A single agent run can no longer search several tenants by passing different values; run one run per tenant. Direct action calls outside an agent run are unaffected.

  **Malformed `SecondaryScopes` now refuses.** Input that is not valid JSON, is not an object, or holds a value other than a string, number, boolean or string array is refused with `INVALID_PARAM`, inside and outside a run. Before, it was logged and dropped, so the search ran without those dimensions. An object value is now accepted as well as a JSON string.
  - **`@memberjunction/actions-base`**: new `RunActionParams.RunScope` (`ActionRunScope`, `ActionRunScopeValue`). It is the run's tenant and secondary dimensions, set per dispatch beside `Audience`, never on the shared `Context`. Fields are `null` when the run is unscoped; the field is absent outside an agent run.
  - **`@memberjunction/ai-agents`**: `ExecuteSingleAction` always stamps `RunScope`. Inside `Execute` it uses the scope `initializeAgentRun` validated and wrote to the run row, with the agent's `ScopeConfig` defaults applied; called directly, it resolves the scope from its params the same way. `ExecuteSubAgent` strips the reserved run-data keys from the model-authored `templateParameters` before merging them into the child's `data`, and logs the key names once. The reserved keys are the scope family and `__agentTypePromptParams`. Without this a model could set a sub-agent's tenant whenever the parent's scope arrived through `data`. The parent's own `data` is passed on unchanged.
  - **`@memberjunction/ai-core-plus`**: new `RESERVED_AGENT_RUN_DATA_KEYS` and `WithoutReservedAgentRunDataKeys`. `@memberjunction/server`'s agent-run `data` guard now uses this shared list instead of its own copy.
  - **`@memberjunction/core-actions`**: Scoped Search resolves the tenant (`resolveTenant`). Forbidden rows now record the tenant they were judged under. TSDoc and `guides/SEARCH_SCOPES_AND_RAG_GUIDE.md` updated.

  Tests: unit tests in each package, and a new check in the deterministic `agent-run-audience` bundle (IT119, AU7). No migration.

- 0cc6b08: Three search trust fixes. Each changes behaviour.

  **External-index hits are always verified against the entity they name.** The permission pass used to skip its ownership check for any result labelled `SourceType: 'entity'` or `'fulltext'` when no row filter applied. Every shipped external-index provider (Azure AI Search, Typesense, Elasticsearch, OpenSearch) labels its hits `'fulltext'`, with the index name as `EntityName` and the document's own id as `RecordID`. So a document in an index named after an entity the user can read was admitted as that entity's row without being checked. A third-party provider could also label its hits `'entity'`. Trust now follows the provider the engine stamped on the result (`ProviderId`), never the label. The new `BaseSearchProvider.ResultsAreRowsOfLabelledEntity` flag (default `false`) is set only by `EntitySearchProvider` and `FullTextSearchProvider`, which read the entity through `RunView`. Every other result is verified, including one with no `ProviderId` and one whose `ProviderId` names no configured provider. Fusion and dedup keep each result's `ProviderId` paired with its own `EntityName`, `RecordID` and `SourceType`, so a merge never upgrades an external hit to trusted. A merge can still lend a result another item's scores: dedup merges items sharing `EntityName` + `RecordID`, but per-scope RRF merges `ScoreBreakdown` across items that share only a `RecordID`, of any entity. A `MJ: Content Items` hit promoted to its origin record is always verified: its provider never read that row. Cost: one `PK IN (...)` read per labelled entity for each search that returns external-index hits. Hits whose document id is not the MJ primary key of the labelled entity are dropped. The entity and full-text lanes cost nothing extra.

  **Naming a scope that cannot be resolved no longer widens the search to a global one.** An inactive, expired or missing scope in `SearchParams.ScopeIDs` used to be skipped. A search whose scopes were all skipped then ran with no scope at all. The GraphQL paths let a caller with a grant on a dead scope do this, because the scope permission check does not look at scope status. Now, if any named scope cannot be resolved, the search is refused: `Success: false`, an error naming the scope, a `LogError`, a `Failure` row in `MJ: Search Execution Logs`, and no provider runs. One dead scope among several also refuses the search, because dropping it silently would change what the caller asked for. The check runs before the result cache. `ExplainScope` agrees with the search. It now reports an inactive or expired scope as unreachable, by name; before, it explained one as searchable. When one requested scope cannot be resolved, it reports every scope in that dry run as unreachable, with the reason.

  **Streamed `provider` events carry counts only.** `streamSearch` used to put each provider's hits on its `provider` event, before the permission pass. That included rows the caller's row filters would drop, unverified external-index hits, and content whose origin record the caller may not read. `SearchKnowledgeStreamResolver` published those hits to the client. A `provider` event now carries `providerName`, `durationMs` and a new `resultCount` (the provider's hit count, capped at `MaxResults`). `results` is always `[]` and is deprecated. Results arrive only in `fused` and `final`. The GraphQL `SearchStreamNotification` gains `ResultCount` and always sends `Results: []` on a provider event, whatever the engine hands it. `GraphQLSearchClient.StreamSearch` requests `ResultCount` (new exported type `SearchStreamClientEvent`). `SearchService.StreamSearch` forwards it. The search overlay, the search results page and the scope form preview now show each provider's count from it, and render rows from `final` only. Pre-execution RAG's streaming trace and the Scoped Search action's `ProgressEvents` report `resultCount`. Like `SourceCounts`, `resultCount` is counted before the permission and audience passes, so don't show it to a room. This replaces the audience-only withholding of partials. Because a newer client requests `ResultCount`, its stream subscription fails against an older server. The reverse also shows: an older client counts each provider's `Results`, which a newer server always sends empty, so its per-provider chips show 0 until the client is upgraded. Search results themselves are unaffected.

  New deterministic integration bundle `IT118 - Search Provider Trust and Unresolvable Scopes` (`search-provider-trust`, SPT1–SPT2).

- a28ce42: Security: the `RunAction` mutation now authorizes each action. Scope-limited sessions (magic-link and widget guests, resource-scoped links) are refused. An Owner may run any action. Any other user needs a role that holds an authorization linked to the action through `MJ: Action Authorizations`; an inactive or denied linked authorization grants nothing, even through its parent. The links, the authorizations and their role grants are all read from the request's provider. An action with no such link runs only when the class that runs it declares `BaseAction.AuthorizesCaller` itself (the Database Designer, rubric and interactive-form actions do); a subclass does not inherit the marker. The client can no longer switch off the action execution log (`SkipActionLog` is ignored).

  `Calculate Expression` now evaluates with a number-only math parser (mathjs 15.2.0) and an allowlist of operators, functions and constants instead of `new Function`, and `Conditional` evaluates with `SafeExpressionEvaluator`. `Run Ad-hoc Query` applies the same checks as `ExecuteAdhocQuery`: it refuses scope-limited sessions, runs only on the read-only database login, and its SQL must pass `ExecuteAdhocQuery`'s table check and timeout limit. MJServer registers both with the action engine at startup (`ActionEngineServer.SetReadOnlyProviderFactory`, `SetAdhocSQLAuthorizer`). Each can be registered once, and a second registration throws. Without them the action refuses.

- b2a9ba1: Security hardening.
  - **SSRF**: the two remaining raw `fetch(url)` calls on caller-controlled URLs in CoreActions — `BaseFileHandlerAction.loadFromURL` (the `FileURL` path every file-handling action shares) and `ReadRSSFeedAction.FetchFeed` — now route through the SSRF-guarded `SafeFetch` from `@memberjunction/network-utils`, matching Web Page Content / HTTP Request / URL Metadata Extractor. Private, loopback, link-local (incl. the 169.254.169.254 cloud-metadata endpoint) and reserved targets are blocked, and every redirect hop is re-validated.
  - **SQL literal escaping**: three MJServer sites interpolating caller-supplied values into `ExtraFilter` without escaping now use `EscapeSQLString` per the repo standard — `UpdateQueryExtended`'s duplicate-name check (`input.Name` / `finalCategoryID`), `FetchEntityVectorsResolver.loadEntityDocument` (`entityDocumentID`), and the `ExampleNewUserSubClass` template's `Email` lookup (which breaks today on legitimate `O'Brien`-style addresses and is the snippet integrators copy).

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
- Updated dependencies [0cc6b08]
- Updated dependencies [622f166]
- Updated dependencies [68bb7e4]
- Updated dependencies [ca853fc]
- Updated dependencies [f555162]
- Updated dependencies [54f6563]
- Updated dependencies [043f418]
- Updated dependencies [1419ba7]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [96d6ec2]
- Updated dependencies [fd780a9]
- Updated dependencies [305c429]
- Updated dependencies [a709bb6]
- Updated dependencies [39b35f1]
- Updated dependencies [d17de94]
- Updated dependencies [7ada797]
- Updated dependencies [e97d95c]
- Updated dependencies [ff3097d]
- Updated dependencies [79279f2]
- Updated dependencies [3fbda62]
- Updated dependencies [62857b4]
- Updated dependencies [eaa9455]
- Updated dependencies [51c469d]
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
- Updated dependencies [822ed69]
- Updated dependencies [15a4333]
- Updated dependencies [d2db108]
- Updated dependencies [dfe40a4]
- Updated dependencies [1da00cb]
- Updated dependencies [d43d86e]
- Updated dependencies [92ecdf9]
- Updated dependencies [b699a37]
- Updated dependencies [bd0ee83]
- Updated dependencies [fd2a410]
- Updated dependencies [0dbd455]
- Updated dependencies [a3539d2]
- Updated dependencies [dde482c]
- Updated dependencies [e8b240f]
- Updated dependencies [db39145]
- Updated dependencies [41274aa]
- Updated dependencies [f7a43b2]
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
- Updated dependencies [db50c6b]
- Updated dependencies [afc1e0e]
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
- Updated dependencies [b1a656b]
- Updated dependencies [953086f]
- Updated dependencies [a9344ad]
- Updated dependencies [e8e6cd6]
- Updated dependencies [142d524]
- Updated dependencies [bb3028a]
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [f4cd5fb]
- Updated dependencies [e1fd4c1]
- Updated dependencies [038a857]
- Updated dependencies [a3d6182]
- Updated dependencies [28fdf22]
- Updated dependencies [4248fb3]
- Updated dependencies [e1dd673]
- Updated dependencies [664baea]
- Updated dependencies [672b4c6]
- Updated dependencies [f3c6161]
- Updated dependencies [0e5ad68]
- Updated dependencies [01fafc6]
- Updated dependencies [9b8a84e]
- Updated dependencies [35ffb95]
- Updated dependencies [5148534]
- Updated dependencies [d29b5c2]
- Updated dependencies [c261eb8]
- Updated dependencies [59e32e0]
- Updated dependencies [50ba290]
- Updated dependencies [ffb3c0f]
- Updated dependencies [b1295d2]
- Updated dependencies [420fc02]
- Updated dependencies [f68e17b]
- Updated dependencies [d122a41]
- Updated dependencies [0a7c255]
- Updated dependencies [0adaf76]
- Updated dependencies [1a95eaf]
- Updated dependencies [6ecb767]
- Updated dependencies [0ff7523]
- Updated dependencies [0ff7523]
- Updated dependencies [520bd09]
- Updated dependencies [520bd09]
- Updated dependencies [f7d5ab5]
- Updated dependencies [ce1a5c3]
- Updated dependencies [64b6fa5]
- Updated dependencies [fcf8e1c]
- Updated dependencies [d86bcbc]
- Updated dependencies [794660a]
- Updated dependencies [ef182be]
- Updated dependencies [42d701e]
- Updated dependencies [1419678]
- Updated dependencies [a1a7e2c]
- Updated dependencies [307da67]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [af6f892]
- Updated dependencies [aaf74ca]
- Updated dependencies [a65dfb8]
- Updated dependencies [7110019]
- Updated dependencies [d6b39c4]
- Updated dependencies [5f0baf7]
- Updated dependencies [f65fec7]
- Updated dependencies [513e608]
- Updated dependencies [ef43cf3]
- Updated dependencies [6e6e3f1]
- Updated dependencies [1d38a22]
- Updated dependencies [b03a928]
- Updated dependencies [9b5b489]
- Updated dependencies [cb205de]
- Updated dependencies [b44c7cf]
- Updated dependencies [0d61b53]
- Updated dependencies [0ab85d7]
- Updated dependencies [9d1eb6a]
- Updated dependencies [0c634ba]
- Updated dependencies [a6f8c1c]
- Updated dependencies [432fe69]
- Updated dependencies [56d7614]
- Updated dependencies [223669e]
- Updated dependencies [9d4a28a]
- Updated dependencies [683f652]
- Updated dependencies [26c0178]
- Updated dependencies [e3db74f]
- Updated dependencies [594f2e0]
- Updated dependencies [914e6ff]
- Updated dependencies [4889fb2]
- Updated dependencies [a8be410]
- Updated dependencies [cd39c95]
- Updated dependencies [b87e4ac]
- Updated dependencies [b2441c3]
- Updated dependencies [69e19c5]
- Updated dependencies [d665a6e]
- Updated dependencies [7316ac3]
- Updated dependencies [8ef5e86]
- Updated dependencies [596855c]
- Updated dependencies [fdf6669]
- Updated dependencies [4c682c1]
- Updated dependencies [f325baa]
- Updated dependencies [2274f42]
- Updated dependencies [9ce7cf4]
- Updated dependencies [0fb3649]
- Updated dependencies [131f3c4]
- Updated dependencies [896334a]
- Updated dependencies [861cbf0]
- Updated dependencies [9096523]
- Updated dependencies [6fd16d2]
- Updated dependencies [63e6af4]
- Updated dependencies [d659bb2]
- Updated dependencies [477b49b]
- Updated dependencies [2c38278]
- Updated dependencies [ccfd553]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [705ab4e]
- Updated dependencies [a7da50b]
- Updated dependencies [0f04590]
- Updated dependencies [0c68021]
- Updated dependencies [dd34a5c]
- Updated dependencies [5fed75a]
- Updated dependencies [e51ce8a]
- Updated dependencies [4c0eaec]
- Updated dependencies [bc0503a]
- Updated dependencies [1cb1d52]
- Updated dependencies [96daca8]
- Updated dependencies [aa912ca]
- Updated dependencies [1d43161]
- Updated dependencies [bbca6b6]
- Updated dependencies [f3fa01e]
- Updated dependencies [0a75bb2]
- Updated dependencies [f26084f]
- Updated dependencies [08a4cfc]
- Updated dependencies [b09fe34]
- Updated dependencies [fe39606]
- Updated dependencies [542795b]
- Updated dependencies [3276daa]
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
- Updated dependencies [fcc3f03]
- Updated dependencies [6d5c6ad]
- Updated dependencies [29b6ec3]
- Updated dependencies [0b406e8]
- Updated dependencies [1141164]
- Updated dependencies [44faf83]
- Updated dependencies [230cdad]
- Updated dependencies [17cc774]
- Updated dependencies [dae1d31]
- Updated dependencies [bfd67c6]
- Updated dependencies [8bac4d6]
- Updated dependencies [575bfae]
- Updated dependencies [c018cb9]
- Updated dependencies [80905a1]
- Updated dependencies [d0cea53]
- Updated dependencies [315e8f7]
- Updated dependencies [4c97994]
- Updated dependencies [397ae9a]
- Updated dependencies [08b3d7b]
- Updated dependencies [35d3c95]
- Updated dependencies [20650af]
- Updated dependencies [cf6aee6]
- Updated dependencies [7e72c86]
- Updated dependencies [dbc3462]
- Updated dependencies [e9ab27b]
- Updated dependencies [b545842]
- Updated dependencies [0cc6b08]
- Updated dependencies [a17a228]
- Updated dependencies [21175fa]
- Updated dependencies [6b08ebf]
- Updated dependencies [4e4c82d]
- Updated dependencies [5fed75a]
- Updated dependencies [ee1f0d9]
- Updated dependencies [ce758af]
- Updated dependencies [db1528d]
- Updated dependencies [a9614be]
- Updated dependencies [89a5b59]
- Updated dependencies [38099f7]
- Updated dependencies [cfb3aab]
- Updated dependencies [fb7ac5d]
- Updated dependencies [8ec184d]
- Updated dependencies [2a7a098]
- Updated dependencies [5a3de97]
- Updated dependencies [0d0ba18]
- Updated dependencies [b6fcb30]
- Updated dependencies [f73e192]
- Updated dependencies [7177e09]
- Updated dependencies [8704df6]
- Updated dependencies [5345e3d]
- Updated dependencies [1ea4085]
- Updated dependencies [975948b]
- Updated dependencies [22c9074]
- Updated dependencies [88b85fc]
- Updated dependencies [24ddecc]
- Updated dependencies [45359c6]
- Updated dependencies [d7e95b9]
- Updated dependencies [373b180]
- Updated dependencies [6b0de38]
- Updated dependencies [aee2d53]
- Updated dependencies [279b93e]
- Updated dependencies [5dc3752]
- Updated dependencies [8420f36]
- Updated dependencies [8ed4049]
- Updated dependencies [6c8798b]
- Updated dependencies [f0c78c3]
- Updated dependencies [4ef13d6]
- Updated dependencies [72dd65c]
- Updated dependencies [25f7b82]
- Updated dependencies [8b90b41]
- Updated dependencies [35ed7b5]
- Updated dependencies [d0df5a1]
- Updated dependencies [d853bf8]
- Updated dependencies [e293b68]
- Updated dependencies [02bb563]
- Updated dependencies [104125c]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [d296edd]
- Updated dependencies [9c2a051]
- Updated dependencies [66fd011]
- Updated dependencies [6a5fb64]
- Updated dependencies [fd84ab1]
- Updated dependencies [0e93e1f]
- Updated dependencies [509d2aa]
- Updated dependencies [68f5c01]
- Updated dependencies [a66f4b0]
- Updated dependencies [196160a]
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
- Updated dependencies [bb33c77]
- Updated dependencies [3ab85f9]
- Updated dependencies [aac148b]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [7fe994a]
- Updated dependencies [a7fd6e9]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [f2f6f4b]
- Updated dependencies [8d1a373]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [a28ce42]
- Updated dependencies [17a4137]
- Updated dependencies [bc0e36f]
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
- Updated dependencies [4b9542c]
- Updated dependencies [28c92e0]
- Updated dependencies [5f707d1]
- Updated dependencies [091e7ea]
- Updated dependencies [369e229]
- Updated dependencies [0cc6b08]
- Updated dependencies [ba00ac7]
- Updated dependencies [3f92ec2]
- Updated dependencies [48d2b32]
- Updated dependencies [8a5d2c0]
- Updated dependencies [94e3a12]
- Updated dependencies [3d633ed]
- Updated dependencies [d13cf6b]
- Updated dependencies [aca4317]
- Updated dependencies [d52f9ba]
- Updated dependencies [3204a32]
- Updated dependencies [4840fff]
- Updated dependencies [ec97ad4]
- Updated dependencies [fb267da]
- Updated dependencies [3cb20c0]
- Updated dependencies [0e5a4cd]
- Updated dependencies [e962151]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [718b01c]
- Updated dependencies [b653746]
- Updated dependencies [d2e89fe]
- Updated dependencies [7b543fb]
- Updated dependencies [57fea6a]
- Updated dependencies [374b1a4]
- Updated dependencies [2c590b0]
- Updated dependencies [1ba9315]
- Updated dependencies [e1f2583]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
- Updated dependencies [c8fb9d7]
- Updated dependencies [ced8414]
- Updated dependencies [8389c99]
- Updated dependencies [2854a2e]
- Updated dependencies [03c085c]
- Updated dependencies [28df136]
- Updated dependencies [74b3e69]
- Updated dependencies [6ab86a7]
- Updated dependencies [d2ccfef]
- Updated dependencies [6b487b8]
- Updated dependencies [b0b2cc9]
- Updated dependencies [dc38250]
- Updated dependencies [5ba9ce9]
- Updated dependencies [666c4e6]
- Updated dependencies [c4993f3]
- Updated dependencies [fc3da91]
- Updated dependencies [49e0bd8]
  - @memberjunction/generic-database-provider@6.2.0
  - @memberjunction/sqlserver-dataprovider@6.2.0
  - @memberjunction/core-entities@6.2.0
  - @memberjunction/ai-agents@6.2.0
  - @memberjunction/ai-prompts@6.2.0
  - @memberjunction/ai@6.2.0
  - @memberjunction/actions-base@6.2.0
  - @memberjunction/aiengine@6.2.0
  - @memberjunction/ai-core-plus@6.2.0
  - @memberjunction/actions@6.2.0
  - @memberjunction/ai-agent-manager@6.2.0
  - @memberjunction/search-engine@6.2.0
  - @memberjunction/global@6.2.0
  - @memberjunction/core-entities-server@6.2.0
  - @memberjunction/ai-engine-base@6.2.0
  - @memberjunction/core@6.2.0
  - @memberjunction/ai-diagrams@6.2.0
  - @memberjunction/ai-vector-sync@6.2.0
  - @memberjunction/content-autotagging@6.2.0
  - @memberjunction/sql-dialect@6.2.0
  - @memberjunction/lists-base@6.2.0
  - @memberjunction/lists@6.2.0
  - @memberjunction/storage@6.2.0
  - @memberjunction/esignature@6.2.0
  - @memberjunction/web-search-engine@6.2.0
  - @memberjunction/clustering-engine@6.2.0
  - @memberjunction/communication-types@6.2.0
  - @memberjunction/communication-engine@6.2.0
  - @memberjunction/credentials@6.2.0
  - @memberjunction/record-set-processor@6.2.0
  - @memberjunction/document-parsing@6.2.0
  - @memberjunction/record-set-processor-base@6.2.0
  - @memberjunction/network-utils@6.2.0
  - @memberjunction/export-engine@6.2.0
  - @memberjunction/integration-engine@6.2.0
  - @memberjunction/ai-mcp-client@6.2.0
  - @memberjunction/record-cloning@6.2.0
  - @memberjunction/interactive-component-types@6.2.0
  - @memberjunction/code-execution@6.2.0
  - @memberjunction/react-linter@6.2.0
  - @memberjunction/ai-betty-bot@6.2.0
  - @memberjunction/record-cloning-base@6.2.0
  - @memberjunction/geo-core@6.2.0
  - @memberjunction/external-change-detection@6.2.0

## 6.2.0-edge.8

### Minor Changes

- 9ce7cf4: PR 1 (6.2-safe fixes) for the Always-On Agent Harness & Core Primitives plan:
  - **MessagingAdapters**: Messages on one Slack/Teams thread are handled one at a time, in arrival order (`inFlightThreadPromises`), so a rapid burst reuses the conversation the first message created instead of starting one conversation and one agent run per message.
  - **Primitive 2 v1 (Metadata-Driven Trust & Taint Tracking)**:
    - Add `IActionConfiguration` (`JSONType` on `MJ: Actions.Config`, exposed as `MJActionEntity.Config_Object`) with `outputTrustLevel?: 'Trusted' | 'SemiTrusted' | 'Untrusted'`, and mark external-content ingestion actions (`Web Search`, `Web Page Content`, `Brave Search`, `Perplexity Search`, `Tavily Search`, `Google Custom Search`, `Manage My Email Inbox and Drafts`, `HTTP Request`, `URL Metadata Extractor`, `Read RSS Feed`, `Execute MCP Tool`) with `outputTrustLevel: "Untrusted"` in `/metadata/actions/`.
    - Add `ActionOutputTrustLevel` (`'Trusted' | 'SemiTrusted' | 'Untrusted'`) to `ActionResultSummary`, `ClientToolMetadata`, and `ClientToolResultSummary`, resolved in `BaseAgent.resolveActionTrustLevel` from `Action.Config_Object?.outputTrustLevel` with optional per-agent/per-run overrides in `LoopAgentTypePromptParams` (`actionTrustLevels`, `trustedActionNames`, `untrustedActionNames`).
    - Escape closing `</untrusted_external_data>` tags and wrap `Untrusted`/`SemiTrusted` action and client-tool outputs in the `<untrusted_external_data source="..." trust="..." warning="...">` envelope in `BaseAgent.formatActionResultsAsMarkdown` and `FormatClientToolResults`.
    - Strip `AIDirectives` from `Untrusted` action outputs and track `_taintedSources` / `IsRunTainted` on `BaseAgent`; a parent run absorbs its sub-agents' sources (`ExecuteAgentResult.taintedSources`), and client-tool trust comes from the same `ResolveClientTools` list the prompt offered.
    - Land memory notes written during tainted runs with `Status = 'Pending'` and taint provenance in `Comments` (`MemoryWriteManager`).
  - **Lesson 6 Remainder (Structured Error Recovery & Fuzzy Matching)**:
    - Add `ActionErrorRecovery` (`Retryable`, `RecoverySuggestion`, `SuggestedValues`, `InvalidParams`, `ValidParameterExample`, `SuggestedNextActions`) to `ActionResultSimple` and `ActionResult`, propagate to `ActionResultSummary`, and render in `BaseAgent.formatActionResultsAsMarkdown`.
    - Classify `PERMISSION_DENIED`, `RUN_SCOPE_UNSUPPORTED`, and `ErrorRecovery.Retryable === false` as `'non-retryable'` (`[CRITICAL/NON_RETRYABLE_FAILURE]`) in `BaseAgent.classifyActionFailure` and `formatActionFailureDirective`.
    - Add fuzzy entity and field suggestions (`SuggestedValues` and `ErrorRecovery`) to `BaseRecordMutationAction` on `ENTITY_NOT_FOUND`, `INVALID_FIELD_NAMES`, and `PERMISSION_DENIED`.
  - **Lesson 1 Vectors 2 & 5 (Prompt Cache Stability)**:
    - Gate mid-loop `CompactAnsweredToolCallArguments` and `pruneAndCompactExpiredMessages` on the configured compaction trigger (`CompactionTriggerPercent`, resolved to `TriggerTokens`) instead of rewriting earlier turns, and the cached prompt prefix with them, on every step.
    - Stage Phase 2 parallel injections (`InjectContextMemory`, `InjectPreExecutionRAG`, `InjectDecisionDiscovery`) into isolated arrays and unshift into `conversationMessages` in a fixed deterministic order after `Promise.all` settles (the ordering half of vector 5; follow-up turns still place new retrieved context ahead of turn 1).

- e69634e: Add interactive architecture diagrams. `@memberjunction/ai-diagrams` validates an MJ Diagram spec (workflow, lifecycle, sequence, dataflow), renders a self-contained SVG whose colors come from `--mj-*` design tokens, and mounts a click-to-inspect viewer with path tracing. New CoreActions `Render Architecture Diagram` and `Get Architecture Diagram Reference`, with `Data Visualization` skill and `Research Report Writer` agent metadata. `@memberjunction/ng-markdown` upgrades embedded diagrams in place, and the `@memberjunction/ng-artifacts` SVG viewer shows every SVG artifact sanitized with `MarkdownService.SanitizeHtml` and inside a shadow root, so the artifact's own CSS stays in the preview. The viewer's `SafeSvgContent` property is removed.

### Patch Changes

- Updated dependencies [62857b4]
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
- Updated dependencies [63e6af4]
- Updated dependencies [477b49b]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [dd34a5c]
- Updated dependencies [e69634e]
- Updated dependencies [db1528d]
- Updated dependencies [373b180]
- Updated dependencies [539dfe3]
- Updated dependencies [ac18db8]
  - @memberjunction/ai-diagrams@6.2.0-edge.8
  - @memberjunction/core@6.2.0-edge.8
  - @memberjunction/core-entities@6.2.0-edge.8
  - @memberjunction/core-entities-server@6.2.0-edge.8
  - @memberjunction/aiengine@6.2.0-edge.8
  - @memberjunction/storage@6.2.0-edge.8
  - @memberjunction/esignature@6.2.0-edge.8
  - @memberjunction/web-search-engine@6.2.0-edge.8
  - @memberjunction/generic-database-provider@6.2.0-edge.8
  - @memberjunction/global@6.2.0-edge.8
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.8
  - @memberjunction/actions-base@6.2.0-edge.8
  - @memberjunction/actions@6.2.0-edge.8
  - @memberjunction/ai-core-plus@6.2.0-edge.8
  - @memberjunction/ai-agents@6.2.0-edge.8
  - @memberjunction/document-parsing@6.2.0-edge.8
  - @memberjunction/content-autotagging@6.2.0-edge.8
  - @memberjunction/integration-engine@6.2.0-edge.8
  - @memberjunction/search-engine@6.2.0-edge.8
  - @memberjunction/ai-prompts@6.2.0-edge.8
  - @memberjunction/ai-agent-manager@6.2.0-edge.8
  - @memberjunction/ai-engine-base@6.2.0-edge.8
  - @memberjunction/clustering-engine@6.2.0-edge.8
  - @memberjunction/ai-mcp-client@6.2.0-edge.8
  - @memberjunction/ai-vector-sync@6.2.0-edge.8
  - @memberjunction/code-execution@6.2.0-edge.8
  - @memberjunction/communication-types@6.2.0-edge.8
  - @memberjunction/communication-engine@6.2.0-edge.8
  - @memberjunction/credentials@6.2.0-edge.8
  - @memberjunction/external-change-detection@6.2.0-edge.8
  - @memberjunction/interactive-component-types@6.2.0-edge.8
  - @memberjunction/lists@6.2.0-edge.8
  - @memberjunction/react-linter@6.2.0-edge.8
  - @memberjunction/record-cloning-base@6.2.0-edge.8
  - @memberjunction/record-cloning@6.2.0-edge.8
  - @memberjunction/record-set-processor-base@6.2.0-edge.8
  - @memberjunction/record-set-processor@6.2.0-edge.8
  - @memberjunction/geo-core@6.2.0-edge.8
  - @memberjunction/ai@6.2.0-edge.8
  - @memberjunction/ai-betty-bot@6.2.0-edge.8
  - @memberjunction/sql-dialect@6.2.0-edge.8
  - @memberjunction/lists-base@6.2.0-edge.8
  - @memberjunction/export-engine@6.2.0-edge.8
  - @memberjunction/network-utils@6.2.0-edge.8

## 6.2.0-edge.7

### Minor Changes

- 0fb3649: Follow-ups to host-assigned search scopes (#6234), from review:
  - **Scoped Search's `ScopeID` description** (the text the model reads) now states the host rule: in a run whose host assigned search scopes, only those can be searched, the host's first is used when no ScopeID is given, and any other scope is refused.
  - **A host-assigned Global scope in a tenant-scoped run** is still refused, now with a message that says the host assigned it, instead of advising a ScopeID that would be refused too.
  - **`ExecuteAgentParams.SearchScopeIDs`** documents that an empty list means not assigned; to forbid search, remove Scoped Search with `actionChanges`.
  - **`ActionRunScope.SearchScopeIDs`** is typed `string[]`, which is what BaseAgent produces (the key is absent when nothing was assigned).

- 4c0eaec: Local embeddings move to `@huggingface/transformers` 4.3.1 and can switch models safely; EmbeddingGemma 2 is available as an opt-in model.
  - `MJ_DEFAULT_LOCAL_EMBEDDING_MODEL` names the local model every process embeds with (default: the highest-PowerRank active local model). Agent note, example, tag and query indexes leave out vectors from other models, a save re-embeds such a row, and the new "Re-embed Local Vectors" action moves them all.
  - Embedding calls take an optional `inputType` (`'query' | 'document'`); Cohere and Bedrock map it natively, and catalog prefixes come from `ModelConfiguration.Embedding`. `LocalEmbedding` batches, honors `dimensions`, truncates to the catalog's `MaxInputTokens`, and sizes ONNX Runtime's thread pool to the CPUs the process may use (in a 2-CPU container, queries were about 10× faster).
  - A failed embed now returns `null` from `AIEngine.EmbedText` instead of an empty vector.

  **Upgrade notes:**
  - After upgrading, run `mj ai actions run -n "Re-embed Local Vectors" --param "Force=true"`, then restart the MJ server processes. The new runtime changes all-mpnet-base-v2's vectors (about 0.95 cosine on Linux x64) under the same model ID, and long texts are now truncated at `MaxInputTokens` (256 tokens for all-MiniLM-L6-v2, matching sentence-transformers).
  - A `MJ_DEFAULT_LOCAL_EMBEDDING_MODEL` that names no active local model turns local embedding off, with an error. An inactive model is no longer picked as the default.
  - TagEngine embeds with the default local model whenever one exists, even if the "Tag Semantic Matching" prompt names a hosted model.
  - `LocalEmbedding` honors a vector index's `Dimensions`: a value above the model's size now fails instead of being ignored.
  - The GraphQL `EmbedText` mutation's `modelSize: 'medium'` now means the default local model.
  - `LocalEmbedding` no longer reads the `useQuantized` / `localURL` settings or `TRANSFORMERS_LOCAL_URL`; it always loads the 8-bit weights.

- b0b2cc9: Add Video Studio (`@memberjunction/video-studio-core`, `@memberjunction/video-studio`, `@memberjunction/video-studio-render-worker`), including the Video Studio orchestrator agent and its Pre-Production, Render, Critic, and Repair stages, deterministic G1–G6 quality gates and rubric scoring, optional spoken voiceover narration (`VideoNarrationSpec.Enabled`) with automatic `<audio>` track injection in `BuildRenderBundle`, the isolated HyperFrames render worker and `LocalWorker`, `Remote`, and `Docker` render drivers, the Video Studio application (`Productions`, `Brand Kits`, `Archetypes`) with a built-in `ng-conversations` right-side slide-in copilot pinned to the Video Studio agent, the `Video Production` artifact type and viewer plugin, the `Produce Video` action, and the `VideoStudio.SetupHealth` remote operation and setup health card. Add general `MJ: Brand Kits` (`@memberjunction/ng-brand-kits`) for shared palette, typography, logo, voice, and generation policy management. The Video Studio pages share one right-side slide-in (chat from the first open, the brief above the composer, Iterate on the same conversation), pages can hide the floating chat bubble with `SuppressChatOverlay` in their agent context, and `@memberjunction/ng-brand-kits` adds a brand kit creator with a live preview. Add video generation (`BaseVideoGenerator`, `AIVideoRunner`, the Black Forest Labs FLUX 3 video driver, the `Generate Video` action, and `Per Second` pricing unit support), pre-call generation spend-cap enforcement, and FLUX.2 Pro endpoint, polling, and reported-cost recording fixes. Generated assets are always disclosed in the viewer, inline preview, review notes, and manifest provenance, never stand in for data or `NeverInvent` items, and any integrity criterion failure or synthetic person violation blocks delivery even when repair rounds are exhausted.

  Add the `Consult` sub-agent chat-handling channel (`AIAgent.ChatHandlingOption`, `AIAgent.MaxSubAgentConsultRounds`, `AIAgentRelationship.ChatHandlingOption`), caller-chosen sub-agent configuration presets (`AIAgentRelationship.ConfigurationPresetID`), sub-agent consultation and `resumeRunId` resumption across child, related, parallel, and native sub-agent paths, and root escalation to `MJ: AI Agent Requests` when consult rounds are exhausted. Add peer-to-peer Sage transfers (`Handoff` step type, inline `mj-agent-handoff-card`, conversation ownership chrome, and `FollowHandoffs` messaging-adapter support). `SaveAgentRunMedia` now persists `FileID` on `MJ: AI Agent Run Medias` rows, the artifact viewer registers dedicated Video and Audio plugins, and `AgentScheduledJobDriver` forwards `ConfigurationID` when starting scheduled agent runs.

  Task graphs opted in through agent metadata (`enableTaskGraphs`) now run through `LoopAgentType` with merged prompt parameters and parent hierarchy cycle guards. Explicit `@Sage` mentions or clicking Return to Sage ends specialist agent continuity in every conversation. Follow-up messages to a continued specialist agent resolve that agent's own configuration preset rather than forwarding the conversation manager's preset. Typing a reply in the conversation thread resumes an open sub-agent consult escalated to the user, matching the requests dashboard flow. `ChatHandlingOption = 'Retry'` re-prompts the loop and returns a sub-agent's question to the parent as a result rather than ending the run, capped by the unproductive-retry limit. Claude Opus 5.5, Claude Fable 5.1, Claude Sonnet 5.5, and Gemini 3.8 Flash now declare Image and File (and Gemini also Audio and Video) input modalities; Computer Use auto-select now picks Claude Opus 5.5 or Claude Fable 5.1 instead of the text-only fallback, which can change that feature's cost, and chat file attachments turn on for agents using these models. Also harden regex parsing in `@memberjunction/ai-form-builder` and `@memberjunction/database-designer-core` against polynomial backtracking (ReDoS).

  The Video Studio render worker requires Node >= 22 and system `ffmpeg` on `PATH`; the `Docker` render driver is recommended for production deployments.

### Patch Changes

- 54f6563: Always-On Agent Harness plan, wave 1 (Lessons 6, 4 and the small Lesson 1 fixes):
  - Action failures keep their own result code and `AIDirectives` instead of a bare `ERROR` (the execution log keeps it too), and a refusal by the user's agent policy gets a policy directive rather than "adjust your parameters and retry", even when the call is repeated.
  - `Run Ad-hoc Query` and `Run Stored Query` no longer repeat the rows in `Message`, and render `FormattedResults` only when a `DataFormat` / `OutputFormat` is asked for; with no format the rows travel once, in `Results`.
  - Every action result is tagged `messageType: 'action-result'`, so context recovery and post-run compaction can see it.
  - `_HAS_CONVERSATION_CONTEXT` and `_CONVERSATION_LENGTH` count as volatile child-prompt placeholders; native tool declarations, their parameters and sub-agent tools are emitted in a fixed name order.
  - OpenAI streaming requests ask for the trailing usage chunk (`stream_options.include_usage`), so streamed calls record prompt tokens, cache reads and cost.
  - Anthropic requests place a cache breakpoint on the last tool declaration when one of the four breakpoints is spare.

- 1419ba7: Host-assigned search scopes for agent runs, and `actionChanges` that remove every action are now honored.
  - **`ExecuteAgentParams.SearchScopeIDs`:** the search scopes a host (for example a collaboration space) assigns to a run. They are stamped on every action dispatch as `RunActionParams.RunScope.SearchScopeIDs` and passed to every agent the run starts: sub-agents, `Execute Agent`, realtime delegation and runtime actions. Scoped Search then searches only those scopes (the first when the model names none). The host's assignment stands in for the calling agent's own `SearchScopeAccess` and assigned-scope list, so any agent a host runs can search what the host allows. It never grants: the user's own permission on the scope (`SearchScopePermissionResolver`, new `HostAssigned` input), skill rules, the scope's dimension rules and row-level security still apply. It is read only from the parameter, never from `data`. In such a run the plain Search action refuses (it would search past the host's scopes) and task graphs are withheld (their nodes run without the scopes).
  - **Remove-all `actionChanges`:** `BaseAgent` treated an empty effective action (or sub-agent) list as "not computed" and fell back to the agent's configured set, so a host that limited an agent to zero actions gave all of them back. A computed empty list is now authoritative; a non-empty or uncomputed one behaves as before.

- b1a656b: Chief of Staff fixes found on a clean install:
  - **Wake results read as text.** An Agent-target routine's run summary, and so its notification, is now the agent's final message instead of the payload JSON (which showed as escaped `&quot;` text). The payload still drives OnChange hashing. An `AgentWake` run no longer turns the wake state it was handed into a "<Agent> Payload" artifact; generated files and media are still saved.
  - **Event-driven wakes are named like the others.** An approval or inter-agent wake routine is named `<Agent> — Wake (<key>)` from the user's policy, instead of `AgentWake (<key>)`.
  - **`Schedule Next Agent Wake` parameters match the code.** The action now declares `WorkstreamKey`, `Timezone`, `WakeAtISO`, `WakeInMinutes`, `WatchedEntities` and `WakeGate`, accepts the already-declared `NextWakeAt` and `DelayMinutes` as the same values, and returns `ScheduledWakeTime`. An agent that sent only the declared names lost the time zone and the workstream key.
  - **Prompt (metadata).** The Chief of Staff prompt lists the columns of the core views, filters every query to the current user, excludes `Information` requests from pending approvals, passes the user's time zone with a recurring wake, and reuses an existing routine's `WorkstreamKey` to change it.

- 953086f: Chief of Staff cockpit: the Priorities & OKRs tab failed with `Invalid column name 'PersonID'` as soon as the signed-in user had a linked `MJ_BizApps_Common: People` record. `ResolvePersonTaskScope` now matches `MJ_BizApps_Tasks: Task Assignments` on the polymorphic assignee pair (`AssigneeEntityID` = the People entity, `AssigneeRecordID` = the person) and takes the People entity ID as a parameter; the cockpit resolves it through its provider and reports no linked person when the BizApps Common app is not installed.

  The cockpit also falls back to an exact, case-insensitive match on the user's email when no People record is linked to their user, so an administrator-entered person works without a manual link.

  The task scope now covers the whole tree of every root objective the person owns: milestones added under their objective by an administrator, a teammate or the agent load with it, whoever created them. Children of a task the person is only assigned to are not pulled in.

  Chief of Staff prompt (metadata): the agent resolves the user's People record (`LinkedUserID`, then email) before reading or writing tasks, sets `CreatedByPersonID` on every task or issue it creates so the cockpit can show them, and, when no person exists, says so and offers to create one, deferring to an administrator on `PERMISSION_DENIED`. The built-in agents guide documents the People record as a setup step. The prompt also tells the user that a scheduled wake reports in the routine's own conversation and a notification rather than in the chat it was asked from, and no longer creates new recurring routines on its own at the end of a wake; the guide documents where wake output lands.

  Chat area: a reply whose row had already settled could stay in the in-flight list, so the composer kept showing "<agent> is working" with a running timer and a Stop button long after the run finished (seen in the overlay after Regenerate-as-fork). Every reconcile path scanned the rows for `In-Progress`, so nothing ever looked at that ID again. The chat area now drops any in-flight ID whose row has settled: after a completion is handled, whatever the context check said after the row was loaded; when a settled row arrives through `OnMessageSent`; and before the reconnect scan.

  A routine run's output is now reachable by click. The dispatcher's in-app notification carries the routine's `conversationId`; clicking it opens that conversation in the Chat app (a notification written before the field existed reads it off the routine, and a routine with no conversation opens in the Routines app). The Routines app's "Conversation" button, which Explorer never handled, deep-links into the Chat app the same way. The Chat app's Conversations resource loads a selected conversation the sidebar does not list (an application-scoped one, such as a wake thread) through the engine, so the title and pinned agent show.

  Chief of Staff cockpit: every wake routine card has "Read Briefing", which opens the routine's conversation in a slide-in reader inside the cockpit (read-only, the embedded chat area), and "Open in Chat", which deep-links into the Chat app. Both are disabled until the routine has run once, since the conversation is created on the first run. The Overview tab's routine list gets the same "Read" button.

  Chief of Staff cockpit: reloads itself when something it shows changes. MJAPI broadcasts every entity save and delete to browsers (a wake run creating an approval request included) as a `remote-invalidate` event; the cockpit now listens for its own entities, reloads once per burst, and defers the reload while its tab is detached.

  Chief of Staff cockpit: a person assigned to a milestone now sees the objective it belongs to. The task scope adds the root above every assigned milestone (read off `RootParentID`), so the assignee's Priorities tab shows the objective card. The objective is shared context, the milestone list is not: the objective's owner (its creator, or a person assigned to the objective itself) sees every milestone, while anyone else sees only the milestones assigned to them, with a "Yours: n of m" note; progress always counts all milestones. Each objective card names its owner (the creator, from the Tasks view's `CreatedByPerson`) beside the people assigned to it. Objective cards and milestone rows show who is assigned, from `MJ_BizApps_Tasks: Task Assignments`, with the signed-in person's own rows highlighted.

  Chief of Staff: to-dos and reminders. The prompt turns a request like "remind me to call Mom on Wednesday" into a General task with a due date (no objective fields) plus a one-shot wake at that time whose reply is the reminder itself. The cockpit Overview gets a "To-dos & Reminders" panel listing open root tasks of to-do types (General, Action Item, Follow-up, Reminder) soonest due first, with overdue and due-today marking and a tick control that marks the task Completed through the `Update Record` action.

  Chief of Staff for regular users: a user with only the `UI` role could not complete onboarding because that role was read-only on `MJ: AI Agent User Policies`, so Configure Agent User Policy failed and the agent claimed to have kept the preferences "in durable memory", which nothing did. The same role could not create `MJ: AI Agent Requests`, so no approval could be raised for such a user. New metadata grants the UI role Create + Update on both entities (`metadata/entity-permissions/.chief-of-staff-permissions.json`). Two server-side entity subclasses keep the rows private: `MJAIAgentUserPolicyEntityServer` (new, in core-entities-server) lets a non-Owner user save only their own policy and defaults `UserID` to the context user on first save; `MJAIAgentRequestEntityServer` now lets a non-Owner user create requests only for themselves and update only requests that were already theirs, judged by the pre-save `RequestForUserID`. Owner-type users and the scheduler's system user are exempt. The prompt tells the agent to report a failed policy save plainly and never to claim the preferences were stored elsewhere.

  Wake routines: "Wake Now" no longer spends a one-shot. It used to set `NextRunAt` to now, which made the dispatcher claim the routine on its next sweep, and a claimed one-shot is Disabled after it runs, so a reminder wanted tomorrow fired today and never again. The scheduling engine gains `UserRoutineDispatcherDriver.RunRoutineNow`, a manual-run path that skips the claim and the wake gate, and a `Run User Routine Now` action (metadata in `metadata/actions/.user-routine-actions.json`) that the cockpit's Wake Now now calls; the caller must own the routine, bookkeeping runs as the scheduler's system user and the target as the owner. The cockpit shows a spent one-shot as "Fired" with the time it ran instead of "Disabled", sorts it below the live schedule, hides Pause/Resume on it, and keeps fired wakes behind a "Show fired" toggle.

  Chief of Staff email: a new outbound email could never become an approval. `Manage My Email Inbox and Drafts` had no send operation (only draft, reply and forward), the prompt named operations the action did not recognise, and the approval request was queued only after a mail provider and the mailbox gate had passed, so a blocked mailbox silently prevented the approval and the agent pasted a draft into the chat instead. The action gains `Send`, accepts the older operation names, and for any sending operation under a sending mode with `RequireApprovalForExternalComms` queues the approval before touching a provider (`APPROVAL_REQUIRED`); on the approved request it is called again with `ConfirmedApprovalRequestID` and only then resolves the provider, failing honestly (`NO_EMAIL_PROVIDER`) when none can act. Metadata declares `Send`, `ConfirmedApprovalRequestID`, `ApprovalRequestID` and the two result codes. The prompt tells the agent to send through the action rather than pre-empt it with a draft when the mailbox preflight looks blocked, and how to act on the approved request.

  Chief of Staff cockpit: an approval request that carries an outbound email can be opened on its card. "View draft" shows To, CC, From, Subject and the body inline, read from the request's `Comments` JSON, and "Copy" puts the draft on the clipboard as plain text (headers, a blank line, the body) for pasting into a mail client. Requests that are not emails are unchanged.

  Chief of Staff email: the provider chooser took the first Active provider named Gmail or Microsoft Graph and gave up when that provider's class was not loaded in the server, so a database with Gmail Active but only Graph and SendGrid installed could never draft or send ("No active communication provider is configured"). Active providers are now tried in preference order, skipping those this server cannot load, and the failure message names what was tried.

  Agent user policies: the `AgentUserPolicyEngine` cache now follows the entity layer. A policy saved anywhere in the process (the cockpit's Governance tab through GraphQL, a script) replaces the cached copy, a delete evicts it, and a remote invalidation from another server clears the cache. Before this the agent kept running on the policy it first loaded until the API restarted, so a Governance edit (DraftOnly to Send on Behalf of User, say) showed on the page but never reached the agent.

  User routines: a one-shot routine created through the entity layer with an explicit `NextRunAt` lost it when a schedule field had been written twice before the first save (for example a default cron cleared to null). After `NewRecord()` a field's first write also becomes its old value, so the cron read dirty while `NextRunAt` did not; the entity server recomputed the time, which for a one-shot with no cron is null, and the dispatcher then disabled the routine after its next run. On an unsaved record a non-null `NextRunAt` now counts as explicit. Found by the new IT22 check. `Run User Routine Now` also returns `ROUTINE_NOT_FOUND` instead of throwing when the caller cannot read the routine.

  Review follow-ups: `Manage My Email Inbox and Drafts` returns `INVALID_OPERATION` for an operation it does not recognise instead of silently listing messages. In the cockpit the to-do done control is an `mjButton` icon button and the "Show fired" toggle is an `mj-filter-chip`.

- 9a2d7cc: RunView's `TotalRowCount` contract is now explicit: a number is always a real total, and `undefined` means the caller passed `SkipTotalRowCount: true`.

  **Contract change.** `RunViewResult.TotalRowCount` is now optional (`TotalRowCount?: number`). With `SkipTotalRowCount: true` it is always `undefined`, including on a page that was not full, where it used to be the number of rows returned. A caller that needs a total must not pass the flag. Strict TypeScript consumers that read the field will see a compile error; a call without the flag always gets a number, so `?? 0` is safe there. `ResultType: 'count_only'` ignores the flag and always counts.

  `MaxRows: 1` is no longer special-cased: a full page of one row now runs the same count as any other full page and reports the real total. Callers that only read `Results` should pass `SkipTotalRowCount: true` to avoid that second query; about 270 such reads in this repo now do. `SkipTotalRowCount` is now sent over GraphQL, so browser callers can use it too.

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
- Updated dependencies [b1a656b]
- Updated dependencies [953086f]
- Updated dependencies [f4cd5fb]
- Updated dependencies [038a857]
- Updated dependencies [794660a]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [f65fec7]
- Updated dependencies [0fb3649]
- Updated dependencies [896334a]
- Updated dependencies [d659bb2]
- Updated dependencies [2c38278]
- Updated dependencies [ccfd553]
- Updated dependencies [4c0eaec]
- Updated dependencies [bc0503a]
- Updated dependencies [bbca6b6]
- Updated dependencies [6779eed]
- Updated dependencies [0b406e8]
- Updated dependencies [c018cb9]
- Updated dependencies [397ae9a]
- Updated dependencies [cf6aee6]
- Updated dependencies [89a5b59]
- Updated dependencies [38099f7]
- Updated dependencies [d7e95b9]
- Updated dependencies [6b0de38]
- Updated dependencies [4ef13d6]
- Updated dependencies [8b90b41]
- Updated dependencies [509d2aa]
- Updated dependencies [9a2d7cc]
- Updated dependencies [36a3f9e]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [3f92ec2]
- Updated dependencies [48d2b32]
- Updated dependencies [94e3a12]
- Updated dependencies [aca4317]
- Updated dependencies [d2e89fe]
- Updated dependencies [7b543fb]
- Updated dependencies [c8fb9d7]
- Updated dependencies [b0b2cc9]
  - @memberjunction/ai-agents@6.2.0-edge.7
  - @memberjunction/actions@6.2.0-edge.7
  - @memberjunction/actions-base@6.2.0-edge.7
  - @memberjunction/ai-core-plus@6.2.0-edge.7
  - @memberjunction/search-engine@6.2.0-edge.7
  - @memberjunction/global@6.2.0-edge.7
  - @memberjunction/core-entities-server@6.2.0-edge.7
  - @memberjunction/ai@6.2.0-edge.7
  - @memberjunction/aiengine@6.2.0-edge.7
  - @memberjunction/core-entities@6.2.0-edge.7
  - @memberjunction/generic-database-provider@6.2.0-edge.7
  - @memberjunction/core@6.2.0-edge.7
  - @memberjunction/content-autotagging@6.2.0-edge.7
  - @memberjunction/ai-engine-base@6.2.0-edge.7
  - @memberjunction/ai-vector-sync@6.2.0-edge.7
  - @memberjunction/integration-engine@6.2.0-edge.7
  - @memberjunction/lists@6.2.0-edge.7
  - @memberjunction/ai-prompts@6.2.0-edge.7
  - @memberjunction/interactive-component-types@6.2.0-edge.7
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.7
  - @memberjunction/react-linter@6.2.0-edge.7
  - @memberjunction/clustering-engine@6.2.0-edge.7
  - @memberjunction/communication-engine@6.2.0-edge.7
  - @memberjunction/esignature@6.2.0-edge.7
  - @memberjunction/geo-core@6.2.0-edge.7
  - @memberjunction/record-cloning@6.2.0-edge.7
  - @memberjunction/record-set-processor@6.2.0-edge.7
  - @memberjunction/record-set-processor-base@6.2.0-edge.7
  - @memberjunction/external-change-detection@6.2.0-edge.7
  - @memberjunction/sql-dialect@6.2.0-edge.7
  - @memberjunction/ai-agent-manager@6.2.0-edge.7
  - @memberjunction/ai-mcp-client@6.2.0-edge.7
  - @memberjunction/ai-betty-bot@6.2.0-edge.7
  - @memberjunction/code-execution@6.2.0-edge.7
  - @memberjunction/communication-types@6.2.0-edge.7
  - @memberjunction/credentials@6.2.0-edge.7
  - @memberjunction/storage@6.2.0-edge.7
  - @memberjunction/record-cloning-base@6.2.0-edge.7
  - @memberjunction/web-search-engine@6.2.0-edge.7
  - @memberjunction/document-parsing@6.2.0-edge.7
  - @memberjunction/lists-base@6.2.0-edge.7
  - @memberjunction/export-engine@6.2.0-edge.7
  - @memberjunction/network-utils@6.2.0-edge.7

## 6.2.0-edge.6

### Minor Changes

- cc36de5: Add Alternate Base Views (MJ Canon Layer 1): allow entities to register governed SQL views (`MJ: Entity Alternate Base Views`) that maintain 100% column parity with the canonical `BaseView` while returning curated row subsets (such as `Active` members or `Open` orders), with full support across `RunView`, `RunViews`, `BaseEngine`, `LocalCacheManager`, `CodeGen` column-parity validation, `QueryEntity.AlternateBaseViewID` lineage extraction, `QueryGen`, `Lists`, `DataContext`, `GetEntityDetails`, and `MJExplorer` Data Explorer / Entity Viewer.
- cc41d33: Chief of Staff Phase 2: Executive Cockpit, event-driven agent wakes, and a per-user OAuth prototype.
  - **Executive Cockpit (`ChiefOfStaffDashboardComponent`, `@memberjunction/ng-dashboards`).** A new Explorer surface registered as `ChiefOfStaffDashboard` with four tabs: an overview of counts, Priorities & OKRs built from `MJ_BizApps_Tasks: Tasks` when that OpenApp is installed, Approvals & Wakes (one-click Approve/Reject on pending `MJ: AI Agent Requests`, Wake Now / pause / resume on `MJ: User Routines` of type `AgentWake`), and a Governance tab that edits the user's `MJ: AI Agent User Policies` row. Tab, health filter and search round-trip through query params. The cockpit publishes read-only agent context and navigation tools; approvals, policy saves, wakes and task edits are deliberately not exposed to the agent. Metadata adds an opt-in `Chief of Staff` application whose only nav item is the cockpit.
  - **Event-driven agent wakes (`AgentWakeTriggerService`, `@memberjunction/ai-agents`).** When an action-created `MJ: AI Agent Requests` row moves from `Requested` to `Approved`, `Rejected` or `Responded`, or a new inter-agent request is created, `MJAIAgentRequestEntityServer.Save()` upserts a one-shot `AgentWake` routine with the resolved request in `resumeState`, so the owning user's agent runs on the dispatcher's next sweep instead of waiting for its cron. A routing method for inbound utility-mailbox email is included but has no ingestion caller yet.
  - **Per-user OAuth 2.0 (3LO) prototype (`CommunicationUserOAuthService`, `@memberjunction/core-actions`; `@memberjunction/credentials`).** PKCE S256 authorization flow with four enterprise gates (admin opt-in, allowed email domains, allowed tenant IDs, strict principal match) and owner-bound credential storage: `CredentialEngine.StoreUserDelegatedCredential` / `GetUserDelegatedCredential` / `RevokeUserDelegatedCredential`, with `CredentialOwnerMismatchError` thrown when a delegated credential is resolved by a different user. Off by default: the administrator gates (`AllowUserDelegatedOAuth`, `AllowedEmailDomains`, `AllowedOAuthTenantIDs`) live on `MJ: Communication Providers` and credentials are stored through `CredentialEngine`; there are no API routes or token transport implementation yet, and no communication provider consumes the stored token.
  - **Chief of Staff actions.** Approval requests created by the calendar/email, inter-agent and outbound-call actions now carry the `Approval` request type. The agent prompt template and action descriptions name the BizApps entities correctly (`MJ_BizApps_Tasks: Tasks`, `MJ_BizApps_Issues: Issues`) and warn against querying system catalogs.
  - **Review follow-ups.** The approval-creating actions resolve the `Approval` type through `AIEngine.Instance.ResolveAgentRequestTypeID` (the request-type cache shipped with the CRUD key-shape fix) instead of a hardcoded id (new result code `REQUEST_TYPE_NOT_FOUND`); the cockpit resolves the agent by name too. The inter-agent and outbound-call actions are renamed after what they do: `Send Inter-Agent Request` (`SendInterAgentRequestAction`, envelope type `InterAgentCoordinationEnvelope`, delivery mode `InterAgent`; the previous `InterAgentCoS` value is still accepted on in-flight rows) and `Prepare Outbound Call Brief` (`PrepareOutboundCallBriefAction`, `OutboundCallBrief`). `AgentWakeTriggerService` resolves inbound-mailbox senders through `UserCache` (roles loaded) and serializes wake upserts per user, agent and workstream. `CredentialEngine` hides `UserOAuth3LO:*` rows from the shared accessors (`Credentials`, `GetCredentialById`, `GetCredentialByName`, `GetDefaultCredentialForType`), checks the stored owner before overwriting a delegated row, and serializes the delegated create path.

- 281724a: Round 2 Citizen Agent Builder feedback fixes and local development JWT auth provider (`local`):
  - **Local Development Mock/Test JWT Auth (`local`)**: Added `LocalDevProvider` in `@memberjunction/auth-providers`, `/auth/dev-login` and `/auth/dev-users` endpoints in `@memberjunction/server` backed by `MagicLinkKeyManager` RS256 signing, `MJLocalDevProvider` in `@memberjunction/ng-auth-services`, and `AuthProvider: "local"` support in `@memberjunction/installer`. Enforced strict security guards: server startup refuses to boot if `MJ_DEV_AUTH_ENABLED=true` when `NODE_ENV=production`, and `/auth/dev-login` / `/auth/dev-users` reject any non-localhost request (`X-Forwarded-For`, `Forwarded`, `X-Real-IP`, `CF-Connecting-IP`, `Sec-Fetch-Site: cross-site`, `Host`, `Origin`, `Referer`, and socket remote address).
  - **Single-Tarball OpenApp Archive Download**: Updated `GitHubClient` in `@memberjunction/open-app-engine` to download and extract `.sql` migrations from a single repository `.tar.gz` archive stream (`downloadTarballArchive`) instead of per-directory and per-file Contents/Blob API calls, avoiding anonymous GitHub API rate limits and large-file truncation.
  - **Flow Agent & CLI Execution Fixes**: Enabled in-process `inRun` execution for Flow agents when no `AgentStepNode` task handler is registered, populated `userMessage` and `payload` in Flow prompt step context, supported multiple starting steps and join deferral, added `--prompt-file` (`-f`) to `mj ai agents run`, and wired `ClientClauseScreen` entity-view authorization for ad-hoc queries in `@memberjunction/ai-cli`.
  - **Query Action Output & Truncation**: Updated `RunStoredQueryAction` and `RunAdhocQueryAction` in `@memberjunction/core-actions` to populate structured `Results`, `RowCount`, and `TotalRowCount` output parameters, raised default `ColumnMaxLength` to `500`, and appended `...[truncated]` when values are truncated.
  - **Citizen Builder Template & Turbo Pass-Through**: Updated `citizen-builder` starter template to default to `Loop` agents, bind Docker host ports to `127.0.0.1`, pass `AI_VENDOR_API_KEY__*` and `MJ_*` through `turbo.json`, auto-select free host ports and unique `COMPOSE_PROJECT_NAME` in `mj agent init`, and added `AI_TURBO_ENV_PASSTHROUGH` doctor check in `@memberjunction/installer`.

- 1090caa: Add the content pipeline framework: Discover, Extract, Tag, Segment, Embed and Delete stages that run over
  Content Sources, Items and Chunks through Record Set Processing's new `Pipeline Stage` work type. One
  working record passes between stages, each well-known field carrying a confidence score so stages resolve
  a shared field on merit. Only the hydrator and committer touch the database, so a test run is the same
  code with commits withheld.

  The stages reuse what MJ already has. Discover and Extract call the Content Source Type's existing driver
  (new optional `Discover` and `Fetch` on `AutotagBase`); file-type detection reads `MJ: Content File Types`
  (new `ByteSignature`, `IsText`, `ExtractorKey` columns, seeded in metadata); durable copies go through
  `FileStorageEngine.UploadFile`; Tag, Embed and Delete share the autotagger's prompt helpers and its new
  `ContentVectorInfrastructure`, which also routes a source or content type that names only a `VectorIndexID`
  (with no `EmbeddingModelID`) to that index using the index's own `EmbeddingModelID`. Document parsing moves
  into `@memberjunction/document-parsing`, used by Get File Content (which now trims extracted PDF and Word
  text) and the pipeline. Record Set Processing gains a per-work-type tracker pairing, so scheduled and
  on-change runs record the same detail rows as manual ones. Additionally, `AutotagLocalFileSystem` skips
  symbolic links and recurses into subfolders during tagging; `AutotagCloudStorage` normalizes extensions
  written with or without a leading dot and prefers the provider's first configured `MJ: File Storage Accounts`
  row over environment variables; `NormalizeAutotagKeywords` in `@memberjunction/content-autotagging` drops blank
  tag names; and `ContentItemTagBridge` in `@memberjunction/tag-engine` delegates `MJ: Tagged Items` creation to
  `TagEngine.CreateTaggedItem` (updating the stored weight on re-tagging).

- 5b41d48: fix: the SQL a prompt is asked to write, and the connection its result is re-executed on, are both chosen from `provider.PlatformKey`

  MemberJunction assumed SQL Server wherever an agent touched SQL. Two faces of the same problem, fixed together.

  **The prompts taught T-SQL unconditionally.** `sql-query-writer` opened with "you are the world's greatest expert in Microsoft SQL Server and T-SQL"; the shipped query-generation prompts taught `ISNULL`, `DATEADD`, `GETDATE` and `[bracketed]` identifiers with no dialect token anywhere under `metadata/prompts`. A PostgreSQL tenant's agent burned LLM turns writing T-SQL, failing, retrying and failing again.

  The dialect now reaches templates as a **system placeholder**, not a registry of TemplateIDs: `_SQL_DIALECT`, `_SQL_DIALECT_NAME` and `_SQL_DIALECT_RULES` resolve on every prompt render from the request's own provider (falling back to `Metadata.Provider`, then to SQL Server). Any template that references them is parameterised — nothing has to be registered, so a template added later cannot be left off a list. `_SQL_DIALECT_RULES` is composed by `SQLDialect.PromptGuidance` from the dialect's own primitives (`QuoteIdentifier`, `LimitClause`, `IsNull`, `DateAddExpression`, `NewUUID`, …), so implementing a dialect is sufficient to get correct guidance — there is no second per-dialect prose table to maintain.

  **The ad-hoc read-only path reached for an mssql pool.** `AdhocQueryResolver.ExecuteAdhocQuery` required a SQL Server `ConnectionPool` from `context.dataSources` before it would run anything. A PostgreSQL provider never populates one, so every ad-hoc query on PG returned "No read-only data source available for ad-hoc query execution" — rendered downstream as "Showing cached data" — even though the `GetReadOnlyProvider` call directly beneath it already knew the tenant was PostgreSQL. Both questions (which dialect to render, and what to execute on) now come from the same read-only provider, and execution goes through `provider.ExecuteSQL`, which every platform implements.

  Also fixed: `Run Ad-hoc Query` resolved `{{query:"..."}}` composition macros against a hardcoded `'sqlserver'`, and `QueryBuilderAgent` re-formatted every tenant's SQL with `sql-formatter`'s `tsql` language.

  **The SQL safety allowlists were T-SQL vocabularies.** `ALLOWED_SQL_FUNCTIONS` (`@memberjunction/global`) and `ALLOWED_SQL_KEYWORDS` (`@memberjunction/core`) listed only SQL Server's read-only names, so an ordinary PostgreSQL expression was refused before it ever reached a database that would have run it: `DATE_TRUNC('month', CreatedAt)` came back as "Function 'DATE_TRUNC' is not allowed", and `ARRAY_AGG(Name)` failed both the function allowlist and the "an aggregate context must contain an aggregate" rule. Both lists now carry the UNION of the supported dialects' read-only vocabulary — deliberately, and documented in the code: these are deny-by-default SAFETY screens, not dialect grammars, and a PostgreSQL name that reaches a SQL Server tenant is rejected by the SQL Server parser on its own. Nothing that writes, escalates, or reaches outside the statement was added, and `DANGEROUS_SQL_KEYWORDS` is still checked first, so a name on the allowlist can never unblock one that is denied.

  **The row cap's safety net still emitted `TOP`.** `ensureRowLimit`'s AST path (`QueryPagingEngine.WrapWithMaxRows`) was already dialect-aware, but the `catch` arm beneath it rewrote `SELECT` to `SELECT TOP n` unconditionally. That arm is reached precisely when the AST path could not understand the SQL — so on a PostgreSQL tenant a query that merely confused the parser came back as SQL that could not parse at all. The fallback now asks the same `resolvePlatform()` seam as the rest of the action, appends `LIMIT n` on PostgreSQL, and treats an existing `LIMIT` as already capped.

  New in `@memberjunction/core`: `ResolvePlatformKey`, `DEFAULT_DATABASE_PLATFORM`, `DescribeSQLDialectForPrompt`, `DescribeSQLDialectName`, `ResolveSQLFormatterLanguage`. New in `@memberjunction/sql-dialect`: `SQLDialect.DisplayName`, `SQLDialect.FormatterLanguage`, `SQLDialect.PromptGuidance`, `IsSupportedPlatform`, `SupportedPlatforms`.

  Behaviour on SQL Server tenants is unchanged: every fallback resolves to `sqlserver`, the historical default.

### Patch Changes

- 622f166: An agent run can fix some of an action's input parameters so the model can neither see nor change them (`ExecuteAgentParams.boundActionParams`, A16 of #4789).
  - **`boundActionParams`** is `Record<actionID, Record<parameterName, value>>`. A bound parameter is left out of the action's description in the prompt catalog (including a narrowed catalog), out of its native tool schema, out of the result echoed to the model, out of the model-facing invocation record, and out of what Find Candidate Actions / Find Best Action report (they read the bindings from the action `Context` as `BoundActionParams`). At dispatch the bound value replaces whatever the model (or a Flow step's input mapping) sent under that name; the override is logged with the run and step IDs, and the model's value is never passed on. Bindings reach every sub-agent run and the realtime delegation target, as `actionChanges` do.
  - **Refusals.** A required parameter bound to `null`/`undefined`, or a binding that names no input parameter of the action, refuses the call before it reaches the engine: the reason is logged for the operator, the model is told only that the action is unavailable, and the action is locked out for the rest of the run like a fatal configuration failure (the circuit breaker short-circuits later calls). A binding keyed by anything other than a known Action ID fails the run at its start. An optional parameter bound to nothing is hidden and the action receives no value for it.
  - **Fail closed.** A run with bindings has task graphs withheld (`enableTaskGraphs` is ignored and a graph the model emits anyway fails the step), because a graph's action nodes are dispatched outside the agent's binding gate.
  - **Audit.** `ActionParam` gains an optional `Bound` marker that the action execution log's `Params` keeps (through redaction too), and the agent run step's `InputData` lists the bound names.
  - **Nothing changes without bindings:** the catalog, the tool schema, the dispatched parameters and the action context are byte-for-byte what they were. `ExecuteSingleActionOptions.StepID` is new and optional.
  - **Limits, documented on the field:** a run stores its bindings on `MJ: AI Agent Runs.BoundActionParams`, and a run that continues another (`lastRunId`, including a resume from a stored request) applies them when its caller passes none (`actionChanges` are not persisted, so a resumed run starts without them); the realtime client-direct action path and the `Execute Agent` action (along with Loop, Conditional, Retry and Parallel Execute when run without a `RunScope` that refuses them) dispatch without forwarding `boundActionParams`; an action's own message text may mention a bound value.
  - Two deterministic integration checks (`agent-loop-standin` ALS12, ALS13) cover the dispatched bound value with its `Bound` log marker and the refusal lockout.

  New exports from `@memberjunction/ai-agents`: `BindingsForAction`, `UnboundParams`, `IsBoundParamName`, `ApplyBoundActionParams`, `BoundParamsApplication`, `ActionBindings`. New type in `@memberjunction/ai-core-plus`: `BoundActionParams`.

- 142d524: Record CRUD actions accept every primary-key shape and fail fast on unknown fields; agent request types are cached on the AI engine.
  - `Get Record`, `Update Record` and `Delete Record` now accept the `PrimaryKey` parameter as a plain key-column map, the `CompositeKey` `{ KeyValuePairs }` shape, a JSON string of either, or (single-column keys only) the bare key value, which is mapped onto the entity's key column whatever it is called. A bare value for a composite key is rejected with the required columns listed, and a partial key reports every missing column at once.
  - `Create Record` and `Update Record` return `INVALID_FIELD_NAMES` (with the valid updatable field names) when `Fields` names a field the entity does not have, instead of dropping it and reporting success. Field names resolve case-insensitively against entity metadata, which also covers dynamic entities without a generated class.
  - `AIEngineBase` caches `MJ: AI Agent Request Types` and exposes `AgentRequestTypes`, `GetAgentRequestTypeByName` and the async `ResolveAgentRequestTypeID(name, contextUser)` (ensures the engine is loaded, returns the ID or `null`); `AIEngine` delegates to them and `BaseAgent` resolves a request's type through `ResolveAgentRequestTypeID` instead of a private per-run query.

- 914e6ff: Field-level security close-out: a denied value never reaches anyone the rule does not entitle.

  The rule is no longer "API output is the perimeter". A denied value may sit in server memory, but must never reach a principal the rule does not entitle: an API caller, an LLM's context, a message recipient, or a reader of a stored artifact such as an embedding, tag or log. See the rewritten `guides/FIELD_LEVEL_SECURITY_GUIDE.md`, including its new §6 developer checklist, the `.claude/rules/field-security.md` rule and the `mj-field-security` skill.

  **An entity object never holds a value its user is denied.** Every hydration path (`Load`, `LoadFromData`, `Hydrate`, RunView `entity_object`, the IS-A parent merge, `SaveEntityGraph` results and the re-read after `Save()`) leaves a restricted user's denied fields `NotLoaded`. So does `NewRecord()`: a new record holds no default for a field its user may not read, so a browser graph create or a new related row no longer sends one. Setting `ContextCurrentUser` on an object that already holds a record narrows it (and its IS-A parent, embedded records and the children of its loaded related-record collections) to the new user; nothing is widened. A read-only cache collection is deliberately not narrowed: its children are the engine's shared objects, which keep engine width and are never serialized to a client. `LoadFromData` given an entity object reads that object's own `GetAll()`, and `CopyFrom` skips the fields its user may not read instead of stopping at the first one. `GetAll()`, `To()`, `GetDataObject(JSON)`, `Fields[].Value` and `JSON.stringify(entity)` are therefore correct without changes. System-user and unrestricted objects keep the zero-copy fast path; shared cache rows are never modified. New: `ProjectEntityValuesForUser` / `ProjectEntityValueRowsForUser` (the one output projection every transport uses), `AssertClientInputWritableForUser`, and `BaseEntity.IsFieldReadableByActiveUser`.

  **Work on behalf of a user runs as that user.**
  - Entity communication previews and sends read recipients and related data as the sender (previously the system user, which bypassed row-level security, entity permissions and field security). A merge field the sender cannot read renders empty.
  - Templates render with the user of each render instead of the first caller's. Callers must pass that user as `ContextUser` (the Entity Document parser, vector sync and duplicate detection now do). A render with no user still runs, but an extension that needs a user (an `{% AIPrompt %}` tag) fails it with an error instead of hanging or falling back to whichever caller first configured the engine. A template error after an `{% AIPrompt %}` tag now fails the render instead of leaving it waiting forever, and a non-string `AIModel` parameter fails it with a clear message.
  - Entity actions load their record as the caller; `execute-agent` and the agent context injector project engine-cached notes and examples for the run's user.
  - A2A builds each task's entity and agent handlers as the authenticated caller, refuses to run with no resolvable user (or a caller whose cached user record is inactive) instead of picking the first cached user, and keeps each task private to its caller.
  - New `UserScopedCacheKey` (`@memberjunction/global`). The agent data-source cache, the Entity Document placeholder cache and the IS-A subtype lookup cache key on the user, so one user's rows are never served to another. The Entity Document placeholder cache is bounded at 10,000 entries, evicted least-recently-used, since its key changes with every record edit. The in-memory vector index is cached per permission class (entity read, effective row filter, denied vector columns), bounded and evicted least-recently-used, and a save reaches a row-filtered class only if that class can read the row.

  **Every transport projects its output and gates its input:** GraphQL CRUD (including the row `DeleteRecord` returns), transaction groups (including the update delta), `SaveEntityGraph`, File, Query and User View resolvers, entity-action results, agent-run and test-run streams, REST, MCP and A2A. Embedded-record request input and `MergeRecords` field maps reject denied and unknown keys with the same message.

  **Behaviour changes to be aware of:**
  - **Client input naming a field the caller cannot read, or no field at all, is rejected** (`Field 'X' cannot be written on entity 'Y'.`), for callers denied anything on the entity. It was silently dropped before. Well-behaved clients never send such keys.
  - **REST `runView` / `runViews` always return `simple` rows**, whatever `ResultType` the request asks for.
  - **CloudEvents and the debug log carry only the primary key and changed field names** for an entity with field security, never values (save events now carry the changed names captured before the save resets dirty state, so the list is no longer empty). Cache-invalidation broadcasts never carry row data for such an entity, and `MJ: Record Changes` rows never ride the record-data broadcast or CloudEvents.
  - **Entity status messages over the websocket go only to the session whose user owns the object**, and never carry a record payload for a delete, for an entity with field security, or for Record Changes. Previously one subscription per entity relayed every event, deletes included with the whole old row, to whichever session subscribed first.
  - **A field-security refusal throws a `FieldSecurityError` from the provider's RunView path** instead of returning `Success: false`. One refused view in a `RunViews` batch fails only that view: it comes back `Success: false` with the refusal's message, and the other views run.
  - **`RunViewsWithCacheCheck` checks entity Read for every item before anything can be answered from the server cache** (an item sent without `cacheStatus` used to be served another user's cached rows unchecked); view-only requests skip the server cache.
  - **Ad-hoc SQL is restricted for every entity, not only those with field security.** For any caller except the system user, every table the statement reads must be an entity base view the caller can read with no row-level filter and no denied field, because raw SQL applies neither. The system user is exempt only when passed explicitly: ad-hoc SQL with no user is refused instead of running as the process user. The provider checks the rendering it executes on every path, including `ExecuteQueryFromSpec` (`TestQuerySQL` used to check one render and execute another).
  - **An ordinal `OrderBy` item (`OrderBy: "3"`) is refused for callers denied anything on the entity**, since it sorts by a column of `SELECT *` that may be denied. Named sorts are checked as before.
  - **Query templates refuse the non-deterministic `random` filter**, since the SQL a caller is checked against and the SQL that runs are rendered separately.
  - **Saved queries without a role list check entity Read on every entity the SQL reads**, for every caller, with the entities derived from the SQL rather than `QueryEntities`. SQL that cannot be read is refused for a user who cannot read every entity.
  - **For a user carrying any field denial, a saved query without a role-list grant is refused when it reads a relation that is not a CTE or an entity's base view or base table**: custom views, synonyms, table-valued functions, temp tables, names in another database, and `EXEC`/`CALL`. What those read cannot be checked. A query whose role list includes the user still runs. This can break existing saved queries over custom reporting views for restricted users; grant them through `MJ: Query Permissions` after reviewing their SQL.
  - **MCP `Run_*_View` and A2A `QueryEntity` run the client clause screen** on caller filters and sorts, as GraphQL and REST do.
  - **Data Context SQL and query items always re-run**, and entity items whose entity has field security (or for which the reader has a row filter) ignore saved `DataJSON` and re-run for the reader.
  - Non-canonical Access spellings (`'deny'`, `'ALLOW'`) are normalized on save.
  - **An `{% AIPrompt %}` tag whose model is missing or whose model call fails now fails the render**, with a user as without one. It used to write "Error: …" into the output, so a communication that used to send with an error in its body now does not send at all.
  - **An entity communication skips a recipient whose address field the sender cannot read**, reporting `Recipient skipped: the sender cannot read the address field` for that recipient (new `Skipped` / `SkipReason` on each result item) and still sending to the others; the run reports `Success: false` when any recipient was skipped. `RunEntityCommunicationByViewID` refuses a view that does not belong to the requested entity.
  - **The A2A agent card is minimal when `a2aServerSettings.userEmail` is not set**: no entity or agent lists (it was previously built as the system user). Set `userEmail` to a service user to advertise what that user may see. When `userEmail` is set but matches no user, `/a2a/agent-card` answers **503** instead of building the card as someone else.
  - **MCP Create/Update entity tool schemas leave out fields the session user may not write or read**, shared per set of denials. For a caller who is denied at least one field on the entity, the MCP Create and Update tools refuse a key that names a field the caller cannot read, or no field at all, with the same message GraphQL and REST use. For a caller denied nothing, unknown keys are ignored, as REST does. A field the caller can read but not create is accepted on Create and left out by the save, so the column takes its default, as at GraphQL and REST; on Update a field the caller can read but not update is rejected by the save.
  - **External vector index results (`FetchEntityVectors`) are filtered by row-level security**: a match is returned only when the caller can read its record; a match without `RecordID` metadata is dropped.
  - The MCP client's OAuth token cache is keyed by connection and user.
  - **`RunAction` output and the action execution log (`Params`, `ResultParams`) are projected** with the new `ProjectActionParamValuesForUser` (`@memberjunction/actions-base`): for the caller on `RunAction`, for the user the action ran for in the log. An entity object in an output parameter is now sent as its projected field values when the user may read its entity (it was dropped from `RunAction` output, and serialized as internal state in the log); one of an entity the user cannot read stays dropped from `RunAction` output and is logged as `null`. A plain object shaped like a row of an entity the user is denied fields on (it carries the primary key and at least 80% of its keys are that entity's fields) loses the denied keys. That heuristic is a backstop. These are not projected: rows without their primary key or with more extra keys, entity objects and rows nested more than 6 levels deep (`ACTION_PARAM_PROJECTION_MAX_DEPTH`), objects with a `toJSON()` method, instances of other classes (dropped from `RunAction` output, but serialized into the log), JSON-string values and `ActionResult.Message`. The log's `UserID` is the user the action ran for, not the engine's configured user.

  **One parse-based gate on every clause a view runs.** New `FieldSecuritySQLGate` resolves identifiers from the dialect-aware SQL scanner, so names in strings and comments are ignored and quoted, bracketed or look-alike spellings are caught. The provider applies it to `ExtraFilter`, `OrderBy`, aggregates, `OverrideExcludeFilter`, search terms spliced into SQL, and a saved view's stored `WhereClause`/`OrderByClause` (including `CustomWhereClause` views and `ViewID`-only requests; the pre-gate reads a saved view's stored sort through its typed `OrderByClause` property). Entities on an external data source get the same gates on the clauses handed to their driver, and their rows are projected for the caller, `ViewID`-only requests included. A saved view's typed properties may not filter a field the caller cannot read (IS-A included), and the refusal throws `FieldSecurityError`. Whole-row constructs (`SELECT *`, `alias.*`, `FOR JSON/XML`, `CHECKSUM(*)`, `NATURAL JOIN`) and unreadable SQL are refused only for callers denied something. For those callers a column that does not exist produces the same error as a denied one, and a name holding a control, format or default-ignorable character is refused (SQL Server still resolves `[Salary]` with a U+2060 word joiner typed after `Sal` to the real column). `SELECT *` inside `EXISTS (…)` stays allowed only without a set operation (`UNION`/`INTERSECT`/`EXCEPT`) or row-picking `ORDER BY`/`OFFSET`/`FETCH`/`LIMIT`. PostgreSQL `U&"…"` identifiers (any case, optional `UESCAPE`) are decoded and checked as the name they spell; a malformed escape makes the text unreadable, so it is refused. This closes the saved-view filter residual.

  **Saved queries enforce field security.** The SQL a run will execute is checked against the caller's denials in every clause, with the entities taken from the SQL rather than `QueryEntities`; `SELECT *` and untraceable columns fail closed. A query's role list (`MJ: Query Permissions`) still authorizes on its own. Agent SQL artifacts and Data Context SQL items go through the ad-hoc SQL authorizer on the read-only connection.

  **Caches.** Server RunView cache slots are segmented by field-security fingerprint, like row-level security, and read-time projection checks every row. Every server path builds the slot key with one method, `ProviderBase.ComputeRunViewCacheFingerprint`. A browser's cached view results are answered "stale" when the user's field-security key has changed.

  **Datasets** keep one full-width shared cache slot per item: a caller denied fields never has them selected, such a narrowed read is not written to the shared slot, rows are projected for the caller on hits and misses, and item filters are gated. **Record Changes** payloads on `ViewID`-only RunViews are projected per row. A restricted user's own saves and deletes now store full-width Record Change payloads: when the saving object is narrower than the entity, the provider reads the stored row once (on the save's connection) and builds `FullRecordJSON` and the old-values side from it, so the audit trail and recycle-bin restores keep the columns the user could not read; `ChangesJSON` still lists only what changed. The snapshot read selects only the columns the saver may not read, runs only when such a column is missing, and inside a transaction group uses the group's own connection; PostgreSQL deletes snapshot old values the same way as SQL Server. A create no longer records a value for a field the user was not allowed to supply.

  **Derived indexes.** Entity Document template data, vector display metadata, Entity Record Document text, duplicate-detection text and reasoning, the record-process inference default mapping and autotagging content leave out any field not readable by every role: one with a `Deny` or `No Access` read rule, no rules at all, or no `Allow` read rule for a role that can read the entity. The rule is `GetIndexRestrictedFieldNames` in `@memberjunction/core`, shared by every consumer; it returns each field under its `Name` and its `CodeName`, since a row selected with an explicit field list is keyed by code name. Related rows an Entity Document pulls in with `Relationship()` leave out the same fields of the related entity and any field the render's user may not read (the join field is kept, under its name and code name). The record-process inference context document (`Context.EntityDocumentID`) renders without the record's own index-restricted fields (unless `Context.Fields` names the fields) and without the run user's denied fields. The Entity Document placeholder cache keys on a hash of the record values (strings JSON-quoted) as well as the user, so a stripped render never gets back a value cached by an unstripped one. Search results, external vector metadata and duplicate candidates are projected per reader. **Admins must re-index** after upgrading: re-vectorize Entity Documents on FLS entities (rebuild external stores such as Pinecone), re-run Entity autotagging, and review tags produced from restricted text.

  **IS-A children inherit their ancestors' field rules.** `EntityInfo.FieldLevelSecurityApplies` (new) is true when the entity's own flag or any ancestor's is on, and every runtime gate uses it, including the Angular form field's read and write checks. Denied sets inherit, but only on the child's mirrors of parent fields. `ParentChain` caches only a complete chain. A subtype selector reaching a denied field gives "no subtype" instead of throwing.

  **Denied-set memo** keys on per-entity generations (self and ancestors) and the user's roles instead of counts; `EntityInfo.InvalidateFieldSecurityCache()` (new) is for in-place rule edits.

  **Configuration guards.** Re-pointing a rule's `RoleID` or `EntityFieldID` is judged against the target it leaves as well as the one it lands on; `MJ: User Roles` updates that move a system-user assignment run the removal guard; the reconciler skips a refused orphan delete instead of aborting. The guards read the system user's roles and the relevant rules from the database instead of caches, the role-assignment guard runs on every save (including `ReplayOnly`), the role-removal guard also judges entities with field security switched off, and a transaction group holding more than one guarded write that concerns the system user is refused (save them one at a time). Parallel guarded saves in one group are refused after the first: the place is reserved when the check passes and given back when the save is refused, returns false or throws. `BaseEngine` logs once when it loads an entity with field security.

  **Source guard.** `check:guards` gains `FieldSecurityEgressCompliance`, which flags `.GetAll(`, `.GetDataObject(`, `.GetDataObjectJSON(`, `.To(`, `JSON.stringify(<entity or rows>)`, `.Fields.map(f => f.Value)` and view results written straight to an HTTP response, in MJServer (resolvers, REST, `generic`, agent sessions, realtime, services, `index.ts`), the MCP and A2A servers, `AI/Agents`, and the Actions, Communication, Templates, SearchEngine and MessagingAdapters packages, unless the `//` comment directly above the line carries `// fls-guard: <reason>` on a line of its own (a marker trailing code does not count).

  **Integration checks can report Skipped mid-run** (`SkipCheck` in `@memberjunction/testing-integration`); an early return used to score as a pass. The new bundles IT133–IT135, and IT92's FC1–FC6, skip instead of passing when a precondition is missing. A new integration-job step (`.github/scripts/check-fls-wire-bundles-ran.mjs`) fails the job when any IT92 or IT134 check skipped or either bundle ran nothing, and their shared fixture reloads metadata before checking the field-security flag and after its teardown, so a stale flag no longer makes it refuse to run.

  **Upgrading.**
  - **Flush RunView cache keys in a persistent shared cache (Redis) when you deploy.** Before this release a restricted user's cache miss could write narrowed rows into the slot unrestricted users read. Unrestricted users' keys do not change, so those rows would keep being served, missing columns, until a save or eviction cleared them. During a rolling deploy older servers keep writing them, so flush once every server runs this release. Browser (IndexedDB) slots for restricted users re-key on their own; the old ones are simply never read again.
  - **Upgrade clients with the server.** Older `@memberjunction/graphql-dataprovider` builds send every field, denied ones included at their defaults, when a transaction group creates a record, and this server refuses that input for a restricted user. Open browser tabs need a reload, and pinned consumers need the matching client release.

- Updated dependencies [622f166]
- Updated dependencies [68bb7e4]
- Updated dependencies [4c6a28b]
- Updated dependencies [cc36de5]
- Updated dependencies [709de1a]
- Updated dependencies [d43d86e]
- Updated dependencies [f7a43b2]
- Updated dependencies [cc41d33]
- Updated dependencies [281724a]
- Updated dependencies [1090caa]
- Updated dependencies [f2248d5]
- Updated dependencies [e8e6cd6]
- Updated dependencies [142d524]
- Updated dependencies [b1295d2]
- Updated dependencies [420fc02]
- Updated dependencies [f68e17b]
- Updated dependencies [6ecb767]
- Updated dependencies [0ff7523]
- Updated dependencies [0ff7523]
- Updated dependencies [f7d5ab5]
- Updated dependencies [a1a7e2c]
- Updated dependencies [a65dfb8]
- Updated dependencies [cb205de]
- Updated dependencies [914e6ff]
- Updated dependencies [f26084f]
- Updated dependencies [96c44bf]
- Updated dependencies [1141164]
- Updated dependencies [dae1d31]
- Updated dependencies [315e8f7]
- Updated dependencies [4c97994]
- Updated dependencies [8ec184d]
- Updated dependencies [d296edd]
- Updated dependencies [6a5fb64]
- Updated dependencies [fd84ab1]
- Updated dependencies [0e93e1f]
- Updated dependencies [68f5c01]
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
- Updated dependencies [5ba9ce9]
  - @memberjunction/ai-core-plus@6.2.0-edge.6
  - @memberjunction/ai-agents@6.2.0-edge.6
  - @memberjunction/actions-base@6.2.0-edge.6
  - @memberjunction/ai@6.2.0-edge.6
  - @memberjunction/aiengine@6.2.0-edge.6
  - @memberjunction/core-entities@6.2.0-edge.6
  - @memberjunction/core@6.2.0-edge.6
  - @memberjunction/core-entities-server@6.2.0-edge.6
  - @memberjunction/generic-database-provider@6.2.0-edge.6
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.6
  - @memberjunction/sql-dialect@6.2.0-edge.6
  - @memberjunction/lists-base@6.2.0-edge.6
  - @memberjunction/lists@6.2.0-edge.6
  - @memberjunction/global@6.2.0-edge.6
  - @memberjunction/communication-types@6.2.0-edge.6
  - @memberjunction/communication-engine@6.2.0-edge.6
  - @memberjunction/credentials@6.2.0-edge.6
  - @memberjunction/ai-engine-base@6.2.0-edge.6
  - @memberjunction/document-parsing@6.2.0-edge.6
  - @memberjunction/record-set-processor-base@6.2.0-edge.6
  - @memberjunction/record-set-processor@6.2.0-edge.6
  - @memberjunction/content-autotagging@6.2.0-edge.6
  - @memberjunction/network-utils@6.2.0-edge.6
  - @memberjunction/ai-prompts@6.2.0-edge.6
  - @memberjunction/integration-engine@6.2.0-edge.6
  - @memberjunction/ai-vector-sync@6.2.0-edge.6
  - @memberjunction/storage@6.2.0-edge.6
  - @memberjunction/actions@6.2.0-edge.6
  - @memberjunction/ai-mcp-client@6.2.0-edge.6
  - @memberjunction/record-cloning@6.2.0-edge.6
  - @memberjunction/search-engine@6.2.0-edge.6
  - @memberjunction/ai-agent-manager@6.2.0-edge.6
  - @memberjunction/clustering-engine@6.2.0-edge.6
  - @memberjunction/ai-betty-bot@6.2.0-edge.6
  - @memberjunction/external-change-detection@6.2.0-edge.6
  - @memberjunction/react-linter@6.2.0-edge.6
  - @memberjunction/web-search-engine@6.2.0-edge.6
  - @memberjunction/esignature@6.2.0-edge.6
  - @memberjunction/geo-core@6.2.0-edge.6
  - @memberjunction/code-execution@6.2.0-edge.6
  - @memberjunction/interactive-component-types@6.2.0-edge.6
  - @memberjunction/record-cloning-base@6.2.0-edge.6
  - @memberjunction/export-engine@6.2.0-edge.6

## 6.2.0-edge.5

### Minor Changes

- b14c72f: Add the personal Chief of Staff (`Chief of Staff`) AI agent, per-user narrowed governance (`MJ: AI Agent User Policies` + `AgentUserPolicyEngine`), 3-Tier Wake Gate on `MJ: User Routines` (`RoutineType = 'AgentWake'`), user-scoped calendar/email/availability actions (`EnterpriseMailboxSecurityGate`), and Communication Dashboard enterprise governance cards.
- ce758af: Feature Pipelines: keyed, versioned Feature Values and honest runs (migration `V202610201100__v6.2.x__Feature_Value_Key_And_Versions.sql`).
  - Feature Values upsert on a key (record, feature, pipeline version, prompt version, primary model, parameters, input); a value a person entered (`Source='Human'`) is never overwritten unless the run sets `overwriteHumanValues`. Child write-back can `reconcile` rows on a key.
  - `MJ: Feature Pipeline Versions` registers each pipeline pin; a gated pipeline runs only under a version whose golden-set result meets its threshold. The `Steward Feature Pipeline Version` Action (`StewardFeaturePipelineVersionAction`) and `Feature Pipeline Version Steward` Record Process (`WorkType='Action'`, scheduled via `RecordProcessScheduledJobDriver`) evaluate and backfill changed versions; golden sets carry a label-quality record, `Required` and `ExpectAbstain` cases.
  - New `@memberjunction/feature-pipelines-engine` package houses server-side Feature Pipeline execution (`InferProcessor`, `BaseFeaturePipelineDriver`, `LLMFeaturePipelineDriver`, `DecisionFeaturePipelineDriver`, `FeaturePipelineEscalation`, `FeaturePipelineHumanValueGuard`, `FeaturePipelineErrors`), golden-set testing (`FeaturePipelineGoldenSetDriver`, `golden-set-scoring`, `golden-label-quality`), and version stewardship (`FeaturePipelineVersionSteward`, `StewardFeaturePipelineVersionAction`, `RegisterInferRecordProcessor`), keeping `@memberjunction/record-set-processor-base`, `@memberjunction/record-set-processor`, `@memberjunction/scheduling-engine`, and `@memberjunction/testing-engine` free of Feature Pipeline dependencies.
  - Outputs are checked against `lookup` constraints (per item with `ItemRef`); an output below its `MinConfidence` is withheld (`OnLowConfidence: 'null'`); `Context.RecordAsUserMessage` sends the record as a JSON user turn.
  - Dry runs write nothing, preview only what the real write would change, cap at 25 records and report `WouldRefuse`; a Feature Pipeline run with a failed record ends `Failed` with a `FeaturePipelineRunResult` summary; the breaker counts attempted records.
  - An output may omit its write target (builder target mode `Feature value only (no write-back)`): the answer is stored in `MJ: Feature Values` only, typed by its constraint (`numeric`/`money`, `boolean`, `date`), and no entity field is written. The Bulk Operations dry-run dialog shows each as a `<Feature> (feature value)` row with the previous and proposed value, and loads only the non-skipped details so a large scope counts every changed record.
  - A Feature Values panel on every record form shows the latest answer per pipeline and feature (Source, Confidence, version, Computed, Reasoning) and expands to its history; a latest answer that withheld its value reads "no value". `@memberjunction/ng-base-forms` re-resolves the form chrome when a panel mounts after first render, so a late panel gets its left-nav entry.
  - The Version Steward beats on a timer while its backfill runs, defers a backfill while a run is Running, marks only a clean run as backfilled, and ignores a Running Process Run not checkpointed for 30 minutes. A Feature Value insert that loses the race on its key to an equal value is `Unchanged`.
  - Bedrock sends a configured temperature of 0 as 0 (F-FP-13).
  - `AIPromptParams.templateAutoescape` (set by the Feature Pipeline drivers) renders a prompt template without HTML escaping; a Feature Pipeline run reads its prompt's template from the database at run start, so a template edit takes effect on the next run.
  - API moves & PascalCase standardization: `WriteBackResult`, `TagWriteBackPreview`, `FieldRulesResultPayload`, and `MetadataProviderCapabilities` live in `@memberjunction/record-set-processor-base`; `FeaturePipelineRunResults` lives in `@memberjunction/feature-pipelines`; `RunRecordProcessOptions`, `RecordProcessorContext`, `RecordSetProcessOptions`, `ProcessRunSummary`, and `WriteBackValuePreview` use `PascalCase` properties across `@memberjunction/record-set-processor-base` and `@memberjunction/record-set-processor`.

### Patch Changes

- 0cc6b08: Review fixes for agent run audiences and run scope. No migration, no metadata change.
  - **Audience validation.** A `Mode` naming something `Object.prototype` carries (`'toString'`, `'constructor'`, `'__proto__'`...) passed validation and added no reader, so every gate was skipped. It now fails the run like any unknown mode.
  - **Task graphs in a tenant-scoped run.** A graph's action and agent nodes run with no `RunScope` and no run context, so a Scoped Search node searched outside the run's tenant. Graphs are now withheld, and a model-written graph refused, when the audience adds a reader or the run's validated scope carries a tenant or a secondary dimension. The predicate is `ActionRunScopeIsBounded`, new in actions-base.
  - **The Search action in a tenant-scoped run** is refused (`RUN_SCOPE_UNSUPPORTED`) and the model is pointed at Scoped Search. Search takes no tenant, so it would search across tenants.
  - **One scope for the whole run.** Notes and examples, pre-execution RAG, scoped prompt parts and scoped prompt configs read the scope `initializeAgentRun` validated. That is the scope on the run row and on every action dispatch: trimmed, with `ScopeConfig` defaults applied. A `SecondaryScopes` value that is not a plain object is logged and ignored, not cast.
  - **More paths under an audience.** Client tools are not offered and a client-tools step is refused. The caller's app context is not injected. Memory writes are not saved. Scoped Search's streamed `ProgressEvents`, and the RAG streaming trace, carry no provider counts. No `MJ: AI Agent Requests` row is raised for a Chat or Plan step: answered on the dashboard or the API, it would resume the run without the audience, and no existing field can carry the audience without misusing one the UI shows. The room still answers in the conversation.
  - **Lockout wording.** An action refused for the audience (`AUDIENCE_UNSUPPORTED`) is locked out under a new `'audience'` circuit-breaker reason. The model is told it is unavailable in a shared conversation, not that it hit a configuration or credential error.
  - **Malformed audiences on actions.** `ActionEngine.CheckAudience` refuses every action under a malformed audience. Search and Scoped Search test `!== undefined`, so a `null` audience no longer runs an unbounded search or returns `SourceCounts`.
  - **Execute Agent** passes the calling run's `RunScope` and audience to the nested run as first-class fields. It still does not declare `SupportsAudience`, so it is refused under an audience.
  - **Sub-agent template parameters** also lose the host-only browser, conversation and realtime keys (`HOST_ONLY_AGENT_RUN_DATA_KEYS`, `WithoutHostOnlyAgentRunDataKeys` in ai-core-plus): `clientTools`, `sessionID`, `appContext`, `applicationId`, `conversationId`, `targetAgentID`, `agentSessionId`, `recording` and `realtime*`.
  - **Smaller fixes.**
    - Hydrated readers are cleared when the run ends.
    - Dispatch readers exclude the user the action actually runs as.
    - Inactive users are documented as accepted readers.
    - `Forbidden` rows for a refused reader name the reader's ID and the verdict `Source` only.
    - The `ActionRunScopeValue` drift-guard TSDoc is corrected.
    - Scoped Search's `INVALID_PARAM` messages say exactly what to pass.
  - **Tests.** Unit tests in each package, and `agent-run-audience` (IT119) gains AU8 (prototype-name mode) and AU9 (Search refused in a tenant-scoped run).

  Follow-up: the Scoped Search parameter descriptions in `metadata/actions/.scoped-search.json` are stale. They describe the tenant as supplied per call and say malformed `SecondaryScopes` are skipped. Update them in a metadata PR (a `minor` changeset).

- 0cc6b08: Agent runs bounded by an audience (A6, run level). `ExecuteAgentParams.Audience` (`{ Mode: 'Caller' | 'Intersection', UserIDs }`) names everyone besides the caller who will see a run's output — a shared conversation's other participants — and the run then shows only what the caller **and** every reader may see. It is server-only: a typed field, never read from `data`, so no GraphQL, MCP or A2A client can set it.
  - **Validation and hydration.** `BaseAgent` validates the audience and loads each reader from the server's `UserCache` right after the permission check, refreshing the cache once for an unknown ID. A malformed audience, or an ID no user has, fails the run before any prompt, as a refused permission does. An `'Intersection'` whose only reader is the caller behaves exactly as `'Caller'`. Sub-agents and realtime delegation targets inherit the audience and hydrate it again. `ResolveAudienceUsers` is the override point. Adds a dependency on `@memberjunction/generic-database-provider` (for `UserCache`).
  - **Pre-execution RAG** runs the scope-permission gate for every reader (the reader as `User`, the caller as `ContextUser`); a refused reader skips the scope and writes a `Forbidden` search-log row naming them. Both `Search` and `streamSearch` carry `SearchParams.Audience`.
  - **Notes and examples**: under an audience only shared ones (`UserID` empty) are injected, via a new `SharedOnly` option on `AgentContextInjector` that filters `UserID == null` explicitly on the cache and semantic paths (an undefined `userId` does not mean "shared only" to `AIEngine`'s base filter).
  - **Skipped or refused**: agent data-source preloading and the previous turn's tool-result carry-forward are skipped; task graphs are withheld (a copy of the cached prompt params) and a model-written graph is refused; session-driven (realtime / voice / bridge) runs are refused.
  - **Actions**: `RunActionParams.Audience` is set per dispatch (never on the shared `Context`). `ActionEngineServer.RunAction` refuses, with result code `AUDIENCE_UNSUPPORTED` and without running the action or writing an execution log row, every action whose class does not declare `BaseAction.SupportsAudience` (new, default `false`) and every runtime-defined or deferred action, and normalizes the audience for an action it lets through. `BaseAgent` locks a refused action out for the run. The Search and Scoped Search actions declare support: they pass the audience to the search, Scoped Search runs the per-reader scope gate, and both withhold `SourceCounts`. New in `@memberjunction/actions-base`: `ActionRunAudience`, `ActionAudienceReaders`, `ActionAudienceAddsReader`, `AUDIENCE_UNSUPPORTED_RESULT_CODE`, and `ActionResult.ResultCode` (the raw result code, set whether or not it matches a metadata result code).

  Deferred and documented (TSDoc, `guides/SEARCH_SCOPES_AND_RAG_GUIDE.md`): per-reader scope expansion queries (`ScopeDimensionResolver` binds one `UserID`); `Union`, anchor and narrowing modes (use `PrimaryScope*` / `SecondaryScopes`); a resumed run (`MJAIAgentRequestEntityServer.resumeAgent`) runs as the responder with no audience, because persisting the audience needs a column — an open design point shared with bound action parameters; conversation history and artifacts remain the host's to choose. Agents whose work needs actions other than the two search actions are refused those actions in shared rooms, by design.

  Tests: unit suites for each package, and a new deterministic integration bundle `agent-run-audience` (IT119, AU1–AU6). No migration.

- 0cc6b08: Behaviour change: an agent run now reads its scope and agent-type parameters from `data` only when the server says it may, whatever started the run. The reserved keys are `PrimaryScopeEntityName`, `PrimaryScopeEntityID`, `PrimaryScopeRecordID`, `SecondaryScopes` and `__agentTypePromptParams`. `BaseAgent.Execute` removes them from every run's `data` unless the params set the new server-only `ExecuteAgentParams.TrustReservedRunData`. It logs the removed key names, never the values. The GraphQL resolvers used to strip these keys themselves; the Execute Agent action, MCP (`Run_Agent`, `Execute_*_Agent`), A2A and the Runtime Action bridge (`utilities.agents.Run`) passed them through. That let any user, or a model calling Execute Agent inside a run, choose a run's tenant or turn on task graphs. Now:
  - **Who loses a scope in `data`.** A browser, an Execute Agent action call (from `RunAction`, a user routine or a model), an MCP or A2A request, and a Runtime Action script. Their other `data` keys are unchanged.
  - **Who keeps it.** MJServer's agent-run resolvers set `TrustReservedRunData` for the system user and for API keys holding the `agent:trusted` scope, never for a browser or a widget guest; they now forward `data` as sent. A sub-agent and a realtime delegation target inherit their parent's marker. The model-authored template parameters merged into a sub-agent's `data` still lose the reserved keys either way.
  - **What server code does instead.** It sets the first-class `PrimaryScopeEntityName` / `PrimaryScopeRecordID` / `SecondaryScopes` fields, or sets `TrustReservedRunData` when `data` comes from a caller it trusts.
  - **Shared rule.** `WithAgentRunDataTrustApplied` in ai-core-plus is the one implementation. `AgentRunner`'s returning-visitor scope and `ExecuteSingleAction` called outside a run use it too, so an untrusted data scope no longer suppresses a widget guest's derived visitor scope.
  - **Tests.** Tests that pass `__agentTypePromptParams` as a per-run override now set the marker. The agent memory scoping doc states the rule.

- d26183d: Fix CodeQL insecure-randomness and filesystem-race findings in runtime code (#5574).
  - **Open App installs** download migration and teardown SQL into a fresh private temp directory (`mkdtempSync`) instead of a predictable `mj-app-<name>-<timestamp>` path that reused any directory already there.
  - **Password generation** picks and shuffles characters with `crypto.randomInt`, removing the modulo bias of `randomBytes % length`.
  - **Number pool `Random` selection** and the **Pi harness session id** use `node:crypto` instead of `Math.random`.
  - **SQL log reads** drop the existence check before reading; a missing file is still reported through the existing `ENOENT` handling.

- 0cc6b08: Final review fixes for retrieval scoping. Inside a tenant-scoped agent run, Scoped Search refuses the Global scope and
  a search with no scope; runtime actions hand the run's scope (and audience) to the actions and agents they call
  (`BridgeContext.runScope`/`audience`). Loop, Parallel Execute, Conditional and Retry refuse inside any agent run,
  scoped or not, since the actions they run cannot carry the run's scope. A Scoped Search dispatch that carries the
  run's `RunScope` but not its context (a runtime action's bridge call) counts as a run with no active skill, so a named
  `AISkillID` is refused. The legacy `CreateFile`
  upload needs Write on the storage account and gets the tracked-file rule before it signs an upload URL. The GraphQL
  clients throw when `ExecuteAgentParams` carries the server-only `Audience` or `TrustReservedRunData`. Record Set
  Processor agent runs are trusted for reserved run data, since it comes from the admin-configured input mapping.
- 0cc6b08: Storage permissions: close the gaps a review found around `StorageAccessEvaluator`. The rules, in one place:
  - **Account gate everywhere.** Every path that acts on a storage account for a user asks `StorageAccessEvaluator` first — the GraphQL storage routes, and now the File Storage core actions (Get Download URL, Get Object, Get File Content, Get Metadata, List Objects, Search Storage Files, Object/Directory Exists need `Read`; Get Upload URL, Copy, Move, Delete Object, Create/Delete Directory need `Write`), `List Storage Accounts` (lists only accounts the caller may read) and `BaseFileHandlerAction` (`Write` on the account a save lands in; reads go through the file-ID gate). These actions are reachable by any user through `RunAction` and by any agent. An unknown account name and a refused account return the same `ACCESS_DENIED` result. Zero permission rows on an account still means open (the current product rule, unchanged).
  - **File-ID routes gate the account the row resolves to.** `FileStorageEngine.ResolveFileObject` (new) resolves an `MJ: Files` row's provider to its account, requires the caller's access on it, and applies the tracked-file rule to the row's object. `DownloadUrl`, `GetFileContents`, `CreateMediaAccessToken`, `DeleteFile` and the `UpdateFile` rename (`Write`), `ArtifactFileDownloadUrl`, the conversation-attachment blob store, the agent file handler and `ReadRealtimeRecordingFile` use it, so a row whose `ProviderKey`/`Name` aliases another row's object is refused.
  - **Tracked-file rule.** An object backing an `MJ: Files` row may be read, signed, listed, returned by search, overwritten, moved, copied or deleted only when the caller can read that row (the minimum for a write; `CanWrite` is still required). Applied to the Get Object / Get File Content / Get Metadata / Get Download URL / Get Upload URL / Copy / Move / Delete Object actions, `CreatePreAuthDownloadUrl`/`CreatePreAuthUploadUrl`, `DeleteStorageObject`, `MoveStorageObject` and `CopyStorageObject` (source and destination), `CopyObjectBetweenAccounts` (both ends), `UploadFile` (before `PutObject`), and as a filter on `ListStorageObjects`, `SearchAcrossAccounts`, the List Objects / Search Storage Files actions and `SearchEngine`'s storage hits.
  - **Key canonicalization.** Client and stored keys go through one canonicalizer, `FileStorageBase.NormalizeObjectKey` (default: trim, collapse repeated `/`, strip leading/trailing `/`; S3 overrides it to strip its key prefix the way it addresses keys), and are compared case-insensitively (`LOWER(...)` in SQL). Keys with a `.`/`..` segment, a backslash, a percent-encoded `/`, `\`, `.` or control character, or a raw control character are refused outright.
  - **One object-key rule.** `StorageObjectKeyOf` (new) resolves an `MJ: Files` row to `ProviderKey`, or `Name` when `ProviderKey` is null or empty; the tracked-file lookup, `ResolveFileObject`, the file resolver and the conversation-attachment blob store all use it, so a row stored with an empty `ProviderKey` is checked under the same key it is served from.
  - **Cache refresh on a miss runs as the system user.** `FileStorageEngine.RefreshAfterMiss` (new) reloads the account cache as the MJ system user; `ResolveFileObject`, `GetDriver`, `UploadFile`, the file resolver and the realtime recording store use it instead of a forced `Config` as the caller, which emptied the shared cache for everyone when the caller could not read `MJ: File Storage Accounts`. `GetFileContents` reads a row with no `ProviderKey` from its `Name`, as the other file routes do.
  - **No truncation.** Every evaluator read sets `IgnoreMaxRows`, so the entity row cap can no longer drop an account's rows (which read as "zero rows → open") or a tracked file's row; lookups are batched.
  - **Azure pre-authenticated URLs** are blob-scoped service SAS tokens (`r` to download, `cw` to upload) instead of account-wide SAS tokens; expiry is unchanged (10 minutes).
  - **`MJ: Files` storage location is server-owned on existing rows.** `MJFileEntityServer` refuses a save that changes `ProviderID` or `ProviderKey` on an existing row (including `ReplayOnly`) unless trusted server code sets `AllowStorageLocationChange` (registered in both server-bootstrap class manifests). A new row may still carry a client-chosen `ProviderKey` (Explorer's direct-upload path registers its upload that way); the routes' gate above is what makes such a row harmless.
  - **Search details.** `SearchAcrossAccounts` reports accounts in request order and withholds `totalMatches`/`nextPageToken` once hits are dropped; under an `Audience` storage hits are dropped (re-checked for the caller only; per-reader storage checks are a follow-up). `ListStorageObjects` reads the typed `Configuration` property.

  Also fixed: the `List Storage Providers` action could never run. Its class was registered as `List Storage Accounts`, which no metadata row names; it is now registered under the shipped action's `DriverClass`, `List Storage Providers`.

- 542795b: Memory-leak audit round 19 fixes.
  - **Ollama**: a request carrying a cancellation token no longer leaves abort listeners on that (long-lived) token. Each request adds one listener, removed when the call or stream ends, and early stream termination safely invokes `iterator.return()` without masking stream errors.
  - **Client tools & Realtime session signals**: `ClientToolRequestManager` session tool definitions are now an LRU with a 6 h idle TTL, capped at 1,000 sessions and 200 tools per session. `RealtimeClientSessionService.combineSignals` now pairs its combined `AbortSignal` with a `Dispose` callback called in `finally` so reused caller signals do not accumulate abort listeners across relayed tool calls.
  - **MCP client**: a failed `connect` now closes the transport it created (falling back to `transport.close()` directly if the client has no attached transport), so a stdio server's child process or an SSE/HTTP stream is no longer orphaned.
  - **Timers**: `ParallelExecuteAction` and the conversation-naming helper clear their timeout timer when the work finishes first.
  - **Dev Tools**: `EventMonitorComponent` and the 7 sibling DevTools `BaseResourceComponent` subclasses call `super.ngOnInit()` / `super.ngOnDestroy()`.

- 0cc6b08: The Scoped Search action takes its tenant from the agent run, not from the model (A12.14).

  **Behaviour change.** Inside an agent run, the run's scope is authoritative for Scoped Search. A `PrimaryScopeRecordID` the run does not carry (a different tenant, or any tenant when the run has none) is refused with `INVALID_PARAM` and a `Forbidden` search-log row; with no `PrimaryScopeRecordID` the action searches the run's tenant. `SecondaryScopes` may restate a dimension the run sets only with an equal value; a dimension the run does not set is still added. The host sets the run's scope (`ExecuteAgentParams.PrimaryScopeEntityName` / `PrimaryScopeRecordID` / `SecondaryScopes`), never the model. The resolved tenant goes into both the permission decision and the search, so omitting it no longer drops tenant-scoped deny rows from the decision. A single agent run can no longer search several tenants by passing different values; run one run per tenant. Direct action calls outside an agent run are unaffected.

  **Malformed `SecondaryScopes` now refuses.** Input that is not valid JSON, is not an object, or holds a value other than a string, number, boolean or string array is refused with `INVALID_PARAM`, inside and outside a run. Before, it was logged and dropped, so the search ran without those dimensions. An object value is now accepted as well as a JSON string.
  - **`@memberjunction/actions-base`**: new `RunActionParams.RunScope` (`ActionRunScope`, `ActionRunScopeValue`). It is the run's tenant and secondary dimensions, set per dispatch beside `Audience`, never on the shared `Context`. Fields are `null` when the run is unscoped; the field is absent outside an agent run.
  - **`@memberjunction/ai-agents`**: `ExecuteSingleAction` always stamps `RunScope`. Inside `Execute` it uses the scope `initializeAgentRun` validated and wrote to the run row, with the agent's `ScopeConfig` defaults applied; called directly, it resolves the scope from its params the same way. `ExecuteSubAgent` strips the reserved run-data keys from the model-authored `templateParameters` before merging them into the child's `data`, and logs the key names once. The reserved keys are the scope family and `__agentTypePromptParams`. Without this a model could set a sub-agent's tenant whenever the parent's scope arrived through `data`. The parent's own `data` is passed on unchanged.
  - **`@memberjunction/ai-core-plus`**: new `RESERVED_AGENT_RUN_DATA_KEYS` and `WithoutReservedAgentRunDataKeys`. `@memberjunction/server`'s agent-run `data` guard now uses this shared list instead of its own copy.
  - **`@memberjunction/core-actions`**: Scoped Search resolves the tenant (`resolveTenant`). Forbidden rows now record the tenant they were judged under. TSDoc and `guides/SEARCH_SCOPES_AND_RAG_GUIDE.md` updated.

  Tests: unit tests in each package, and a new check in the deterministic `agent-run-audience` bundle (IT119, AU7). No migration.

- 0cc6b08: Three search trust fixes. Each changes behaviour.

  **External-index hits are always verified against the entity they name.** The permission pass used to skip its ownership check for any result labelled `SourceType: 'entity'` or `'fulltext'` when no row filter applied. Every shipped external-index provider (Azure AI Search, Typesense, Elasticsearch, OpenSearch) labels its hits `'fulltext'`, with the index name as `EntityName` and the document's own id as `RecordID`. So a document in an index named after an entity the user can read was admitted as that entity's row without being checked. A third-party provider could also label its hits `'entity'`. Trust now follows the provider the engine stamped on the result (`ProviderId`), never the label. The new `BaseSearchProvider.ResultsAreRowsOfLabelledEntity` flag (default `false`) is set only by `EntitySearchProvider` and `FullTextSearchProvider`, which read the entity through `RunView`. Every other result is verified, including one with no `ProviderId` and one whose `ProviderId` names no configured provider. Fusion and dedup keep each result's `ProviderId` paired with its own `EntityName`, `RecordID` and `SourceType`, so a merge never upgrades an external hit to trusted. A merge can still lend a result another item's scores: dedup merges items sharing `EntityName` + `RecordID`, but per-scope RRF merges `ScoreBreakdown` across items that share only a `RecordID`, of any entity. A `MJ: Content Items` hit promoted to its origin record is always verified: its provider never read that row. Cost: one `PK IN (...)` read per labelled entity for each search that returns external-index hits. Hits whose document id is not the MJ primary key of the labelled entity are dropped. The entity and full-text lanes cost nothing extra.

  **Naming a scope that cannot be resolved no longer widens the search to a global one.** An inactive, expired or missing scope in `SearchParams.ScopeIDs` used to be skipped. A search whose scopes were all skipped then ran with no scope at all. The GraphQL paths let a caller with a grant on a dead scope do this, because the scope permission check does not look at scope status. Now, if any named scope cannot be resolved, the search is refused: `Success: false`, an error naming the scope, a `LogError`, a `Failure` row in `MJ: Search Execution Logs`, and no provider runs. One dead scope among several also refuses the search, because dropping it silently would change what the caller asked for. The check runs before the result cache. `ExplainScope` agrees with the search. It now reports an inactive or expired scope as unreachable, by name; before, it explained one as searchable. When one requested scope cannot be resolved, it reports every scope in that dry run as unreachable, with the reason.

  **Streamed `provider` events carry counts only.** `streamSearch` used to put each provider's hits on its `provider` event, before the permission pass. That included rows the caller's row filters would drop, unverified external-index hits, and content whose origin record the caller may not read. `SearchKnowledgeStreamResolver` published those hits to the client. A `provider` event now carries `providerName`, `durationMs` and a new `resultCount` (the provider's hit count, capped at `MaxResults`). `results` is always `[]` and is deprecated. Results arrive only in `fused` and `final`. The GraphQL `SearchStreamNotification` gains `ResultCount` and always sends `Results: []` on a provider event, whatever the engine hands it. `GraphQLSearchClient.StreamSearch` requests `ResultCount` (new exported type `SearchStreamClientEvent`). `SearchService.StreamSearch` forwards it. The search overlay, the search results page and the scope form preview now show each provider's count from it, and render rows from `final` only. Pre-execution RAG's streaming trace and the Scoped Search action's `ProgressEvents` report `resultCount`. Like `SourceCounts`, `resultCount` is counted before the permission and audience passes, so don't show it to a room. This replaces the audience-only withholding of partials. Because a newer client requests `ResultCount`, its stream subscription fails against an older server. The reverse also shows: an older client counts each provider's `Results`, which a newer server always sends empty, so its per-provider chips show 0 until the client is upgraded. Search results themselves are unaffected.

  New deterministic integration bundle `IT118 - Search Provider Trust and Unresolvable Scopes` (`search-provider-trust`, SPT1–SPT2).

- Updated dependencies [3b0e8db]
- Updated dependencies [0d81c53]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [fd780a9]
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
- Updated dependencies [db50c6b]
- Updated dependencies [afc1e0e]
- Updated dependencies [81aea34]
- Updated dependencies [ac9b00b]
- Updated dependencies [5465489]
- Updated dependencies [a9344ad]
- Updated dependencies [d29b5c2]
- Updated dependencies [1419678]
- Updated dependencies [0ab85d7]
- Updated dependencies [9d1eb6a]
- Updated dependencies [0c634ba]
- Updated dependencies [223669e]
- Updated dependencies [cd39c95]
- Updated dependencies [2274f42]
- Updated dependencies [5fed75a]
- Updated dependencies [1cb1d52]
- Updated dependencies [542795b]
- Updated dependencies [db39145]
- Updated dependencies [a0db1fb]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [fcc3f03]
- Updated dependencies [230cdad]
- Updated dependencies [7e72c86]
- Updated dependencies [0cc6b08]
- Updated dependencies [4e4c82d]
- Updated dependencies [5fed75a]
- Updated dependencies [ce758af]
- Updated dependencies [a9614be]
- Updated dependencies [cfb3aab]
- Updated dependencies [fb7ac5d]
- Updated dependencies [2a7a098]
- Updated dependencies [8420f36]
- Updated dependencies [72dd65c]
- Updated dependencies [9c2a051]
- Updated dependencies [1d29837]
- Updated dependencies [006a5e7]
- Updated dependencies [ba61c0b]
- Updated dependencies [8c120db]
- Updated dependencies [3ab85f9]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [2ca8690]
- Updated dependencies [74d44e1]
- Updated dependencies [c7d1170]
- Updated dependencies [79d4f27]
- Updated dependencies [5f707d1]
- Updated dependencies [091e7ea]
- Updated dependencies [0cc6b08]
- Updated dependencies [3cb20c0]
- Updated dependencies [e1f2583]
- Updated dependencies [8389c99]
- Updated dependencies [03c085c]
- Updated dependencies [dc38250]
  - @memberjunction/generic-database-provider@6.2.0-edge.5
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.5
  - @memberjunction/core-entities@6.2.0-edge.5
  - @memberjunction/ai-agents@6.2.0-edge.5
  - @memberjunction/ai-prompts@6.2.0-edge.5
  - @memberjunction/ai@6.2.0-edge.5
  - @memberjunction/ai-core-plus@6.2.0-edge.5
  - @memberjunction/actions-base@6.2.0-edge.5
  - @memberjunction/actions@6.2.0-edge.5
  - @memberjunction/ai-engine-base@6.2.0-edge.5
  - @memberjunction/aiengine@6.2.0-edge.5
  - @memberjunction/core@6.2.0-edge.5
  - @memberjunction/communication-types@6.2.0-edge.5
  - @memberjunction/core-entities-server@6.2.0-edge.5
  - @memberjunction/record-set-processor@6.2.0-edge.5
  - @memberjunction/storage@6.2.0-edge.5
  - @memberjunction/search-engine@6.2.0-edge.5
  - @memberjunction/global@6.2.0-edge.5
  - @memberjunction/clustering-engine@6.2.0-edge.5
  - @memberjunction/content-autotagging@6.2.0-edge.5
  - @memberjunction/ai-mcp-client@6.2.0-edge.5
  - @memberjunction/ai-betty-bot@6.2.0-edge.5
  - @memberjunction/record-cloning@6.2.0-edge.5
  - @memberjunction/record-set-processor-base@6.2.0-edge.5
  - @memberjunction/react-linter@6.2.0-edge.5
  - @memberjunction/integration-engine@6.2.0-edge.5
  - @memberjunction/lists@6.2.0-edge.5
  - @memberjunction/sql-dialect@6.2.0-edge.5
  - @memberjunction/ai-vector-sync@6.2.0-edge.5
  - @memberjunction/external-change-detection@6.2.0-edge.5
  - @memberjunction/ai-agent-manager@6.2.0-edge.5
  - @memberjunction/communication-engine@6.2.0-edge.5
  - @memberjunction/web-search-engine@6.2.0-edge.5
  - @memberjunction/esignature@6.2.0-edge.5
  - @memberjunction/geo-core@6.2.0-edge.5
  - @memberjunction/code-execution@6.2.0-edge.5
  - @memberjunction/interactive-component-types@6.2.0-edge.5
  - @memberjunction/record-cloning-base@6.2.0-edge.5
  - @memberjunction/lists-base@6.2.0-edge.5
  - @memberjunction/export-engine@6.2.0-edge.5
  - @memberjunction/network-utils@6.2.0-edge.5

## 6.2.0-edge.4

### Minor Changes

- 0a27507: `Create Mermaid Diagram` now actually renders, and the Research Report Writer is told to use it.
  - **The action never worked on the server.** It called `mermaid.render()` in plain Node, which throws `document is not defined`: Mermaid lays diagrams out by measuring rendered text, so it needs a real DOM. A jsdom shim was tried and still fails on flowcharts and ER diagrams. Rendering now runs in headless Chromium through Playwright (new `MermaidRenderer` singleton in `custom/visualization/shared/mermaid-renderer.ts`). The browser is launched once, lazily, and shared. Renders run on a pool of at most four warm pages with Mermaid preloaded and every network request blocked, so concurrent renders can't grow the browser without bound and a render no longer reloads the 3 MB bundle. A page that crashed or timed out is closed, never reused, and each render is capped at 20 seconds. Mermaid's strict security level and the requested theme cannot be overridden by `Config`. The SVG is still sanitized before it is returned.
  - **New result codes.** `BROWSER_UNAVAILABLE` (no Chromium could be launched, or it failed mid-render — don't retry; use an SVG action instead) and `TIMEOUT`. Only Mermaid syntax errors return `DIAGRAM_GENERATION_FAILED`. The input check now flags event handlers only inside a tag, so a label like `online = true` renders.
  - **The page is locked down, because the diagram source is model output.** No network (a CSP plus every request blocked), Mermaid's `strict` security level, `htmlLabels: false`, and `Config` passes through an allow-list. Mermaid's `secure` list stops a `%%{init}%%` directive in the diagram code from turning HTML labels, theme CSS or fonts back on. Renders reuse up to four warm pages; a page that crashed or timed out is closed.
  - **Hosts need a Chromium build to use this action.** `@memberjunction/core-actions` now depends on `playwright` (`^1.58.1`), which installs no browser. The MJAPI Docker image now installs one (about 650 MB; build with `--build-arg INSTALL_CHROMIUM=false` to leave it out). Elsewhere, install one with `npx playwright install chromium`, or point `MJ_CHROMIUM_EXECUTABLE_PATH` at an existing binary. Without one, the action returns `BROWSER_UNAVAILABLE`; nothing else changes.
  - **Research Report Writer prompt.** It recommended `Create Mermaid Diagram` in one section and banned Mermaid ("not supported in our HTML reports") in another. It now recommends Mermaid for most diagrams, says to embed the action's SVG and never paste Mermaid source into HTML, and falls back to `Create SVG Diagram` on `BROWSER_UNAVAILABLE`.

### Patch Changes

- 57096ab: Follow-ups from the review of #5063.
  - A rejected model call that carries an `errorMessage` but no `errorInfo` keeps the classification its message implies (`RateLimit`, `Authentication`, `ContextLengthExceeded`). #5063 made it read as `Unknown`/`Transient`, because the raw result has no `message` for `ErrorAnalyzer` to read. Only out-of-tree drivers reject this way.
  - Run Ad-hoc Query no longer drops a failed analysis. With `ReturnType` `analysis only` it now fails (`ANALYSIS_FAILED`, with the reason) instead of returning `SUCCESS` with no analysis; with `data and analysis` it returns the data plus an `AnalysisError` and says why there is no analysis. The analysis fails by design under a `'RuntimeOnly'` credential scope.

- a28ce42: Security: the `RunAction` mutation now authorizes each action. Scope-limited sessions (magic-link and widget guests, resource-scoped links) are refused. An Owner may run any action. Any other user needs a role that holds an authorization linked to the action through `MJ: Action Authorizations`; an inactive or denied linked authorization grants nothing, even through its parent. The links, the authorizations and their role grants are all read from the request's provider. An action with no such link runs only when the class that runs it declares `BaseAction.AuthorizesCaller` itself (the Database Designer, rubric and interactive-form actions do); a subclass does not inherit the marker. The client can no longer switch off the action execution log (`SkipActionLog` is ignored).

  `Calculate Expression` now evaluates with a number-only math parser (mathjs 15.2.0) and an allowlist of operators, functions and constants instead of `new Function`, and `Conditional` evaluates with `SafeExpressionEvaluator`. `Run Ad-hoc Query` applies the same checks as `ExecuteAdhocQuery`: it refuses scope-limited sessions, runs only on the read-only database login, and its SQL must pass `ExecuteAdhocQuery`'s table check and timeout limit. MJServer registers both with the action engine at startup (`ActionEngineServer.SetReadOnlyProviderFactory`, `SetAdhocSQLAuthorizer`). Each can be registered once, and a second registration throws. Without them the action refuses.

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
- Updated dependencies [51c469d]
- Updated dependencies [432cb73]
- Updated dependencies [293c316]
- Updated dependencies [155aa45]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1d6e3e8]
- Updated dependencies [de2dc2f]
- Updated dependencies [822ed69]
- Updated dependencies [1da00cb]
- Updated dependencies [92ecdf9]
- Updated dependencies [b699a37]
- Updated dependencies [bd0ee83]
- Updated dependencies [fd2a410]
- Updated dependencies [0dbd455]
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
- Updated dependencies [1a95eaf]
- Updated dependencies [64b6fa5]
- Updated dependencies [fcf8e1c]
- Updated dependencies [d86bcbc]
- Updated dependencies [ef182be]
- Updated dependencies [af6f892]
- Updated dependencies [aaf74ca]
- Updated dependencies [432fe69]
- Updated dependencies [4889fb2]
- Updated dependencies [b2441c3]
- Updated dependencies [69e19c5]
- Updated dependencies [7316ac3]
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
- Updated dependencies [08b3d7b]
- Updated dependencies [35d3c95]
- Updated dependencies [20650af]
- Updated dependencies [dbc3462]
- Updated dependencies [21175fa]
- Updated dependencies [5a3de97]
- Updated dependencies [0d0ba18]
- Updated dependencies [b6fcb30]
- Updated dependencies [f73e192]
- Updated dependencies [7177e09]
- Updated dependencies [8704df6]
- Updated dependencies [5345e3d]
- Updated dependencies [1ea4085]
- Updated dependencies [975948b]
- Updated dependencies [22c9074]
- Updated dependencies [88b85fc]
- Updated dependencies [45359c6]
- Updated dependencies [aee2d53]
- Updated dependencies [5dc3752]
- Updated dependencies [8ed4049]
- Updated dependencies [6c8798b]
- Updated dependencies [f0c78c3]
- Updated dependencies [25f7b82]
- Updated dependencies [35ed7b5]
- Updated dependencies [d0df5a1]
- Updated dependencies [d853bf8]
- Updated dependencies [e293b68]
- Updated dependencies [02bb563]
- Updated dependencies [a66f4b0]
- Updated dependencies [afe9eb4]
- Updated dependencies [90829e3]
- Updated dependencies [57096ab]
- Updated dependencies [aac148b]
- Updated dependencies [a7fd6e9]
- Updated dependencies [f2f6f4b]
- Updated dependencies [a28ce42]
- Updated dependencies [bc0e36f]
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
- Updated dependencies [d2ccfef]
- Updated dependencies [6b487b8]
  - @memberjunction/ai-agents@6.2.0-edge.4
  - @memberjunction/ai-core-plus@6.2.0-edge.4
  - @memberjunction/core-entities@6.2.0-edge.4
  - @memberjunction/ai-engine-base@6.2.0-edge.4
  - @memberjunction/aiengine@6.2.0-edge.4
  - @memberjunction/ai@6.2.0-edge.4
  - @memberjunction/core-entities-server@6.2.0-edge.4
  - @memberjunction/storage@6.2.0-edge.4
  - @memberjunction/generic-database-provider@6.2.0-edge.4
  - @memberjunction/core@6.2.0-edge.4
  - @memberjunction/ai-prompts@6.2.0-edge.4
  - @memberjunction/ai-vector-sync@6.2.0-edge.4
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.4
  - @memberjunction/sql-dialect@6.2.0-edge.4
  - @memberjunction/record-set-processor@6.2.0-edge.4
  - @memberjunction/record-set-processor-base@6.2.0-edge.4
  - @memberjunction/global@6.2.0-edge.4
  - @memberjunction/search-engine@6.2.0-edge.4
  - @memberjunction/actions@6.2.0-edge.4
  - @memberjunction/record-cloning-base@6.2.0-edge.4
  - @memberjunction/record-cloning@6.2.0-edge.4
  - @memberjunction/integration-engine@6.2.0-edge.4
  - @memberjunction/ai-agent-manager@6.2.0-edge.4
  - @memberjunction/clustering-engine@6.2.0-edge.4
  - @memberjunction/content-autotagging@6.2.0-edge.4
  - @memberjunction/ai-mcp-client@6.2.0-edge.4
  - @memberjunction/actions-base@6.2.0-edge.4
  - @memberjunction/communication-types@6.2.0-edge.4
  - @memberjunction/communication-engine@6.2.0-edge.4
  - @memberjunction/external-change-detection@6.2.0-edge.4
  - @memberjunction/lists@6.2.0-edge.4
  - @memberjunction/react-linter@6.2.0-edge.4
  - @memberjunction/web-search-engine@6.2.0-edge.4
  - @memberjunction/esignature@6.2.0-edge.4
  - @memberjunction/geo-core@6.2.0-edge.4
  - @memberjunction/ai-betty-bot@6.2.0-edge.4
  - @memberjunction/code-execution@6.2.0-edge.4
  - @memberjunction/interactive-component-types@6.2.0-edge.4
  - @memberjunction/lists-base@6.2.0-edge.4
  - @memberjunction/export-engine@6.2.0-edge.4
  - @memberjunction/network-utils@6.2.0-edge.4

## 6.2.0-edge.3

### Minor Changes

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

- 3023468: Durable Execute Agent steps complete: the action's `AgentResult` output carries the field values of the agent run and of any injected memory notes and examples instead of the live entities, which could not be serialized onto the Task row ("Converting circular structure to JSON"). The task-graph action runner now refuses any unstorable output param with a message naming the action and the param.
- bea2386: A run can now be restricted to the credentials its caller supplied, so a customer's work never silently runs on the platform's AI keys.

  Key resolution matched per driver class and fell back to the platform for any class the run did not key. A host running work on a customer's own key had no way to say "only these keys": when the customer's Google key was rejected, failover moved to Vertex, found no customer key, and finished the run on the platform's account — reporting success. Internal prompts that dropped `apiKeys` (AI JSON repair, the parallel result selector) reached the platform key the same way with no failover at all.
  - **`CredentialScope: 'Any' | 'RuntimeOnly'`** (`AICredentialScope` in `@memberjunction/ai`) on `ExecuteAgentParams` and `AIModelRunParams` (so `AIPromptParams`). Omitting the parameter means `'Any'`, which resolves keys as before (the fixes below change some defaults regardless). `'RuntimeOnly'` allows only `apiKeys` and a prompt's per-request `credentialId`: every platform source — `AICredentialBinding`s, the vendor's default credential and `AI_VENDOR_API_KEY__*` — is skipped.
  - Every scope decision goes through `CredentialScopeAllows(scope, source)` in `@memberjunction/ai`, where `source` is an `AICredentialSource` — `'Runtime'`, `'PlatformCredential'` or `'Environment'`. Its exhaustive switch makes a new scope value a compile error until it is answered, and an unknown value at runtime throws rather than falling back to the platform.
  - Enforced in `BaseModelRunner.HasCredentialsAvailable` and `ResolveCredentialForExecution`, which every runner shares. Because candidate selection uses the first, failover stays on vendors the caller keyed; a run they do not cover fails with "No suitable model found … credential scope is RuntimeOnly" instead of running on the platform's key.
  - `BaseAgent` carries the scope to every prompt, sub-agent, action, realtime delegate and realtime session in the run. `GetAIAPIKey` and `MakeAIAPIKeyResolver` take an optional `scope`; `RealtimeClientSessionService` drops its `getAPIKeyForDriver` seam under `'RuntimeOnly'`; image and media runner params gain `CredentialScope`.
  - `@memberjunction/actions-base`: `RunActionParams.CredentialScope` (`RuntimeCredentialScope`). Under `'RuntimeOnly'` the `RuntimeAPIKeyResolver`'s answer is final. `Generate Image` honours it, and Summarize Content, Run Ad-hoc Query, Execute AI Prompt and Execute Agent forward it to the prompt or agent they run — they are not handed the run's keys, so under `'RuntimeOnly'` they fail rather than spend the platform's.
  - Decision calls (FinishIf, decision requests, discovery, catalog narrowing, the payload change check) carry the run's execution scope through `AgentDecisionService` (`AgentDecisionAskParams.ExecutionScope`) to `AIDecisionRunner`, and `LLMDecision`'s own chat prompt runs under it (`LLMDecision.ExecutionScope`). Self-check rubrics do too: `ProviderRubricEngine`, `ProviderPromptService` and `ProviderDecisionService` take an optional execution scope, and the rubric evaluation agent runs under it.
  - A model driver is never constructed without a key under a scope that rules out environment keys: the OpenAI and Anthropic SDKs read `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` themselves when handed none, which parallel prompt tasks could reach.
  - Not covered by the scope: retrieval reranking and embeddings outside a prompt run (platform infrastructure), and agent-harness credential grants.
  - **Prompts started on a run's behalf now run under its scope** — user, provider, configuration, `apiKeys`, `credentialId`, `CredentialScope` — via the new `PickPromptExecutionScope` / `AIPromptExecutionScope`: AI JSON repair, the parallel `PromptSelector` judge, `BaseAgent`'s summarize-range and message-compaction sub-calls, conversation compaction (`CompactIfNeededInput.ExecutionScope`) and conversation naming. Each forwarded `contextUser` at most, so each ran on platform keys and the default configuration inside a customer's run. This applies whatever the scope.
  - `ErrorAnalyzer` classifies Google's invalid-key and expired-key responses ("API key not valid" / `API_KEY_INVALID`, "API key expired" / `API_KEY_EXPIRED`, HTTP 400) as `Authentication`. It fell through to `VendorValidationError`, so an invalid key failed over to another vendor instead of failing.
  - **A failed streaming call keeps its driver's classification.** `BaseLLM` rejects a failed stream with its `ChatResult`, not an `Error`. The prompt runner analyzed that object afresh, so an invalid key the driver classified `Authentication`/`Fatal` became `Unknown`/`Transient` with no message: failover continued onto the same dead key, agents retried the step up to their consecutive-failure limit, and every run recorded "Unknown error". `ErrorAnalyzer` now returns an `errorInfo` the value already carries, and the runner records a rejected `ChatResult` as an `Error` with its real message; any other rejected value is classified as itself before it is wrapped. Affects any streamed prompt with a non-retryable error, whatever the credential scope.

- Updated dependencies [25bb295]
- Updated dependencies [dfe40a4]
- Updated dependencies [131f3c4]
- Updated dependencies [0f04590]
- Updated dependencies [0a75bb2]
- Updated dependencies [fe39606]
- Updated dependencies [41c2c08]
- Updated dependencies [29b6ec3]
- Updated dependencies [b545842]
- Updated dependencies [24ddecc]
- Updated dependencies [279b93e]
- Updated dependencies [66fd011]
- Updated dependencies [196160a]
- Updated dependencies [801036d]
- Updated dependencies [bea2386]
- Updated dependencies [60bd774]
- Updated dependencies [35da130]
- Updated dependencies [28c92e0]
- Updated dependencies [3204a32]
- Updated dependencies [4840fff]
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
  - @memberjunction/ai-engine-base@6.2.0-edge.3
  - @memberjunction/clustering-engine@6.2.0-edge.3
  - @memberjunction/ai-vector-sync@6.2.0-edge.3
  - @memberjunction/ai-agents@6.2.0-edge.3
  - @memberjunction/ai-prompts@6.2.0-edge.3
  - @memberjunction/code-execution@6.2.0-edge.3
  - @memberjunction/ai-core-plus@6.2.0-edge.3
  - @memberjunction/actions-base@6.2.0-edge.3
  - @memberjunction/interactive-component-types@6.2.0-edge.3
  - @memberjunction/sql-dialect@6.2.0-edge.3
  - @memberjunction/ai-betty-bot@6.2.0-edge.3
  - @memberjunction/actions@6.2.0-edge.3
  - @memberjunction/content-autotagging@6.2.0-edge.3
  - @memberjunction/record-set-processor@6.2.0-edge.3
  - @memberjunction/search-engine@6.2.0-edge.3
  - @memberjunction/ai-agent-manager@6.2.0-edge.3
  - @memberjunction/ai-mcp-client@6.2.0-edge.3
  - @memberjunction/communication-types@6.2.0-edge.3
  - @memberjunction/communication-engine@6.2.0-edge.3
  - @memberjunction/external-change-detection@6.2.0-edge.3
  - @memberjunction/integration-engine@6.2.0-edge.3
  - @memberjunction/lists@6.2.0-edge.3
  - @memberjunction/storage@6.2.0-edge.3
  - @memberjunction/react-linter@6.2.0-edge.3
  - @memberjunction/record-cloning@6.2.0-edge.3
  - @memberjunction/web-search-engine@6.2.0-edge.3
  - @memberjunction/esignature@6.2.0-edge.3
  - @memberjunction/geo-core@6.2.0-edge.3
  - @memberjunction/record-cloning-base@6.2.0-edge.3
  - @memberjunction/record-set-processor-base@6.2.0-edge.3
  - @memberjunction/lists-base@6.2.0-edge.3
  - @memberjunction/export-engine@6.2.0-edge.3
  - @memberjunction/network-utils@6.2.0-edge.3

## 6.2.0-edge.2

### Minor Changes

- ff00d60: Image generation now runs through a new `AIImageGenerationRunner`, which records every call as an AI Prompt Run and fails over between the image models that the new `Default Image Generation` prompt binds. Each run records the images it returned, so the models' existing `Per Image` cost rows price it. Run rows also record the calling agent. The Generate Image action uses the runner. With no Model named, the prompt's bindings choose; their first choice is the model the action picked before, and failover can reach the other vendor with the run's own key. A named Model is pinned, and fails over only between its own vendors. The action's key now ranks as it does for chat prompts: a credential binding, or a default credential of the vendor's credential type, wins over it. A call with no key the action can resolve now reaches the runner, where a binding may still apply. If none does, it fails with `GENERATION_FAILED` instead of `ACTION_FAILED`.
- 861cbf0: Follow-ups from the image runner review:
  - **Prompt model pinning**: Set `RequireSpecificModels: true` on the `Default Image Generation` carrier prompt (`metadata/prompts/.default-image-generation-prompt.json`), ensuring `AIImageGenerationRunner` only selects models explicitly bound to the prompt with supported drivers rather than falling back to unbound image models.
  - **`ResolveImageGenerationAPIKey` JSDoc**: Marked `ResolveImageGenerationAPIKey` in `@memberjunction/core-actions` as `@deprecated` with updated documentation clarifying it is retained for backwards compatibility, pointing callers to `BuildImageGenerationAPIKeys`.

- e78341e: Add the `Clone Record` and `Clone Records` actions, thin wrappers over the record-cloning engine. `Clone Records` requires the `Clone Records: Batch` authorization, clones each root in its own transaction, and reports per-record results (`PARTIAL` when only some succeed). Both honor `DryRun`.
- 808c8c8: Add the `Run Decision` action, which lets agents and flows answer typed decision questions (Likelihood, Choice, Score) about a state as a step, through `AIDecisionRunner` and the `Default Decision` prompt. It returns the answers, the model, the resolved model version and the prompt-run ID as output params.
- bb33c77: Loop agents can now suggest the agent to delegate to before their first prompt: with the new `decisionDiscovery` prompt param on (off by default), one decision over the agents the user may run and the host allows adds a `<suggested_agent>` message when it is confident, and Sage's prompt delegates to that agent directly instead of calling Find Candidate Agents first. It asks only about a conversation's opening request, and only when at least three agents are left to choose from. The agent run-permission filter the Find Candidate Agents actions use now lives on `AIAgentPermissionHelper` (`FilterRunnableAgents`, `IsDirectlyDiscoverable`), so both offer the same agents.

### Patch Changes

- 660ef45: Add a `RunDecision` GraphQL mutation and `GraphQLAIClient.RunDecision`, so browser code can run a typed decision in one round trip, under the same authorization as `RunAIPrompt`: the API-key `prompt:execute` scope is checked against the ID of the prompt that runs. The mutation refuses scope-limited sessions, and bounds the state and question sizes and the model-call timeout on the server. The `Run Decision` action's question validation moves unchanged to `ParseDecisionQuestions` in `@memberjunction/ai-prompts`, which the action and the mutation now share.
- 0d61b53: Fix vectorization into a colocated vector database (SQL Server 2025 `VECTOR`, pgvector colocated) when the syncer is built without a provider (#4910).

  `VectorBase.Provider` fell back to the `Metadata` wrapper instead of a real `IMetadataProvider`. The wrapper fails `IsColocatedVectorHost`, so `TryWireColocatedHost` never wired a host and every upsert failed with "requires a host connection". The fallback is now `Metadata.Provider`, and the `as unknown as` casts are gone.

  The callers that build an `EntityVectorSyncer` now pass the provider they already hold: `VectorizeEntityResolver` (the request's provider), `KnowledgeAgent` (the tool call's provider, also for `DuplicateRecordDetector`), the `Vectorize Entity` and `Autotag and Vectorize Content` actions (`params.Provider`), and `KnowledgePipeline`, which gains an optional constructor provider.

- Updated dependencies [ca853fc]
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
- Updated dependencies [a3d6182]
- Updated dependencies [28fdf22]
- Updated dependencies [4248fb3]
- Updated dependencies [664baea]
- Updated dependencies [672b4c6]
- Updated dependencies [f3c6161]
- Updated dependencies [0e5ad68]
- Updated dependencies [01fafc6]
- Updated dependencies [35ffb95]
- Updated dependencies [5148534]
- Updated dependencies [50ba290]
- Updated dependencies [ffb3c0f]
- Updated dependencies [0adaf76]
- Updated dependencies [ce1a5c3]
- Updated dependencies [513e608]
- Updated dependencies [ef43cf3]
- Updated dependencies [1d38a22]
- Updated dependencies [b03a928]
- Updated dependencies [b44c7cf]
- Updated dependencies [0d61b53]
- Updated dependencies [26c0178]
- Updated dependencies [594f2e0]
- Updated dependencies [861cbf0]
- Updated dependencies [9096523]
- Updated dependencies [705ab4e]
- Updated dependencies [e51ce8a]
- Updated dependencies [96daca8]
- Updated dependencies [aa912ca]
- Updated dependencies [f3fa01e]
- Updated dependencies [3276daa]
- Updated dependencies [d0cea53]
- Updated dependencies [e9ab27b]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [14e2a3a]
- Updated dependencies [5986939]
- Updated dependencies [200e634]
- Updated dependencies [7408dbb]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [bb33c77]
- Updated dependencies [7e57b48]
- Updated dependencies [369e229]
- Updated dependencies [d13cf6b]
- Updated dependencies [fb267da]
- Updated dependencies [2854a2e]
- Updated dependencies [74b3e69]
  - @memberjunction/ai-agents@6.2.0-edge.2
  - @memberjunction/ai-core-plus@6.2.0-edge.2
  - @memberjunction/ai-agent-manager@6.2.0-edge.2
  - @memberjunction/core@6.2.0-edge.2
  - @memberjunction/ai@6.2.0-edge.2
  - @memberjunction/ai-prompts@6.2.0-edge.2
  - @memberjunction/ai-vector-sync@6.2.0-edge.2
  - @memberjunction/content-autotagging@6.2.0-edge.2
  - @memberjunction/search-engine@6.2.0-edge.2
  - @memberjunction/aiengine@6.2.0-edge.2
  - @memberjunction/core-entities@6.2.0-edge.2
  - @memberjunction/export-engine@6.2.0-edge.2
  - @memberjunction/record-set-processor-base@6.2.0-edge.2
  - @memberjunction/record-set-processor@6.2.0-edge.2
  - @memberjunction/core-entities-server@6.2.0-edge.2
  - @memberjunction/generic-database-provider@6.2.0-edge.2
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.2
  - @memberjunction/record-cloning-base@6.2.0-edge.2
  - @memberjunction/record-cloning@6.2.0-edge.2
  - @memberjunction/actions@6.2.0-edge.2
  - @memberjunction/code-execution@6.2.0-edge.2
  - @memberjunction/global@6.2.0-edge.2
  - @memberjunction/ai-engine-base@6.2.0-edge.2
  - @memberjunction/clustering-engine@6.2.0-edge.2
  - @memberjunction/ai-mcp-client@6.2.0-edge.2
  - @memberjunction/actions-base@6.2.0-edge.2
  - @memberjunction/communication-types@6.2.0-edge.2
  - @memberjunction/communication-engine@6.2.0-edge.2
  - @memberjunction/external-change-detection@6.2.0-edge.2
  - @memberjunction/integration-engine@6.2.0-edge.2
  - @memberjunction/interactive-component-types@6.2.0-edge.2
  - @memberjunction/lists@6.2.0-edge.2
  - @memberjunction/storage@6.2.0-edge.2
  - @memberjunction/react-linter@6.2.0-edge.2
  - @memberjunction/web-search-engine@6.2.0-edge.2
  - @memberjunction/esignature@6.2.0-edge.2
  - @memberjunction/geo-core@6.2.0-edge.2
  - @memberjunction/ai-betty-bot@6.2.0-edge.2
  - @memberjunction/lists-base@6.2.0-edge.2
  - @memberjunction/network-utils@6.2.0-edge.2
  - @memberjunction/sql-dialect@6.2.0-edge.2

## 6.2.0-edge.1

### Patch Changes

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
- Updated dependencies [9d4a28a]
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
- Updated dependencies [c4993f3]
  - @memberjunction/aiengine@6.2.0-edge.1
  - @memberjunction/ai@6.2.0-edge.1
  - @memberjunction/core-entities@6.2.0-edge.1
  - @memberjunction/ai-agents@6.2.0-edge.1
  - @memberjunction/ai-core-plus@6.2.0-edge.1
  - @memberjunction/ai-prompts@6.2.0-edge.1
  - @memberjunction/core-entities-server@6.2.0-edge.1
  - @memberjunction/core@6.2.0-edge.1
  - @memberjunction/actions-base@6.2.0-edge.1
  - @memberjunction/actions@6.2.0-edge.1
  - @memberjunction/communication-engine@6.2.0-edge.1
  - @memberjunction/storage@6.2.0-edge.1
  - @memberjunction/ai-agent-manager@6.2.0-edge.1
  - @memberjunction/ai-mcp-client@6.2.0-edge.1
  - @memberjunction/ai-vector-sync@6.2.0-edge.1
  - @memberjunction/clustering-engine@6.2.0-edge.1
  - @memberjunction/code-execution@6.2.0-edge.1
  - @memberjunction/communication-types@6.2.0-edge.1
  - @memberjunction/content-autotagging@6.2.0-edge.1
  - @memberjunction/esignature@6.2.0-edge.1
  - @memberjunction/export-engine@6.2.0-edge.1
  - @memberjunction/generic-database-provider@6.2.0-edge.1
  - @memberjunction/global@6.2.0-edge.1
  - @memberjunction/integration-engine@6.2.0-edge.1
  - @memberjunction/interactive-component-types@6.2.0-edge.1
  - @memberjunction/react-linter@6.2.0-edge.1
  - @memberjunction/record-set-processor@6.2.0-edge.1
  - @memberjunction/record-set-processor-base@6.2.0-edge.1
  - @memberjunction/search-engine@6.2.0-edge.1
  - @memberjunction/sql-dialect@6.2.0-edge.1
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.1
  - @memberjunction/web-search-engine@6.2.0-edge.1
  - @memberjunction/ai-engine-base@6.2.0-edge.1
  - @memberjunction/ai-betty-bot@6.2.0-edge.1
  - @memberjunction/external-change-detection@6.2.0-edge.1
  - @memberjunction/lists@6.2.0-edge.1
  - @memberjunction/geo-core@6.2.0-edge.1
  - @memberjunction/lists-base@6.2.0-edge.1
  - @memberjunction/network-utils@6.2.0-edge.1

## 6.2.0-edge.0

### Minor Changes

- 666c4e6: Add a Brave Search action and give Perplexity Search a structured `search` mode.

  Google discontinues the Custom Search JSON API on 2027-01-01 and has already closed it to new
  customers, so MJ needs a web-search provider that is not Google's and not a proxy for Google's.
  Brave serves from its own index, returns the same `title`/`url`/`snippet` shape the Google action
  returns, and therefore fails independently of it.
  - **New `Brave Search` action** (`braveApiKey` in `mj.config.cjs`, or `BRAVE_SEARCH_API_KEY`).
    Supports `Count`, `Offset`, `Country`, `SearchLang`, `SafeSearch`, `Freshness` and
    `ExtraSnippets`; clamps out-of-range paging rather than letting Brave reject the request;
    reports zero results as success.
  - **`Perplexity Search` gains a `Mode` parameter, defaulting to `search`.** It previously always
    called `/chat/completions` — the Sonar chat models — which bills per token, takes seconds, and
    returns prose plus a flat citation list. `Mode: 'search'` calls the raw `/search` endpoint
    instead: structured results, sub-second, flat-priced per query. `Mode: 'answer'` preserves the
    previous behaviour exactly. `Citations` is still emitted in `search` mode, so callers reading
    only the URL list are unaffected.
  - Corrects the `config.ts` guidance that recommended Perplexity as the Google successor; Gemini
    grounding is documented there as non-viable for this use (expiring redirect URLs, no snippets,
    and terms that forbid caching or analysing results).

- 666c4e6: Add `@memberjunction/web-search-engine` — metadata-driven web search with provider failover.

  Google discontinues the Custom Search JSON API on 2027-01-01 and Microsoft retired the Bing Search
  APIs in 2025. MJ had four independent web-search Actions with three incompatible output contracts,
  so nothing could transparently fall back and swapping vendors meant editing every agent that named
  one. This makes the vendor a row in a table.
  - **New `__mj.WebSearchProvider` table** — `DriverClass`, `Status`, `Priority`, `CredentialID`,
    `ProviderConfig`, `MaxResultsOverride`, `AllowResultCaching`. A near-mirror of `SearchProvider`,
    deliberately, so the two are learnable together.
  - **New `WebSearchEngine`** — orders providers by `Priority` and serves from the first Active,
    available one. Failover is conditional: a transient failure (rate limit, 5xx, timeout, a
    rejected credential) moves to the next provider; a permanent one — the query itself rejected —
    stops, because every other vendor will reject it too. That distinction is drawn from the
    response body rather than the status code alone, since Google answers an invalid API key with
    HTTP 400 while Perplexity uses 401. An explicitly named `Provider` never falls back, and
    fails with a code that distinguishes never-configured, parked, uncredentialed and incapable.
  - **Five drivers** — Brave (own index, default primary), Tavily, Perplexity (`/search`, not the
    chat models), Google Custom Search (retiring), DuckDuckGo (keyless last resort).
  - **`Web Search` Action is now a provider-neutral router**, so agents bind to one stable tool and
    never make the vendor decision. DuckDuckGo becomes one driver behind it rather than the
    implementation. Its HTML-scraping fallback was **removed**, not carried over: CodeQL flagged
    polynomial ReDoS and incomplete sanitization in the parser's regexes over remote HTML, and for a
    fallback inside a last-resort provider the capability was not worth the exposure. The driver now
    answers only what DuckDuckGo's Instant Answer API returns, which is a minority of queries. The
    regression test was removed with the code it tested. No regex runs over remote input anywhere in
    the package.
  - **`WebSearch.Query` Remote Operation** — metadata, the `websearch:execute` scope, and the server
    implementation, so browser clients get the same capability without API keys leaving the server.
  - **Agents and skills rebound.** Every agent and skill that does web lookups now binds the
    provider-neutral `Web Search` Action and leaves `Provider` unset so the engine can fail over.
    `Google Custom Search` and `Perplexity Search` remain registered for direct or manual execution
    but carry no agent or skill bindings, and the rows removed from metadata are annotated for
    deletion so existing databases lose them too.

### Patch Changes

- abf8778: Actions inside an agent run now receive the run's runtime API keys, so a run on a customer's key generates its images on that key too.

  `ExecuteAgentParams.apiKeys` already reaches every prompt (`AIPromptRunner` → `GetAIAPIKey(driverClass, apiKeys)`), but `BaseAgent` never handed it to actions, and `Generate Image` called `GetAIAPIKey(driverClass)` with no second argument — so a run whose prompts used a customer's OpenAI key still generated images on the platform's.
  - `BaseAgent.ExecuteSingleAction` hands each action a SCOPED RESOLVER on the new `RunActionParams.RuntimeAPIKeyResolver` (a `RuntimeAPIKeyResolver` from `@memberjunction/actions-base`) when the run has runtime keys — one driver class in, one key out. Per dispatch, not on `Context`: the context is one object shared by every action in the run and copied into sub-agent runs, so the resolver is bound to the action it was handed to even under parallel dispatch. The key list itself is never handed to an action, so none can enumerate the run's credentials; a new `actionMayUseRuntimeAPIKey(action, driverClass, params)` hook (default: allow) lets an agent refuse a class to an action, a refusal being the platform key, not an error. Every resolution is logged by action and driver class (never the key). Absent when the run has no keys, so no action has to special-case it.
  - `Generate Image` asks the resolver for its own driver class and falls back to `GetAIAPIKey(driverClass)` — per driver class, exactly as prompts do. Also fixes the vendor-name fallback, which found a key and then passed the empty one to the generator.
  - `@memberjunction/actions-base`: `RunActionParams.RuntimeAPIKeyResolver` + the `RuntimeAPIKeyResolver` type; `RunActionParams.Context` documents the well-known keys BaseAgent stamps.

  No behaviour change for a run with no runtime keys.

- b2a9ba1: Security hardening.
  - **SSRF**: the two remaining raw `fetch(url)` calls on caller-controlled URLs in CoreActions — `BaseFileHandlerAction.loadFromURL` (the `FileURL` path every file-handling action shares) and `ReadRSSFeedAction.FetchFeed` — now route through the SSRF-guarded `SafeFetch` from `@memberjunction/network-utils`, matching Web Page Content / HTTP Request / URL Metadata Extractor. Private, loopback, link-local (incl. the 169.254.169.254 cloud-metadata endpoint) and reserved targets are blocked, and every redirect hop is re-validated.
  - **SQL literal escaping**: three MJServer sites interpolating caller-supplied values into `ExtraFilter` without escaping now use `EscapeSQLString` per the repo standard — `UpdateQueryExtended`'s duplicate-name check (`input.Name` / `finalCategoryID`), `FetchEntityVectorsResolver.loadEntityDocument` (`entityDocumentID`), and the `ExampleNewUserSubClass` template's `Email` lookup (which breaks today on legitimate `O'Brien`-style addresses and is the snippet integrators copy).

- Updated dependencies [abf8778]
- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [b518dfa]
- Updated dependencies [37891d3]
- Updated dependencies [6ad6434]
- Updated dependencies [7be1684]
- Updated dependencies [e1fd4c1]
- Updated dependencies [d122a41]
- Updated dependencies [42d701e]
- Updated dependencies [6e6e3f1]
- Updated dependencies [9b5b489]
- Updated dependencies [683f652]
- Updated dependencies [e3db74f]
- Updated dependencies [a8be410]
- Updated dependencies [b87e4ac]
- Updated dependencies [d665a6e]
- Updated dependencies [6fd16d2]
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
- Updated dependencies [7fe994a]
- Updated dependencies [8d1a373]
- Updated dependencies [8a5d2c0]
- Updated dependencies [3d633ed]
- Updated dependencies [e962151]
- Updated dependencies [2c590b0]
- Updated dependencies [6ab86a7]
- Updated dependencies [666c4e6]
- Updated dependencies [fc3da91]
  - @memberjunction/ai-agents@6.2.0-edge.0
  - @memberjunction/actions-base@6.2.0-edge.0
  - @memberjunction/ai@6.2.0-edge.0
  - @memberjunction/aiengine@6.2.0-edge.0
  - @memberjunction/core-entities@6.2.0-edge.0
  - @memberjunction/ai-prompts@6.2.0-edge.0
  - @memberjunction/ai-core-plus@6.2.0-edge.0
  - @memberjunction/core@6.2.0-edge.0
  - @memberjunction/generic-database-provider@6.2.0-edge.0
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.0
  - @memberjunction/ai-vector-sync@6.2.0-edge.0
  - @memberjunction/content-autotagging@6.2.0-edge.0
  - @memberjunction/record-set-processor@6.2.0-edge.0
  - @memberjunction/actions@6.2.0-edge.0
  - @memberjunction/ai-engine-base@6.2.0-edge.0
  - @memberjunction/search-engine@6.2.0-edge.0
  - @memberjunction/web-search-engine@6.2.0-edge.0
  - @memberjunction/ai-agent-manager@6.2.0-edge.0
  - @memberjunction/core-entities-server@6.2.0-edge.0
  - @memberjunction/ai-betty-bot@6.2.0-edge.0
  - @memberjunction/clustering-engine@6.2.0-edge.0
  - @memberjunction/ai-mcp-client@6.2.0-edge.0
  - @memberjunction/communication-types@6.2.0-edge.0
  - @memberjunction/communication-engine@6.2.0-edge.0
  - @memberjunction/external-change-detection@6.2.0-edge.0
  - @memberjunction/integration-engine@6.2.0-edge.0
  - @memberjunction/lists@6.2.0-edge.0
  - @memberjunction/storage@6.2.0-edge.0
  - @memberjunction/react-linter@6.2.0-edge.0
  - @memberjunction/esignature@6.2.0-edge.0
  - @memberjunction/geo-core@6.2.0-edge.0
  - @memberjunction/code-execution@6.2.0-edge.0
  - @memberjunction/interactive-component-types@6.2.0-edge.0
  - @memberjunction/record-set-processor-base@6.2.0-edge.0
  - @memberjunction/lists-base@6.2.0-edge.0
  - @memberjunction/export-engine@6.2.0-edge.0
  - @memberjunction/global@6.2.0-edge.0
  - @memberjunction/network-utils@6.2.0-edge.0
  - @memberjunction/sql-dialect@6.2.0-edge.0

## 6.1.0

### Minor Changes

- e63ac04: Add two web-read actions — **Tavily Search** and **Read RSS Feed** — and fix an environment-variable fallback that never worked.

  **Tavily Search** (`custom/web/tavily-search.action.ts`) searches through Tavily, whose results arrive as extracted page content rather than as snippets plus links to go fetch. Two capabilities distinguish it from the other search actions here: `Topic: 'news'` is the only topic that returns a publication date per result and the only one the `Days` window applies to, which is what makes recency-sensitive questions answerable; and `IncludeAnswer` returns a synthesized answer alongside the results, so a caller that only needs the conclusion does not have to run its own summarization pass. Authentication is `Authorization: Bearer <key>` — Tavily still accepts an `api_key` body field, but that form puts the credential in the payload and is not used.

  Deliberate behaviours: `MaxResults` is **clamped** to Tavily's cap of 20 rather than rejected, because a caller asking for 50 wants as many as possible and the vendor rejects the whole request above the cap. `Days` on a non-news topic is **dropped with the reason stated** in a `Warnings` output param, since silently forwarding it would leave the caller believing their window applied. Zero results is `Success: true` — a narrow query has a real, empty answer, and reporting failure would send a caller into retrying a query that will keep returning nothing. Failure modes are separated so a caller can act on them: `INVALID_API_KEY` (401/403), `RATE_LIMITED` (429), `INVALID_REQUEST` (400/422, retrying unchanged is pointless), `API_ERROR`, and `SEARCH_FAILED` for a failure with no HTTP response at all.

  **Read RSS Feed** (`custom/web/rss-feed-read.action.ts`, with the parsing and scoring split out as the dependency-free `custom/web/rss-feed-parsing.ts`) reads any number of RSS 2.0 or Atom feeds, filters by article age, and optionally scores articles for keyword relevance and recency. It needs no credential.

  Parsing is regex-based rather than using a strict XML parser, on purpose: feeds in the wild are frequently malformed, and a strict parser fails the entire document over one unescaped ampersand where the regex costs only the affected item's text. Text extraction decodes entities _before_ stripping tags, because RSS descriptions overwhelmingly arrive with their HTML escaped (`&lt;p&gt;`, not `<p>`) — strip first and those tags survive as literal text in the output. A second decode pass afterward finishes values that were escaped twice.

  One feed failing is a `FeedStatuses` entry, not an action failure, unless `RequireAllFeeds` is set; feed URLs must be http(s) so this cannot become a local file reader. Undated articles are excluded by default and **counted**, as are articles dropped by the age window, and every such count appears in the result message — so an unexpectedly small answer is explained rather than merely small. A single injected clock serves the whole run, so the age filter and the recency score cannot disagree about what "now" is.

  **Fix:** `getCoreActionsConfig()` early-returned an empty parsed config whenever no `mj.config.cjs` was found, so environment variables were ignored entirely — contradicting every schema doc comment and every "or `X_API_KEY` environment variable" error message in the package. A deployment configured only through the environment got a config with no keys and every affected action reported its key as missing. The config build is now hoisted out of that early return, so the documented fallbacks (`PERPLEXITY_API_KEY`, `TAVILY_API_KEY`, `GAMMA_API_KEY`, the Google keys) work as described.

  103 new tests cover both actions and the parsing module.

  `minor` because this branch now ships `metadata/**` — the `MJ: Actions` / `MJ: Action Params` / `MJ: Action Result Codes` records these classes need to be invocable. Metadata becomes a migration at release via the build engineer's `mj sync push`, which is exactly what the `minor` trigger tracks. Without the metadata this would be `patch`.

- 8c9ed6f: Find-agent actions (Find Candidate Agents / Find Best Agent) now search in **hybrid** mode
  (semantic + lexical) so agents the daily vector sync hasn't embedded yet are still
  discoverable, and Agent Manager now loads existing agent specs by calling the **Load Agent
  Spec** action directly instead of delegating to the Flow-based **Agent Spec Loader**
  sub-agent (which the runtime refuses — a Flow agent cannot run as a sub-agent). The Load
  Agent Spec action's `AgentSpec` output is now the complete spec (truncation applies only to
  the human-readable message), so loading and re-saving an agent no longer risks overwriting
  its sub-agents' prompt templates.

  Scope of the hybrid change — it **narrows** the vector-sync staleness window, it does not
  close it:
  - The window affects **updates to already-vectorized agents**, not only new ones. An agent
    whose name or description was edited keeps matching the old text in semantic search until
    the next daily sync re-embeds it.
  - The lexical fallback matches only when the search text appears **verbatim as a substring**
    of the agent's name/other searchable field (it is not tokenized). A short query like
    `"invoice"` finds `"Invoice Reconciler"`; a full task description generally will not.

- 3b6be0b: Give web-research agents a second search provider ahead of the Google Custom Search shutdown.

  Google's Custom Search JSON API is closed to new customers and is discontinued on 2027-01-01, and
  every agent that searched the web was bound to that one action. Perplexity Search already shipped in
  CoreActions but was unusable and unreachable: its default model, `llama-3.1-sonar-small-128k-online`,
  was retired by Perplexity in February 2025, and no agent or skill was granted the action.
  - Default the Perplexity Search action to `sonar`, and document the current model family
    (`sonar`, `sonar-pro`, `sonar-reasoning-pro`, `sonar-deep-research`) in the action and its
    Action Param metadata. A new test pins the default and fails on any `llama-3.1-sonar-*`
    identifier, so a retired model copied from an old example breaks the build rather than the
    runtime.
  - Grant `Perplexity Search` alongside `Google Custom Search` to all 11 agent-action bindings across
    the Research Agent, Sage, Agent Manager and the core agents, plus the Web Research skill.
  - Update the Web Research skill and the research/Sage prompt templates to treat web search as
    provider-agnostic: prefer Perplexity, fall back when one provider reports a missing API key, since
    a deployment may credential only one.
  - Document the provider choice and the Custom Search end-of-life in the CoreActions README and the
    `config.ts` schema comments.

  No behavior changes for deployments that have Custom Search access — configuring both providers is
  supported, and the Google path is untouched.

- 88d751d: **Scoped Search now carries the skill principal — and judges it.**

  `ScopeDimensionResolver` binds `Principals.SkillID` into a dimension's expansion query, and
  `principalsFrom()` sources that from `SearchParams.AISkillID`. `SearchParams` declares the field and
  `ScopeExplanation.test.ts` asserts on it — but the `Scoped Search` action never set it. The string
  "skill" did not appear in that file. So the slot existed, was typed, was tested, and no caller could
  reach it: a scope whose bound depends on the active skill resolved `SkillID` as null forever.

  Adds an optional `AISkillID` input, threaded onto `SearchParams.AISkillID` the way `AIAgentID`
  already is. Omit it and the skill principal stays null, so no caller gains a skill it did not ask for.

  **Three behaviour changes to note, none of which is the skill threading itself.** First, the
  `AgentUnscopedAll` fallback is now gated on wieldability, so an install where an agent is
  `SearchScopeAccess='All'` _and_ the user holds no direct or role grant previously got `Allowed:
Search` and now additionally requires the agent to be in the metadata cache and runnable by that
  user. This reaches `SearchKnowledge` and `StreamScopedSearch` as well as the action. Second, a
  supplied skill is judged wherever it is named, not only at its `All` fallback: a skill binds into
  the expansion query, whose output _is_ the bound for a `restricts: true` dimension, so judging it
  only where it grants would let a user holding their own grant widen with any skill they named.
  The agent is deliberately NOT judged that way — `AIAgentID` is also attribution, and gating it at
  the point of supply turns an analytics field into a retrieval outage. The skill check does NOT judge the agent —
  `GetSkillsForAgent` filters the user's rights on the SKILL (`AISkillPermissionHelper`), never on
  the agent — so the agent is judged at the fallbacks instead, where it widens. Both `'All'` arms
  consult it, including the skill's: a skill widens through the agent it would activate on, so
  naming a skill must not buy access to an agent the caller may not run. A stale metadata cache is
  distinguished from a denial in the MESSAGE, but it does not buy access: an agent that
  cannot be evaluated cannot back a widening fallback either. (An earlier revision let it through on
  the reasoning that a cache blip should not refuse a user whose own grant covered the scope — which is
  impossible, since a direct or role grant returns before any fallback is reached. What it actually did
  was grant `Search` to users with no grant at all whenever an agent was missing from the cache.)

  Third: **a skill supplied with NO agent is now refused outright**. At base, step 4b granted
  `SkillUnscopedAll` with no agent at all — an agent-free skill id was a standalone grant, so
  'refused' replaces an actual widening, not a no-op. A skill is judged relative to the agent it would activate on, so there is nothing to
  judge it against. The `Scoped Search` action always has an agent, so this is reachable only
  through `ExplainScope({ AISkillID })` with no `AIAgentID` — most likely a preview UI that lets
  a skill be picked before an agent. Such a call now returns `PrincipalNotActivatable` rather
  than quietly resolving on the user's own grant.

  Also at the same call sites: the caller's tenant (`PrimaryScopeRecordID`) now reaches the
  permission decision everywhere it is available — previously every tenant-scoped grant,
  including a tenant-scoped `None` (an explicit per-tenant deny), was discarded before the
  verdict. Denial messages no longer echo principal names back to the caller (ids + `Source`
  only; audit rows and server logs keep the full reason). The GraphQL resolvers refuse a
  supplied-but-unloadable `agentID` instead of silently proceeding with an unjudged principal,
  and the `SearchScopes` listing hides scopes under the same rule (it takes no searchContext, so
  no tenant applies there). The resolver's `ExtraFilter` interpolations now use `EscapeSQLString`.

  **The skill is a principal, so it is also permission-checked.** `SearchScopePermissionResolver`
  already had three rules that only fire when `Skill` is supplied — `SkillNone` and
  `SkillAssignedNotListed` reject a scope the user's own roles allow, and `SkillUnscopedAll` grants one
  they do not. The action never passed it. Threading the ID without the gate would have enabled the
  widening half of a two-part mechanism and left the deciding half unwired, and would have put the
  search at odds with `ExplainScope`, which does pass it — the preview/enforcement drift this code has
  already been bitten by once. So the skill is resolved _before_ the permission check, handed to
  `ResolveEffectivePermission`, and attributed on every denial row.

  A value that is not a UUID, or that will not load, is refused with `INVALID_PARAM` rather than
  dropped: continuing with a null skill would bind an unjudged ID into the expansion query.

  **A principal may only WIDEN if the caller may wield it — checked where it widens.**

  `AgentUnscopedAll` and `SkillUnscopedAll` are the only places a principal changes an outcome: by the
  time they are reached the user has no grant of their own, and `SearchScopeAccess='All'` is about to
  supply one. Both permission models are open by default — no permission rows means anyone may run it —
  so an id a caller merely NAMED could grant `Search` on any scope.

  Two checks do this, split because they answer different questions.
  `skillIsActivatable()` runs wherever a skill is NAMED (step 1e) and asks
  `GetSkillsForAgent(agent, user)` — the same call `BaseAgent.preActivateRequestedSkills` gates real
  activation on. `agentIsWieldable()` runs at the WIDENING fallbacks and asks for Run on the agent.
  Both fallbacks consult it, the skill's included: `GetSkillsForAgent` filters SKILL permissions
  (`AISkillPermissionHelper`) and never `AIAgentPermission`, so vouching for a skill says nothing about
  whether the caller may run the agent it would activate on. Failing either check REFUSES, with
  `PrincipalNotActivatable` — a widening fallback needs the principal positively confirmed, not merely
  un-denied.

  **Deliberately NOT gated at the point the id is supplied.** `AIAgentID` is attribution far more often
  than it is authorization — `agent-pre-execution-rag` threads it purely so `SearchExecutionLog` can
  attribute the search — and gating supply rather than grant turns an analytics field into a retrieval
  outage on any install with explicit `AI Agent Permission` rows. A test pins that a non-`'All'` agent
  supplied WITHOUT a skill never reaches the check — which is the RAG path's shape today. Note a
  non-`'All'` agent DOES reach it when an `'All'` skill is supplied, because that skill widens through
  it; if the RAG path ever starts threading `AISkillID`, this is the interaction to re-examine.

  A stale metadata cache is reported as itself. `GetUserAgentPermissions` throws when the agent is
  absent from `AIEngine.Instance.Agents` and fails closed to all-false, so an agent created after the
  cache loaded would otherwise read as "not permitted" — a metadata-load problem wearing an
  authorization message.

  Because the policy sits in the resolver, `ExplainScope` inherits it: preview and search reach the same
  verdict by running the same code rather than by two copies agreeing.

  **`ExplainScope` inherits the same judgement** (`@memberjunction/search-engine`). It already loaded the skill
  principal and applied its rules, so without this a preview would report `SkillUnscopedAll` as a grant
  while the real search refused — the preview-vs-enforcement drift that file already carries a regression
  test about. Both paths now judge both principals on identical terms, and on the explain path a principal refused
  for a PRINCIPAL-SIDE reason — `PrincipalNotActivatable`, `AgentNone`, `AgentAssignedNotListed`,
  `SkillNone`, `SkillAssignedNotListed` — is no longer bound into dimension resolution;
  `deriveServerValue` parameterises server-authored SQL with it, which is the thing the action refuses
  outright rather than continuing with. A refusal for a USER-side reason (no grant) still binds them,
  deliberately: dropping them there drives the expansion query with nulls, which makes a required
  dimension throw and the explanation announce a dimension failure that does not exist.

  On containment, stated accurately: an expansion query is server-authored SQL, but MJ renders query
  parameters through Nunjucks with `autoescape: false` and escaping is opt-in (`| sqlString`, or a
  declared validation chain). So MJ does not itself guarantee that naming a skill cannot widen or
  inject — the query author does, and the permission gate above is what MJ enforces. Scopes that never
  reference `SkillID` are unaffected in either direction.

### Patch Changes

- a2c528f: Geocoding no longer re-attempts an address it has already determined has no location.

  `ProcessMapping` skipped only on `Status === 'success'`. A row marked permanently not-geocodable — an address that genuinely has no location, like "Conference Room B" — fell through to a full re-attempt on **every pass**, even with the source hash unchanged: mark pending (a write), geocode (nothing to find), mark failed (another write). Per record, forever, for an answer already on file. On a synced entity with geo-typed columns that is three round trips per record per sync, and CodeGen enables geocoding automatically on address-like columns, so it applies to entities nobody opted in.

  `UpdateNotGeocodable`'s own comment describes the intended behaviour exactly — _"Mark as not_geocodable so the retry job skips it. If the user later edits the address, the hash will change and SyncIfChanged will re-attempt."_ The hash **is** the re-attempt condition; it just was not being honoured for that outcome.
  - New `IsSettledGeoCode(status, retryCount)` in `geo-core`, plus a named `PERMANENT_SKIP_RETRY_COUNT` for the sentinel that was previously a bare `9999`. Settled means success **or** permanently not-geocodable; a plain `failed` is still transient and still retried, which is the retry job's purpose.
  - `ExistingGeoCodeInfo` gains `RetryCount` — without it a batch caller cannot tell the two kinds of `failed` apart. The scheduled geocoding job now selects and populates it.
  - The batch path decides from the map **before** loading anything, so an unchanged settled record costs zero round trips. `FindExistingGeoCode`'s comment already claimed it avoided the load when the hash was unchanged; it never checked, and loaded unconditionally.

  No change for a record whose address changed, whose geocode succeeded, or whose failure was transient.

- 7857d8e: Add `@memberjunction/network-utils` and remove `axios` from the repository.

  The SSRF guard added for the web/HTTP actions was Actions-specific but the concern is not, so it
  moves into a new dependency-free, Node-only package (`node:dns` + `node:net` only) that any
  server-side package can depend on: `AssertPublicUrl`, `SafeFetch`, `IsBlockedIPAddress`, `SSRFError`.

  The same package ships `HttpClient` / `HttpRequest` — a native-`fetch` HTTP client that replaces
  `axios` across all 11 packages that used it. Consolidating on one client removes the third-party
  dependency and puts the SSRF guard one option flag (`ValidateUrl`) away from every outbound call
  site, which was impossible when each package reached for `axios` directly.

  Also fixes an SSRF sink the original pass missed: the `API Rate Limiter` action takes a
  caller-controlled URL and returns the response body, and is now guarded.

  Public exports use `PascalCase`, per repo convention.

- 0acf96e: Make the SearchScope permission resolver replaceable.

  `SearchEngine` authorizes every search through `SearchScopePermissionResolver`, which answers from `__mj.SearchScopePermission` rows keyed by `UserID` or by one of the user's MJ Roles. That covers MJ's own permission model completely — but it is not the only shape a permission model can take, and until now it was the only one the search path could consult.

  A consumer whose entitlements are neither a user nor an MJ Role has no row that can express them. Its grants are therefore invisible to the check that actually runs, and the failure is silent in the worst way: the grant is configured, an administrator can see it, and the search simply returns nothing. The resolver was a module-level singleton imported directly by `SearchEngine`, so the only remedies were to project the consumer's model into `SearchScopePermission` as derived per-user rows — permission state that can drift from its source — or to fork the search path.

  This adds the seam that was missing:
  - **`SearchScopePermissionResolverBase`** — the abstract contract registrations bind to.
  - **`SEARCH_SCOPE_PERMISSION_RESOLVER_KEY`** — the ClassFactory key. There is exactly one resolver per deployment (a consumer _replaces_ the policy rather than selecting among several), so a single shared key is the right shape, and it keeps the registry free of the keyless-registration warning.
  - **`GetSearchScopePermissionResolver()`** — returns the highest-priority registration, falling back to MJ's own.

  **Every path that authorizes a scope now goes through the seam**, not just `SearchEngine`. This matters more than it sounds: a seam honoured on some paths and not others is worse than no seam, because the resulting behaviour is inconsistent rather than merely absent — the same grant authorizes a search issued one way and silently denies it issued another. The five call sites are `SearchEngine.searchOneScope`, `SearchKnowledgeResolver` (both the single-scope check and the visible-scope-list filter), `SearchKnowledgeStreamResolver`, and the `__Scoped_Search` core action. The last is the agent-facing path, so an override that did not reach it would be invisible to exactly the callers most likely to need it.

  Resolution happens per call rather than being cached at module load. A registration made during application startup would otherwise be missed depending on import order — a failure mode that presents as "my resolver works in tests but not in the server", which is expensive to diagnose. The class is stateless and construction is trivial, so there is nothing to gain by caching.

  The intended shape for an override is to subclass the stock resolver and compose with it, **passing no priority**:

  ```ts
  @RegisterClass(
    SearchScopePermissionResolverBase,
    SEARCH_SCOPE_PERMISSION_RESOLVER_KEY,
  )
  export class MyResolver extends SearchScopePermissionResolver {
    public override async ResolveEffectivePermission(
      input: ResolvePermissionInput,
    ) {
      const stock = await super.ResolveEffectivePermission(input);
      if (stock.Allowed) return stock; // never narrow what MJ already granted
      return this.myOwnGrantCheck(input); // only ever widen
    }
  }
  ```

  Subclassing is what orders the registration, and it does so more reliably than a number can. `ClassFactory.Register` treats an omitted priority as _one higher than the highest already registered for this (base, key)_, and a subclass cannot be defined without its parent module having loaded first — so MJ's registration always runs before the consumer's, and the consumer always lands above it. The ordering is a side effect of the language rather than a convention anyone has to remember.

  A hardcoded priority forfeits that. Two consumers that pick the same number collide, `Register` warns, and resolution degrades to whichever was registered last — a load-order bug wearing the costume of a configuration value. The priority argument stays for cases where subclassing is genuinely impossible.

  **Nothing changes for existing consumers.** MJ's resolver registers itself as the default, so behaviour is identical when nothing else is registered. `DefaultSearchScopePermissionResolver` is retained and still exported so existing imports keep compiling; it is marked `@deprecated` because it always yields MJ's own implementation and therefore bypasses any registered override.

  The failure posture is unchanged and worth restating for anyone writing an override: `SearchEngine` treats a resolver throw as **denied**, never as allowed. An override that cannot reach its own store must not accidentally open a scope.

  7 tests covering the default, the fallback, an honoured registration, late registration (imperative, because `@RegisterClass` evaluates at module load and so cannot demonstrate lateness), composition with `super`, the deprecated constant, and that a subclass of the stock resolver satisfies the base contract.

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

- 9cbe17f: Fix a resource leak introduced by the axios→native-`fetch` migration: several call sites (SharePoint/Box/Dropbox drivers, GraphQL Query, URL Metadata Extractor, Web Page Content, the generic file-URL loader, LearnWorlds, SendGrid Inbound Parse delete) discarded a `fetch`/`SafeFetch` response on an error or retry-discard branch without ever reading or cancelling its body, pinning the underlying connection out of Node's keep-alive pool until GC finalized it. Added `DrainResponseBody` to `@memberjunction/network-utils` and wired it into every affected branch, plus closed the same latent gap in `HttpRequest`'s own `ResponseType: 'stream'` + non-2xx path.
- 80fcb61: Memory/resource leak fixes surfaced by the Round 13 audit: drain previously-discarded `fetch()` response bodies at six call sites (BlackForestLabs, IntegrationDiscoveryResolver's webhook sender, WebPageContentAction's content-too-large guard, the React runtime's external component registry client, and RuntimeSchemaManager's restart poll) so undici no longer pins keep-alive connections; bound `RemoteBrowserActionResolver`'s process-lifetime screencast/audio-stream idempotency maps with a TTL sweep so a crashed or disconnected session no longer leaks a permanent entry; add missing SQL connection-pool `'error'` listeners (ComponentRegistry's server, DBAutoDoc's three drivers) and close DBAutoDoc's connection pool on its error path so a failed analysis run no longer leaves it open for the rest of the CLI process.
- 512bb53: Security: close the role-elevation path on `MJ: Roles` and `MJ: User Roles` (issue #4282).

  Issue #4260 closed the `User.Type` route to elevated capability. Role assignment is the platform's other authority mechanism and was unguarded: no server-side entity subclass existed for either entity, so `ClassFactory` resolved the generated classes, whose `Validate()` knows nothing about who is calling. On a baseline seed — and verified against a live database — the `Developer` and `Integration` roles hold unfiltered `CanCreate`/`CanUpdate`/`CanDelete` on both entities. Reproduced end to end on the real stack before the fix: a caller whose `Type` is `'User'`, holding only `Developer` and `UI`, inserted a row granting itself `Integration` (`Validate()` passed, `Save()` returned `true`), and separately created a brand-new role.

  **`MJUserRoleEntityServer`** — a non-Owner may only grant, move or revoke a role they themselves hold. That subset rule is a ceiling: whatever a non-Owner does through this entity, the authority they hand out is authority they already had, so no sequence of calls lets a caller exceed their own grant. Delegated administration, IdP/group sync and onboarding automation — the legitimate non-Owner uses `User.Type` does not have — all keep working. On an update the pre-save `RoleID` is checked as well as the new one, so an assignment cannot be repointed to strip someone of a role the caller does not hold. `UserID` is deliberately not frozen: moving a grant between users stays inside the same ceiling. One consequence of that is chosen knowingly rather than incidental — because revocation shares the granting ceiling, a non-Owner may repoint or delete **any** user's assignment of a role the caller also holds, including an Owner's. That is not escalation: Owner authority lives in `User.Type`, which #4260 froze, and not in a role. It does let one non-Owner strip peers of a role they share, which is deprivation rather than elevation — reversible by an Owner and recorded in Record Changes. Narrowing revocation to the caller's own row would close it only by breaking delegated administration, the legitimate non-Owner use this rule exists to preserve.

  **`MJRoleEntityServer`** — a non-Owner may not create, change or delete a role. Every field on this entity is authority-bearing: `Name` is what user/role synchronization matches on, `DirectoryID` maps an external directory group to the role, and `SQLName` decides which database role CodeGen grants object rights to.

  Both guards override `Save()` and `Delete()` alongside `Validate()`, so the rules hold on every write path — GraphQL resolvers, Remote Operations, the Create/Update/Delete Record actions, metadata sync, one-off scripts — and cannot be switched off by the `ReplayOnly` save option, which skips `Validate()` while still performing the write. Both are pure: they read only the record's own field state and the caller's already-cached roles, so they cost nothing per save and are unit-testable without a database.

  **Upgrade notes.**
  - **Explorer's role-management screen stops working for non-Owner administrators.** It has no Owner gate of its own today, so a Developer-role non-Owner reaches it in practice; creating, renaming and deleting roles from it are now refused with a message naming the rule. This is the same trade-off #4260 accepted for the user-management screen.
  - **Explorer's bulk role assignment now checks each `Save()` return.** `executeBulkRoleAssign` enrols each row in a transaction group, where `Save()` reports only _enrolment_ — the provider queues the item locally and returns `true` without a round trip. A row refused **client-side** (a `CheckPermissions` denial or a field-rule failure) does return `false` and is never enrolled; that return was ignored, so an all-refused batch left the group empty, and an empty group's `Submit()` returns `true` for having nothing to do — the screen reported success having assigned nothing. It now collects each such refusal with the user it applies to and surfaces them.

    To be precise about what this does **not** cover: the role-elevation guard added here is server-side only (`@memberjunction/core-entities-server` is not a browser dependency), so it refuses during `Submit()`, not during `Save()` — and that refusal currently reaches the user nowhere at all. `ExecuteTransactionGroup` on the server discards its own `Save()`/`Delete()` return values, so a refused row never enrols in the server's group either; an all-refused batch submits an empty group, whose `Submit()` returns `true` for having nothing to do, and the screen closes with no message. Verified end to end against a live server: a non-Owner assigning a role they do not hold is correctly **refused** — no row is written, the guard works — but is **reported as success**. This is a pre-existing gap in that resolver (it predates this PR and equally affects `MJ: Users` via issue #4260), tracked as issue #4309 and deliberately not closed here.

  - **`AssignUserRolesAction` now fails the whole batch when the caller does not hold the role.** The core action (`CoreActions/src/custom/user-management/assign-user-roles.action.ts`) builds its `MJ: User Roles` object with `params.ContextUser` and assigns atomically, so a refused `Save()` rolls the transaction back and the action returns `Success: false` with `ResultCode: 'FAILED'` carrying the guard's message. Nothing is partially assigned and nothing is swallowed — unlike the transaction-group paths above, this one already reports its refusal. The "onboarding automation" the subset rule preserves is therefore preserved exactly where the automation's context user holds the role being granted: an automation running as a non-Owner that grants roles its own context user does not hold must be given those roles, or an Owner context user.
  - **`SyncRoles` / `SyncUsers` / `SyncRolesAndUsers` are unaffected on a default install** — all three carry `@RequireSystemUser()`, and `getSystemUser()` resolves the seeded `Type='Owner'` system user. A deployment whose system user is **not** an Owner will see those sync paths fail closed at the save, loudly rather than silently, for the same reason #4260 documented.
  - **Not closed by this change:** `MJ: Entity Permissions` carries the same unfiltered `Developer`/`Integration` grant, so a holder of either role can still widen a role's permissions directly. That is an independent route with its own decision to make about the invariant, so it is deliberately out of scope here rather than fixed in passing; this changeset does not claim to close it.

  New unit coverage in MJCoreEntitiesServer (41 tests across both guards, including the pre-fix reproduction) and a new deterministic integration bundle, **IT89 — Role Privilege Elevation Guard** (`role-elevation`, RE1–RE6), which proves the ClassFactory wiring and both guards against a real provider the way IT88 does for `MJ: Users`.

- c11f8c6: **The skill principal of a Scoped Search is bound to the agent run, not to a model-authored parameter.**

  `BaseAgent.ExecuteSingleAction` now stamps `Context.ActiveSkillIDs` — the skills the run has actually
  activated so far — onto every action call, alongside the existing `AgentID`. An empty array means
  "inside an agent run, with no skill active", which is a different fact from having no agent context.

  `Scoped Search` reads it. Inside a run, a named `AISkillID` that the run never activated is refused with
  `INVALID_PARAM`, and when exactly one skill is active and none is named, that skill becomes the
  principal. Outside a run the explicit input is unchanged. The reason is the one the BC-SaaS
  capability resolver already states for the active skill: it "must be server-derived, never
  caller-supplied — a model naming a skill would let it widen its own reach". Since a skill's
  `SearchScopeAccess` and its scope grants can widen a bound, and inside a Loop agent the `AISkillID`
  input is filled by the model, the run has to be the authority. With several skills active and none
  named, no default is picked and the search proceeds with no skill principal (logged as verbose).

  Also: `_activatedSkillIDs` and `_skillInvocations` on `BaseAgent` are now `protected` (with a
  read-only `ActivatedSkillIDs` getter), so a subclass that layers its own activation policy — a
  tenant licensing check, an entitlement model — can see what actually activated without intercepting
  `enableSkillCapabilities`. First-adopter feedback from Betty, where the search sub-agent's principal
  was being set by hand from a re-derived copy of this state.

- 1100077: Standardize entity semantic search on `Provider.SearchEntity` (Tier 1).

  Retires the bespoke in-memory "find similar by description" code paths in favor of
  the unified Search-type `EntityDocument` + `Provider.SearchEntity` pipeline introduced
  in #2709.

  **`@memberjunction/aiengine`** — removed the ephemeral agent/action embedding machinery
  that re-embedded every agent and action on first search:
  - Deleted `AgentEmbeddingService` and `ActionEmbeddingService`.
  - Removed `AIEngine.FindSimilarAgents`, `AIEngine.FindSimilarActions`,
    `AIEngine.RefreshAgentEmbeddings`, `AIEngine.RefreshActionEmbeddings`, and the
    `AgentVectorService` / `ActionVectorService` getters.
  - `RegenerateEmbeddings` and the lazy `ensureEmbeddingsGenerated` path now cover only
    the remaining local note/example pools (unchanged Pattern B). Callers needing
    agent/action discovery should use `Provider.SearchEntity({ entityName: 'MJ: AI Agents' | 'MJ: Actions', ... })`.

  **`@memberjunction/core-actions`** — the "Find Best Action", "Find Candidate Actions",
  "Find Best Agent", "Find Candidate Agents", and "Search Query Catalog" actions are now
  thin, backward-compatible wrappers around `Provider.SearchEntity` (semantic mode, backed
  by the daily-synced "Actions Search" / "AI Agents Search" / "Queries Search"
  EntityDocuments). Their input parameters and output shapes are preserved; new callers
  should prefer the generic **Search Entity** action directly.

  Also seeds the `Queries Search` EntityDocument + template, and deletes the now-obsolete
  `scripts/backfill-query-embeddings.ts` (the daily Entity Vector Sync job populates query
  vectors automatically).

- faac5b5: Add SSRF protection to server-side web/HTTP actions: private, loopback, link-local (incl. cloud metadata 169.254.169.254), and reserved IP ranges are now blocked, and redirects are re-validated per hop.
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

- ca4feb4: Workflow cost becomes a projection of the run tree, and a graph now runs in the order it was drawn.

  **Cost is the tree, not arithmetic beside it.** `AIAgentRun`'s four `…Rollup` columns are now written from `SumAgentRunTreeCost(LoadAgentRunTree(runID))` at settlement — one basis (per-node own spend), prompt-aware through `Configuration.runtime.promptRunID`, and structurally incapable of disagreeing with what the run viewer shows. The previous per-child loop filtered on `AgentRunID`, so every Prompt step's spend was absent, and mixed a descendant-inclusive number with an own-spend one. The tree now also carries the prompt/completion token split so all four columns share a basis. Writing the sum back makes the column an _output_ of the tree, which is non-circular only because the query reads own cost and never a rollup — stated in the query header and pinned by a test that plants an absurd rollup on a real run. When the tree cannot be summed (load failure, depth cap, graph not reachable), the columns are **cleared** rather than left holding a stale total from an earlier settlement.

  **A loop's passes exist.** The run tree reaches nested work through six relationships and a loop iteration was none of them, so a `While` that spent real money across three passes reported one childless node with no cost. The dispatcher now records one entry per pass (`ITaskStepRuntime.iterations`) and the tree expands them into nodes. On a real workflow this moved `TotalCostRollup` from `0.00049725` to `0.00555375` — the loop had been spent and not counted.

  **A graph is dispatched only once its edges exist.** Children and dependencies are now written in one transaction. Previously a poll could land between the two writes, see tasks with no prerequisites, and claim the whole graph at once — observed running a closing branch before the draft it was meant to judge existed, then reporting Complete.

  **Steps see their payload.** A step with no input mapping fell back to the raw input instead of the merged payload, so a Prompt step — which declares no mapping by design — rendered `{{ _CURRENT_PAYLOAD }}` as `{}` and wrote from an empty brief. Separately, a step with no output mapping _replaced_ the payload with its own output rather than merging; for a loop, whose output is a summary, that discarded everything the iterations had established and made a downstream `payload.x === true` edge unreachable.

  **An output mapping that names a parameter the step never returns now says so** (`unmapped`), naming what the step did return, instead of skipping in silence.

  **Human steps**: a cancelled request re-raises instead of stalling forever; cancelling a graph withdraws its open requests instead of leaving them in someone's inbox; cross-user `assignToUserID` is refused at submission rather than silently reassigned to the submitter; and a step can declare `expiresInHours`, which finally makes the existing expiry machinery reachable.

  **Web Search** captured each result with a non-greedy match that stopped at the first nested `</div>`, cutting the snippet out of every result — ten well-formed hits carrying no content. Results are now sliced between block starts, and an all-snippets-empty parse is reported rather than returned silently.

  **Testing**: a bundle whose every check is gated out now records an explicit skip naming the flag that would run it, instead of reporting PASS with zero checks executed.

- Updated dependencies [394d276]
- Updated dependencies [323df0f]
- Updated dependencies [634aa8c]
- Updated dependencies [834f8d7]
- Updated dependencies [a987913]
- Updated dependencies [e533ce5]
- Updated dependencies [b1b24d7]
- Updated dependencies [2c826f7]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [405c035]
- Updated dependencies [b7819d2]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [afd6fd6]
- Updated dependencies [c42c0e8]
- Updated dependencies [b9a8324]
- Updated dependencies [ff1b875]
- Updated dependencies [79483bf]
- Updated dependencies [4586215]
- Updated dependencies [6242df1]
- Updated dependencies [22ec804]
- Updated dependencies [197fdf8]
- Updated dependencies [f6a4341]
- Updated dependencies [d4a5b4c]
- Updated dependencies [b8c2e33]
- Updated dependencies [d38845a]
- Updated dependencies [67e4c9e]
- Updated dependencies [8206993]
- Updated dependencies [71817db]
- Updated dependencies [2003cd3]
- Updated dependencies [f5ec13b]
- Updated dependencies [1a2ce13]
- Updated dependencies [0d3094c]
- Updated dependencies [255d506]
- Updated dependencies [0ec1980]
- Updated dependencies [199eb2b]
- Updated dependencies [1940a4d]
- Updated dependencies [489aecd]
- Updated dependencies [bb79505]
- Updated dependencies [d40251e]
- Updated dependencies [653c51d]
- Updated dependencies [52490a7]
- Updated dependencies [a59e52d]
- Updated dependencies [716b930]
- Updated dependencies [fa616d3]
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
- Updated dependencies [29187f8]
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
- Updated dependencies [a2c528f]
- Updated dependencies [1fa6f6b]
- Updated dependencies [11de1a3]
- Updated dependencies [cefc302]
- Updated dependencies [841e6ea]
- Updated dependencies [394d276]
- Updated dependencies [f2fa6b3]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [516f4fb]
- Updated dependencies [5b30129]
- Updated dependencies [e7b4833]
- Updated dependencies [9cd81ca]
- Updated dependencies [2875f6f]
- Updated dependencies [080f4cd]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [d66a26a]
- Updated dependencies [c643ba3]
- Updated dependencies [9cce262]
- Updated dependencies [e9e9873]
- Updated dependencies [5e987a7]
- Updated dependencies [1d88e00]
- Updated dependencies [647bd71]
- Updated dependencies [8288711]
- Updated dependencies [6cbed1d]
- Updated dependencies [be0bdb2]
- Updated dependencies [a723521]
- Updated dependencies [5f33ca8]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [48ff99f]
- Updated dependencies [79afbff]
- Updated dependencies [076fa5d]
- Updated dependencies [9f73528]
- Updated dependencies [7857d8e]
- Updated dependencies [68b9cf0]
- Updated dependencies [d29d6b9]
- Updated dependencies [e3a1425]
- Updated dependencies [27e4d09]
- Updated dependencies [d90a3ea]
- Updated dependencies [23c2521]
- Updated dependencies [427fa8b]
- Updated dependencies [8e469c3]
- Updated dependencies [d10f112]
- Updated dependencies [1fdd5d0]
- Updated dependencies [44fca09]
- Updated dependencies [44fca09]
- Updated dependencies [2741d46]
- Updated dependencies [4eb87c5]
- Updated dependencies [048c5ce]
- Updated dependencies [0acf96e]
- Updated dependencies [8d0d45a]
- Updated dependencies [63bc733]
- Updated dependencies [f52be10]
- Updated dependencies [4f7f929]
- Updated dependencies [87aa62a]
- Updated dependencies [595c945]
- Updated dependencies [92f2ac9]
- Updated dependencies [8ad04e8]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [98841bb]
- Updated dependencies [53c341c]
- Updated dependencies [9cbe17f]
- Updated dependencies [0aa2b91]
- Updated dependencies [9fc0e2d]
- Updated dependencies [97cbf5f]
- Updated dependencies [74e161d]
- Updated dependencies [b46330e]
- Updated dependencies [fccd0b2]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [0db4f4f]
- Updated dependencies [53d256f]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [a04d5c9]
- Updated dependencies [9a29da4]
- Updated dependencies [cf2484c]
- Updated dependencies [7f3c60c]
- Updated dependencies [97aefcc]
- Updated dependencies [512bb53]
- Updated dependencies [af4bd79]
- Updated dependencies [f315e44]
- Updated dependencies [e26c866]
- Updated dependencies [0967ba7]
- Updated dependencies [f5ec13b]
- Updated dependencies [7a630ba]
- Updated dependencies [64915b9]
- Updated dependencies [de343b5]
- Updated dependencies [5fc861f]
- Updated dependencies [c11f8c6]
- Updated dependencies [88d751d]
- Updated dependencies [1748491]
- Updated dependencies [1100077]
- Updated dependencies [b6416f4]
- Updated dependencies [4cdfdcf]
- Updated dependencies [35ace7c]
- Updated dependencies [0db6105]
- Updated dependencies [d7feeae]
- Updated dependencies [7fefca2]
- Updated dependencies [cda0187]
- Updated dependencies [f2f1491]
- Updated dependencies [5c1d762]
- Updated dependencies [a1a8989]
- Updated dependencies [bc45ded]
- Updated dependencies [28cd302]
- Updated dependencies [29c3dc8]
- Updated dependencies [b00a985]
- Updated dependencies [d31cba4]
- Updated dependencies [041865c]
- Updated dependencies [905820a]
- Updated dependencies [cc474d5]
- Updated dependencies [2c8fbc7]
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
- Updated dependencies [5c6e36c]
- Updated dependencies [4f20e10]
- Updated dependencies [d8adda1]
- Updated dependencies [d0eab88]
- Updated dependencies [88f8898]
- Updated dependencies [d078c54]
- Updated dependencies [7fcdc2d]
- Updated dependencies [15319b4]
- Updated dependencies [d0a2a55]
- Updated dependencies [ae2baef]
- Updated dependencies [394d276]
- Updated dependencies [ec71199]
- Updated dependencies [1f66f31]
- Updated dependencies [4b1257f]
- Updated dependencies [c4e98ce]
- Updated dependencies [ca4feb4]
- Updated dependencies [394d276]
- Updated dependencies [1c0d586]
  - @memberjunction/actions@6.1.0
  - @memberjunction/integration-engine@6.1.0
  - @memberjunction/ai-core-plus@6.1.0
  - @memberjunction/ai-agents@6.1.0
  - @memberjunction/global@6.1.0
  - @memberjunction/core@6.1.0
  - @memberjunction/core-entities@6.1.0
  - @memberjunction/aiengine@6.1.0
  - @memberjunction/ai-engine-base@6.1.0
  - @memberjunction/ai@6.1.0
  - @memberjunction/storage@6.1.0
  - @memberjunction/sqlserver-dataprovider@6.1.0
  - @memberjunction/generic-database-provider@6.1.0
  - @memberjunction/content-autotagging@6.1.0
  - @memberjunction/core-entities-server@6.1.0
  - @memberjunction/communication-types@6.1.0
  - @memberjunction/search-engine@6.1.0
  - @memberjunction/ai-prompts@6.1.0
  - @memberjunction/ai-vector-sync@6.1.0
  - @memberjunction/react-linter@6.1.0
  - @memberjunction/actions-base@6.1.0
  - @memberjunction/sql-dialect@6.1.0
  - @memberjunction/geo-core@6.1.0
  - @memberjunction/network-utils@6.1.0
  - @memberjunction/ai-betty-bot@6.1.0
  - @memberjunction/ai-mcp-client@6.1.0
  - @memberjunction/external-change-detection@6.1.0
  - @memberjunction/lists@6.1.0
  - @memberjunction/record-set-processor@6.1.0
  - @memberjunction/record-set-processor-base@6.1.0
  - @memberjunction/ai-agent-manager@6.1.0
  - @memberjunction/interactive-component-types@6.1.0
  - @memberjunction/clustering-engine@6.1.0
  - @memberjunction/code-execution@6.1.0
  - @memberjunction/communication-engine@6.1.0
  - @memberjunction/esignature@6.1.0
  - @memberjunction/lists-base@6.1.0
  - @memberjunction/export-engine@6.1.0

## 6.1.0-edge.7

### Patch Changes

- Updated dependencies [a987913]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [c996a56]
- Updated dependencies [c996a56]
- Updated dependencies [5e987a7]
- Updated dependencies [076fa5d]
- Updated dependencies [44fca09]
- Updated dependencies [44fca09]
- Updated dependencies [cf2484c]
- Updated dependencies [97aefcc]
- Updated dependencies [4cdfdcf]
- Updated dependencies [35ace7c]
- Updated dependencies [88f8898]
- Updated dependencies [7fcdc2d]
  - @memberjunction/core-entities@6.1.0-edge.7
  - @memberjunction/ai-engine-base@6.1.0-edge.7
  - @memberjunction/aiengine@6.1.0-edge.7
  - @memberjunction/ai-agents@6.1.0-edge.7
  - @memberjunction/ai@6.1.0-edge.7
  - @memberjunction/core@6.1.0-edge.7
  - @memberjunction/generic-database-provider@6.1.0-edge.7
  - @memberjunction/core-entities-server@6.1.0-edge.7
  - @memberjunction/sql-dialect@6.1.0-edge.7
  - @memberjunction/storage@6.1.0-edge.7
  - @memberjunction/content-autotagging@6.1.0-edge.7
  - @memberjunction/search-engine@6.1.0-edge.7
  - @memberjunction/ai-prompts@6.1.0-edge.7
  - @memberjunction/ai-core-plus@6.1.0-edge.7
  - @memberjunction/global@6.1.0-edge.7
  - @memberjunction/ai-agent-manager@6.1.0-edge.7
  - @memberjunction/clustering-engine@6.1.0-edge.7
  - @memberjunction/ai-mcp-client@6.1.0-edge.7
  - @memberjunction/ai-vector-sync@6.1.0-edge.7
  - @memberjunction/actions-base@6.1.0-edge.7
  - @memberjunction/actions@6.1.0-edge.7
  - @memberjunction/communication-types@6.1.0-edge.7
  - @memberjunction/communication-engine@6.1.0-edge.7
  - @memberjunction/external-change-detection@6.1.0-edge.7
  - @memberjunction/integration-engine@6.1.0-edge.7
  - @memberjunction/lists@6.1.0-edge.7
  - @memberjunction/react-linter@6.1.0-edge.7
  - @memberjunction/record-set-processor@6.1.0-edge.7
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.7
  - @memberjunction/esignature@6.1.0-edge.7
  - @memberjunction/geo-core@6.1.0-edge.7
  - @memberjunction/ai-betty-bot@6.1.0-edge.7
  - @memberjunction/code-execution@6.1.0-edge.7
  - @memberjunction/interactive-component-types@6.1.0-edge.7
  - @memberjunction/record-set-processor-base@6.1.0-edge.7
  - @memberjunction/lists-base@6.1.0-edge.7
  - @memberjunction/export-engine@6.1.0-edge.7
  - @memberjunction/network-utils@6.1.0-edge.7

## 6.1.0-edge.6

### Patch Changes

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

- 80fcb61: Memory/resource leak fixes surfaced by the Round 13 audit: drain previously-discarded `fetch()` response bodies at six call sites (BlackForestLabs, IntegrationDiscoveryResolver's webhook sender, WebPageContentAction's content-too-large guard, the React runtime's external component registry client, and RuntimeSchemaManager's restart poll) so undici no longer pins keep-alive connections; bound `RemoteBrowserActionResolver`'s process-lifetime screencast/audio-stream idempotency maps with a TTL sweep so a crashed or disconnected session no longer leaks a permanent entry; add missing SQL connection-pool `'error'` listeners (ComponentRegistry's server, DBAutoDoc's three drivers) and close DBAutoDoc's connection pool on its error path so a failed analysis run no longer leaves it open for the rest of the CLI process.
- 512bb53: Security: close the role-elevation path on `MJ: Roles` and `MJ: User Roles` (issue #4282).

  Issue #4260 closed the `User.Type` route to elevated capability. Role assignment is the platform's other authority mechanism and was unguarded: no server-side entity subclass existed for either entity, so `ClassFactory` resolved the generated classes, whose `Validate()` knows nothing about who is calling. On a baseline seed — and verified against a live database — the `Developer` and `Integration` roles hold unfiltered `CanCreate`/`CanUpdate`/`CanDelete` on both entities. Reproduced end to end on the real stack before the fix: a caller whose `Type` is `'User'`, holding only `Developer` and `UI`, inserted a row granting itself `Integration` (`Validate()` passed, `Save()` returned `true`), and separately created a brand-new role.

  **`MJUserRoleEntityServer`** — a non-Owner may only grant, move or revoke a role they themselves hold. That subset rule is a ceiling: whatever a non-Owner does through this entity, the authority they hand out is authority they already had, so no sequence of calls lets a caller exceed their own grant. Delegated administration, IdP/group sync and onboarding automation — the legitimate non-Owner uses `User.Type` does not have — all keep working. On an update the pre-save `RoleID` is checked as well as the new one, so an assignment cannot be repointed to strip someone of a role the caller does not hold. `UserID` is deliberately not frozen: moving a grant between users stays inside the same ceiling. One consequence of that is chosen knowingly rather than incidental — because revocation shares the granting ceiling, a non-Owner may repoint or delete **any** user's assignment of a role the caller also holds, including an Owner's. That is not escalation: Owner authority lives in `User.Type`, which #4260 froze, and not in a role. It does let one non-Owner strip peers of a role they share, which is deprivation rather than elevation — reversible by an Owner and recorded in Record Changes. Narrowing revocation to the caller's own row would close it only by breaking delegated administration, the legitimate non-Owner use this rule exists to preserve.

  **`MJRoleEntityServer`** — a non-Owner may not create, change or delete a role. Every field on this entity is authority-bearing: `Name` is what user/role synchronization matches on, `DirectoryID` maps an external directory group to the role, and `SQLName` decides which database role CodeGen grants object rights to.

  Both guards override `Save()` and `Delete()` alongside `Validate()`, so the rules hold on every write path — GraphQL resolvers, Remote Operations, the Create/Update/Delete Record actions, metadata sync, one-off scripts — and cannot be switched off by the `ReplayOnly` save option, which skips `Validate()` while still performing the write. Both are pure: they read only the record's own field state and the caller's already-cached roles, so they cost nothing per save and are unit-testable without a database.

  **Upgrade notes.**
  - **Explorer's role-management screen stops working for non-Owner administrators.** It has no Owner gate of its own today, so a Developer-role non-Owner reaches it in practice; creating, renaming and deleting roles from it are now refused with a message naming the rule. This is the same trade-off #4260 accepted for the user-management screen.
  - **Explorer's bulk role assignment now checks each `Save()` return.** `executeBulkRoleAssign` enrols each row in a transaction group, where `Save()` reports only _enrolment_ — the provider queues the item locally and returns `true` without a round trip. A row refused **client-side** (a `CheckPermissions` denial or a field-rule failure) does return `false` and is never enrolled; that return was ignored, so an all-refused batch left the group empty, and an empty group's `Submit()` returns `true` for having nothing to do — the screen reported success having assigned nothing. It now collects each such refusal with the user it applies to and surfaces them.

    To be precise about what this does **not** cover: the role-elevation guard added here is server-side only (`@memberjunction/core-entities-server` is not a browser dependency), so it refuses during `Submit()`, not during `Save()` — and that refusal currently reaches the user nowhere at all. `ExecuteTransactionGroup` on the server discards its own `Save()`/`Delete()` return values, so a refused row never enrols in the server's group either; an all-refused batch submits an empty group, whose `Submit()` returns `true` for having nothing to do, and the screen closes with no message. Verified end to end against a live server: a non-Owner assigning a role they do not hold is correctly **refused** — no row is written, the guard works — but is **reported as success**. This is a pre-existing gap in that resolver (it predates this PR and equally affects `MJ: Users` via issue #4260), tracked as issue #4309 and deliberately not closed here.

  - **`AssignUserRolesAction` now fails the whole batch when the caller does not hold the role.** The core action (`CoreActions/src/custom/user-management/assign-user-roles.action.ts`) builds its `MJ: User Roles` object with `params.ContextUser` and assigns atomically, so a refused `Save()` rolls the transaction back and the action returns `Success: false` with `ResultCode: 'FAILED'` carrying the guard's message. Nothing is partially assigned and nothing is swallowed — unlike the transaction-group paths above, this one already reports its refusal. The "onboarding automation" the subset rule preserves is therefore preserved exactly where the automation's context user holds the role being granted: an automation running as a non-Owner that grants roles its own context user does not hold must be given those roles, or an Owner context user.
  - **`SyncRoles` / `SyncUsers` / `SyncRolesAndUsers` are unaffected on a default install** — all three carry `@RequireSystemUser()`, and `getSystemUser()` resolves the seeded `Type='Owner'` system user. A deployment whose system user is **not** an Owner will see those sync paths fail closed at the save, loudly rather than silently, for the same reason #4260 documented.
  - **Not closed by this change:** `MJ: Entity Permissions` carries the same unfiltered `Developer`/`Integration` grant, so a holder of either role can still widen a role's permissions directly. That is an independent route with its own decision to make about the invariant, so it is deliberately out of scope here rather than fixed in passing; this changeset does not claim to close it.

  New unit coverage in MJCoreEntitiesServer (41 tests across both guards, including the pre-fix reproduction) and a new deterministic integration bundle, **IT89 — Role Privilege Elevation Guard** (`role-elevation`, RE1–RE6), which proves the ClassFactory wiring and both guards against a real provider the way IT88 does for `MJ: Users`.

- c11f8c6: **The skill principal of a Scoped Search is bound to the agent run, not to a model-authored parameter.**

  `BaseAgent.ExecuteSingleAction` now stamps `Context.ActiveSkillIDs` — the skills the run has actually
  activated so far — onto every action call, alongside the existing `AgentID`. An empty array means
  "inside an agent run, with no skill active", which is a different fact from having no agent context.

  `Scoped Search` reads it. Inside a run, a named `AISkillID` that the run never activated is refused with
  `INVALID_PARAM`, and when exactly one skill is active and none is named, that skill becomes the
  principal. Outside a run the explicit input is unchanged. The reason is the one the BC-SaaS
  capability resolver already states for the active skill: it "must be server-derived, never
  caller-supplied — a model naming a skill would let it widen its own reach". Since a skill's
  `SearchScopeAccess` and its scope grants can widen a bound, and inside a Loop agent the `AISkillID`
  input is filled by the model, the run has to be the authority. With several skills active and none
  named, no default is picked and the search proceeds with no skill principal (logged as verbose).

  Also: `_activatedSkillIDs` and `_skillInvocations` on `BaseAgent` are now `protected` (with a
  read-only `ActivatedSkillIDs` getter), so a subclass that layers its own activation policy — a
  tenant licensing check, an entitlement model — can see what actually activated without intercepting
  `enableSkillCapabilities`. First-adopter feedback from Betty, where the search sub-agent's principal
  was being set by hand from a re-derived copy of this state.

- Updated dependencies [634aa8c]
- Updated dependencies [2c826f7]
- Updated dependencies [b7819d2]
- Updated dependencies [197fdf8]
- Updated dependencies [f6a4341]
- Updated dependencies [b8c2e33]
- Updated dependencies [d38845a]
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
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [e9e9873]
- Updated dependencies [a723521]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [9f73528]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [98841bb]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [7f3c60c]
- Updated dependencies [512bb53]
- Updated dependencies [c11f8c6]
- Updated dependencies [1748491]
- Updated dependencies [0db6105]
- Updated dependencies [7fefca2]
- Updated dependencies [cda0187]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [d0eab88]
  - @memberjunction/ai-core-plus@6.1.0-edge.6
  - @memberjunction/ai-agents@6.1.0-edge.6
  - @memberjunction/ai@6.1.0-edge.6
  - @memberjunction/aiengine@6.1.0-edge.6
  - @memberjunction/core-entities@6.1.0-edge.6
  - @memberjunction/core@6.1.0-edge.6
  - @memberjunction/global@6.1.0-edge.6
  - @memberjunction/actions@6.1.0-edge.6
  - @memberjunction/communication-types@6.1.0-edge.6
  - @memberjunction/generic-database-provider@6.1.0-edge.6
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.6
  - @memberjunction/geo-core@6.1.0-edge.6
  - @memberjunction/sql-dialect@6.1.0-edge.6
  - @memberjunction/ai-mcp-client@6.1.0-edge.6
  - @memberjunction/external-change-detection@6.1.0-edge.6
  - @memberjunction/integration-engine@6.1.0-edge.6
  - @memberjunction/lists@6.1.0-edge.6
  - @memberjunction/record-set-processor@6.1.0-edge.6
  - @memberjunction/record-set-processor-base@6.1.0-edge.6
  - @memberjunction/ai-vector-sync@6.1.0-edge.6
  - @memberjunction/content-autotagging@6.1.0-edge.6
  - @memberjunction/search-engine@6.1.0-edge.6
  - @memberjunction/core-entities-server@6.1.0-edge.6
  - @memberjunction/ai-agent-manager@6.1.0-edge.6
  - @memberjunction/ai-engine-base@6.1.0-edge.6
  - @memberjunction/clustering-engine@6.1.0-edge.6
  - @memberjunction/ai-prompts@6.1.0-edge.6
  - @memberjunction/ai-betty-bot@6.1.0-edge.6
  - @memberjunction/actions-base@6.1.0-edge.6
  - @memberjunction/communication-engine@6.1.0-edge.6
  - @memberjunction/storage@6.1.0-edge.6
  - @memberjunction/react-linter@6.1.0-edge.6
  - @memberjunction/esignature@6.1.0-edge.6
  - @memberjunction/code-execution@6.1.0-edge.6
  - @memberjunction/interactive-component-types@6.1.0-edge.6
  - @memberjunction/lists-base@6.1.0-edge.6
  - @memberjunction/export-engine@6.1.0-edge.6
  - @memberjunction/network-utils@6.1.0-edge.6

## 6.1.0-edge.5

### Minor Changes

- e63ac04: Add two web-read actions — **Tavily Search** and **Read RSS Feed** — and fix an environment-variable fallback that never worked.

  **Tavily Search** (`custom/web/tavily-search.action.ts`) searches through Tavily, whose results arrive as extracted page content rather than as snippets plus links to go fetch. Two capabilities distinguish it from the other search actions here: `Topic: 'news'` is the only topic that returns a publication date per result and the only one the `Days` window applies to, which is what makes recency-sensitive questions answerable; and `IncludeAnswer` returns a synthesized answer alongside the results, so a caller that only needs the conclusion does not have to run its own summarization pass. Authentication is `Authorization: Bearer <key>` — Tavily still accepts an `api_key` body field, but that form puts the credential in the payload and is not used.

  Deliberate behaviours: `MaxResults` is **clamped** to Tavily's cap of 20 rather than rejected, because a caller asking for 50 wants as many as possible and the vendor rejects the whole request above the cap. `Days` on a non-news topic is **dropped with the reason stated** in a `Warnings` output param, since silently forwarding it would leave the caller believing their window applied. Zero results is `Success: true` — a narrow query has a real, empty answer, and reporting failure would send a caller into retrying a query that will keep returning nothing. Failure modes are separated so a caller can act on them: `INVALID_API_KEY` (401/403), `RATE_LIMITED` (429), `INVALID_REQUEST` (400/422, retrying unchanged is pointless), `API_ERROR`, and `SEARCH_FAILED` for a failure with no HTTP response at all.

  **Read RSS Feed** (`custom/web/rss-feed-read.action.ts`, with the parsing and scoring split out as the dependency-free `custom/web/rss-feed-parsing.ts`) reads any number of RSS 2.0 or Atom feeds, filters by article age, and optionally scores articles for keyword relevance and recency. It needs no credential.

  Parsing is regex-based rather than using a strict XML parser, on purpose: feeds in the wild are frequently malformed, and a strict parser fails the entire document over one unescaped ampersand where the regex costs only the affected item's text. Text extraction decodes entities _before_ stripping tags, because RSS descriptions overwhelmingly arrive with their HTML escaped (`&lt;p&gt;`, not `<p>`) — strip first and those tags survive as literal text in the output. A second decode pass afterward finishes values that were escaped twice.

  One feed failing is a `FeedStatuses` entry, not an action failure, unless `RequireAllFeeds` is set; feed URLs must be http(s) so this cannot become a local file reader. Undated articles are excluded by default and **counted**, as are articles dropped by the age window, and every such count appears in the result message — so an unexpectedly small answer is explained rather than merely small. A single injected clock serves the whole run, so the age filter and the recency score cannot disagree about what "now" is.

  **Fix:** `getCoreActionsConfig()` early-returned an empty parsed config whenever no `mj.config.cjs` was found, so environment variables were ignored entirely — contradicting every schema doc comment and every "or `X_API_KEY` environment variable" error message in the package. A deployment configured only through the environment got a config with no keys and every affected action reported its key as missing. The config build is now hoisted out of that early return, so the documented fallbacks (`PERPLEXITY_API_KEY`, `TAVILY_API_KEY`, `GAMMA_API_KEY`, the Google keys) work as described.

  103 new tests cover both actions and the parsing module.

  `minor` because this branch now ships `metadata/**` — the `MJ: Actions` / `MJ: Action Params` / `MJ: Action Result Codes` records these classes need to be invocable. Metadata becomes a migration at release via the build engineer's `mj sync push`, which is exactly what the `minor` trigger tracks. Without the metadata this would be `patch`.

- 88d751d: **Scoped Search now carries the skill principal — and judges it.**

  `ScopeDimensionResolver` binds `Principals.SkillID` into a dimension's expansion query, and
  `principalsFrom()` sources that from `SearchParams.AISkillID`. `SearchParams` declares the field and
  `ScopeExplanation.test.ts` asserts on it — but the `Scoped Search` action never set it. The string
  "skill" did not appear in that file. So the slot existed, was typed, was tested, and no caller could
  reach it: a scope whose bound depends on the active skill resolved `SkillID` as null forever.

  Adds an optional `AISkillID` input, threaded onto `SearchParams.AISkillID` the way `AIAgentID`
  already is. Omit it and the skill principal stays null, so no caller gains a skill it did not ask for.

  **Three behaviour changes to note, none of which is the skill threading itself.** First, the
  `AgentUnscopedAll` fallback is now gated on wieldability, so an install where an agent is
  `SearchScopeAccess='All'` _and_ the user holds no direct or role grant previously got `Allowed:
Search` and now additionally requires the agent to be in the metadata cache and runnable by that
  user. This reaches `SearchKnowledge` and `StreamScopedSearch` as well as the action. Second, a
  supplied skill is judged wherever it is named, not only at its `All` fallback: a skill binds into
  the expansion query, whose output _is_ the bound for a `restricts: true` dimension, so judging it
  only where it grants would let a user holding their own grant widen with any skill they named.
  The agent is deliberately NOT judged that way — `AIAgentID` is also attribution, and gating it at
  the point of supply turns an analytics field into a retrieval outage. The skill check does NOT judge the agent —
  `GetSkillsForAgent` filters the user's rights on the SKILL (`AISkillPermissionHelper`), never on
  the agent — so the agent is judged at the fallbacks instead, where it widens. Both `'All'` arms
  consult it, including the skill's: a skill widens through the agent it would activate on, so
  naming a skill must not buy access to an agent the caller may not run. A stale metadata cache is
  distinguished from a denial in the MESSAGE, but it does not buy access: an agent that
  cannot be evaluated cannot back a widening fallback either. (An earlier revision let it through on
  the reasoning that a cache blip should not refuse a user whose own grant covered the scope — which is
  impossible, since a direct or role grant returns before any fallback is reached. What it actually did
  was grant `Search` to users with no grant at all whenever an agent was missing from the cache.)

  Third: **a skill supplied with NO agent is now refused outright**. At base, step 4b granted
  `SkillUnscopedAll` with no agent at all — an agent-free skill id was a standalone grant, so
  'refused' replaces an actual widening, not a no-op. A skill is judged relative to the agent it would activate on, so there is nothing to
  judge it against. The `Scoped Search` action always has an agent, so this is reachable only
  through `ExplainScope({ AISkillID })` with no `AIAgentID` — most likely a preview UI that lets
  a skill be picked before an agent. Such a call now returns `PrincipalNotActivatable` rather
  than quietly resolving on the user's own grant.

  Also at the same call sites: the caller's tenant (`PrimaryScopeRecordID`) now reaches the
  permission decision everywhere it is available — previously every tenant-scoped grant,
  including a tenant-scoped `None` (an explicit per-tenant deny), was discarded before the
  verdict. Denial messages no longer echo principal names back to the caller (ids + `Source`
  only; audit rows and server logs keep the full reason). The GraphQL resolvers refuse a
  supplied-but-unloadable `agentID` instead of silently proceeding with an unjudged principal,
  and the `SearchScopes` listing hides scopes under the same rule (it takes no searchContext, so
  no tenant applies there). The resolver's `ExtraFilter` interpolations now use `EscapeSQLString`.

  **The skill is a principal, so it is also permission-checked.** `SearchScopePermissionResolver`
  already had three rules that only fire when `Skill` is supplied — `SkillNone` and
  `SkillAssignedNotListed` reject a scope the user's own roles allow, and `SkillUnscopedAll` grants one
  they do not. The action never passed it. Threading the ID without the gate would have enabled the
  widening half of a two-part mechanism and left the deciding half unwired, and would have put the
  search at odds with `ExplainScope`, which does pass it — the preview/enforcement drift this code has
  already been bitten by once. So the skill is resolved _before_ the permission check, handed to
  `ResolveEffectivePermission`, and attributed on every denial row.

  A value that is not a UUID, or that will not load, is refused with `INVALID_PARAM` rather than
  dropped: continuing with a null skill would bind an unjudged ID into the expansion query.

  **A principal may only WIDEN if the caller may wield it — checked where it widens.**

  `AgentUnscopedAll` and `SkillUnscopedAll` are the only places a principal changes an outcome: by the
  time they are reached the user has no grant of their own, and `SearchScopeAccess='All'` is about to
  supply one. Both permission models are open by default — no permission rows means anyone may run it —
  so an id a caller merely NAMED could grant `Search` on any scope.

  Two checks do this, split because they answer different questions.
  `skillIsActivatable()` runs wherever a skill is NAMED (step 1e) and asks
  `GetSkillsForAgent(agent, user)` — the same call `BaseAgent.preActivateRequestedSkills` gates real
  activation on. `agentIsWieldable()` runs at the WIDENING fallbacks and asks for Run on the agent.
  Both fallbacks consult it, the skill's included: `GetSkillsForAgent` filters SKILL permissions
  (`AISkillPermissionHelper`) and never `AIAgentPermission`, so vouching for a skill says nothing about
  whether the caller may run the agent it would activate on. Failing either check REFUSES, with
  `PrincipalNotActivatable` — a widening fallback needs the principal positively confirmed, not merely
  un-denied.

  **Deliberately NOT gated at the point the id is supplied.** `AIAgentID` is attribution far more often
  than it is authorization — `agent-pre-execution-rag` threads it purely so `SearchExecutionLog` can
  attribute the search — and gating supply rather than grant turns an analytics field into a retrieval
  outage on any install with explicit `AI Agent Permission` rows. A test pins that a non-`'All'` agent
  supplied WITHOUT a skill never reaches the check — which is the RAG path's shape today. Note a
  non-`'All'` agent DOES reach it when an `'All'` skill is supplied, because that skill widens through
  it; if the RAG path ever starts threading `AISkillID`, this is the interaction to re-examine.

  A stale metadata cache is reported as itself. `GetUserAgentPermissions` throws when the agent is
  absent from `AIEngine.Instance.Agents` and fails closed to all-false, so an agent created after the
  cache loaded would otherwise read as "not permitted" — a metadata-load problem wearing an
  authorization message.

  Because the policy sits in the resolver, `ExplainScope` inherits it: preview and search reach the same
  verdict by running the same code rather than by two copies agreeing.

  **`ExplainScope` inherits the same judgement** (`@memberjunction/search-engine`). It already loaded the skill
  principal and applied its rules, so without this a preview would report `SkillUnscopedAll` as a grant
  while the real search refused — the preview-vs-enforcement drift that file already carries a regression
  test about. Both paths now judge both principals on identical terms, and on the explain path a principal refused
  for a PRINCIPAL-SIDE reason — `PrincipalNotActivatable`, `AgentNone`, `AgentAssignedNotListed`,
  `SkillNone`, `SkillAssignedNotListed` — is no longer bound into dimension resolution;
  `deriveServerValue` parameterises server-authored SQL with it, which is the thing the action refuses
  outright rather than continuing with. A refusal for a USER-side reason (no grant) still binds them,
  deliberately: dropping them there drives the expansion query with nulls, which makes a required
  dimension throw and the explanation announce a dimension failure that does not exist.

  On containment, stated accurately: an expansion query is server-authored SQL, but MJ renders query
  parameters through Nunjucks with `autoescape: false` and escaping is opt-in (`| sqlString`, or a
  declared validation chain). So MJ does not itself guarantee that naming a skill cannot widen or
  inject — the query author does, and the permission gate above is what MJ enforces. Scopes that never
  reference `SkillID` are unaffected in either direction.

### Patch Changes

- 9cbe17f: Fix a resource leak introduced by the axios→native-`fetch` migration: several call sites (SharePoint/Box/Dropbox drivers, GraphQL Query, URL Metadata Extractor, Web Page Content, the generic file-URL loader, LearnWorlds, SendGrid Inbound Parse delete) discarded a `fetch`/`SafeFetch` response on an error or retry-discard branch without ever reading or cancelling its body, pinning the underlying connection out of Node's keep-alive pool until GC finalized it. Added `DrainResponseBody` to `@memberjunction/network-utils` and wired it into every affected branch, plus closed the same latent gap in `HttpRequest`'s own `ResponseType: 'stream'` + non-2xx path.
- Updated dependencies [323df0f]
- Updated dependencies [b1b24d7]
- Updated dependencies [405c035]
- Updated dependencies [afd6fd6]
- Updated dependencies [c42c0e8]
- Updated dependencies [b9a8324]
- Updated dependencies [ff1b875]
- Updated dependencies [79483bf]
- Updated dependencies [22ec804]
- Updated dependencies [8206993]
- Updated dependencies [1a2ce13]
- Updated dependencies [1940a4d]
- Updated dependencies [653c51d]
- Updated dependencies [716b930]
- Updated dependencies [fa616d3]
- Updated dependencies [1d2ffd4]
- Updated dependencies [ada8784]
- Updated dependencies [d66a26a]
- Updated dependencies [5f33ca8]
- Updated dependencies [79afbff]
- Updated dependencies [e3a1425]
- Updated dependencies [23c2521]
- Updated dependencies [427fa8b]
- Updated dependencies [8e469c3]
- Updated dependencies [d10f112]
- Updated dependencies [4eb87c5]
- Updated dependencies [f52be10]
- Updated dependencies [4f7f929]
- Updated dependencies [87aa62a]
- Updated dependencies [595c945]
- Updated dependencies [9cbe17f]
- Updated dependencies [64915b9]
- Updated dependencies [5fc861f]
- Updated dependencies [88d751d]
- Updated dependencies [d7feeae]
- Updated dependencies [5c1d762]
- Updated dependencies [28cd302]
- Updated dependencies [29c3dc8]
- Updated dependencies [905820a]
- Updated dependencies [cc474d5]
- Updated dependencies [2c8fbc7]
- Updated dependencies [4f20e10]
- Updated dependencies [1f66f31]
  - @memberjunction/integration-engine@6.1.0-edge.5
  - @memberjunction/ai@6.1.0-edge.5
  - @memberjunction/aiengine@6.1.0-edge.5
  - @memberjunction/core-entities@6.1.0-edge.5
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.5
  - @memberjunction/core@6.1.0-edge.5
  - @memberjunction/ai-agents@6.1.0-edge.5
  - @memberjunction/ai-core-plus@6.1.0-edge.5
  - @memberjunction/ai-engine-base@6.1.0-edge.5
  - @memberjunction/core-entities-server@6.1.0-edge.5
  - @memberjunction/global@6.1.0-edge.5
  - @memberjunction/ai-prompts@6.1.0-edge.5
  - @memberjunction/sql-dialect@6.1.0-edge.5
  - @memberjunction/network-utils@6.1.0-edge.5
  - @memberjunction/storage@6.1.0-edge.5
  - @memberjunction/search-engine@6.1.0-edge.5
  - @memberjunction/generic-database-provider@6.1.0-edge.5
  - @memberjunction/ai-betty-bot@6.1.0-edge.5
  - @memberjunction/ai-vector-sync@6.1.0-edge.5
  - @memberjunction/actions@6.1.0-edge.5
  - @memberjunction/content-autotagging@6.1.0-edge.5
  - @memberjunction/ai-agent-manager@6.1.0-edge.5
  - @memberjunction/record-set-processor@6.1.0-edge.5
  - @memberjunction/clustering-engine@6.1.0-edge.5
  - @memberjunction/ai-mcp-client@6.1.0-edge.5
  - @memberjunction/actions-base@6.1.0-edge.5
  - @memberjunction/communication-types@6.1.0-edge.5
  - @memberjunction/communication-engine@6.1.0-edge.5
  - @memberjunction/external-change-detection@6.1.0-edge.5
  - @memberjunction/lists@6.1.0-edge.5
  - @memberjunction/react-linter@6.1.0-edge.5
  - @memberjunction/esignature@6.1.0-edge.5
  - @memberjunction/geo-core@6.1.0-edge.5
  - @memberjunction/code-execution@6.1.0-edge.5
  - @memberjunction/interactive-component-types@6.1.0-edge.5
  - @memberjunction/record-set-processor-base@6.1.0-edge.5
  - @memberjunction/lists-base@6.1.0-edge.5
  - @memberjunction/export-engine@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- a2c528f: Geocoding no longer re-attempts an address it has already determined has no location.

  `ProcessMapping` skipped only on `Status === 'success'`. A row marked permanently not-geocodable — an address that genuinely has no location, like "Conference Room B" — fell through to a full re-attempt on **every pass**, even with the source hash unchanged: mark pending (a write), geocode (nothing to find), mark failed (another write). Per record, forever, for an answer already on file. On a synced entity with geo-typed columns that is three round trips per record per sync, and CodeGen enables geocoding automatically on address-like columns, so it applies to entities nobody opted in.

  `UpdateNotGeocodable`'s own comment describes the intended behaviour exactly — _"Mark as not_geocodable so the retry job skips it. If the user later edits the address, the hash will change and SyncIfChanged will re-attempt."_ The hash **is** the re-attempt condition; it just was not being honoured for that outcome.
  - New `IsSettledGeoCode(status, retryCount)` in `geo-core`, plus a named `PERMANENT_SKIP_RETRY_COUNT` for the sentinel that was previously a bare `9999`. Settled means success **or** permanently not-geocodable; a plain `failed` is still transient and still retried, which is the retry job's purpose.
  - `ExistingGeoCodeInfo` gains `RetryCount` — without it a batch caller cannot tell the two kinds of `failed` apart. The scheduled geocoding job now selects and populates it.
  - The batch path decides from the map **before** loading anything, so an unchanged settled record costs zero round trips. `FindExistingGeoCode`'s comment already claimed it avoided the load when the hash was unchanged; it never checked, and loaded unconditionally.

  No change for a record whose address changed, whose geocode succeeded, or whose failure was transient.

- 7857d8e: Add `@memberjunction/network-utils` and remove `axios` from the repository.

  The SSRF guard added for the web/HTTP actions was Actions-specific but the concern is not, so it
  moves into a new dependency-free, Node-only package (`node:dns` + `node:net` only) that any
  server-side package can depend on: `AssertPublicUrl`, `SafeFetch`, `IsBlockedIPAddress`, `SSRFError`.

  The same package ships `HttpClient` / `HttpRequest` — a native-`fetch` HTTP client that replaces
  `axios` across all 11 packages that used it. Consolidating on one client removes the third-party
  dependency and puts the SSRF guard one option flag (`ValidateUrl`) away from every outbound call
  site, which was impossible when each package reached for `axios` directly.

  Also fixes an SSRF sink the original pass missed: the `API Rate Limiter` action takes a
  caller-controlled URL and returns the response body, and is now guarded.

  Public exports use `PascalCase`, per repo convention.

- faac5b5: Add SSRF protection to server-side web/HTTP actions: private, loopback, link-local (incl. cloud metadata 169.254.169.254), and reserved IP ranges are now blocked, and redirects are re-validated per hop.
- Updated dependencies [e533ce5]
- Updated dependencies [4586215]
- Updated dependencies [6242df1]
- Updated dependencies [d40251e]
- Updated dependencies [a59e52d]
- Updated dependencies [e2ad3c0]
- Updated dependencies [a5f92d2]
- Updated dependencies [29187f8]
- Updated dependencies [de6eb14]
- Updated dependencies [a2c528f]
- Updated dependencies [1fa6f6b]
- Updated dependencies [f2fa6b3]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [516f4fb]
- Updated dependencies [e7b4833]
- Updated dependencies [9cce262]
- Updated dependencies [647bd71]
- Updated dependencies [6cbed1d]
- Updated dependencies [7857d8e]
- Updated dependencies [d90a3ea]
- Updated dependencies [8ad04e8]
- Updated dependencies [53c341c]
- Updated dependencies [0aa2b91]
- Updated dependencies [74e161d]
- Updated dependencies [0db4f4f]
- Updated dependencies [a04d5c9]
- Updated dependencies [a1a8989]
- Updated dependencies [d31cba4]
- Updated dependencies [d078c54]
- Updated dependencies [ec71199]
- Updated dependencies [c4e98ce]
  - @memberjunction/ai@6.1.0-edge.4
  - @memberjunction/aiengine@6.1.0-edge.4
  - @memberjunction/core-entities@6.1.0-edge.4
  - @memberjunction/global@6.1.0-edge.4
  - @memberjunction/integration-engine@6.1.0-edge.4
  - @memberjunction/core@6.1.0-edge.4
  - @memberjunction/geo-core@6.1.0-edge.4
  - @memberjunction/core-entities-server@6.1.0-edge.4
  - @memberjunction/sql-dialect@6.1.0-edge.4
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.4
  - @memberjunction/network-utils@6.1.0-edge.4
  - @memberjunction/content-autotagging@6.1.0-edge.4
  - @memberjunction/ai-betty-bot@6.1.0-edge.4
  - @memberjunction/ai-agents@6.1.0-edge.4
  - @memberjunction/ai-engine-base@6.1.0-edge.4
  - @memberjunction/ai-core-plus@6.1.0-edge.4
  - @memberjunction/ai-prompts@6.1.0-edge.4
  - @memberjunction/ai-vector-sync@6.1.0-edge.4
  - @memberjunction/actions@6.1.0-edge.4
  - @memberjunction/search-engine@6.1.0-edge.4
  - @memberjunction/ai-agent-manager@6.1.0-edge.4
  - @memberjunction/generic-database-provider@6.1.0-edge.4
  - @memberjunction/record-set-processor@6.1.0-edge.4
  - @memberjunction/clustering-engine@6.1.0-edge.4
  - @memberjunction/ai-mcp-client@6.1.0-edge.4
  - @memberjunction/actions-base@6.1.0-edge.4
  - @memberjunction/communication-types@6.1.0-edge.4
  - @memberjunction/communication-engine@6.1.0-edge.4
  - @memberjunction/external-change-detection@6.1.0-edge.4
  - @memberjunction/lists@6.1.0-edge.4
  - @memberjunction/storage@6.1.0-edge.4
  - @memberjunction/react-linter@6.1.0-edge.4
  - @memberjunction/esignature@6.1.0-edge.4
  - @memberjunction/code-execution@6.1.0-edge.4
  - @memberjunction/record-set-processor-base@6.1.0-edge.4
  - @memberjunction/interactive-component-types@6.1.0-edge.4
  - @memberjunction/lists-base@6.1.0-edge.4
  - @memberjunction/export-engine@6.1.0-edge.4

## 6.1.0-edge.3

### Minor Changes

- 8c9ed6f: Find-agent actions (Find Candidate Agents / Find Best Agent) now search in **hybrid** mode
  (semantic + lexical) so agents the daily vector sync hasn't embedded yet are still
  discoverable, and Agent Manager now loads existing agent specs by calling the **Load Agent
  Spec** action directly instead of delegating to the Flow-based **Agent Spec Loader**
  sub-agent (which the runtime refuses — a Flow agent cannot run as a sub-agent). The Load
  Agent Spec action's `AgentSpec` output is now the complete spec (truncation applies only to
  the human-readable message), so loading and re-saving an agent no longer risks overwriting
  its sub-agents' prompt templates.

  Scope of the hybrid change — it **narrows** the vector-sync staleness window, it does not
  close it:
  - The window affects **updates to already-vectorized agents**, not only new ones. An agent
    whose name or description was edited keeps matching the old text in semantic search until
    the next daily sync re-embeds it.
  - The lexical fallback matches only when the search text appears **verbatim as a substring**
    of the agent's name/other searchable field (it is not tokenized). A short query like
    `"invoice"` finds `"Invoice Reconciler"`; a full task description generally will not.

- 3b6be0b: Give web-research agents a second search provider ahead of the Google Custom Search shutdown.

  Google's Custom Search JSON API is closed to new customers and is discontinued on 2027-01-01, and
  every agent that searched the web was bound to that one action. Perplexity Search already shipped in
  CoreActions but was unusable and unreachable: its default model, `llama-3.1-sonar-small-128k-online`,
  was retired by Perplexity in February 2025, and no agent or skill was granted the action.
  - Default the Perplexity Search action to `sonar`, and document the current model family
    (`sonar`, `sonar-pro`, `sonar-reasoning-pro`, `sonar-deep-research`) in the action and its
    Action Param metadata. A new test pins the default and fails on any `llama-3.1-sonar-*`
    identifier, so a retired model copied from an old example breaks the build rather than the
    runtime.
  - Grant `Perplexity Search` alongside `Google Custom Search` to all 11 agent-action bindings across
    the Research Agent, Sage, Agent Manager and the core agents, plus the Web Research skill.
  - Update the Web Research skill and the research/Sage prompt templates to treat web search as
    provider-agnostic: prefer Perplexity, fall back when one provider reports a missing API key, since
    a deployment may credential only one.
  - Document the provider choice and the Custom Search end-of-life in the CoreActions README and the
    `config.ts` schema comments.

  No behavior changes for deployments that have Custom Search access — configuring both providers is
  supported, and the Google path is untouched.

### Patch Changes

- Updated dependencies [834f8d7]
- Updated dependencies [d4a5b4c]
- Updated dependencies [2003cd3]
- Updated dependencies [f5ec13b]
- Updated dependencies [199eb2b]
- Updated dependencies [bb79505]
- Updated dependencies [52490a7]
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
- Updated dependencies [5b30129]
- Updated dependencies [9cd81ca]
- Updated dependencies [2875f6f]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [c643ba3]
- Updated dependencies [be0bdb2]
- Updated dependencies [68b9cf0]
- Updated dependencies [d29d6b9]
- Updated dependencies [1fdd5d0]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [b46330e]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [53d256f]
- Updated dependencies [af4bd79]
- Updated dependencies [f315e44]
- Updated dependencies [f5ec13b]
- Updated dependencies [7a630ba]
- Updated dependencies [b6416f4]
- Updated dependencies [bc45ded]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
- Updated dependencies [9f6a53b]
- Updated dependencies [6d7d3da]
- Updated dependencies [d0a2a55]
- Updated dependencies [ae2baef]
- Updated dependencies [4b1257f]
  - @memberjunction/global@6.1.0-edge.3
  - @memberjunction/core@6.1.0-edge.3
  - @memberjunction/core-entities@6.1.0-edge.3
  - @memberjunction/aiengine@6.1.0-edge.3
  - @memberjunction/ai-agents@6.1.0-edge.3
  - @memberjunction/content-autotagging@6.1.0-edge.3
  - @memberjunction/core-entities-server@6.1.0-edge.3
  - @memberjunction/integration-engine@6.1.0-edge.3
  - @memberjunction/ai@6.1.0-edge.3
  - @memberjunction/ai-core-plus@6.1.0-edge.3
  - @memberjunction/generic-database-provider@6.1.0-edge.3
  - @memberjunction/ai-prompts@6.1.0-edge.3
  - @memberjunction/ai-vector-sync@6.1.0-edge.3
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.3
  - @memberjunction/react-linter@6.1.0-edge.3
  - @memberjunction/storage@6.1.0-edge.3
  - @memberjunction/sql-dialect@6.1.0-edge.3
  - @memberjunction/search-engine@6.1.0-edge.3
  - @memberjunction/ai-agent-manager@6.1.0-edge.3
  - @memberjunction/ai-engine-base@6.1.0-edge.3
  - @memberjunction/clustering-engine@6.1.0-edge.3
  - @memberjunction/ai-mcp-client@6.1.0-edge.3
  - @memberjunction/ai-betty-bot@6.1.0-edge.3
  - @memberjunction/actions-base@6.1.0-edge.3
  - @memberjunction/code-execution@6.1.0-edge.3
  - @memberjunction/actions@6.1.0-edge.3
  - @memberjunction/communication-types@6.1.0-edge.3
  - @memberjunction/communication-engine@6.1.0-edge.3
  - @memberjunction/external-change-detection@6.1.0-edge.3
  - @memberjunction/lists@6.1.0-edge.3
  - @memberjunction/record-set-processor-base@6.1.0-edge.3
  - @memberjunction/record-set-processor@6.1.0-edge.3
  - @memberjunction/esignature@6.1.0-edge.3
  - @memberjunction/geo-core@6.1.0-edge.3
  - @memberjunction/interactive-component-types@6.1.0-edge.3
  - @memberjunction/lists-base@6.1.0-edge.3
  - @memberjunction/export-engine@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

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

- ca4feb4: Workflow cost becomes a projection of the run tree, and a graph now runs in the order it was drawn.

  **Cost is the tree, not arithmetic beside it.** `AIAgentRun`'s four `…Rollup` columns are now written from `SumAgentRunTreeCost(LoadAgentRunTree(runID))` at settlement — one basis (per-node own spend), prompt-aware through `Configuration.runtime.promptRunID`, and structurally incapable of disagreeing with what the run viewer shows. The previous per-child loop filtered on `AgentRunID`, so every Prompt step's spend was absent, and mixed a descendant-inclusive number with an own-spend one. The tree now also carries the prompt/completion token split so all four columns share a basis. Writing the sum back makes the column an _output_ of the tree, which is non-circular only because the query reads own cost and never a rollup — stated in the query header and pinned by a test that plants an absurd rollup on a real run. When the tree cannot be summed (load failure, depth cap, graph not reachable), the columns are **cleared** rather than left holding a stale total from an earlier settlement.

  **A loop's passes exist.** The run tree reaches nested work through six relationships and a loop iteration was none of them, so a `While` that spent real money across three passes reported one childless node with no cost. The dispatcher now records one entry per pass (`ITaskStepRuntime.iterations`) and the tree expands them into nodes. On a real workflow this moved `TotalCostRollup` from `0.00049725` to `0.00555375` — the loop had been spent and not counted.

  **A graph is dispatched only once its edges exist.** Children and dependencies are now written in one transaction. Previously a poll could land between the two writes, see tasks with no prerequisites, and claim the whole graph at once — observed running a closing branch before the draft it was meant to judge existed, then reporting Complete.

  **Steps see their payload.** A step with no input mapping fell back to the raw input instead of the merged payload, so a Prompt step — which declares no mapping by design — rendered `{{ _CURRENT_PAYLOAD }}` as `{}` and wrote from an empty brief. Separately, a step with no output mapping _replaced_ the payload with its own output rather than merging; for a loop, whose output is a summary, that discarded everything the iterations had established and made a downstream `payload.x === true` edge unreachable.

  **An output mapping that names a parameter the step never returns now says so** (`unmapped`), naming what the step did return, instead of skipping in silence.

  **Human steps**: a cancelled request re-raises instead of stalling forever; cancelling a graph withdraws its open requests instead of leaving them in someone's inbox; cross-user `assignToUserID` is refused at submission rather than silently reassigned to the submitter; and a step can declare `expiresInHours`, which finally makes the existing expiry machinery reachable.

  **Web Search** captured each result with a non-greedy match that stopped at the first nested `</div>`, cutting the snippet out of every result — ten well-formed hits carrying no content. Results are now sliced between block starts, and an all-snippets-empty parse is reported rather than returned silently.

  **Testing**: a bundle whose every check is gated out now records an explicit skip naming the flag that would run it, instead of reporting PASS with zero checks executed.

- Updated dependencies [71817db]
- Updated dependencies [255d506]
- Updated dependencies [5ecfdb4]
- Updated dependencies [59def38]
- Updated dependencies [11de1a3]
- Updated dependencies [080f4cd]
- Updated dependencies [8288711]
- Updated dependencies [48ff99f]
- Updated dependencies [9fc0e2d]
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
  - @memberjunction/search-engine@6.1.0-edge.2
  - @memberjunction/core-entities@6.1.0-edge.2
  - @memberjunction/ai@6.1.0-edge.2
  - @memberjunction/ai-agents@6.1.0-edge.2
  - @memberjunction/actions-base@6.1.0-edge.2
  - @memberjunction/actions@6.1.0-edge.2
  - @memberjunction/generic-database-provider@6.1.0-edge.2
  - @memberjunction/core-entities-server@6.1.0-edge.2
  - @memberjunction/ai-core-plus@6.1.0-edge.2
  - @memberjunction/global@6.1.0-edge.2
  - @memberjunction/core@6.1.0-edge.2
  - @memberjunction/ai-engine-base@6.1.0-edge.2
  - @memberjunction/aiengine@6.1.0-edge.2
  - @memberjunction/ai-agent-manager@6.1.0-edge.2
  - @memberjunction/integration-engine@6.1.0-edge.2
  - @memberjunction/ai-mcp-client@6.1.0-edge.2
  - @memberjunction/storage@6.1.0-edge.2
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.2
  - @memberjunction/clustering-engine@6.1.0-edge.2
  - @memberjunction/ai-prompts@6.1.0-edge.2
  - @memberjunction/ai-vector-sync@6.1.0-edge.2
  - @memberjunction/communication-types@6.1.0-edge.2
  - @memberjunction/communication-engine@6.1.0-edge.2
  - @memberjunction/content-autotagging@6.1.0-edge.2
  - @memberjunction/external-change-detection@6.1.0-edge.2
  - @memberjunction/lists@6.1.0-edge.2
  - @memberjunction/react-linter@6.1.0-edge.2
  - @memberjunction/record-set-processor@6.1.0-edge.2
  - @memberjunction/esignature@6.1.0-edge.2
  - @memberjunction/geo-core@6.1.0-edge.2
  - @memberjunction/ai-betty-bot@6.1.0-edge.2
  - @memberjunction/code-execution@6.1.0-edge.2
  - @memberjunction/record-set-processor-base@6.1.0-edge.2
  - @memberjunction/interactive-component-types@6.1.0-edge.2
  - @memberjunction/lists-base@6.1.0-edge.2
  - @memberjunction/export-engine@6.1.0-edge.2
  - @memberjunction/sql-dialect@6.1.0-edge.2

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
  - @memberjunction/storage@6.1.0-edge.1
  - @memberjunction/core@6.1.0-edge.1
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.1
  - @memberjunction/generic-database-provider@6.1.0-edge.1
  - @memberjunction/core-entities@6.1.0-edge.1
  - @memberjunction/ai-agents@6.1.0-edge.1
  - @memberjunction/ai-core-plus@6.1.0-edge.1
  - @memberjunction/content-autotagging@6.1.0-edge.1
  - @memberjunction/ai-agent-manager@6.1.0-edge.1
  - @memberjunction/record-set-processor@6.1.0-edge.1
  - @memberjunction/aiengine@6.1.0-edge.1
  - @memberjunction/search-engine@6.1.0-edge.1
  - @memberjunction/esignature@6.1.0-edge.1
  - @memberjunction/ai-engine-base@6.1.0-edge.1
  - @memberjunction/clustering-engine@6.1.0-edge.1
  - @memberjunction/ai-mcp-client@6.1.0-edge.1
  - @memberjunction/ai-prompts@6.1.0-edge.1
  - @memberjunction/ai-vector-sync@6.1.0-edge.1
  - @memberjunction/actions-base@6.1.0-edge.1
  - @memberjunction/code-execution@6.1.0-edge.1
  - @memberjunction/communication-types@6.1.0-edge.1
  - @memberjunction/communication-engine@6.1.0-edge.1
  - @memberjunction/external-change-detection@6.1.0-edge.1
  - @memberjunction/integration-engine@6.1.0-edge.1
  - @memberjunction/interactive-component-types@6.1.0-edge.1
  - @memberjunction/lists@6.1.0-edge.1
  - @memberjunction/core-entities-server@6.1.0-edge.1
  - @memberjunction/react-linter@6.1.0-edge.1
  - @memberjunction/record-set-processor-base@6.1.0-edge.1
  - @memberjunction/geo-core@6.1.0-edge.1
  - @memberjunction/ai@6.1.0-edge.1
  - @memberjunction/ai-betty-bot@6.1.0-edge.1
  - @memberjunction/lists-base@6.1.0-edge.1
  - @memberjunction/export-engine@6.1.0-edge.1
  - @memberjunction/global@6.1.0-edge.1
  - @memberjunction/sql-dialect@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- 0acf96e: Make the SearchScope permission resolver replaceable.

  `SearchEngine` authorizes every search through `SearchScopePermissionResolver`, which answers from `__mj.SearchScopePermission` rows keyed by `UserID` or by one of the user's MJ Roles. That covers MJ's own permission model completely — but it is not the only shape a permission model can take, and until now it was the only one the search path could consult.

  A consumer whose entitlements are neither a user nor an MJ Role has no row that can express them. Its grants are therefore invisible to the check that actually runs, and the failure is silent in the worst way: the grant is configured, an administrator can see it, and the search simply returns nothing. The resolver was a module-level singleton imported directly by `SearchEngine`, so the only remedies were to project the consumer's model into `SearchScopePermission` as derived per-user rows — permission state that can drift from its source — or to fork the search path.

  This adds the seam that was missing:
  - **`SearchScopePermissionResolverBase`** — the abstract contract registrations bind to.
  - **`SEARCH_SCOPE_PERMISSION_RESOLVER_KEY`** — the ClassFactory key. There is exactly one resolver per deployment (a consumer _replaces_ the policy rather than selecting among several), so a single shared key is the right shape, and it keeps the registry free of the keyless-registration warning.
  - **`GetSearchScopePermissionResolver()`** — returns the highest-priority registration, falling back to MJ's own.

  **Every path that authorizes a scope now goes through the seam**, not just `SearchEngine`. This matters more than it sounds: a seam honoured on some paths and not others is worse than no seam, because the resulting behaviour is inconsistent rather than merely absent — the same grant authorizes a search issued one way and silently denies it issued another. The five call sites are `SearchEngine.searchOneScope`, `SearchKnowledgeResolver` (both the single-scope check and the visible-scope-list filter), `SearchKnowledgeStreamResolver`, and the `__Scoped_Search` core action. The last is the agent-facing path, so an override that did not reach it would be invisible to exactly the callers most likely to need it.

  Resolution happens per call rather than being cached at module load. A registration made during application startup would otherwise be missed depending on import order — a failure mode that presents as "my resolver works in tests but not in the server", which is expensive to diagnose. The class is stateless and construction is trivial, so there is nothing to gain by caching.

  The intended shape for an override is to subclass the stock resolver and compose with it, **passing no priority**:

  ```ts
  @RegisterClass(
    SearchScopePermissionResolverBase,
    SEARCH_SCOPE_PERMISSION_RESOLVER_KEY,
  )
  export class MyResolver extends SearchScopePermissionResolver {
    public override async ResolveEffectivePermission(
      input: ResolvePermissionInput,
    ) {
      const stock = await super.ResolveEffectivePermission(input);
      if (stock.Allowed) return stock; // never narrow what MJ already granted
      return this.myOwnGrantCheck(input); // only ever widen
    }
  }
  ```

  Subclassing is what orders the registration, and it does so more reliably than a number can. `ClassFactory.Register` treats an omitted priority as _one higher than the highest already registered for this (base, key)_, and a subclass cannot be defined without its parent module having loaded first — so MJ's registration always runs before the consumer's, and the consumer always lands above it. The ordering is a side effect of the language rather than a convention anyone has to remember.

  A hardcoded priority forfeits that. Two consumers that pick the same number collide, `Register` warns, and resolution degrades to whichever was registered last — a load-order bug wearing the costume of a configuration value. The priority argument stays for cases where subclassing is genuinely impossible.

  **Nothing changes for existing consumers.** MJ's resolver registers itself as the default, so behaviour is identical when nothing else is registered. `DefaultSearchScopePermissionResolver` is retained and still exported so existing imports keep compiling; it is marked `@deprecated` because it always yields MJ's own implementation and therefore bypasses any registered override.

  The failure posture is unchanged and worth restating for anyone writing an override: `SearchEngine` treats a resolver throw as **denied**, never as allowed. An override that cannot reach its own store must not accidentally open a scope.

  7 tests covering the default, the fallback, an honoured registration, late registration (imperative, because `@RegisterClass` evaluates at module load and so cannot demonstrate lateness), composition with `super`, the deprecated constant, and that a subclass of the stock resolver satisfies the base contract.

- 1100077: Standardize entity semantic search on `Provider.SearchEntity` (Tier 1).

  Retires the bespoke in-memory "find similar by description" code paths in favor of
  the unified Search-type `EntityDocument` + `Provider.SearchEntity` pipeline introduced
  in #2709.

  **`@memberjunction/aiengine`** — removed the ephemeral agent/action embedding machinery
  that re-embedded every agent and action on first search:
  - Deleted `AgentEmbeddingService` and `ActionEmbeddingService`.
  - Removed `AIEngine.FindSimilarAgents`, `AIEngine.FindSimilarActions`,
    `AIEngine.RefreshAgentEmbeddings`, `AIEngine.RefreshActionEmbeddings`, and the
    `AgentVectorService` / `ActionVectorService` getters.
  - `RegenerateEmbeddings` and the lazy `ensureEmbeddingsGenerated` path now cover only
    the remaining local note/example pools (unchanged Pattern B). Callers needing
    agent/action discovery should use `Provider.SearchEntity({ entityName: 'MJ: AI Agents' | 'MJ: Actions', ... })`.

  **`@memberjunction/core-actions`** — the "Find Best Action", "Find Candidate Actions",
  "Find Best Agent", "Find Candidate Agents", and "Search Query Catalog" actions are now
  thin, backward-compatible wrappers around `Provider.SearchEntity` (semantic mode, backed
  by the daily-synced "Actions Search" / "AI Agents Search" / "Queries Search"
  EntityDocuments). Their input parameters and output shapes are preserved; new callers
  should prefer the generic **Search Entity** action directly.

  Also seeds the `Queries Search` EntityDocument + template, and deletes the now-obsolete
  `scripts/backfill-query-embeddings.ts` (the daily Entity Vector Sync job populates query
  vectors automatically).

- Updated dependencies [2412415]
- Updated dependencies [9699d0e]
- Updated dependencies [052b4c7]
- Updated dependencies [fe7bd9d]
- Updated dependencies [9a905e8]
- Updated dependencies [841e6ea]
- Updated dependencies [1d88e00]
- Updated dependencies [27e4d09]
- Updated dependencies [0acf96e]
- Updated dependencies [8d0d45a]
- Updated dependencies [1100077]
- Updated dependencies [5c6e36c]
  - @memberjunction/core-entities@6.1.0-edge.0
  - @memberjunction/actions@6.1.0-edge.0
  - @memberjunction/actions-base@6.1.0-edge.0
  - @memberjunction/core@6.1.0-edge.0
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.0
  - @memberjunction/generic-database-provider@6.1.0-edge.0
  - @memberjunction/search-engine@6.1.0-edge.0
  - @memberjunction/react-linter@6.1.0-edge.0
  - @memberjunction/aiengine@6.1.0-edge.0
  - @memberjunction/interactive-component-types@6.1.0-edge.0
  - @memberjunction/ai-agent-manager@6.1.0-edge.0
  - @memberjunction/ai-agents@6.1.0-edge.0
  - @memberjunction/ai-engine-base@6.1.0-edge.0
  - @memberjunction/clustering-engine@6.1.0-edge.0
  - @memberjunction/ai-core-plus@6.1.0-edge.0
  - @memberjunction/ai-mcp-client@6.1.0-edge.0
  - @memberjunction/ai-prompts@6.1.0-edge.0
  - @memberjunction/ai-vector-sync@6.1.0-edge.0
  - @memberjunction/communication-types@6.1.0-edge.0
  - @memberjunction/communication-engine@6.1.0-edge.0
  - @memberjunction/content-autotagging@6.1.0-edge.0
  - @memberjunction/external-change-detection@6.1.0-edge.0
  - @memberjunction/integration-engine@6.1.0-edge.0
  - @memberjunction/lists@6.1.0-edge.0
  - @memberjunction/core-entities-server@6.1.0-edge.0
  - @memberjunction/storage@6.1.0-edge.0
  - @memberjunction/record-set-processor@6.1.0-edge.0
  - @memberjunction/esignature@6.1.0-edge.0
  - @memberjunction/geo-core@6.1.0-edge.0
  - @memberjunction/code-execution@6.1.0-edge.0
  - @memberjunction/record-set-processor-base@6.1.0-edge.0
  - @memberjunction/ai@6.1.0-edge.0
  - @memberjunction/ai-betty-bot@6.1.0-edge.0
  - @memberjunction/lists-base@6.1.0-edge.0
  - @memberjunction/export-engine@6.1.0-edge.0
  - @memberjunction/global@6.1.0-edge.0
  - @memberjunction/sql-dialect@6.1.0-edge.0

## 6.0.0

### Patch Changes

- Updated dependencies [a2670a9]
  - @memberjunction/core@6.0.0
  - @memberjunction/ai-agent-manager@6.0.0
  - @memberjunction/ai-agents@6.0.0
  - @memberjunction/ai-engine-base@6.0.0
  - @memberjunction/clustering-engine@6.0.0
  - @memberjunction/ai-core-plus@6.0.0
  - @memberjunction/aiengine@6.0.0
  - @memberjunction/ai-mcp-client@6.0.0
  - @memberjunction/ai-prompts@6.0.0
  - @memberjunction/ai-vector-sync@6.0.0
  - @memberjunction/actions-base@6.0.0
  - @memberjunction/code-execution@6.0.0
  - @memberjunction/actions@6.0.0
  - @memberjunction/communication-types@6.0.0
  - @memberjunction/communication-engine@6.0.0
  - @memberjunction/content-autotagging@6.0.0
  - @memberjunction/external-change-detection@6.0.0
  - @memberjunction/generic-database-provider@6.0.0
  - @memberjunction/integration-engine@6.0.0
  - @memberjunction/interactive-component-types@6.0.0
  - @memberjunction/lists@6.0.0
  - @memberjunction/core-entities@6.0.0
  - @memberjunction/core-entities-server@6.0.0
  - @memberjunction/storage@6.0.0
  - @memberjunction/react-linter@6.0.0
  - @memberjunction/record-set-processor-base@6.0.0
  - @memberjunction/record-set-processor@6.0.0
  - @memberjunction/sqlserver-dataprovider@6.0.0
  - @memberjunction/search-engine@6.0.0
  - @memberjunction/esignature@6.0.0
  - @memberjunction/geo-core@6.0.0
  - @memberjunction/ai@6.0.0
  - @memberjunction/ai-betty-bot@6.0.0
  - @memberjunction/lists-base@6.0.0
  - @memberjunction/export-engine@6.0.0
  - @memberjunction/global@6.0.0
  - @memberjunction/sql-dialect@6.0.0

## 5.51.0

### Patch Changes

- Updated dependencies [c382605]
- Updated dependencies [a8fc549]
  - @memberjunction/ai-agents@5.51.0
  - @memberjunction/core@5.51.0
  - @memberjunction/ai-agent-manager@5.51.0
  - @memberjunction/record-set-processor@5.51.0
  - @memberjunction/ai-engine-base@5.51.0
  - @memberjunction/clustering-engine@5.51.0
  - @memberjunction/ai-core-plus@5.51.0
  - @memberjunction/aiengine@5.51.0
  - @memberjunction/ai-mcp-client@5.51.0
  - @memberjunction/ai-prompts@5.51.0
  - @memberjunction/ai-vector-sync@5.51.0
  - @memberjunction/actions-base@5.51.0
  - @memberjunction/code-execution@5.51.0
  - @memberjunction/actions@5.51.0
  - @memberjunction/communication-types@5.51.0
  - @memberjunction/communication-engine@5.51.0
  - @memberjunction/content-autotagging@5.51.0
  - @memberjunction/external-change-detection@5.51.0
  - @memberjunction/generic-database-provider@5.51.0
  - @memberjunction/integration-engine@5.51.0
  - @memberjunction/interactive-component-types@5.51.0
  - @memberjunction/lists@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/core-entities-server@5.51.0
  - @memberjunction/storage@5.51.0
  - @memberjunction/react-linter@5.51.0
  - @memberjunction/record-set-processor-base@5.51.0
  - @memberjunction/sqlserver-dataprovider@5.51.0
  - @memberjunction/search-engine@5.51.0
  - @memberjunction/esignature@5.51.0
  - @memberjunction/geo-core@5.51.0
  - @memberjunction/ai@5.51.0
  - @memberjunction/ai-betty-bot@5.51.0
  - @memberjunction/lists-base@5.51.0
  - @memberjunction/export-engine@5.51.0
  - @memberjunction/global@5.51.0
  - @memberjunction/sql-dialect@5.51.0

## 5.50.0

### Patch Changes

- dd04a24: Widen the zod pin from `~3.24.4` to `^3.25.0` so it satisfies `@modelcontextprotocol/sdk`'s peer requirement (`zod ^3.25 || ^4.0`). The old tilde pin has no overlap with the SDK's peer range, which breaks strict package managers (pnpm) and MJCLI's oclif manifest generation under strict installs. zod 3.25.x keeps the classic v3 API at the root import, so this is a version-range correction with no behavior change.
- Updated dependencies [938ae80]
- Updated dependencies [623dfc5]
- Updated dependencies [8ce3356]
- Updated dependencies [12691e3]
- Updated dependencies [1afdc40]
- Updated dependencies [ce6374c]
- Updated dependencies [c221553]
- Updated dependencies [86832fa]
- Updated dependencies [deb02b4]
- Updated dependencies [8b4c6b2]
- Updated dependencies [0686d52]
- Updated dependencies [c7b6710]
- Updated dependencies [764d6f6]
- Updated dependencies [408e4bf]
- Updated dependencies [0ba33b3]
- Updated dependencies [1e0008f]
- Updated dependencies [03fc891]
- Updated dependencies [dd04a24]
  - @memberjunction/core-entities@5.50.0
  - @memberjunction/core@5.50.0
  - @memberjunction/ai-agents@5.50.0
  - @memberjunction/ai-core-plus@5.50.0
  - @memberjunction/ai-prompts@5.50.0
  - @memberjunction/content-autotagging@5.50.0
  - @memberjunction/ai@5.50.0
  - @memberjunction/communication-types@5.50.0
  - @memberjunction/search-engine@5.50.0
  - @memberjunction/core-entities-server@5.50.0
  - @memberjunction/integration-engine@5.50.0
  - @memberjunction/actions-base@5.50.0
  - @memberjunction/ai-mcp-client@5.50.0
  - @memberjunction/storage@5.50.0
  - @memberjunction/ai-agent-manager@5.50.0
  - @memberjunction/ai-engine-base@5.50.0
  - @memberjunction/clustering-engine@5.50.0
  - @memberjunction/aiengine@5.50.0
  - @memberjunction/ai-vector-sync@5.50.0
  - @memberjunction/actions@5.50.0
  - @memberjunction/communication-engine@5.50.0
  - @memberjunction/external-change-detection@5.50.0
  - @memberjunction/generic-database-provider@5.50.0
  - @memberjunction/lists@5.50.0
  - @memberjunction/react-linter@5.50.0
  - @memberjunction/record-set-processor@5.50.0
  - @memberjunction/sqlserver-dataprovider@5.50.0
  - @memberjunction/esignature@5.50.0
  - @memberjunction/geo-core@5.50.0
  - @memberjunction/code-execution@5.50.0
  - @memberjunction/interactive-component-types@5.50.0
  - @memberjunction/record-set-processor-base@5.50.0
  - @memberjunction/ai-betty-bot@5.50.0
  - @memberjunction/lists-base@5.50.0
  - @memberjunction/export-engine@5.50.0
  - @memberjunction/global@5.50.0
  - @memberjunction/sql-dialect@5.50.0

## 5.49.0

### Patch Changes

- 7af258e: Fix duplicate class names in CoreActions, and export the concrete auth providers.

  `find-candidate-actions.action.ts` and `find-candidate-agents.action.ts` were copy-pasted from their `find-best-*` siblings and the class name was never changed, so each pair declared the same TypeScript class name (`FindBestActionAction` / `FindBestAgentAction`) under **different** ClassFactory keys.

  This was not cosmetic. A barrel can only export one class per name, so only the copy was exported — which meant `find-best-action` / `find-best-agent` were **absent from the ServerBootstrap class manifest** and therefore unprotected from tree-shaking. A shaken-out registration resolves to `BaseAction`, producing a hollow action rather than a hard failure. It also made the manifest's `FindBestActionAction` symbol resolve to the _candidate_ implementation, so the manifest was actively misleading.

  Renamed the copies to match their files and registration keys (`FindCandidateActionsAction` / `FindCandidateAgentsAction`) and exported all four.

  Also exports the six concrete auth providers (`Auth0Provider`, `CognitoProvider`, `GoogleProvider`, `MSALProvider`, `OktaProvider`, `WorkOSProvider`). They are `@RegisterClass` plugins resolved by key at runtime, so they were reachable through the factory but not importable by name — leaving downstream consumers unable to subclass or reference them. `MagicLinkProvider` was already exported; this brings the rest to parity.

- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [88d707b]
- Updated dependencies [7db8ef5]
- Updated dependencies [505c8b5]
- Updated dependencies [a9ec419]
- Updated dependencies [6c910ef]
- Updated dependencies [42a680a]
- Updated dependencies [48fa886]
- Updated dependencies [314f667]
- Updated dependencies [70113b1]
- Updated dependencies [1a15bd2]
- Updated dependencies [b52ffa8]
- Updated dependencies [85575cf]
- Updated dependencies [5473e9a]
- Updated dependencies [bc388e3]
- Updated dependencies [42fc86b]
- Updated dependencies [373c5f6]
- Updated dependencies [9c07270]
- Updated dependencies [e945700]
- Updated dependencies [1475e6c]
- Updated dependencies [6d0ec83]
- Updated dependencies [15e3017]
- Updated dependencies [70c658c]
- Updated dependencies [78a5e44]
  - @memberjunction/core@5.49.0
  - @memberjunction/ai-agents@5.49.0
  - @memberjunction/ai-core-plus@5.49.0
  - @memberjunction/ai-prompts@5.49.0
  - @memberjunction/core-entities@5.49.0
  - @memberjunction/core-entities-server@5.49.0
  - @memberjunction/generic-database-provider@5.49.0
  - @memberjunction/global@5.49.0
  - @memberjunction/communication-types@5.49.0
  - @memberjunction/communication-engine@5.49.0
  - @memberjunction/actions@5.49.0
  - @memberjunction/ai-vector-sync@5.49.0
  - @memberjunction/ai@5.49.0
  - @memberjunction/integration-engine@5.49.0
  - @memberjunction/ai-betty-bot@5.49.0
  - @memberjunction/search-engine@5.49.0
  - @memberjunction/sqlserver-dataprovider@5.49.0
  - @memberjunction/ai-agent-manager@5.49.0
  - @memberjunction/ai-engine-base@5.49.0
  - @memberjunction/clustering-engine@5.49.0
  - @memberjunction/aiengine@5.49.0
  - @memberjunction/ai-mcp-client@5.49.0
  - @memberjunction/actions-base@5.49.0
  - @memberjunction/code-execution@5.49.0
  - @memberjunction/content-autotagging@5.49.0
  - @memberjunction/external-change-detection@5.49.0
  - @memberjunction/interactive-component-types@5.49.0
  - @memberjunction/lists@5.49.0
  - @memberjunction/storage@5.49.0
  - @memberjunction/react-linter@5.49.0
  - @memberjunction/record-set-processor-base@5.49.0
  - @memberjunction/record-set-processor@5.49.0
  - @memberjunction/esignature@5.49.0
  - @memberjunction/geo-core@5.49.0
  - @memberjunction/lists-base@5.49.0
  - @memberjunction/export-engine@5.49.0
  - @memberjunction/sql-dialect@5.49.0

## 5.48.0

### Minor Changes

- bda123a: Lists performance overhaul + bug fixes. Read path: the custom List form paginates its Items section (100/page) and resolves member display names in one batched `IN` query per page instead of one query per item (a 1,000-member list drops from ~1,000 requests to 3); the Lists Browse/My Lists dashboards and the Add-to-List panel compute per-list counts via batched count_only queries instead of downloading every List Detail row; single-list-detail export filters membership server-side via a vwListDetails subquery instead of a client-built giant IN clause. Write path: client-side removals batch through TransactionGroups; server-side ListOperations bulk insert/remove and the "Add Records to List" action run with bounded concurrency (10 in-flight) while preserving per-record error isolation. ListSource switches to keyset (AfterKey) pagination with legacy Offset-cursor resume support. DB migration dedupes ListDetail in-place (keeping the oldest row per pair), adds a UNIQUE composite (ListID, RecordID) index that covers the duplicate-check predicate and closes the concurrent-add race, and drops the redundant single-column ListID index. Bug fixes: Add Records dialog spinner never cleared without a user click (missing change-detection after async loads, fixed in both the List form and single-list-detail); the List form's open-record button did nothing; silently-skipped duplicate adds now surface in a result toast (new optional `summary` on `ListManagementResult`). Also: Browse favorites filter persists as a server-side user preference; entities without a NameField now display and search on a sensible fallback field (`ID — value`, new `GetRecordDisplayField` helper); set-operation membership loads and operand pickers carry defensive MaxRows caps with truncation flagging.

### Patch Changes

- Updated dependencies [09e1b4b]
- Updated dependencies [2143b98]
- Updated dependencies [c20723a]
- Updated dependencies [bda123a]
- Updated dependencies [f613d0d]
  - @memberjunction/generic-database-provider@5.48.0
  - @memberjunction/core@5.48.0
  - @memberjunction/ai-agents@5.48.0
  - @memberjunction/ai@5.48.0
  - @memberjunction/lists@5.48.0
  - @memberjunction/record-set-processor-base@5.48.0
  - @memberjunction/core-entities@5.48.0
  - @memberjunction/core-entities-server@5.48.0
  - @memberjunction/sqlserver-dataprovider@5.48.0
  - @memberjunction/ai-agent-manager@5.48.0
  - @memberjunction/ai-engine-base@5.48.0
  - @memberjunction/clustering-engine@5.48.0
  - @memberjunction/ai-core-plus@5.48.0
  - @memberjunction/aiengine@5.48.0
  - @memberjunction/ai-mcp-client@5.48.0
  - @memberjunction/ai-prompts@5.48.0
  - @memberjunction/ai-vector-sync@5.48.0
  - @memberjunction/actions-base@5.48.0
  - @memberjunction/code-execution@5.48.0
  - @memberjunction/actions@5.48.0
  - @memberjunction/communication-types@5.48.0
  - @memberjunction/communication-engine@5.48.0
  - @memberjunction/content-autotagging@5.48.0
  - @memberjunction/external-change-detection@5.48.0
  - @memberjunction/integration-engine@5.48.0
  - @memberjunction/interactive-component-types@5.48.0
  - @memberjunction/storage@5.48.0
  - @memberjunction/react-linter@5.48.0
  - @memberjunction/record-set-processor@5.48.0
  - @memberjunction/search-engine@5.48.0
  - @memberjunction/esignature@5.48.0
  - @memberjunction/geo-core@5.48.0
  - @memberjunction/ai-betty-bot@5.48.0
  - @memberjunction/lists-base@5.48.0
  - @memberjunction/export-engine@5.48.0
  - @memberjunction/global@5.48.0
  - @memberjunction/sql-dialect@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [b216f2b]
- Updated dependencies [06a1e44]
- Updated dependencies [31da520]
- Updated dependencies [936a286]
  - @memberjunction/core@5.47.0
  - @memberjunction/sql-dialect@5.47.0
  - @memberjunction/sqlserver-dataprovider@5.47.0
  - @memberjunction/ai-agent-manager@5.47.0
  - @memberjunction/ai-agents@5.47.0
  - @memberjunction/ai-engine-base@5.47.0
  - @memberjunction/clustering-engine@5.47.0
  - @memberjunction/ai-core-plus@5.47.0
  - @memberjunction/aiengine@5.47.0
  - @memberjunction/ai-mcp-client@5.47.0
  - @memberjunction/ai-prompts@5.47.0
  - @memberjunction/ai-vector-sync@5.47.0
  - @memberjunction/actions-base@5.47.0
  - @memberjunction/code-execution@5.47.0
  - @memberjunction/actions@5.47.0
  - @memberjunction/communication-types@5.47.0
  - @memberjunction/communication-engine@5.47.0
  - @memberjunction/content-autotagging@5.47.0
  - @memberjunction/external-change-detection@5.47.0
  - @memberjunction/generic-database-provider@5.47.0
  - @memberjunction/integration-engine@5.47.0
  - @memberjunction/interactive-component-types@5.47.0
  - @memberjunction/lists@5.47.0
  - @memberjunction/core-entities@5.47.0
  - @memberjunction/core-entities-server@5.47.0
  - @memberjunction/storage@5.47.0
  - @memberjunction/react-linter@5.47.0
  - @memberjunction/record-set-processor-base@5.47.0
  - @memberjunction/record-set-processor@5.47.0
  - @memberjunction/search-engine@5.47.0
  - @memberjunction/esignature@5.47.0
  - @memberjunction/geo-core@5.47.0
  - @memberjunction/ai@5.47.0
  - @memberjunction/ai-betty-bot@5.47.0
  - @memberjunction/lists-base@5.47.0
  - @memberjunction/export-engine@5.47.0
  - @memberjunction/global@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
- Updated dependencies [33741fc]
- Updated dependencies [ef3e802]
  - @memberjunction/core@5.46.0
  - @memberjunction/core-entities@5.46.0
  - @memberjunction/ai-engine-base@5.46.0
  - @memberjunction/aiengine@5.46.0
  - @memberjunction/ai-agents@5.46.0
  - @memberjunction/ai-prompts@5.46.0
  - @memberjunction/ai-agent-manager@5.46.0
  - @memberjunction/clustering-engine@5.46.0
  - @memberjunction/ai-core-plus@5.46.0
  - @memberjunction/ai-mcp-client@5.46.0
  - @memberjunction/ai-vector-sync@5.46.0
  - @memberjunction/actions-base@5.46.0
  - @memberjunction/code-execution@5.46.0
  - @memberjunction/actions@5.46.0
  - @memberjunction/communication-types@5.46.0
  - @memberjunction/communication-engine@5.46.0
  - @memberjunction/content-autotagging@5.46.0
  - @memberjunction/external-change-detection@5.46.0
  - @memberjunction/generic-database-provider@5.46.0
  - @memberjunction/integration-engine@5.46.0
  - @memberjunction/interactive-component-types@5.46.0
  - @memberjunction/lists@5.46.0
  - @memberjunction/core-entities-server@5.46.0
  - @memberjunction/storage@5.46.0
  - @memberjunction/react-linter@5.46.0
  - @memberjunction/record-set-processor-base@5.46.0
  - @memberjunction/record-set-processor@5.46.0
  - @memberjunction/sqlserver-dataprovider@5.46.0
  - @memberjunction/search-engine@5.46.0
  - @memberjunction/esignature@5.46.0
  - @memberjunction/geo-core@5.46.0
  - @memberjunction/ai@5.46.0
  - @memberjunction/ai-betty-bot@5.46.0
  - @memberjunction/lists-base@5.46.0
  - @memberjunction/export-engine@5.46.0
  - @memberjunction/global@5.46.0
  - @memberjunction/sql-dialect@5.46.0

## 5.45.1

### Patch Changes

- Updated dependencies [572d219]
  - @memberjunction/ai-core-plus@5.45.1
  - @memberjunction/ai-agent-manager@5.45.1
  - @memberjunction/ai-agents@5.45.1
  - @memberjunction/ai-engine-base@5.45.1
  - @memberjunction/clustering-engine@5.45.1
  - @memberjunction/aiengine@5.45.1
  - @memberjunction/ai-prompts@5.45.1
  - @memberjunction/ai-vector-sync@5.45.1
  - @memberjunction/content-autotagging@5.45.1
  - @memberjunction/core-entities-server@5.45.1
  - @memberjunction/record-set-processor@5.45.1
  - @memberjunction/generic-database-provider@5.45.1
  - @memberjunction/sqlserver-dataprovider@5.45.1
  - @memberjunction/search-engine@5.45.1
  - @memberjunction/communication-engine@5.45.1
  - @memberjunction/external-change-detection@5.45.1
  - @memberjunction/react-linter@5.45.1
  - @memberjunction/ai@5.45.1
  - @memberjunction/ai-mcp-client@5.45.1
  - @memberjunction/ai-betty-bot@5.45.1
  - @memberjunction/actions-base@5.45.1
  - @memberjunction/code-execution@5.45.1
  - @memberjunction/actions@5.45.1
  - @memberjunction/communication-types@5.45.1
  - @memberjunction/integration-engine@5.45.1
  - @memberjunction/interactive-component-types@5.45.1
  - @memberjunction/lists-base@5.45.1
  - @memberjunction/lists@5.45.1
  - @memberjunction/core@5.45.1
  - @memberjunction/core-entities@5.45.1
  - @memberjunction/export-engine@5.45.1
  - @memberjunction/global@5.45.1
  - @memberjunction/storage@5.45.1
  - @memberjunction/record-set-processor-base@5.45.1
  - @memberjunction/sql-dialect@5.45.1
  - @memberjunction/esignature@5.45.1
  - @memberjunction/geo-core@5.45.1

## 5.45.0

### Patch Changes

- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [19ec4b0]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [f99cbc1]
- Updated dependencies [11d5b4e]
- Updated dependencies [fbee64c]
- Updated dependencies [81a8aa2]
- Updated dependencies [82ca89b]
- Updated dependencies [b2927f1]
- Updated dependencies [6125dcd]
- Updated dependencies [ad9f4a3]
- Updated dependencies [c1f2d3d]
- Updated dependencies [0b1e009]
  - @memberjunction/core@5.45.0
  - @memberjunction/core-entities-server@5.45.0
  - @memberjunction/ai-agents@5.45.0
  - @memberjunction/core-entities@5.45.0
  - @memberjunction/generic-database-provider@5.45.0
  - @memberjunction/integration-engine@5.45.0
  - @memberjunction/ai-engine-base@5.45.0
  - @memberjunction/aiengine@5.45.0
  - @memberjunction/ai-core-plus@5.45.0
  - @memberjunction/global@5.45.0
  - @memberjunction/ai-agent-manager@5.45.0
  - @memberjunction/clustering-engine@5.45.0
  - @memberjunction/ai-mcp-client@5.45.0
  - @memberjunction/ai-prompts@5.45.0
  - @memberjunction/ai-vector-sync@5.45.0
  - @memberjunction/actions-base@5.45.0
  - @memberjunction/code-execution@5.45.0
  - @memberjunction/actions@5.45.0
  - @memberjunction/communication-types@5.45.0
  - @memberjunction/communication-engine@5.45.0
  - @memberjunction/content-autotagging@5.45.0
  - @memberjunction/external-change-detection@5.45.0
  - @memberjunction/interactive-component-types@5.45.0
  - @memberjunction/lists@5.45.0
  - @memberjunction/storage@5.45.0
  - @memberjunction/react-linter@5.45.0
  - @memberjunction/record-set-processor-base@5.45.0
  - @memberjunction/record-set-processor@5.45.0
  - @memberjunction/sqlserver-dataprovider@5.45.0
  - @memberjunction/search-engine@5.45.0
  - @memberjunction/esignature@5.45.0
  - @memberjunction/geo-core@5.45.0
  - @memberjunction/ai@5.45.0
  - @memberjunction/ai-betty-bot@5.45.0
  - @memberjunction/lists-base@5.45.0
  - @memberjunction/export-engine@5.45.0
  - @memberjunction/sql-dialect@5.45.0

## 5.44.0

### Patch Changes

- Updated dependencies [eb38a42]
- Updated dependencies [3633fbb]
- Updated dependencies [d88568e]
- Updated dependencies [1367fbb]
- Updated dependencies [5396d90]
- Updated dependencies [91842c3]
- Updated dependencies [89ea055]
- Updated dependencies [7279819]
- Updated dependencies [d44e430]
- Updated dependencies [6f74b17]
- Updated dependencies [be5ab50]
- Updated dependencies [aa9102d]
- Updated dependencies [2f926df]
- Updated dependencies [00997ee]
- Updated dependencies [863a10d]
- Updated dependencies [2f9b863]
  - @memberjunction/ai-agents@5.44.0
  - @memberjunction/ai-engine-base@5.44.0
  - @memberjunction/ai-core-plus@5.44.0
  - @memberjunction/aiengine@5.44.0
  - @memberjunction/core-entities@5.44.0
  - @memberjunction/core-entities-server@5.44.0
  - @memberjunction/core@5.44.0
  - @memberjunction/global@5.44.0
  - @memberjunction/ai@5.44.0
  - @memberjunction/storage@5.44.0
  - @memberjunction/esignature@5.44.0
  - @memberjunction/ai-agent-manager@5.44.0
  - @memberjunction/record-set-processor@5.44.0
  - @memberjunction/clustering-engine@5.44.0
  - @memberjunction/ai-prompts@5.44.0
  - @memberjunction/ai-vector-sync@5.44.0
  - @memberjunction/content-autotagging@5.44.0
  - @memberjunction/generic-database-provider@5.44.0
  - @memberjunction/sqlserver-dataprovider@5.44.0
  - @memberjunction/search-engine@5.44.0
  - @memberjunction/ai-mcp-client@5.44.0
  - @memberjunction/actions-base@5.44.0
  - @memberjunction/actions@5.44.0
  - @memberjunction/communication-types@5.44.0
  - @memberjunction/communication-engine@5.44.0
  - @memberjunction/external-change-detection@5.44.0
  - @memberjunction/integration-engine@5.44.0
  - @memberjunction/lists@5.44.0
  - @memberjunction/react-linter@5.44.0
  - @memberjunction/geo-core@5.44.0
  - @memberjunction/code-execution@5.44.0
  - @memberjunction/interactive-component-types@5.44.0
  - @memberjunction/record-set-processor-base@5.44.0
  - @memberjunction/ai-betty-bot@5.44.0
  - @memberjunction/lists-base@5.44.0
  - @memberjunction/export-engine@5.44.0
  - @memberjunction/sql-dialect@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [40eb4e0]
- Updated dependencies [aa21fef]
- Updated dependencies [9f6aa87]
- Updated dependencies [b98366b]
- Updated dependencies [9200b13]
- Updated dependencies [a975e3d]
- Updated dependencies [ad8d8f1]
- Updated dependencies [a4cdfb0]
- Updated dependencies [4e05350]
  - @memberjunction/core@5.43.0
  - @memberjunction/ai-agents@5.43.0
  - @memberjunction/global@5.43.0
  - @memberjunction/ai-core-plus@5.43.0
  - @memberjunction/actions@5.43.0
  - @memberjunction/record-set-processor@5.43.0
  - @memberjunction/ai-prompts@5.43.0
  - @memberjunction/ai@5.43.0
  - @memberjunction/sql-dialect@5.43.0
  - @memberjunction/integration-engine@5.43.0
  - @memberjunction/core-entities@5.43.0
  - @memberjunction/react-linter@5.43.0
  - @memberjunction/sqlserver-dataprovider@5.43.0
  - @memberjunction/ai-agent-manager@5.43.0
  - @memberjunction/ai-engine-base@5.43.0
  - @memberjunction/clustering-engine@5.43.0
  - @memberjunction/aiengine@5.43.0
  - @memberjunction/ai-mcp-client@5.43.0
  - @memberjunction/ai-vector-sync@5.43.0
  - @memberjunction/actions-base@5.43.0
  - @memberjunction/code-execution@5.43.0
  - @memberjunction/communication-types@5.43.0
  - @memberjunction/communication-engine@5.43.0
  - @memberjunction/content-autotagging@5.43.0
  - @memberjunction/external-change-detection@5.43.0
  - @memberjunction/generic-database-provider@5.43.0
  - @memberjunction/interactive-component-types@5.43.0
  - @memberjunction/lists@5.43.0
  - @memberjunction/core-entities-server@5.43.0
  - @memberjunction/storage@5.43.0
  - @memberjunction/record-set-processor-base@5.43.0
  - @memberjunction/search-engine@5.43.0
  - @memberjunction/esignature@5.43.0
  - @memberjunction/geo-core@5.43.0
  - @memberjunction/ai-betty-bot@5.43.0
  - @memberjunction/lists-base@5.43.0
  - @memberjunction/export-engine@5.43.0

## 5.42.0

### Minor Changes

- 37c73f6: Refactor server-side engines to COMPOSE their metadata-cache base instead of extending it, eliminating duplicate metadata caches (and the "Duplicate RunView Detected" telemetry warning).

  `ActionEngineServer`, `EntityActionEngineServer`, `CommunicationEngine`, and `TemplateEngineServer` each previously extended a `BaseEngine` subclass, which made each its own singleton with its own `Config()` — so on a typical server both the base and the server layer loaded, issuing a second identical RunViews batch and holding a second copy of all the cached arrays (for Templates, a second copy of the `Template_Metadata` dataset).

  They now follow the `AIEngine`/`AIEngineBase` pattern: the server engine `extends BaseSingleton`, holds a private `Base` accessor to the single cache-holding base, delegates `Config()` to it, and proxies every cached collection + lookup. Each keeps its own `_contextUser` (captured on `Config()`) and all server-only behavior (action execution/logging, `RunEntityAction`, `SendMessages`/`SendSingleMessage`/`CreateDraft`, nunjucks rendering). `CommunicationEngineBase`'s `StartRun`/`EndRun`/`StartLog` send-lifecycle methods are now public so the composed server can drive them.

  Also fixes incorrect singleton instantiation surfaced by the change: `new ActionEngineServer()` / `new TemplateEngineServer()` (which only compiled under the old base and produced unconfigured, empty-cache instances) are replaced with `.Instance` at the affected call sites in `@memberjunction/core-actions` and `@memberjunction/ai-agent-manager`.

- 4ec1732: Make the Meet app's LiveKit Live Room work end-to-end (default agent resolution, realtime model fallback, real backing session row, bridge-driver registration, connect timeout, and active device selection), then build it into a multi-party experience: a pre-join agent picker, threading a target agent so the co-agent actually responds, in-room add/remove of agents, and shareable human invite links. Also improves Entity Vector Sync with a concise per-document summary, verbose-gated pipeline logging, and a batched Entity Record Document existence read that replaces an N+1 query storm.

### Patch Changes

- 0c6bf61: Entity Vector Sync: ship standard Search Entity Documents, no-op cleanly when none are configured, and remove a duplicate metadata load at startup.

  **`@memberjunction/ai-vector-sync` (minor — ships new seed metadata; downstream installs must run `mj sync push` / a metadata migration to pick up the standard Search Entity Documents):**
  - Adds a standard set of Active `Search`-type Entity Documents — `MJ: Entities`, `MJ: AI Agents`, `MJ: Actions`, `MJ: AI Prompts`, `MJ: AI Models` — under `/metadata/entity-documents/` (+ Nunjucks templates and a folder README), all on the in-process `Simple Vector Service Provider` + `gte-small (Local)` stack (no API key, no per-token cost). Semantic / hybrid `Provider.SearchEntity` now works out of the box for these core catalogs.
  - `EntityVectorSyncer.GetActiveEntityDocuments` returns `[]` (logging a warning for an unknown/misspelled type name) instead of throwing when no Active documents of the requested type exist, so unattended callers don't hard-fail on an empty/fresh DB.

  **`@memberjunction/core-actions` (patch):** `VectorizeEntityAction` returns `Success`/`ResultCode: "NO_DOCUMENTS"` (a benign no-op) when there are no Active Entity Documents of the requested type — so the daily `Entity Vector Sync` scheduled job no longer reports a _failed_ run on a fresh DB — and captures `Config()`/lookup errors as a legible `FAILED` result instead of an uncaught throw. Also fixes a latent `error as any`.

  **`@memberjunction/aiengine` + `@memberjunction/ai-agents` (patch — startup perf / telemetry):** `AIEngine.RefreshActions` now reuses already-cached `MJ: Actions` metadata via `BaseEngineRegistry.TryGetCachedRecords` instead of loading a second copy into `ActionEngineBase` (a separate singleton from the server-side `ActionEngineServer`); `BaseAgent.initializeEngines` loads `ActionEngineServer` before `AIEngine` so the registry hit lands. Together these eliminate the duplicate 6-entity `RunViews` batch (and its "Duplicate RunView Detected" telemetry warning) at agent/scheduled-job startup.

  **Keyless local vector providers (`@memberjunction/ai-vectordb`, `@memberjunction/ai-vectors-memory`, `@memberjunction/ai-vector-dupe` — patch):** `VectorDBBase` gains a `RequiresAPIKey` capability (default `true`); `SimpleVectorServiceProvider` overrides it to `false` since it's in-process (reads vectors from `MJ: Entity Record Documents.VectorJSON`, no external service). Both the Entity Vector Sync pipeline and the duplicate-record detector now consult `RequiresAPIKey` (in addition to the existing colocated-query exemption) before rejecting a provider for a missing key — fixing a spurious `No API Key found for Vector Database SimpleVectorServiceProvider` that blocked the standard Search docs above from vectorizing. The dupe detector also no longer pre-throws on a missing embedding key, so local embedding models (e.g. `gte-small (Local)`) work there too, matching the sync pipeline.

  Adds 14 unit tests (9 covering the VectorizeEntityAction no-op / failure-aggregation / error-capture / param-shaping paths; 3 covering `RefreshActions` registry-reuse vs. base-engine fallback; 2 covering the `RequiresAPIKey` default + `SimpleVectorServiceProvider` override). No code migrations; the only downstream action is the metadata sync noted above. Docs updated: `ENTITY_SEARCH_GUIDE.md`, `@memberjunction/ai-vector-sync` README, `metadata/entity-documents/README.md`, `CACHING_AND_PUBSUB_GUIDE.md`, and JSDoc.

- Updated dependencies [256ab06]
- Updated dependencies [c871a4d]
- Updated dependencies [9b9b484]
- Updated dependencies [d185a5c]
- Updated dependencies [e7c2437]
- Updated dependencies [37c73f6]
- Updated dependencies [0c6bf61]
- Updated dependencies [5ada858]
- Updated dependencies [6ac8ca4]
- Updated dependencies [78f834d]
- Updated dependencies [4ec1732]
- Updated dependencies [6520bea]
- Updated dependencies [008f449]
- Updated dependencies [5ebf0e9]
- Updated dependencies [2f225e4]
- Updated dependencies [6d970cd]
- Updated dependencies [0fa3cbc]
- Updated dependencies [da5a3dd]
  - @memberjunction/ai-agents@5.42.0
  - @memberjunction/ai-core-plus@5.42.0
  - @memberjunction/ai-prompts@5.42.0
  - @memberjunction/core@5.42.0
  - @memberjunction/generic-database-provider@5.42.0
  - @memberjunction/actions@5.42.0
  - @memberjunction/communication-engine@5.42.0
  - @memberjunction/communication-types@5.42.0
  - @memberjunction/ai-agent-manager@5.42.0
  - @memberjunction/ai-vector-sync@5.42.0
  - @memberjunction/aiengine@5.42.0
  - @memberjunction/sqlserver-dataprovider@5.42.0
  - @memberjunction/integration-engine@5.42.0
  - @memberjunction/actions-base@5.42.0
  - @memberjunction/core-entities@5.42.0
  - @memberjunction/global@5.42.0
  - @memberjunction/core-entities-server@5.42.0
  - @memberjunction/ai-engine-base@5.42.0
  - @memberjunction/clustering-engine@5.42.0
  - @memberjunction/content-autotagging@5.42.0
  - @memberjunction/ai-mcp-client@5.42.0
  - @memberjunction/code-execution@5.42.0
  - @memberjunction/external-change-detection@5.42.0
  - @memberjunction/interactive-component-types@5.42.0
  - @memberjunction/lists@5.42.0
  - @memberjunction/storage@5.42.0
  - @memberjunction/react-linter@5.42.0
  - @memberjunction/search-engine@5.42.0
  - @memberjunction/esignature@5.42.0
  - @memberjunction/geo-core@5.42.0
  - @memberjunction/ai@5.42.0
  - @memberjunction/ai-betty-bot@5.42.0
  - @memberjunction/lists-base@5.42.0
  - @memberjunction/export-engine@5.42.0
  - @memberjunction/sql-dialect@5.42.0

## 5.41.0

### Minor Changes

- 4b3fb9d: Add Skip entity-form support: #entity mentions in conversations, interactive-form host wiring, and reusable form-field components

### Patch Changes

- 15b743b: Real-Time AI Agents — Sessions, Channels & the Realtime Model (plans/ai-agent-sessions.md). Adds the AIAgentSession/AIAgentChannel/AIAgentSessionChannel schema (+ AgentSessionID on AIAgentRun/ConversationDetail, CloseReason on AIAgentSession); the BaseRealtimeModel server primitive with OpenAIRealtime + GeminiRealtime drivers (server-bridged StartSession and client-direct ephemeral-token CreateClientSession, optional SendContextNote/RequestSpokenUpdate interim updates); the new @memberjunction/ai-realtime-client package with the BaseRealtimeClient browser abstraction + OpenAI/Gemini client drivers resolved via ClassFactory by provider key; the Realtime agent type + Voice Co-Agent with RealtimeSessionRunner/RealtimeToolBroker, AgentMemoryContextBuilder extraction, server session lifecycle (SessionManager, SessionJanitor, start/close/heartbeat + client-direct resolvers with delegated-run progress streaming, AwaitingFeedback resume, co-agent observability runs, user-selectable realtime model); the full-panel realtime voice call UX in ng-conversations (phone trigger + agent/model picker, banner/thread/activity rail, delegation working/result cards with provenance, ephemeral paced first-person progress narration driven by DB prompt templates, in-call text composer); Realtime Voice admin (AI Analytics dashboard sections, session/channel custom forms, agent Runs|Sessions execution history); and Query Builder/Strategist reliability fixes (entity catalog in prompt, Get Entity Details sample caps + semantic fallback, plan formatting). Also: the standalone @memberjunction/ng-whiteboard package (collaborative board with agent tool API, sandboxed interactive widgets + input bridge, markdown panels, exports, cancelable before/after events); ElevenLabs Agents + AssemblyAI Voice Agent realtime provider pairs (4-provider matrix, zero contract changes); session review mode with multi-leg resume carryover (timeline dividers, artifact junction closure, prior-transcript model hydration); delegation cancel channel; usage telemetry relay; Realtime Co-Agent rename with run-step/prompt-run observability.
- Updated dependencies [8fd6f59]
- Updated dependencies [6f227ab]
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
  - @memberjunction/ai-agents@5.41.0
  - @memberjunction/ai-vector-sync@5.41.0
  - @memberjunction/ai@5.41.0
  - @memberjunction/aiengine@5.41.0
  - @memberjunction/ai-engine-base@5.41.0
  - @memberjunction/generic-database-provider@5.41.0
  - @memberjunction/ai-core-plus@5.41.0
  - @memberjunction/ai-prompts@5.41.0
  - @memberjunction/ai-agent-manager@5.41.0
  - @memberjunction/clustering-engine@5.41.0
  - @memberjunction/ai-mcp-client@5.41.0
  - @memberjunction/actions-base@5.41.0
  - @memberjunction/code-execution@5.41.0
  - @memberjunction/actions@5.41.0
  - @memberjunction/communication-types@5.41.0
  - @memberjunction/communication-engine@5.41.0
  - @memberjunction/content-autotagging@5.41.0
  - @memberjunction/external-change-detection@5.41.0
  - @memberjunction/integration-engine@5.41.0
  - @memberjunction/interactive-component-types@5.41.0
  - @memberjunction/lists@5.41.0
  - @memberjunction/storage@5.41.0
  - @memberjunction/react-linter@5.41.0
  - @memberjunction/sqlserver-dataprovider@5.41.0
  - @memberjunction/search-engine@5.41.0
  - @memberjunction/esignature@5.41.0
  - @memberjunction/geo-core@5.41.0
  - @memberjunction/ai-betty-bot@5.41.0
  - @memberjunction/lists-base@5.41.0
  - @memberjunction/export-engine@5.41.0
  - @memberjunction/global@5.41.0
  - @memberjunction/sql-dialect@5.41.0

## 5.40.2

### Patch Changes

- Updated dependencies [da2ee38]
  - @memberjunction/core-entities-server@5.40.2
  - @memberjunction/ai-agents@5.40.2
  - @memberjunction/sqlserver-dataprovider@5.40.2
  - @memberjunction/ai-agent-manager@5.40.2
  - @memberjunction/external-change-detection@5.40.2
  - @memberjunction/ai-engine-base@5.40.2
  - @memberjunction/clustering-engine@5.40.2
  - @memberjunction/ai@5.40.2
  - @memberjunction/ai-core-plus@5.40.2
  - @memberjunction/aiengine@5.40.2
  - @memberjunction/ai-mcp-client@5.40.2
  - @memberjunction/ai-prompts@5.40.2
  - @memberjunction/ai-betty-bot@5.40.2
  - @memberjunction/ai-vector-sync@5.40.2
  - @memberjunction/actions-base@5.40.2
  - @memberjunction/code-execution@5.40.2
  - @memberjunction/actions@5.40.2
  - @memberjunction/communication-types@5.40.2
  - @memberjunction/communication-engine@5.40.2
  - @memberjunction/content-autotagging@5.40.2
  - @memberjunction/generic-database-provider@5.40.2
  - @memberjunction/integration-engine@5.40.2
  - @memberjunction/interactive-component-types@5.40.2
  - @memberjunction/lists-base@5.40.2
  - @memberjunction/lists@5.40.2
  - @memberjunction/core@5.40.2
  - @memberjunction/core-entities@5.40.2
  - @memberjunction/export-engine@5.40.2
  - @memberjunction/global@5.40.2
  - @memberjunction/storage@5.40.2
  - @memberjunction/react-linter@5.40.2
  - @memberjunction/sql-dialect@5.40.2
  - @memberjunction/search-engine@5.40.2
  - @memberjunction/esignature@5.40.2
  - @memberjunction/geo-core@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/ai-agent-manager@5.40.1
  - @memberjunction/ai-agents@5.40.1
  - @memberjunction/ai-engine-base@5.40.1
  - @memberjunction/clustering-engine@5.40.1
  - @memberjunction/ai-core-plus@5.40.1
  - @memberjunction/aiengine@5.40.1
  - @memberjunction/ai-mcp-client@5.40.1
  - @memberjunction/ai-prompts@5.40.1
  - @memberjunction/ai-vector-sync@5.40.1
  - @memberjunction/actions-base@5.40.1
  - @memberjunction/code-execution@5.40.1
  - @memberjunction/actions@5.40.1
  - @memberjunction/communication-types@5.40.1
  - @memberjunction/communication-engine@5.40.1
  - @memberjunction/content-autotagging@5.40.1
  - @memberjunction/external-change-detection@5.40.1
  - @memberjunction/generic-database-provider@5.40.1
  - @memberjunction/integration-engine@5.40.1
  - @memberjunction/interactive-component-types@5.40.1
  - @memberjunction/lists@5.40.1
  - @memberjunction/core-entities@5.40.1
  - @memberjunction/core-entities-server@5.40.1
  - @memberjunction/storage@5.40.1
  - @memberjunction/react-linter@5.40.1
  - @memberjunction/sqlserver-dataprovider@5.40.1
  - @memberjunction/search-engine@5.40.1
  - @memberjunction/esignature@5.40.1
  - @memberjunction/geo-core@5.40.1
  - @memberjunction/ai@5.40.1
  - @memberjunction/ai-betty-bot@5.40.1
  - @memberjunction/lists-base@5.40.1
  - @memberjunction/export-engine@5.40.1
  - @memberjunction/global@5.40.1
  - @memberjunction/sql-dialect@5.40.1

## 5.40.0

### Minor Changes

- 253a188: Knowledge Hub Classify redesign
  - **Clustering**: new `@memberjunction/clustering-engine` (framework-agnostic fetch → cluster → reduce → LLM-name pipeline), a "Run Cluster Analysis" action, a `RunClusterAnalysis` GraphQL resolver, a `GraphQLClusterClient` transport, and the Angular `ClusteringService` thinned to delegate to the server.
  - **View-type plug-in architecture (entity viewer)**: `ViewType` registry + `ViewTypeEngine` + `IViewTypeDescriptor`/`IViewRenderer`/`IViewPropSheet` contracts in `ng-entity-viewer`, with Grid/Cards/Timeline/Map descriptors. The host now **dynamic-mounts** any registered plug-in view type (via `ViewContainerRef`) with zero host changes, and the switcher shows the active type's icon + label, collapsing from an icon strip to a dropdown as the list grows. **Cluster view type** added in `@memberjunction/ng-clustering` (descriptor + `IViewRenderer` wrapper over the scatter + `IViewPropSheet` + an Entity-Document availability engine) — available on any entity with vectors, reusing the same `ClusteringService`. The active view type persists to `UserView.ViewTypeID` (new source of truth; backfilled from the legacy `DisplayState.defaultMode`) and per-view-type config to `UserView.DisplayState.viewTypeConfigs` (new typed `IViewTypeConfigEntry`). `ViewType.Icon` is now `ExtendedType='Icon'` for the admin icon picker. See `packages/Angular/Generic/entity-viewer/VIEW_TYPE_PLUGINS.md`.
  - **Classify UX**: per-tab scroll fix, Refresh buttons, meaningful content-item display names, loading states, `BaseEntityEvent` reactivity, and load-more pagination.
  - **Audit & analytics**: direct tag→prompt-run lineage (`AIPromptRunID` + `Reasoning` on Content Item Tags), `ClassifyAnalyticsEngine`, reusable item grid + drilldown, and an Overview analytics section.
  - **Setup & onboarding**: contextual prompt injection (org/content-type/source aggregation), `generateSeedTaxonomy` (clustering-backed) + resolver, source-form domain-context UI, org-context editor, inline Entity Document creation, seed-taxonomy review, and a guided setup wizard.
  - **Visualize surface**: Knowledge Hub "Clusters" tab generalized to a "Visualize" host with Clusters / Tag Cloud modes, a `TagCloudEngine`, and a shared record drilldown.
  - **Foundations**: `ApplicationSettingEngine` (global + app-scoped settings), and the `tag-engine` → `tag-engine-base` split so browser code no longer pulls server-only AI dependencies.
  - **Fix**: stop server-only packages (`templates` → `aiengine`/`ai-provider-bundle`, storage, vector-DB and LLM provider SDKs) from leaking into the browser class-registration manifest, which previously broke the MJExplorer cold build. Added CLAUDE.md guardrails to the Bootstrap and BootstrapLite packages.

### Patch Changes

- Updated dependencies [804f9f6]
- Updated dependencies [73bb233]
- Updated dependencies [f2cca15]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
- Updated dependencies [b2e1937]
- Updated dependencies [9ddea03]
- Updated dependencies [6ea4de7]
  - @memberjunction/core@5.40.0
  - @memberjunction/core-entities@5.40.0
  - @memberjunction/generic-database-provider@5.40.0
  - @memberjunction/sqlserver-dataprovider@5.40.0
  - @memberjunction/ai-agents@5.40.0
  - @memberjunction/clustering-engine@5.40.0
  - @memberjunction/content-autotagging@5.40.0
  - @memberjunction/esignature@5.40.0
  - @memberjunction/ai-agent-manager@5.40.0
  - @memberjunction/ai-engine-base@5.40.0
  - @memberjunction/ai-core-plus@5.40.0
  - @memberjunction/aiengine@5.40.0
  - @memberjunction/ai-mcp-client@5.40.0
  - @memberjunction/ai-prompts@5.40.0
  - @memberjunction/ai-vector-sync@5.40.0
  - @memberjunction/actions-base@5.40.0
  - @memberjunction/code-execution@5.40.0
  - @memberjunction/actions@5.40.0
  - @memberjunction/communication-types@5.40.0
  - @memberjunction/communication-engine@5.40.0
  - @memberjunction/external-change-detection@5.40.0
  - @memberjunction/integration-engine@5.40.0
  - @memberjunction/interactive-component-types@5.40.0
  - @memberjunction/lists@5.40.0
  - @memberjunction/core-entities-server@5.40.0
  - @memberjunction/storage@5.40.0
  - @memberjunction/react-linter@5.40.0
  - @memberjunction/search-engine@5.40.0
  - @memberjunction/geo-core@5.40.0
  - @memberjunction/ai@5.40.0
  - @memberjunction/ai-betty-bot@5.40.0
  - @memberjunction/lists-base@5.40.0
  - @memberjunction/export-engine@5.40.0
  - @memberjunction/global@5.40.0
  - @memberjunction/sql-dialect@5.40.0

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
- Updated dependencies [3d4510c]
- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [7dfacc7]
- Updated dependencies [a1e2776]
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
- Updated dependencies [315ff4d]
- Updated dependencies [a101a34]
  - @memberjunction/actions@5.39.0
  - @memberjunction/ai-agents@5.39.0
  - @memberjunction/core@5.39.0
  - @memberjunction/ai-vector-sync@5.39.0
  - @memberjunction/sqlserver-dataprovider@5.39.0
  - @memberjunction/search-engine@5.39.0
  - @memberjunction/integration-engine@5.39.0
  - @memberjunction/generic-database-provider@5.39.0
  - @memberjunction/ai-core-plus@5.39.0
  - @memberjunction/core-entities@5.39.0
  - @memberjunction/core-entities-server@5.39.0
  - @memberjunction/ai-prompts@5.39.0
  - @memberjunction/global@5.39.0
  - @memberjunction/ai@5.39.0
  - @memberjunction/ai-engine-base@5.39.0
  - @memberjunction/react-linter@5.39.0
  - @memberjunction/ai-agent-manager@5.39.0
  - @memberjunction/aiengine@5.39.0
  - @memberjunction/ai-mcp-client@5.39.0
  - @memberjunction/actions-base@5.39.0
  - @memberjunction/code-execution@5.39.0
  - @memberjunction/communication-types@5.39.0
  - @memberjunction/communication-engine@5.39.0
  - @memberjunction/content-autotagging@5.39.0
  - @memberjunction/external-change-detection@5.39.0
  - @memberjunction/interactive-component-types@5.39.0
  - @memberjunction/lists@5.39.0
  - @memberjunction/storage@5.39.0
  - @memberjunction/geo-core@5.39.0
  - @memberjunction/ai-betty-bot@5.39.0
  - @memberjunction/lists-base@5.39.0
  - @memberjunction/export-engine@5.39.0
  - @memberjunction/sql-dialect@5.39.0

## 5.38.0

### Minor Changes

- 918d663: Interactive Forms — runtime authoring loop is now closed end-to-end.

  **Versioning lifecycle (server-side actions).** The single `Create Interactive Form` action has been split into a versioning-aware family:
  - `Create Interactive Form` — net-new only; returns `ALREADY_EXISTS` if the user already has an Active override for the entity.
  - `Modify Interactive Form` — branches on the pointed-to Component's status: Pending → modify the row in place (no version proliferation during chat refinement); Active → insert a new Component v(N+1) with `Status='Pending'` and a sibling Pending Override, leaving the live form untouched.
  - `Activate Interactive Form Version` — flips a Pending override to Active and atomically demotes the prior Active to Inactive.
  - `Revert Interactive Form` — re-points an Active override at an older Component in the same Name lineage. Pure UPDATE; old rows preserved.
  - `Get Active Form For Entity` — read-only; returns the resolved override + the full applicable-variants list.
  - `Get Default Form Scaffold For Entity` — new read-only action that produces a working `ComponentSpec` mirroring the CodeGen Angular default layout. Replaces "write JSX from scratch" as the agent's baseline.

  **Form-aware artifact viewer.** When a component artifact's spec declares `componentRole: 'form'`, the viewer auto-loads a Top-1 record from the declared entity, mounts via `<mj-interactive-form>` (with `componentSpec` + `record` now `@Input()`s), and exposes a search-as-you-type record picker plus an **Apply to my form** action. Falls back to a synthetic `NewRecord()` when the entity has no rows yet.

  **Variant switcher.** `FormResolverService` now returns the full applicable-variants list alongside the resolved override. `<mj-record-form-container>` renders a compact "Form: \<name\> ▾" picker between the toolbar and the form body when more than one variant applies; selection is persisted per-user per-entity in localStorage.

  **Cockpit reshape.** Form Builder dashboard is no longer canvas-first: 4-pane layout with a forms list + versions rail on the left, a Preview/Code/Layout tabbed center, and a Form Builder AI pane on the right. Both side rails collapse to a strip with state persisted in localStorage.

  **Shared fixture.** `buildFixtureFormHostProps` promoted from Component Studio to `@memberjunction/interactive-component-types/forms` so the artifact viewer and Studio share one implementation.

  **Migration.** `EntityFormOverride.Notes` column (NVARCHAR(MAX), nullable) for human commentary on overrides. Validator audited against the CHECK constraint — no patch required.

  **Agent prompt.** `form-builder.template.md` rewritten around the new action toolbox; teaches the agent to call `Get Active Form For Entity` first and branch between Create / Modify (new-version) / Modify (in-place). Sage's prompt gets a one-line routing rule to delegate form requests to Form Builder.

### Patch Changes

- Updated dependencies [6b6c321]
- Updated dependencies [4ee0b06]
- Updated dependencies [30f598d]
- Updated dependencies [748b2e7]
- Updated dependencies [ce7d2f5]
- Updated dependencies [b2ad244]
- Updated dependencies [275afda]
- Updated dependencies [d285996]
- Updated dependencies [8bd97f3]
- Updated dependencies [6a3ac36]
- Updated dependencies [918d663]
- Updated dependencies [c0b40c0]
- Updated dependencies [b2e6782]
- Updated dependencies [d5a51b3]
- Updated dependencies [3d739a3]
- Updated dependencies [ebb0e3d]
  - @memberjunction/ai-agents@5.38.0
  - @memberjunction/ai-core-plus@5.38.0
  - @memberjunction/aiengine@5.38.0
  - @memberjunction/core@5.38.0
  - @memberjunction/content-autotagging@5.38.0
  - @memberjunction/core-entities@5.38.0
  - @memberjunction/global@5.38.0
  - @memberjunction/interactive-component-types@5.38.0
  - @memberjunction/generic-database-provider@5.38.0
  - @memberjunction/search-engine@5.38.0
  - @memberjunction/sql-dialect@5.38.0
  - @memberjunction/core-entities-server@5.38.0
  - @memberjunction/sqlserver-dataprovider@5.38.0
  - @memberjunction/ai-agent-manager@5.38.0
  - @memberjunction/ai-engine-base@5.38.0
  - @memberjunction/ai-prompts@5.38.0
  - @memberjunction/ai-vector-sync@5.38.0
  - @memberjunction/ai-mcp-client@5.38.0
  - @memberjunction/actions-base@5.38.0
  - @memberjunction/code-execution@5.38.0
  - @memberjunction/actions@5.38.0
  - @memberjunction/communication-types@5.38.0
  - @memberjunction/communication-engine@5.38.0
  - @memberjunction/external-change-detection@5.38.0
  - @memberjunction/integration-engine@5.38.0
  - @memberjunction/lists@5.38.0
  - @memberjunction/storage@5.38.0
  - @memberjunction/react-linter@5.38.0
  - @memberjunction/geo-core@5.38.0
  - @memberjunction/ai@5.38.0
  - @memberjunction/ai-betty-bot@5.38.0
  - @memberjunction/lists-base@5.38.0
  - @memberjunction/export-engine@5.38.0

## 5.37.0

### Patch Changes

- e32f21f: Route `RunAdhocQueryAction.ensureRowLimit` through `QueryPagingEngine.WrapWithMaxRows` instead of the regex it had been using. The prior regex produced invalid T-SQL for `SELECT DISTINCT …` inputs (injecting `TOP N` between `SELECT` and `DISTINCT`, but T-SQL requires `SELECT DISTINCT TOP N`), silently dropped the cap on `WITH`/CTE-headed inputs, and only capped the first branch of `UNION`/`INTERSECT`/`EXCEPT` queries. The agent's "Run Ad-hoc Query" tool routinely emits DISTINCT and was getting stuck in retry loops because every SQL it generated got mangled. Delegating to the AST-based path picks up the full DISTINCT / set-op / CTE / TOP-PERCENT / WITH-TIES handling already in place for saved queries via `RenderPipeline`, plus the hard-ceiling enforcement added on this branch.
- Updated dependencies [22b775f]
- Updated dependencies [1af94d0]
- Updated dependencies [4f15f31]
- Updated dependencies [f5531e0]
  - @memberjunction/ai-core-plus@5.37.0
  - @memberjunction/actions@5.37.0
  - @memberjunction/core@5.37.0
  - @memberjunction/core-entities@5.37.0
  - @memberjunction/generic-database-provider@5.37.0
  - @memberjunction/ai-agent-manager@5.37.0
  - @memberjunction/ai-agents@5.37.0
  - @memberjunction/ai-engine-base@5.37.0
  - @memberjunction/aiengine@5.37.0
  - @memberjunction/ai-prompts@5.37.0
  - @memberjunction/ai-vector-sync@5.37.0
  - @memberjunction/content-autotagging@5.37.0
  - @memberjunction/core-entities-server@5.37.0
  - @memberjunction/sqlserver-dataprovider@5.37.0
  - @memberjunction/ai-mcp-client@5.37.0
  - @memberjunction/actions-base@5.37.0
  - @memberjunction/code-execution@5.37.0
  - @memberjunction/communication-types@5.37.0
  - @memberjunction/communication-engine@5.37.0
  - @memberjunction/external-change-detection@5.37.0
  - @memberjunction/integration-engine@5.37.0
  - @memberjunction/lists@5.37.0
  - @memberjunction/storage@5.37.0
  - @memberjunction/search-engine@5.37.0
  - @memberjunction/geo-core@5.37.0
  - @memberjunction/ai@5.37.0
  - @memberjunction/ai-betty-bot@5.37.0
  - @memberjunction/lists-base@5.37.0
  - @memberjunction/export-engine@5.37.0
  - @memberjunction/global@5.37.0
  - @memberjunction/sql-dialect@5.37.0

## 5.36.0

### Patch Changes

- 91036ee: Refreshable, shareable, taggable Lists with an agent-callable Actions surface.
  - New `@memberjunction/lists` core: ListOperations (delta + drop-guard + materialize/refresh/set-op), ListSharing, AudienceResolver.
  - `MJ: Lists` lineage fields (SourceViewID, SourceFilterSnapshot, LastRefreshedAt, RefreshMode, UseSnapshot) wired into Refresh-from-source.
  - GraphQL: ListOperationsResolver + GraphQLListsClient. New `SendToAudience` in communication-engine.
  - 12 new Actions covering materialize / refresh / share / invite / move / compose / resolve-audience / send-to-audience.
  - UI: Save-as-List, mixed list+view operands, compose-into-target, Shared With Me tab, invitations + audit-log dialogs, viewer-perspective gating, bulk Move/Copy with delta-confirm, tag chips + filter, list-stats sidebar, audience picker, Communications New Message page, Excel/CSV/JSON column-picker export.

- Updated dependencies [91036ee]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/lists@5.36.0
  - @memberjunction/lists-base@5.36.0
  - @memberjunction/communication-engine@5.36.0
  - @memberjunction/core-entities@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/ai-agent-manager@5.36.0
  - @memberjunction/ai-agents@5.36.0
  - @memberjunction/ai-engine-base@5.36.0
  - @memberjunction/ai-core-plus@5.36.0
  - @memberjunction/aiengine@5.36.0
  - @memberjunction/ai-mcp-client@5.36.0
  - @memberjunction/ai-prompts@5.36.0
  - @memberjunction/ai-vector-sync@5.36.0
  - @memberjunction/actions-base@5.36.0
  - @memberjunction/actions@5.36.0
  - @memberjunction/communication-types@5.36.0
  - @memberjunction/content-autotagging@5.36.0
  - @memberjunction/external-change-detection@5.36.0
  - @memberjunction/generic-database-provider@5.36.0
  - @memberjunction/integration-engine@5.36.0
  - @memberjunction/core-entities-server@5.36.0
  - @memberjunction/storage@5.36.0
  - @memberjunction/sqlserver-dataprovider@5.36.0
  - @memberjunction/search-engine@5.36.0
  - @memberjunction/geo-core@5.36.0
  - @memberjunction/code-execution@5.36.0
  - @memberjunction/ai@5.36.0
  - @memberjunction/ai-betty-bot@5.36.0
  - @memberjunction/export-engine@5.36.0
  - @memberjunction/global@5.36.0
  - @memberjunction/sql-dialect@5.36.0

## 5.35.0

### Patch Changes

- c1f1cad: Add pluggable geocoding provider abstraction with Google, Geocod.io, and HERE implementations (expands GeoCodeSource enum and adds provider registry). Polish the Home dashboard pin empty state with a dismissible "Don't show this again" preference persisted via UserInfoEngine, and speed up the Add Pin panel by reading from cached DashboardEngine, UserViewEngine, QueryEngine, and ActionEngineBase singletons instead of firing fresh RunViews on every open, with background pre-warm on home load.
- Updated dependencies [6fa8e13]
- Updated dependencies [31f2a7f]
- Updated dependencies [c1f1cad]
- Updated dependencies [6f083dd]
- Updated dependencies [32c4a02]
- Updated dependencies [7332992]
- Updated dependencies [9580189]
- Updated dependencies [e9d4b1c]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
- Updated dependencies [ac4b9a5]
  - @memberjunction/core@5.35.0
  - @memberjunction/core-entities@5.35.0
  - @memberjunction/geo-core@5.35.0
  - @memberjunction/generic-database-provider@5.35.0
  - @memberjunction/ai-agents@5.35.0
  - @memberjunction/ai-core-plus@5.35.0
  - @memberjunction/ai-prompts@5.35.0
  - @memberjunction/core-entities-server@5.35.0
  - @memberjunction/ai-vector-sync@5.35.0
  - @memberjunction/sqlserver-dataprovider@5.35.0
  - @memberjunction/global@5.35.0
  - @memberjunction/ai-agent-manager@5.35.0
  - @memberjunction/ai-engine-base@5.35.0
  - @memberjunction/aiengine@5.35.0
  - @memberjunction/ai-mcp-client@5.35.0
  - @memberjunction/actions-base@5.35.0
  - @memberjunction/code-execution@5.35.0
  - @memberjunction/actions@5.35.0
  - @memberjunction/communication-types@5.35.0
  - @memberjunction/communication-engine@5.35.0
  - @memberjunction/content-autotagging@5.35.0
  - @memberjunction/external-change-detection@5.35.0
  - @memberjunction/integration-engine@5.35.0
  - @memberjunction/storage@5.35.0
  - @memberjunction/search-engine@5.35.0
  - @memberjunction/ai@5.35.0
  - @memberjunction/ai-betty-bot@5.35.0
  - @memberjunction/export-engine@5.35.0
  - @memberjunction/sql-dialect@5.35.0

## 5.34.1

### Patch Changes

- Updated dependencies [3a35358]
- Updated dependencies [5abf790]
  - @memberjunction/core@5.34.1
  - @memberjunction/generic-database-provider@5.34.1
  - @memberjunction/ai-agents@5.34.1
  - @memberjunction/ai-core-plus@5.34.1
  - @memberjunction/ai-agent-manager@5.34.1
  - @memberjunction/ai-engine-base@5.34.1
  - @memberjunction/aiengine@5.34.1
  - @memberjunction/ai-mcp-client@5.34.1
  - @memberjunction/ai-prompts@5.34.1
  - @memberjunction/ai-vector-sync@5.34.1
  - @memberjunction/actions-base@5.34.1
  - @memberjunction/code-execution@5.34.1
  - @memberjunction/actions@5.34.1
  - @memberjunction/communication-types@5.34.1
  - @memberjunction/communication-engine@5.34.1
  - @memberjunction/content-autotagging@5.34.1
  - @memberjunction/external-change-detection@5.34.1
  - @memberjunction/integration-engine@5.34.1
  - @memberjunction/core-entities@5.34.1
  - @memberjunction/core-entities-server@5.34.1
  - @memberjunction/storage@5.34.1
  - @memberjunction/sqlserver-dataprovider@5.34.1
  - @memberjunction/search-engine@5.34.1
  - @memberjunction/geo-core@5.34.1
  - @memberjunction/ai@5.34.1
  - @memberjunction/ai-betty-bot@5.34.1
  - @memberjunction/export-engine@5.34.1
  - @memberjunction/global@5.34.1
  - @memberjunction/sql-dialect@5.34.1

## 5.34.0

### Minor Changes

- 7ccaf70: Thread per-call multi-tenant `SearchContext` through the `__Scoped_Search` action. Two new optional inputs — `PrimaryScopeRecordID` (string UUID) and `SecondaryScopes` (JSON object of dimension-name → value) — get assembled into a `SearchContext` and passed to `SearchEngine.Search()`. The engine renders them into the scope's Nunjucks `MetadataFilter` / `ExtraFilter` / `UserSearchString` / `FolderPath` at search time, so a single `MJ: Search Scope` definition can serve many tenants without per-tenant scope clones. `SecondaryScopes` values are validated against `string | number | boolean | string[]` — incompatible entries are dropped with a log rather than failing the call. Guide and class-level JSDoc updated.
- ae5cfbd: Search Scopes & RAG+ — multi-phase ship

  A bundled feature release across the search pipeline (Phases 2A–6 of
  the Search Scopes & RAG+ initiative). Highlights:

  **SearchEngine pipeline**
  - New `SimpleVectorDatabase` in-process driver — points
    `VectorDBBase` at any entity column with an `EmbeddingVector`
    field. Suitable for dev / agent-memory / small-medium corpora.
    Constructor accepts an empty/missing API key (in-process driver
    has no remote auth target).
  - `VectorDBBase.QueryIndex(params, contextUser?)` — `contextUser`
    is now a proper second parameter instead of being smuggled
    through `filter.__contextUser`. Pinecone/Qdrant/pgvector ignore
    it (they auth via API key); in-process drivers use it for
    RunView's server-side RLS guard. Method-level pattern matches
    MJ's `RunView(params, contextUser)` and `GetEntityObject(name,
contextUser)` conventions.
  - `SearchFusion` — multi-provider score evidence is now preserved
    through RRF. Previously the second provider's `ScoreBreakdown`
    contribution was silently dropped when the same RecordID
    appeared in two provider lists, causing the merged item to
    rank below single-provider hits. Records that match in
    Vector + Entity now carry both contributions and rank
    correctly.
  - Defensive sanitation in `Fuse()` — items with non-finite Score
    (NaN, Infinity), empty/non-string RecordID, or null payloads are
    filtered before fusion. Closes a class of failure modes from
    misbehaving 3rd-party providers.
  - Tier-1 input edge cases hardened — null/undefined/non-string
    Query no longer TypeErrors, surfaces a clean Failure result.
    `EntitySearchProvider` now strips SQL LIKE wildcards (`%`, `_`,
    `[`, `]`) from user input — `Query="%"` no longer matches every
    row through the LIKE-injection vector.
  - Streaming search — `SearchEngine.streamSearch()` v2 emits
    provider events as soon as each provider promise settles
    (concurrent emission), not in registration order.

  **Permission gate (Phase 2A)**
  - `SearchScopePermissionResolver` enforces a 6-step decision tree:
    AgentNone → AgentAssignedNotListed → DirectGrant → RoleGrant →
    AgentUnscopedAll → NoGrant.
  - `AIAgent.SearchScopeAccess` enum (`'None' | 'All' | 'Assigned'`)
    controls agent-side fallback when no per-user/per-role grant
    applies. `BypassCache` propagates through the dedup-linger cache
    so freshly-revoked grants take effect immediately.
  - New tests + agent scenarios cover all 13 permission-matrix cells
    (PM-01..PM-13).

  **Reranker catalog (Phase 2D)**
  - 4 reranker drivers — Cohere, Voyage, OpenAI judge, BGE local —
    all with `@RegisterClass(BaseReRanker, ...)`. Per-search
    `RerankerBudgetGuard` caps API spend; `EstimateCostCents` and
    `CostReporter` per driver. Graceful degradation when the
    upstream SDK rejects/times out/returns malformed responses.

  **Observability (Phase 3)**
  - `MJSearchExecutionLog` — every `Search()` invocation writes one
    row with Status / ResultCount / TotalDurationMs / RerankerCostCents
    / ProvidersJSON (per-source hit counts) / AIAgentID attribution.
    Forbidden gate decisions log `Status='Forbidden'` rows.
  - Knowledge Hub Config dashboard subtab visualizes the log:
    hit-rate, p50/p95 latency, top failure reasons, top users, total
    reranker cost.

  **External providers (Phase 5)**
  - 4 search providers — Elasticsearch, Typesense, Azure AI Search,
    OpenSearch — all with `@RegisterClass(BaseSearchProvider, ...)`.
  - New `AvailableSearchProviders` GraphQL query exposes the
    `BaseSearchProvider.GetAvailableProviders()` runtime catalog to
    the SearchScope form's provider dropdown (P5.5).

  **Angular / UI**
  - Custom `MJSearchScopeFormComponentExtended` (P2D.7 / P4) — fusion
    weights sliders, reranker dropdown, live-preview panel, A/B
    Kendall-tau similarity, CSV export of last 500 invocations.
  - Custom `MJSearchScopeProviderFormComponentExtended` (P5.5) —
    provider dropdown sourced from `MJ: Search Providers` rows,
    annotated with whether each provider's DriverClass is currently
    registered with the server's ClassFactory.
  - Streaming search consumer in `SearchService.StreamSearch()` —
    Angular Observable surface for the `StreamScopedSearch`
    mutation + `SearchStreamEvents` subscription.

  **Migration**
  - `V202605081416__v5.34.x__Search_Scopes_And_RAG_Plus.sql` —
    consolidated. Contains six DDL sections (Phase 1 baseline,
    `SearchScopePermission`, `SearchScope.RerankerBudgetCents`,
    `SearchExecutionLog`, `SearchScopeTestQuery`, unique-constraint
    fix) followed by five CodeGen runs that regenerate the entity
    metadata, sprocs, views, and permission grants for all of the
    above.

  **Test suite**
  - 17 end-to-end agent scenarios (s01–s17) under `agent-scenarios/`,
    driving real LLM tool-calls (Sage agent) against the SearchEngine
    - multi-provider RRF + reranker pipeline. 95 assertions; all PASS.
  - `@memberjunction/search-engine` vitest: 237 unit tests across 21
    files, all PASS. Covers fusion, providers (real + external),
    rerankers, scope template renderer, parent-ID metadata,
    streaming, permission resolver, edge cases, mid-flight failures.

  **Documentation**
  - `guides/SEARCH_SCOPES_AND_RAG_GUIDE.md` — comprehensive guide
    covering scope creation, agent integration, permission resolution,
    multi-scope fusion, reranker catalog, observability, external
    providers, how-to templates for adding a new provider /
    reranker / artifact tool library / vector index over an
    embedded entity column. Documents the embedding-regeneration
    contract for ops.

  See `RAG_plan.md` for the full multi-phase plan and `plans/
search-scopes-rag-plus/what-we-built.md` for the customer-facing
  summary.

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- cfffb6d: Add keyset (seek) pagination to `RunView` via the new `RunViewParams.AfterKey: CompositeKey` field. Iterating large entities (background jobs, scheduled actions, bulk processing) now stays O(log N) per page regardless of depth — `StartRow`-based OFFSET pagination is unchanged and remains the right choice for UI grids.

  **Framework changes**
  - New `RunViewParams.AfterKey: CompositeKey` accepted by all RunView entry points (TS, GraphQL, REST flows that go through RunView).
  - New exported error class `AfterKeyNotSupportedError` (with `Reason` codes `CompositePK | UnsupportedPKType | IncompatibleOrderBy | StartRowConflict | AfterKeyShape`).
  - New exported helper `IsKeysetPaginationOrderableType(sqlType)` and constant `KEYSET_PAGINATION_ORDERABLE_PK_TYPES`.
  - Keyset queries bypass server cache (read + write) automatically — they're inherently single-use so caching is pure overhead.
  - v1 constraint: single-column PK only. Composite-PK entities throw `AfterKeyNotSupportedError` with `Reason: 'CompositePK'`.

  **Migrated callers (now use keyset by default when entity has a single-column PK)**
  - `ScheduledGeocodingAction` (`processMissingForEntity`) — falls back to OFFSET on composite-PK entities.
  - `VectorBase.PageRecordsByEntityID` + `EntityVectorSyncer.startDataPaging` — auto-promotes to keyset when possible. New helper `VectorBase.CanUseKeysetPagination()`. New optional `PageRecordsParams.AfterKey`.

  **Metadata**
  - `Geocoding Maintenance` scheduled job cron updated to weekly (Saturdays 2 AM UTC); description reworded to not hard-code a cadence. Administrators can adjust the `CronExpression` as needed.

  **Documentation**
  - New guide: `guides/KEYSET_PAGINATION_GUIDE.md`.
  - `CLAUDE.md` performance section updated.

  **Out of scope for v1**
  - `ExternalChangeDetection.ChangeDetector` uses `RunQuery` (saved queries with arbitrary SQL), which the framework can't safely rewrite. Stays on OFFSET; tracked as a follow-up.

  **Backwards compatibility**
  - Fully additive. Existing callers that don't pass `AfterKey` are unaffected.

- Updated dependencies [4b8d9ed]
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [0caffca]
- Updated dependencies [cfffb6d]
- Updated dependencies [e999e0d]
- Updated dependencies [389d356]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [8dad9c5]
- Updated dependencies [72cb92e]
  - @memberjunction/core-entities-server@5.34.0
  - @memberjunction/ai-agent-manager@5.34.0
  - @memberjunction/ai-agents@5.34.0
  - @memberjunction/ai-engine-base@5.34.0
  - @memberjunction/ai-core-plus@5.34.0
  - @memberjunction/aiengine@5.34.0
  - @memberjunction/ai-mcp-client@5.34.0
  - @memberjunction/ai-prompts@5.34.0
  - @memberjunction/ai-betty-bot@5.34.0
  - @memberjunction/ai-vector-sync@5.34.0
  - @memberjunction/actions-base@5.34.0
  - @memberjunction/code-execution@5.34.0
  - @memberjunction/actions@5.34.0
  - @memberjunction/communication-types@5.34.0
  - @memberjunction/communication-engine@5.34.0
  - @memberjunction/content-autotagging@5.34.0
  - @memberjunction/external-change-detection@5.34.0
  - @memberjunction/generic-database-provider@5.34.0
  - @memberjunction/integration-engine@5.34.0
  - @memberjunction/export-engine@5.34.0
  - @memberjunction/storage@5.34.0
  - @memberjunction/sql-dialect@5.34.0
  - @memberjunction/sqlserver-dataprovider@5.34.0
  - @memberjunction/search-engine@5.34.0
  - @memberjunction/geo-core@5.34.0
  - @memberjunction/core@5.34.0
  - @memberjunction/core-entities@5.34.0
  - @memberjunction/global@5.34.0
  - @memberjunction/ai@5.34.0

## 5.33.0

### Patch Changes

- 312fcee: Fix two runtime SQL paths that referenced an entity's `BaseTable` directly, which fails under tightened DB grants (the runtime app user has SELECT only on BaseViews and EXECUTE on CRUD sprocs). Both paths now read from `BaseView` and route their identifier, string-literal, and bounded-string-cast generation through `SQLDialect` so the same code produces correct SQL on SQL Server, PostgreSQL, and any future supported platform.

  Adds three new helpers to `SQLDialect`: `QuoteStringLiteral` (concrete, both dialects share `''`-doubling escape), `QuoteColumnAlias` (abstract — bare on SQL Server, double-quoted on PG to preserve case), and `CastToBoundedString` (concrete, composed from existing `ResolveAbstractType` so it emits `NVARCHAR(450)` on SQL Server and `VARCHAR(450)` on PG).

  Refactored sites: `ScheduledGeocodingAction` orphan-cleanup `NOT EXISTS` filter, and `BuildChildDiscoverySQL` (IS-A subtype probe) on both `SQLServerDataProvider` and `PostgreSQLDataProvider` — the latter two also fix the runtime-failing `FROM [schema].[BaseTable]` shape that fired on every IS-A entity load and on the `FindISAChildEntity` GraphQL resolver.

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
  - @memberjunction/sql-dialect@5.33.0
  - @memberjunction/global@5.33.0
  - @memberjunction/core-entities-server@5.33.0
  - @memberjunction/sqlserver-dataprovider@5.33.0
  - @memberjunction/search-engine@5.33.0
  - @memberjunction/ai-prompts@5.33.0
  - @memberjunction/ai-agent-manager@5.33.0
  - @memberjunction/ai-agents@5.33.0
  - @memberjunction/ai-engine-base@5.33.0
  - @memberjunction/ai-core-plus@5.33.0
  - @memberjunction/aiengine@5.33.0
  - @memberjunction/ai-mcp-client@5.33.0
  - @memberjunction/ai-vector-sync@5.33.0
  - @memberjunction/actions-base@5.33.0
  - @memberjunction/code-execution@5.33.0
  - @memberjunction/actions@5.33.0
  - @memberjunction/communication-types@5.33.0
  - @memberjunction/communication-engine@5.33.0
  - @memberjunction/content-autotagging@5.33.0
  - @memberjunction/external-change-detection@5.33.0
  - @memberjunction/integration-engine@5.33.0
  - @memberjunction/core-entities@5.33.0
  - @memberjunction/storage@5.33.0
  - @memberjunction/geo-core@5.33.0
  - @memberjunction/ai@5.33.0
  - @memberjunction/ai-betty-bot@5.33.0
  - @memberjunction/export-engine@5.33.0

## 5.32.0

### Patch Changes

- a7e8b3b: fix(geo): prevent OOM crash loops in ScheduledGeocodingAction by paginating RunView calls (500 records/page), replacing N+1 per-record SQL queries with a bulk Map lookup, adding a safety MaxTotal default of 50,000, and fixing a race condition in CreateGeoCodeRow on concurrent batch inserts
- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
  - @memberjunction/core@5.32.0
  - @memberjunction/geo-core@5.32.0
  - @memberjunction/ai-agent-manager@5.32.0
  - @memberjunction/ai-agents@5.32.0
  - @memberjunction/ai-engine-base@5.32.0
  - @memberjunction/ai-core-plus@5.32.0
  - @memberjunction/aiengine@5.32.0
  - @memberjunction/ai-mcp-client@5.32.0
  - @memberjunction/ai-prompts@5.32.0
  - @memberjunction/ai-vector-sync@5.32.0
  - @memberjunction/actions-base@5.32.0
  - @memberjunction/code-execution@5.32.0
  - @memberjunction/actions@5.32.0
  - @memberjunction/communication-types@5.32.0
  - @memberjunction/communication-engine@5.32.0
  - @memberjunction/content-autotagging@5.32.0
  - @memberjunction/external-change-detection@5.32.0
  - @memberjunction/generic-database-provider@5.32.0
  - @memberjunction/integration-engine@5.32.0
  - @memberjunction/core-entities@5.32.0
  - @memberjunction/core-entities-server@5.32.0
  - @memberjunction/storage@5.32.0
  - @memberjunction/sqlserver-dataprovider@5.32.0
  - @memberjunction/search-engine@5.32.0
  - @memberjunction/ai@5.32.0
  - @memberjunction/ai-betty-bot@5.32.0
  - @memberjunction/export-engine@5.32.0
  - @memberjunction/global@5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- Updated dependencies [fc8b9b8]
- Updated dependencies [cde4d2c]
- Updated dependencies [7ed7a4b]
- Updated dependencies [84494bb]
- Updated dependencies [60e7541]
- Updated dependencies [18be074]
- Updated dependencies [17b8087]
- Updated dependencies [6779c1e]
- Updated dependencies [de34786]
- Updated dependencies [5db36d9]
  - @memberjunction/core-entities@5.31.0
  - @memberjunction/core-entities-server@5.31.0
  - @memberjunction/content-autotagging@5.31.0
  - @memberjunction/ai-agent-manager@5.31.0
  - @memberjunction/ai-agents@5.31.0
  - @memberjunction/ai-engine-base@5.31.0
  - @memberjunction/ai@5.31.0
  - @memberjunction/ai-core-plus@5.31.0
  - @memberjunction/aiengine@5.31.0
  - @memberjunction/ai-mcp-client@5.31.0
  - @memberjunction/ai-prompts@5.31.0
  - @memberjunction/ai-betty-bot@5.31.0
  - @memberjunction/ai-vector-sync@5.31.0
  - @memberjunction/actions-base@5.31.0
  - @memberjunction/code-execution@5.31.0
  - @memberjunction/actions@5.31.0
  - @memberjunction/communication-types@5.31.0
  - @memberjunction/communication-engine@5.31.0
  - @memberjunction/external-change-detection@5.31.0
  - @memberjunction/generic-database-provider@5.31.0
  - @memberjunction/integration-engine@5.31.0
  - @memberjunction/core@5.31.0
  - @memberjunction/export-engine@5.31.0
  - @memberjunction/global@5.31.0
  - @memberjunction/storage@5.31.0
  - @memberjunction/sqlserver-dataprovider@5.31.0
  - @memberjunction/search-engine@5.31.0
  - @memberjunction/geo-core@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ai-agent-manager@5.30.1
- @memberjunction/ai-agents@5.30.1
- @memberjunction/ai-engine-base@5.30.1
- @memberjunction/ai@5.30.1
- @memberjunction/ai-core-plus@5.30.1
- @memberjunction/aiengine@5.30.1
- @memberjunction/ai-mcp-client@5.30.1
- @memberjunction/ai-prompts@5.30.1
- @memberjunction/ai-betty-bot@5.30.1
- @memberjunction/ai-vector-sync@5.30.1
- @memberjunction/actions-base@5.30.1
- @memberjunction/code-execution@5.30.1
- @memberjunction/actions@5.30.1
- @memberjunction/communication-types@5.30.1
- @memberjunction/communication-engine@5.30.1
- @memberjunction/content-autotagging@5.30.1
- @memberjunction/external-change-detection@5.30.1
- @memberjunction/generic-database-provider@5.30.1
- @memberjunction/integration-engine@5.30.1
- @memberjunction/core@5.30.1
- @memberjunction/core-entities@5.30.1
- @memberjunction/core-entities-server@5.30.1
- @memberjunction/export-engine@5.30.1
- @memberjunction/global@5.30.1
- @memberjunction/storage@5.30.1
- @memberjunction/sqlserver-dataprovider@5.30.1
- @memberjunction/search-engine@5.30.1
- @memberjunction/geo-core@5.30.1

## 5.30.0

### Minor Changes

- 4729398: Runtime Actions — Phase 1 complete. Introduces `Action.Type='Runtime'`, a new action type where agents dynamically generate, test, and persist JavaScript actions that execute in MJ's isolated-vm sandbox with a permissioned bridge to metadata, views, queries, entity CRUD, other actions, agents, and AI prompts. Ships the v5.29.x migration (new `RuntimeActionConfiguration`, universal `MaxExecutionTimeMS`, and `CreatedByAgentID` columns on `Action`), the JSONType-authored config interface, the Zod validator with drift detection, the bidirectional IPC bridge in WorkerPool, the full `utilities.*` handler surface, the ActionSmith meta-agent with `Create Runtime Action` / `Test Runtime Action` helpers, Agent Manager wiring, the generic `Execute Agent` action, and Runtime-aware approval UI enhancements. Minor bumps across all touched packages because the schema migration + metadata records are coupled surface changes.

### Patch Changes

- 216ddc3: Wrap sequential Save/Delete looops in atomic transcatoins (TransactionGroup client-side BeginTransaction/Commit/Rollback server-side)
- Updated dependencies [c2c5892]
- Updated dependencies [68bf87f]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [9154ac7]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
- Updated dependencies [216ddc3]
  - @memberjunction/ai-agents@5.30.0
  - @memberjunction/aiengine@5.30.0
  - @memberjunction/core-entities@5.30.0
  - @memberjunction/core-entities-server@5.30.0
  - @memberjunction/core@5.30.0
  - @memberjunction/actions-base@5.30.0
  - @memberjunction/actions@5.30.0
  - @memberjunction/code-execution@5.30.0
  - @memberjunction/ai-core-plus@5.30.0
  - @memberjunction/integration-engine@5.30.0
  - @memberjunction/ai-engine-base@5.30.0
  - @memberjunction/ai-agent-manager@5.30.0
  - @memberjunction/ai-prompts@5.30.0
  - @memberjunction/ai-vector-sync@5.30.0
  - @memberjunction/content-autotagging@5.30.0
  - @memberjunction/generic-database-provider@5.30.0
  - @memberjunction/sqlserver-dataprovider@5.30.0
  - @memberjunction/search-engine@5.30.0
  - @memberjunction/ai-mcp-client@5.30.0
  - @memberjunction/communication-types@5.30.0
  - @memberjunction/communication-engine@5.30.0
  - @memberjunction/external-change-detection@5.30.0
  - @memberjunction/storage@5.30.0
  - @memberjunction/geo-core@5.30.0
  - @memberjunction/ai@5.30.0
  - @memberjunction/ai-betty-bot@5.30.0
  - @memberjunction/export-engine@5.30.0
  - @memberjunction/global@5.30.0

## 5.29.0

### Patch Changes

- Updated dependencies [e02e24e]
- Updated dependencies [7006276]
- Updated dependencies [98bad3a]
  - @memberjunction/core@5.29.0
  - @memberjunction/generic-database-provider@5.29.0
  - @memberjunction/core-entities-server@5.29.0
  - @memberjunction/core-entities@5.29.0
  - @memberjunction/ai-agent-manager@5.29.0
  - @memberjunction/ai-agents@5.29.0
  - @memberjunction/ai-engine-base@5.29.0
  - @memberjunction/ai-core-plus@5.29.0
  - @memberjunction/aiengine@5.29.0
  - @memberjunction/ai-mcp-client@5.29.0
  - @memberjunction/ai-prompts@5.29.0
  - @memberjunction/ai-vector-sync@5.29.0
  - @memberjunction/actions-base@5.29.0
  - @memberjunction/code-execution@5.29.0
  - @memberjunction/actions@5.29.0
  - @memberjunction/communication-types@5.29.0
  - @memberjunction/communication-engine@5.29.0
  - @memberjunction/content-autotagging@5.29.0
  - @memberjunction/external-change-detection@5.29.0
  - @memberjunction/integration-engine@5.29.0
  - @memberjunction/storage@5.29.0
  - @memberjunction/sqlserver-dataprovider@5.29.0
  - @memberjunction/search-engine@5.29.0
  - @memberjunction/geo-core@5.29.0
  - @memberjunction/ai@5.29.0
  - @memberjunction/ai-betty-bot@5.29.0
  - @memberjunction/export-engine@5.29.0
  - @memberjunction/global@5.29.0

## 5.28.0

### Patch Changes

- Updated dependencies [1d62875]
- Updated dependencies [fdab4bb]
- Updated dependencies [115e4da]
  - @memberjunction/integration-engine@5.28.0
  - @memberjunction/ai-prompts@5.28.0
  - @memberjunction/core@5.28.0
  - @memberjunction/core-entities@5.28.0
  - @memberjunction/ai-agents@5.28.0
  - @memberjunction/ai-vector-sync@5.28.0
  - @memberjunction/actions@5.28.0
  - @memberjunction/content-autotagging@5.28.0
  - @memberjunction/core-entities-server@5.28.0
  - @memberjunction/ai-agent-manager@5.28.0
  - @memberjunction/ai-engine-base@5.28.0
  - @memberjunction/ai-core-plus@5.28.0
  - @memberjunction/aiengine@5.28.0
  - @memberjunction/ai-mcp-client@5.28.0
  - @memberjunction/actions-base@5.28.0
  - @memberjunction/code-execution@5.28.0
  - @memberjunction/communication-types@5.28.0
  - @memberjunction/communication-engine@5.28.0
  - @memberjunction/external-change-detection@5.28.0
  - @memberjunction/generic-database-provider@5.28.0
  - @memberjunction/storage@5.28.0
  - @memberjunction/sqlserver-dataprovider@5.28.0
  - @memberjunction/search-engine@5.28.0
  - @memberjunction/geo-core@5.28.0
  - @memberjunction/ai@5.28.0
  - @memberjunction/ai-betty-bot@5.28.0
  - @memberjunction/export-engine@5.28.0
  - @memberjunction/global@5.28.0

## 5.27.1

### Patch Changes

- Updated dependencies [d18aa6c]
  - @memberjunction/global@5.27.1
  - @memberjunction/ai-agent-manager@5.27.1
  - @memberjunction/ai-agents@5.27.1
  - @memberjunction/ai-engine-base@5.27.1
  - @memberjunction/ai@5.27.1
  - @memberjunction/ai-core-plus@5.27.1
  - @memberjunction/aiengine@5.27.1
  - @memberjunction/ai-mcp-client@5.27.1
  - @memberjunction/ai-prompts@5.27.1
  - @memberjunction/ai-betty-bot@5.27.1
  - @memberjunction/ai-vector-sync@5.27.1
  - @memberjunction/actions-base@5.27.1
  - @memberjunction/code-execution@5.27.1
  - @memberjunction/actions@5.27.1
  - @memberjunction/communication-types@5.27.1
  - @memberjunction/communication-engine@5.27.1
  - @memberjunction/content-autotagging@5.27.1
  - @memberjunction/external-change-detection@5.27.1
  - @memberjunction/generic-database-provider@5.27.1
  - @memberjunction/integration-engine@5.27.1
  - @memberjunction/core@5.27.1
  - @memberjunction/core-entities@5.27.1
  - @memberjunction/core-entities-server@5.27.1
  - @memberjunction/storage@5.27.1
  - @memberjunction/sqlserver-dataprovider@5.27.1
  - @memberjunction/search-engine@5.27.1
  - @memberjunction/geo-core@5.27.1
  - @memberjunction/export-engine@5.27.1

## 5.27.0

### Patch Changes

- Updated dependencies [4357090]
- Updated dependencies [1d9aa53]
  - @memberjunction/content-autotagging@5.27.0
  - @memberjunction/generic-database-provider@5.27.0
  - @memberjunction/core-entities-server@5.27.0
  - @memberjunction/external-change-detection@5.27.0
  - @memberjunction/sqlserver-dataprovider@5.27.0
  - @memberjunction/ai-agent-manager@5.27.0
  - @memberjunction/ai-agents@5.27.0
  - @memberjunction/ai-engine-base@5.27.0
  - @memberjunction/ai@5.27.0
  - @memberjunction/ai-core-plus@5.27.0
  - @memberjunction/aiengine@5.27.0
  - @memberjunction/ai-mcp-client@5.27.0
  - @memberjunction/ai-prompts@5.27.0
  - @memberjunction/ai-betty-bot@5.27.0
  - @memberjunction/ai-vector-sync@5.27.0
  - @memberjunction/actions-base@5.27.0
  - @memberjunction/code-execution@5.27.0
  - @memberjunction/actions@5.27.0
  - @memberjunction/communication-types@5.27.0
  - @memberjunction/communication-engine@5.27.0
  - @memberjunction/integration-engine@5.27.0
  - @memberjunction/core@5.27.0
  - @memberjunction/core-entities@5.27.0
  - @memberjunction/export-engine@5.27.0
  - @memberjunction/global@5.27.0
  - @memberjunction/storage@5.27.0
  - @memberjunction/search-engine@5.27.0
  - @memberjunction/geo-core@5.27.0

## 5.26.0

### Patch Changes

- 55de456: Fix missing dependencies across 17 packages that accumulated while knip dependency checking was silently broken. Repair knip infrastructure: disable crashing vitest plugin, harden CI workflow to fail-fast on tool crashes instead of silently passing, and fix hardcoded Angular version in auto-fix script.
- a1002f4: - Entities now expose AllowCaching as the runtime source of truth for
- Updated dependencies [55de456]
- Updated dependencies [a1002f4]
  - @memberjunction/ai-agents@5.26.0
  - @memberjunction/core-entities@5.26.0
  - @memberjunction/external-change-detection@5.26.0
  - @memberjunction/core@5.26.0
  - @memberjunction/ai-agent-manager@5.26.0
  - @memberjunction/ai-engine-base@5.26.0
  - @memberjunction/ai-core-plus@5.26.0
  - @memberjunction/aiengine@5.26.0
  - @memberjunction/ai-mcp-client@5.26.0
  - @memberjunction/ai-prompts@5.26.0
  - @memberjunction/ai-vector-sync@5.26.0
  - @memberjunction/actions-base@5.26.0
  - @memberjunction/actions@5.26.0
  - @memberjunction/communication-types@5.26.0
  - @memberjunction/communication-engine@5.26.0
  - @memberjunction/content-autotagging@5.26.0
  - @memberjunction/generic-database-provider@5.26.0
  - @memberjunction/integration-engine@5.26.0
  - @memberjunction/core-entities-server@5.26.0
  - @memberjunction/storage@5.26.0
  - @memberjunction/sqlserver-dataprovider@5.26.0
  - @memberjunction/search-engine@5.26.0
  - @memberjunction/geo-core@5.26.0
  - @memberjunction/code-execution@5.26.0
  - @memberjunction/ai@5.26.0
  - @memberjunction/ai-betty-bot@5.26.0
  - @memberjunction/export-engine@5.26.0
  - @memberjunction/global@5.26.0

## 5.25.0

### Patch Changes

- Updated dependencies [fc8cd52]
- Updated dependencies [4f8e980]
- Updated dependencies [d6370e8]
- Updated dependencies [008a62d]
- Updated dependencies [7ddf732]
- Updated dependencies [62af878]
- Updated dependencies [cbcf477]
  - @memberjunction/core@5.25.0
  - @memberjunction/ai-vector-sync@5.25.0
  - @memberjunction/content-autotagging@5.25.0
  - @memberjunction/core-entities@5.25.0
  - @memberjunction/core-entities-server@5.25.0
  - @memberjunction/external-change-detection@5.25.0
  - @memberjunction/generic-database-provider@5.25.0
  - @memberjunction/geo-core@5.25.0
  - @memberjunction/actions@5.25.0
  - @memberjunction/ai-agents@5.25.0
  - @memberjunction/ai-agent-manager@5.25.0
  - @memberjunction/ai-engine-base@5.25.0
  - @memberjunction/ai-core-plus@5.25.0
  - @memberjunction/aiengine@5.25.0
  - @memberjunction/ai-mcp-client@5.25.0
  - @memberjunction/ai-prompts@5.25.0
  - @memberjunction/actions-base@5.25.0
  - @memberjunction/code-execution@5.25.0
  - @memberjunction/communication-types@5.25.0
  - @memberjunction/communication-engine@5.25.0
  - @memberjunction/integration-engine@5.25.0
  - @memberjunction/storage@5.25.0
  - @memberjunction/sqlserver-dataprovider@5.25.0
  - @memberjunction/ai@5.25.0
  - @memberjunction/ai-betty-bot@5.25.0
  - @memberjunction/export-engine@5.25.0
  - @memberjunction/global@5.25.0

## 5.24.0

### Patch Changes

- Updated dependencies [c318a0c]
- Updated dependencies [1912726]
  - @memberjunction/ai-agents@5.24.0
  - @memberjunction/ai-core-plus@5.24.0
  - @memberjunction/ai-prompts@5.24.0
  - @memberjunction/ai-vector-sync@5.24.0
  - @memberjunction/content-autotagging@5.24.0
  - @memberjunction/core@5.24.0
  - @memberjunction/core-entities@5.24.0
  - @memberjunction/core-entities-server@5.24.0
  - @memberjunction/ai-agent-manager@5.24.0
  - @memberjunction/ai-engine-base@5.24.0
  - @memberjunction/aiengine@5.24.0
  - @memberjunction/actions@5.24.0
  - @memberjunction/sqlserver-dataprovider@5.24.0
  - @memberjunction/ai-mcp-client@5.24.0
  - @memberjunction/actions-base@5.24.0
  - @memberjunction/code-execution@5.24.0
  - @memberjunction/communication-types@5.24.0
  - @memberjunction/communication-engine@5.24.0
  - @memberjunction/external-change-detection@5.24.0
  - @memberjunction/generic-database-provider@5.24.0
  - @memberjunction/integration-engine@5.24.0
  - @memberjunction/storage@5.24.0
  - @memberjunction/ai@5.24.0
  - @memberjunction/ai-betty-bot@5.24.0
  - @memberjunction/export-engine@5.24.0
  - @memberjunction/global@5.24.0

## 5.23.0

### Patch Changes

- Updated dependencies [247df16]
- Updated dependencies [9250070]
- Updated dependencies [513b20c]
- Updated dependencies [44bc22b]
- Updated dependencies [1d1e02e]
  - @memberjunction/core@5.23.0
  - @memberjunction/global@5.23.0
  - @memberjunction/core-entities-server@5.23.0
  - @memberjunction/generic-database-provider@5.23.0
  - @memberjunction/ai-agents@5.23.0
  - @memberjunction/ai-prompts@5.23.0
  - @memberjunction/sqlserver-dataprovider@5.23.0
  - @memberjunction/ai-vector-sync@5.23.0
  - @memberjunction/core-entities@5.23.0
  - @memberjunction/ai-core-plus@5.23.0
  - @memberjunction/content-autotagging@5.23.0
  - @memberjunction/ai-agent-manager@5.23.0
  - @memberjunction/ai-engine-base@5.23.0
  - @memberjunction/aiengine@5.23.0
  - @memberjunction/ai-mcp-client@5.23.0
  - @memberjunction/actions-base@5.23.0
  - @memberjunction/code-execution@5.23.0
  - @memberjunction/actions@5.23.0
  - @memberjunction/communication-types@5.23.0
  - @memberjunction/communication-engine@5.23.0
  - @memberjunction/external-change-detection@5.23.0
  - @memberjunction/integration-engine@5.23.0
  - @memberjunction/storage@5.23.0
  - @memberjunction/ai@5.23.0
  - @memberjunction/ai-betty-bot@5.23.0
  - @memberjunction/export-engine@5.23.0

## 5.22.0

### Patch Changes

- Updated dependencies [0b23772]
- Updated dependencies [cf91278]
- Updated dependencies [6a5093b]
- Updated dependencies [e123e4b]
- Updated dependencies [21e0b69]
- Updated dependencies [a42aba6]
- Updated dependencies [f2a6bec]
  - @memberjunction/ai-core-plus@5.22.0
  - @memberjunction/ai-prompts@5.22.0
  - @memberjunction/ai-agents@5.22.0
  - @memberjunction/core@5.22.0
  - @memberjunction/ai-vector-sync@5.22.0
  - @memberjunction/content-autotagging@5.22.0
  - @memberjunction/global@5.22.0
  - @memberjunction/ai-agent-manager@5.22.0
  - @memberjunction/ai-engine-base@5.22.0
  - @memberjunction/aiengine@5.22.0
  - @memberjunction/actions@5.22.0
  - @memberjunction/core-entities-server@5.22.0
  - @memberjunction/generic-database-provider@5.22.0
  - @memberjunction/ai-mcp-client@5.22.0
  - @memberjunction/actions-base@5.22.0
  - @memberjunction/code-execution@5.22.0
  - @memberjunction/communication-types@5.22.0
  - @memberjunction/communication-engine@5.22.0
  - @memberjunction/external-change-detection@5.22.0
  - @memberjunction/integration-engine@5.22.0
  - @memberjunction/core-entities@5.22.0
  - @memberjunction/storage@5.22.0
  - @memberjunction/sqlserver-dataprovider@5.22.0
  - @memberjunction/ai@5.22.0
  - @memberjunction/ai-betty-bot@5.22.0
  - @memberjunction/export-engine@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
- Updated dependencies [b29716c]
- Updated dependencies [76cd2bc]
- Updated dependencies [845c980]
  - @memberjunction/ai-vector-sync@5.21.0
  - @memberjunction/core@5.21.0
  - @memberjunction/core-entities-server@5.21.0
  - @memberjunction/ai-agents@5.21.0
  - @memberjunction/ai-core-plus@5.21.0
  - @memberjunction/ai-prompts@5.21.0
  - @memberjunction/sqlserver-dataprovider@5.21.0
  - @memberjunction/aiengine@5.21.0
  - @memberjunction/ai-agent-manager@5.21.0
  - @memberjunction/ai-engine-base@5.21.0
  - @memberjunction/ai-mcp-client@5.21.0
  - @memberjunction/actions-base@5.21.0
  - @memberjunction/code-execution@5.21.0
  - @memberjunction/actions@5.21.0
  - @memberjunction/communication-types@5.21.0
  - @memberjunction/communication-engine@5.21.0
  - @memberjunction/content-autotagging@5.21.0
  - @memberjunction/external-change-detection@5.21.0
  - @memberjunction/generic-database-provider@5.21.0
  - @memberjunction/integration-engine@5.21.0
  - @memberjunction/core-entities@5.21.0
  - @memberjunction/storage@5.21.0
  - @memberjunction/ai@5.21.0
  - @memberjunction/ai-betty-bot@5.21.0
  - @memberjunction/export-engine@5.21.0
  - @memberjunction/global@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [cc954e1]
- Updated dependencies [7ab01a8]
- Updated dependencies [2298f8a]
  - @memberjunction/generic-database-provider@5.20.0
  - @memberjunction/ai-agents@5.20.0
  - @memberjunction/core@5.20.0
  - @memberjunction/core-entities-server@5.20.0
  - @memberjunction/sqlserver-dataprovider@5.20.0
  - @memberjunction/ai-agent-manager@5.20.0
  - @memberjunction/ai-engine-base@5.20.0
  - @memberjunction/ai-core-plus@5.20.0
  - @memberjunction/aiengine@5.20.0
  - @memberjunction/ai-mcp-client@5.20.0
  - @memberjunction/ai-prompts@5.20.0
  - @memberjunction/ai-vector-sync@5.20.0
  - @memberjunction/actions-base@5.20.0
  - @memberjunction/code-execution@5.20.0
  - @memberjunction/actions@5.20.0
  - @memberjunction/communication-types@5.20.0
  - @memberjunction/communication-engine@5.20.0
  - @memberjunction/content-autotagging@5.20.0
  - @memberjunction/external-change-detection@5.20.0
  - @memberjunction/integration-engine@5.20.0
  - @memberjunction/core-entities@5.20.0
  - @memberjunction/storage@5.20.0
  - @memberjunction/ai@5.20.0
  - @memberjunction/ai-betty-bot@5.20.0
  - @memberjunction/export-engine@5.20.0
  - @memberjunction/global@5.20.0

## 5.19.0

### Patch Changes

- Updated dependencies [f9001de]
  - @memberjunction/ai-agents@5.19.0
  - @memberjunction/ai-agent-manager@5.19.0
  - @memberjunction/ai-engine-base@5.19.0
  - @memberjunction/ai@5.19.0
  - @memberjunction/ai-core-plus@5.19.0
  - @memberjunction/aiengine@5.19.0
  - @memberjunction/ai-mcp-client@5.19.0
  - @memberjunction/ai-prompts@5.19.0
  - @memberjunction/ai-betty-bot@5.19.0
  - @memberjunction/ai-vector-sync@5.19.0
  - @memberjunction/actions-base@5.19.0
  - @memberjunction/code-execution@5.19.0
  - @memberjunction/actions@5.19.0
  - @memberjunction/communication-types@5.19.0
  - @memberjunction/communication-engine@5.19.0
  - @memberjunction/content-autotagging@5.19.0
  - @memberjunction/external-change-detection@5.19.0
  - @memberjunction/generic-database-provider@5.19.0
  - @memberjunction/integration-engine@5.19.0
  - @memberjunction/core@5.19.0
  - @memberjunction/core-entities@5.19.0
  - @memberjunction/core-entities-server@5.19.0
  - @memberjunction/export-engine@5.19.0
  - @memberjunction/global@5.19.0
  - @memberjunction/storage@5.19.0
  - @memberjunction/sqlserver-dataprovider@5.19.0

## 5.18.0

### Patch Changes

- Updated dependencies [322dac6]
- Updated dependencies [931740a]
- Updated dependencies [5f91957]
- Updated dependencies [48f7296]
- Updated dependencies [ee4bf94]
  - @memberjunction/ai-agents@5.18.0
  - @memberjunction/ai-core-plus@5.18.0
  - @memberjunction/core-entities-server@5.18.0
  - @memberjunction/ai-prompts@5.18.0
  - @memberjunction/ai-agent-manager@5.18.0
  - @memberjunction/ai-engine-base@5.18.0
  - @memberjunction/aiengine@5.18.0
  - @memberjunction/actions@5.18.0
  - @memberjunction/generic-database-provider@5.18.0
  - @memberjunction/integration-engine@5.18.0
  - @memberjunction/ai-vector-sync@5.18.0
  - @memberjunction/content-autotagging@5.18.0
  - @memberjunction/sqlserver-dataprovider@5.18.0
  - @memberjunction/communication-engine@5.18.0
  - @memberjunction/external-change-detection@5.18.0
  - @memberjunction/ai@5.18.0
  - @memberjunction/ai-mcp-client@5.18.0
  - @memberjunction/ai-betty-bot@5.18.0
  - @memberjunction/actions-base@5.18.0
  - @memberjunction/code-execution@5.18.0
  - @memberjunction/communication-types@5.18.0
  - @memberjunction/core@5.18.0
  - @memberjunction/core-entities@5.18.0
  - @memberjunction/export-engine@5.18.0
  - @memberjunction/global@5.18.0
  - @memberjunction/storage@5.18.0

## 5.17.0

### Patch Changes

- Updated dependencies [4b6fd2a]
- Updated dependencies [bbfbf5e]
- Updated dependencies [9881045]
  - @memberjunction/generic-database-provider@5.17.0
  - @memberjunction/core-entities-server@5.17.0
  - @memberjunction/integration-engine@5.17.0
  - @memberjunction/core@5.17.0
  - @memberjunction/sqlserver-dataprovider@5.17.0
  - @memberjunction/ai-agent-manager@5.17.0
  - @memberjunction/ai-agents@5.17.0
  - @memberjunction/ai-engine-base@5.17.0
  - @memberjunction/ai-core-plus@5.17.0
  - @memberjunction/aiengine@5.17.0
  - @memberjunction/ai-mcp-client@5.17.0
  - @memberjunction/ai-prompts@5.17.0
  - @memberjunction/ai-vector-sync@5.17.0
  - @memberjunction/actions-base@5.17.0
  - @memberjunction/code-execution@5.17.0
  - @memberjunction/actions@5.17.0
  - @memberjunction/communication-types@5.17.0
  - @memberjunction/communication-engine@5.17.0
  - @memberjunction/content-autotagging@5.17.0
  - @memberjunction/external-change-detection@5.17.0
  - @memberjunction/core-entities@5.17.0
  - @memberjunction/storage@5.17.0
  - @memberjunction/ai@5.17.0
  - @memberjunction/ai-betty-bot@5.17.0
  - @memberjunction/export-engine@5.17.0
  - @memberjunction/global@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [2387400]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/ai-agent-manager@5.16.0
  - @memberjunction/ai-agents@5.16.0
  - @memberjunction/ai-engine-base@5.16.0
  - @memberjunction/ai-core-plus@5.16.0
  - @memberjunction/aiengine@5.16.0
  - @memberjunction/ai-mcp-client@5.16.0
  - @memberjunction/ai-prompts@5.16.0
  - @memberjunction/ai-vector-sync@5.16.0
  - @memberjunction/actions-base@5.16.0
  - @memberjunction/code-execution@5.16.0
  - @memberjunction/actions@5.16.0
  - @memberjunction/communication-types@5.16.0
  - @memberjunction/communication-engine@5.16.0
  - @memberjunction/content-autotagging@5.16.0
  - @memberjunction/external-change-detection@5.16.0
  - @memberjunction/generic-database-provider@5.16.0
  - @memberjunction/integration-engine@5.16.0
  - @memberjunction/core-entities@5.16.0
  - @memberjunction/core-entities-server@5.16.0
  - @memberjunction/storage@5.16.0
  - @memberjunction/sqlserver-dataprovider@5.16.0
  - @memberjunction/ai@5.16.0
  - @memberjunction/ai-betty-bot@5.16.0
  - @memberjunction/export-engine@5.16.0
  - @memberjunction/global@5.16.0

## 5.15.0

### Patch Changes

- d01f697: MJ SQL Parser: unified parser for SQL + Nunjucks templates + composition tokens. Replaces fragmented regex-based SQL parsing across 6 packages with a single MJSQLParser class providing AST-based tokenization, placeholder substitution, CTE extraction, ORDER BY remapping, and deterministic parameter/field extraction. Moves QueryPagingEngine from MJCore to GenericDatabaseProvider with AST-based paging. Fixes backtick quoting, table-qualified ORDER BY remapping, trailing semicolon, and FOR XML parsing bugs.
- 2488c5c: Fix External Change Detection OOM crashes by replacing unbounded OR-clause record fetching with paginated detection queries (ot.\* + ORDER BY), interleaved per-entity detect-replay to bound memory, and dynamic concurrency based on table row counts. Adds production safety mechanisms: circuit breaker, cooldown pause, and heap guard.
- Updated dependencies [662d56b]
- Updated dependencies [5e85b29]
- Updated dependencies [d01f697]
- Updated dependencies [2488c5c]
- Updated dependencies [c3e8b94]
  - @memberjunction/core@5.15.0
  - @memberjunction/generic-database-provider@5.15.0
  - @memberjunction/core-entities-server@5.15.0
  - @memberjunction/external-change-detection@5.15.0
  - @memberjunction/ai@5.15.0
  - @memberjunction/ai-core-plus@5.15.0
  - @memberjunction/ai-prompts@5.15.0
  - @memberjunction/ai-betty-bot@5.15.0
  - @memberjunction/ai-agent-manager@5.15.0
  - @memberjunction/ai-agents@5.15.0
  - @memberjunction/ai-engine-base@5.15.0
  - @memberjunction/aiengine@5.15.0
  - @memberjunction/ai-mcp-client@5.15.0
  - @memberjunction/ai-vector-sync@5.15.0
  - @memberjunction/actions-base@5.15.0
  - @memberjunction/code-execution@5.15.0
  - @memberjunction/actions@5.15.0
  - @memberjunction/communication-types@5.15.0
  - @memberjunction/communication-engine@5.15.0
  - @memberjunction/content-autotagging@5.15.0
  - @memberjunction/integration-engine@5.15.0
  - @memberjunction/core-entities@5.15.0
  - @memberjunction/storage@5.15.0
  - @memberjunction/sqlserver-dataprovider@5.15.0
  - @memberjunction/export-engine@5.15.0
  - @memberjunction/global@5.15.0

## 5.14.0

### Minor Changes

- 6489cd8: metadata

### Patch Changes

- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
- Updated dependencies [6489cd8]
  - @memberjunction/core@5.14.0
  - @memberjunction/generic-database-provider@5.14.0
  - @memberjunction/integration-engine@5.14.0
  - @memberjunction/actions-base@5.14.0
  - @memberjunction/actions@5.14.0
  - @memberjunction/ai-agent-manager@5.14.0
  - @memberjunction/ai-agents@5.14.0
  - @memberjunction/ai-engine-base@5.14.0
  - @memberjunction/ai-core-plus@5.14.0
  - @memberjunction/aiengine@5.14.0
  - @memberjunction/ai-mcp-client@5.14.0
  - @memberjunction/ai-prompts@5.14.0
  - @memberjunction/ai-vector-sync@5.14.0
  - @memberjunction/code-execution@5.14.0
  - @memberjunction/communication-types@5.14.0
  - @memberjunction/communication-engine@5.14.0
  - @memberjunction/content-autotagging@5.14.0
  - @memberjunction/external-change-detection@5.14.0
  - @memberjunction/core-entities@5.14.0
  - @memberjunction/core-entities-server@5.14.0
  - @memberjunction/storage@5.14.0
  - @memberjunction/sqlserver-dataprovider@5.14.0
  - @memberjunction/ai@5.14.0
  - @memberjunction/ai-betty-bot@5.14.0
  - @memberjunction/export-engine@5.14.0
  - @memberjunction/global@5.14.0

## 5.13.0

### Patch Changes

- Updated dependencies [9474e4a]
- Updated dependencies [f72b538]
- Updated dependencies [d0d9eba]
  - @memberjunction/external-change-detection@5.13.0
  - @memberjunction/core@5.13.0
  - @memberjunction/global@5.13.0
  - @memberjunction/ai-agent-manager@5.13.0
  - @memberjunction/ai-agents@5.13.0
  - @memberjunction/ai-engine-base@5.13.0
  - @memberjunction/ai-core-plus@5.13.0
  - @memberjunction/aiengine@5.13.0
  - @memberjunction/ai-mcp-client@5.13.0
  - @memberjunction/ai-prompts@5.13.0
  - @memberjunction/ai-vector-sync@5.13.0
  - @memberjunction/actions-base@5.13.0
  - @memberjunction/code-execution@5.13.0
  - @memberjunction/actions@5.13.0
  - @memberjunction/communication-types@5.13.0
  - @memberjunction/communication-engine@5.13.0
  - @memberjunction/content-autotagging@5.13.0
  - @memberjunction/core-entities@5.13.0
  - @memberjunction/core-entities-server@5.13.0
  - @memberjunction/storage@5.13.0
  - @memberjunction/sqlserver-dataprovider@5.13.0
  - @memberjunction/ai@5.13.0
  - @memberjunction/ai-betty-bot@5.13.0
  - @memberjunction/export-engine@5.13.0

## 5.12.0

### Minor Changes

- 05f19ff: Add composable query system with semantic catalog search, CTE composition engine, server-side paging, query caching with TTL/dependency invalidation, and agent directive surfacing. Includes QueryCacheManager wrapper over LocalCacheManager, QueryPagingEngine for SQL-level OFFSET/FETCH paging, QueryCompositionEngine for platform-aware CTE generation, and SearchQueryCatalog action for vector-based query discovery. Renames PaginationComponent to DataPagerComponent and extracts into shared module.
- d92502e: migration/metadata

### Patch Changes

- Updated dependencies [05f19ff]
- Updated dependencies [7def002]
- Updated dependencies [d92502e]
- Updated dependencies [1567293]
- Updated dependencies [1e5d181]
  - @memberjunction/core@5.12.0
  - @memberjunction/core-entities-server@5.12.0
  - @memberjunction/aiengine@5.12.0
  - @memberjunction/ai-agents@5.12.0
  - @memberjunction/external-change-detection@5.12.0
  - @memberjunction/core-entities@5.12.0
  - @memberjunction/ai-agent-manager@5.12.0
  - @memberjunction/ai-engine-base@5.12.0
  - @memberjunction/ai-core-plus@5.12.0
  - @memberjunction/ai-mcp-client@5.12.0
  - @memberjunction/ai-prompts@5.12.0
  - @memberjunction/ai-vector-sync@5.12.0
  - @memberjunction/actions-base@5.12.0
  - @memberjunction/code-execution@5.12.0
  - @memberjunction/actions@5.12.0
  - @memberjunction/communication-types@5.12.0
  - @memberjunction/communication-engine@5.12.0
  - @memberjunction/content-autotagging@5.12.0
  - @memberjunction/storage@5.12.0
  - @memberjunction/sqlserver-dataprovider@5.12.0
  - @memberjunction/ai@5.12.0
  - @memberjunction/ai-betty-bot@5.12.0
  - @memberjunction/export-engine@5.12.0
  - @memberjunction/global@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [a4c3c81]
- Updated dependencies [0dca9db]
  - @memberjunction/core@5.11.0
  - @memberjunction/sqlserver-dataprovider@5.11.0
  - @memberjunction/ai-agents@5.11.0
  - @memberjunction/ai-agent-manager@5.11.0
  - @memberjunction/ai-engine-base@5.11.0
  - @memberjunction/ai-core-plus@5.11.0
  - @memberjunction/aiengine@5.11.0
  - @memberjunction/ai-mcp-client@5.11.0
  - @memberjunction/ai-prompts@5.11.0
  - @memberjunction/ai-vector-sync@5.11.0
  - @memberjunction/actions-base@5.11.0
  - @memberjunction/code-execution@5.11.0
  - @memberjunction/actions@5.11.0
  - @memberjunction/communication-types@5.11.0
  - @memberjunction/communication-engine@5.11.0
  - @memberjunction/content-autotagging@5.11.0
  - @memberjunction/external-change-detection@5.11.0
  - @memberjunction/core-entities@5.11.0
  - @memberjunction/core-entities-server@5.11.0
  - @memberjunction/storage@5.11.0
  - @memberjunction/ai@5.11.0
  - @memberjunction/ai-betty-bot@5.11.0
  - @memberjunction/export-engine@5.11.0
  - @memberjunction/global@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/ai-agent-manager@5.10.1
- @memberjunction/ai-agents@5.10.1
- @memberjunction/ai-engine-base@5.10.1
- @memberjunction/ai@5.10.1
- @memberjunction/ai-core-plus@5.10.1
- @memberjunction/aiengine@5.10.1
- @memberjunction/ai-mcp-client@5.10.1
- @memberjunction/ai-prompts@5.10.1
- @memberjunction/ai-betty-bot@5.10.1
- @memberjunction/ai-vector-sync@5.10.1
- @memberjunction/actions-base@5.10.1
- @memberjunction/code-execution@5.10.1
- @memberjunction/actions@5.10.1
- @memberjunction/communication-types@5.10.1
- @memberjunction/communication-engine@5.10.1
- @memberjunction/content-autotagging@5.10.1
- @memberjunction/external-change-detection@5.10.1
- @memberjunction/core@5.10.1
- @memberjunction/core-entities@5.10.1
- @memberjunction/core-entities-server@5.10.1
- @memberjunction/export-engine@5.10.1
- @memberjunction/global@5.10.1
- @memberjunction/storage@5.10.1
- @memberjunction/sqlserver-dataprovider@5.10.1

## 5.10.0

### Patch Changes

- Updated dependencies [f2df653]
- Updated dependencies [98e9f15]
- Updated dependencies [5ce18ff]
- Updated dependencies [75dd36b]
  - @memberjunction/core@5.10.0
  - @memberjunction/core-entities@5.10.0
  - @memberjunction/ai-engine-base@5.10.0
  - @memberjunction/ai-agent-manager@5.10.0
  - @memberjunction/ai-agents@5.10.0
  - @memberjunction/ai-core-plus@5.10.0
  - @memberjunction/aiengine@5.10.0
  - @memberjunction/ai-mcp-client@5.10.0
  - @memberjunction/ai-prompts@5.10.0
  - @memberjunction/ai-vector-sync@5.10.0
  - @memberjunction/actions-base@5.10.0
  - @memberjunction/code-execution@5.10.0
  - @memberjunction/actions@5.10.0
  - @memberjunction/communication-types@5.10.0
  - @memberjunction/communication-engine@5.10.0
  - @memberjunction/content-autotagging@5.10.0
  - @memberjunction/external-change-detection@5.10.0
  - @memberjunction/core-entities-server@5.10.0
  - @memberjunction/storage@5.10.0
  - @memberjunction/sqlserver-dataprovider@5.10.0
  - @memberjunction/ai@5.10.0
  - @memberjunction/ai-betty-bot@5.10.0
  - @memberjunction/export-engine@5.10.0
  - @memberjunction/global@5.10.0

## 5.9.0

### Patch Changes

- c6a0df2: Fix extensionless ESM barrel re-exports by adding .js extensions for Node.js 22+ compatibility
- Updated dependencies [c6a0df2]
- Updated dependencies [194ddf2]
  - @memberjunction/core-entities@5.9.0
  - @memberjunction/global@5.9.0
  - @memberjunction/core@5.9.0
  - @memberjunction/sqlserver-dataprovider@5.9.0
  - @memberjunction/ai-agent-manager@5.9.0
  - @memberjunction/ai-agents@5.9.0
  - @memberjunction/ai-engine-base@5.9.0
  - @memberjunction/ai-core-plus@5.9.0
  - @memberjunction/aiengine@5.9.0
  - @memberjunction/ai-mcp-client@5.9.0
  - @memberjunction/ai-prompts@5.9.0
  - @memberjunction/ai-vector-sync@5.9.0
  - @memberjunction/actions-base@5.9.0
  - @memberjunction/actions@5.9.0
  - @memberjunction/communication-types@5.9.0
  - @memberjunction/communication-engine@5.9.0
  - @memberjunction/content-autotagging@5.9.0
  - @memberjunction/external-change-detection@5.9.0
  - @memberjunction/core-entities-server@5.9.0
  - @memberjunction/storage@5.9.0
  - @memberjunction/ai@5.9.0
  - @memberjunction/ai-betty-bot@5.9.0
  - @memberjunction/code-execution@5.9.0
  - @memberjunction/export-engine@5.9.0

## 5.8.0

### Patch Changes

- Updated dependencies [0753249]
  - @memberjunction/core@5.8.0
  - @memberjunction/sqlserver-dataprovider@5.8.0
  - @memberjunction/ai-agent-manager@5.8.0
  - @memberjunction/ai-agents@5.8.0
  - @memberjunction/ai-engine-base@5.8.0
  - @memberjunction/ai-core-plus@5.8.0
  - @memberjunction/aiengine@5.8.0
  - @memberjunction/ai-mcp-client@5.8.0
  - @memberjunction/ai-prompts@5.8.0
  - @memberjunction/ai-vector-sync@5.8.0
  - @memberjunction/actions-base@5.8.0
  - @memberjunction/code-execution@5.8.0
  - @memberjunction/actions@5.8.0
  - @memberjunction/communication-types@5.8.0
  - @memberjunction/communication-engine@5.8.0
  - @memberjunction/content-autotagging@5.8.0
  - @memberjunction/external-change-detection@5.8.0
  - @memberjunction/core-entities@5.8.0
  - @memberjunction/core-entities-server@5.8.0
  - @memberjunction/storage@5.8.0
  - @memberjunction/ai@5.8.0
  - @memberjunction/ai-betty-bot@5.8.0
  - @memberjunction/export-engine@5.8.0
  - @memberjunction/global@5.8.0

## 5.7.0

### Patch Changes

- Updated dependencies [f52e156]
- Updated dependencies [642c4df]
  - @memberjunction/ai@5.7.0
  - @memberjunction/ai-prompts@5.7.0
  - @memberjunction/ai-agents@5.7.0
  - @memberjunction/core@5.7.0
  - @memberjunction/ai-engine-base@5.7.0
  - @memberjunction/ai-core-plus@5.7.0
  - @memberjunction/aiengine@5.7.0
  - @memberjunction/ai-betty-bot@5.7.0
  - @memberjunction/ai-vector-sync@5.7.0
  - @memberjunction/actions@5.7.0
  - @memberjunction/content-autotagging@5.7.0
  - @memberjunction/core-entities@5.7.0
  - @memberjunction/core-entities-server@5.7.0
  - @memberjunction/sqlserver-dataprovider@5.7.0
  - @memberjunction/ai-agent-manager@5.7.0
  - @memberjunction/ai-mcp-client@5.7.0
  - @memberjunction/actions-base@5.7.0
  - @memberjunction/code-execution@5.7.0
  - @memberjunction/communication-types@5.7.0
  - @memberjunction/communication-engine@5.7.0
  - @memberjunction/external-change-detection@5.7.0
  - @memberjunction/storage@5.7.0
  - @memberjunction/export-engine@5.7.0
  - @memberjunction/global@5.7.0

## 5.6.0

### Minor Changes

- cf9ac82: metadata

### Patch Changes

- Updated dependencies [4547d05]
- Updated dependencies [76eaabc]
  - @memberjunction/core@5.6.0
  - @memberjunction/ai-agent-manager@5.6.0
  - @memberjunction/ai-agents@5.6.0
  - @memberjunction/ai-engine-base@5.6.0
  - @memberjunction/ai-core-plus@5.6.0
  - @memberjunction/aiengine@5.6.0
  - @memberjunction/ai-mcp-client@5.6.0
  - @memberjunction/ai-prompts@5.6.0
  - @memberjunction/ai-vector-sync@5.6.0
  - @memberjunction/actions-base@5.6.0
  - @memberjunction/code-execution@5.6.0
  - @memberjunction/actions@5.6.0
  - @memberjunction/communication-types@5.6.0
  - @memberjunction/communication-engine@5.6.0
  - @memberjunction/content-autotagging@5.6.0
  - @memberjunction/external-change-detection@5.6.0
  - @memberjunction/core-entities@5.6.0
  - @memberjunction/core-entities-server@5.6.0
  - @memberjunction/storage@5.6.0
  - @memberjunction/sqlserver-dataprovider@5.6.0
  - @memberjunction/ai@5.6.0
  - @memberjunction/ai-betty-bot@5.6.0
  - @memberjunction/export-engine@5.6.0
  - @memberjunction/global@5.6.0

## 5.5.0

### Patch Changes

- df2457c: no migration, just small code changes
- Updated dependencies [2b1d842]
- Updated dependencies [a1648c5]
- Updated dependencies [7ca2459]
- Updated dependencies [2973c64]
- Updated dependencies [ee9f788]
- Updated dependencies [df2457c]
  - @memberjunction/core@5.5.0
  - @memberjunction/sqlserver-dataprovider@5.5.0
  - @memberjunction/ai-agents@5.5.0
  - @memberjunction/ai-agent-manager@5.5.0
  - @memberjunction/core-entities@5.5.0
  - @memberjunction/core-entities-server@5.5.0
  - @memberjunction/global@5.5.0
  - @memberjunction/ai-engine-base@5.5.0
  - @memberjunction/ai@5.5.0
  - @memberjunction/ai-core-plus@5.5.0
  - @memberjunction/aiengine@5.5.0
  - @memberjunction/ai-mcp-client@5.5.0
  - @memberjunction/ai-prompts@5.5.0
  - @memberjunction/ai-betty-bot@5.5.0
  - @memberjunction/ai-vector-sync@5.5.0
  - @memberjunction/actions-base@5.5.0
  - @memberjunction/code-execution@5.5.0
  - @memberjunction/actions@5.5.0
  - @memberjunction/communication-types@5.5.0
  - @memberjunction/communication-engine@5.5.0
  - @memberjunction/content-autotagging@5.5.0
  - @memberjunction/external-change-detection@5.5.0
  - @memberjunction/export-engine@5.5.0
  - @memberjunction/storage@5.5.0

## 5.4.1

### Patch Changes

- @memberjunction/ai-agent-manager@5.4.1
- @memberjunction/ai-agents@5.4.1
- @memberjunction/ai-engine-base@5.4.1
- @memberjunction/ai@5.4.1
- @memberjunction/ai-core-plus@5.4.1
- @memberjunction/aiengine@5.4.1
- @memberjunction/ai-mcp-client@5.4.1
- @memberjunction/ai-prompts@5.4.1
- @memberjunction/ai-betty-bot@5.4.1
- @memberjunction/ai-vector-sync@5.4.1
- @memberjunction/actions-base@5.4.1
- @memberjunction/code-execution@5.4.1
- @memberjunction/actions@5.4.1
- @memberjunction/communication-types@5.4.1
- @memberjunction/communication-engine@5.4.1
- @memberjunction/content-autotagging@5.4.1
- @memberjunction/external-change-detection@5.4.1
- @memberjunction/core@5.4.1
- @memberjunction/core-entities@5.4.1
- @memberjunction/core-entities-server@5.4.1
- @memberjunction/export-engine@5.4.1
- @memberjunction/global@5.4.1
- @memberjunction/storage@5.4.1
- @memberjunction/sqlserver-dataprovider@5.4.1

## 5.4.0

### Patch Changes

- Updated dependencies [c9a760c]
- Updated dependencies [bc993b8]
  - @memberjunction/core-entities@5.4.0
  - @memberjunction/ai-agents@5.4.0
  - @memberjunction/ai-agent-manager@5.4.0
  - @memberjunction/ai-engine-base@5.4.0
  - @memberjunction/ai-core-plus@5.4.0
  - @memberjunction/aiengine@5.4.0
  - @memberjunction/ai-mcp-client@5.4.0
  - @memberjunction/ai-prompts@5.4.0
  - @memberjunction/ai-vector-sync@5.4.0
  - @memberjunction/actions-base@5.4.0
  - @memberjunction/actions@5.4.0
  - @memberjunction/communication-types@5.4.0
  - @memberjunction/communication-engine@5.4.0
  - @memberjunction/content-autotagging@5.4.0
  - @memberjunction/external-change-detection@5.4.0
  - @memberjunction/core-entities-server@5.4.0
  - @memberjunction/storage@5.4.0
  - @memberjunction/sqlserver-dataprovider@5.4.0
  - @memberjunction/ai@5.4.0
  - @memberjunction/ai-betty-bot@5.4.0
  - @memberjunction/code-execution@5.4.0
  - @memberjunction/core@5.4.0
  - @memberjunction/export-engine@5.4.0
  - @memberjunction/global@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/ai-agent-manager@5.3.1
- @memberjunction/ai-agents@5.3.1
- @memberjunction/ai-engine-base@5.3.1
- @memberjunction/ai@5.3.1
- @memberjunction/ai-core-plus@5.3.1
- @memberjunction/aiengine@5.3.1
- @memberjunction/ai-mcp-client@5.3.1
- @memberjunction/ai-prompts@5.3.1
- @memberjunction/ai-betty-bot@5.3.1
- @memberjunction/ai-vector-sync@5.3.1
- @memberjunction/actions-base@5.3.1
- @memberjunction/code-execution@5.3.1
- @memberjunction/actions@5.3.1
- @memberjunction/communication-types@5.3.1
- @memberjunction/communication-engine@5.3.1
- @memberjunction/content-autotagging@5.3.1
- @memberjunction/external-change-detection@5.3.1
- @memberjunction/core@5.3.1
- @memberjunction/core-entities@5.3.1
- @memberjunction/core-entities-server@5.3.1
- @memberjunction/export-engine@5.3.1
- @memberjunction/global@5.3.1
- @memberjunction/storage@5.3.1
- @memberjunction/sqlserver-dataprovider@5.3.1

## 5.3.0

### Patch Changes

- Updated dependencies [ebf057a]
- Updated dependencies [1692c53]
  - @memberjunction/ai-agents@5.3.0
  - @memberjunction/core-entities@5.3.0
  - @memberjunction/ai-agent-manager@5.3.0
  - @memberjunction/ai-engine-base@5.3.0
  - @memberjunction/ai-core-plus@5.3.0
  - @memberjunction/aiengine@5.3.0
  - @memberjunction/ai-mcp-client@5.3.0
  - @memberjunction/ai-prompts@5.3.0
  - @memberjunction/ai-vector-sync@5.3.0
  - @memberjunction/actions-base@5.3.0
  - @memberjunction/actions@5.3.0
  - @memberjunction/communication-types@5.3.0
  - @memberjunction/communication-engine@5.3.0
  - @memberjunction/content-autotagging@5.3.0
  - @memberjunction/external-change-detection@5.3.0
  - @memberjunction/core-entities-server@5.3.0
  - @memberjunction/storage@5.3.0
  - @memberjunction/sqlserver-dataprovider@5.3.0
  - @memberjunction/ai@5.3.0
  - @memberjunction/ai-betty-bot@5.3.0
  - @memberjunction/code-execution@5.3.0
  - @memberjunction/core@5.3.0
  - @memberjunction/export-engine@5.3.0
  - @memberjunction/global@5.3.0

## 5.2.0

### Patch Changes

- 5e5fab6: Standardize entity subclass naming with MJ-prefix rename map in CodeGen, update cross-package references to use new names, add share/edit/delete UI triggers to collections dashboard, add dbEncrypt CLI config, and fix stale entity name references in migration JSON config columns
- Updated dependencies [5e5fab6]
- Updated dependencies [06d889c]
- Updated dependencies [3542cb6]
  - @memberjunction/core-entities@5.2.0
  - @memberjunction/core-entities-server@5.2.0
  - @memberjunction/core@5.2.0
  - @memberjunction/sqlserver-dataprovider@5.2.0
  - @memberjunction/ai-agent-manager@5.2.0
  - @memberjunction/ai-agents@5.2.0
  - @memberjunction/ai-engine-base@5.2.0
  - @memberjunction/ai-core-plus@5.2.0
  - @memberjunction/aiengine@5.2.0
  - @memberjunction/ai-prompts@5.2.0
  - @memberjunction/ai-vector-sync@5.2.0
  - @memberjunction/actions-base@5.2.0
  - @memberjunction/communication-types@5.2.0
  - @memberjunction/communication-engine@5.2.0
  - @memberjunction/ai-mcp-client@5.2.0
  - @memberjunction/actions@5.2.0
  - @memberjunction/content-autotagging@5.2.0
  - @memberjunction/external-change-detection@5.2.0
  - @memberjunction/storage@5.2.0
  - @memberjunction/code-execution@5.2.0
  - @memberjunction/ai@5.2.0
  - @memberjunction/ai-betty-bot@5.2.0
  - @memberjunction/export-engine@5.2.0
  - @memberjunction/global@5.2.0

## 5.1.0

### Patch Changes

- Updated dependencies [61079e9]
  - @memberjunction/global@5.1.0
  - @memberjunction/ai-agent-manager@5.1.0
  - @memberjunction/ai-agents@5.1.0
  - @memberjunction/ai-engine-base@5.1.0
  - @memberjunction/ai@5.1.0
  - @memberjunction/ai-core-plus@5.1.0
  - @memberjunction/aiengine@5.1.0
  - @memberjunction/ai-mcp-client@5.1.0
  - @memberjunction/ai-prompts@5.1.0
  - @memberjunction/ai-betty-bot@5.1.0
  - @memberjunction/ai-vector-sync@5.1.0
  - @memberjunction/actions-base@5.1.0
  - @memberjunction/code-execution@5.1.0
  - @memberjunction/actions@5.1.0
  - @memberjunction/communication-types@5.1.0
  - @memberjunction/communication-engine@5.1.0
  - @memberjunction/content-autotagging@5.1.0
  - @memberjunction/external-change-detection@5.1.0
  - @memberjunction/core@5.1.0
  - @memberjunction/core-entities@5.1.0
  - @memberjunction/core-entities-server@5.1.0
  - @memberjunction/storage@5.1.0
  - @memberjunction/sqlserver-dataprovider@5.1.0
  - @memberjunction/export-engine@5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

### Patch Changes

- Updated dependencies [786a390]
- Updated dependencies [a3e7cb6]
- Updated dependencies [4aa1b54]
  - @memberjunction/communication-types@5.0.0
  - @memberjunction/core@5.0.0
  - @memberjunction/core-entities@5.0.0
  - @memberjunction/sqlserver-dataprovider@5.0.0
  - @memberjunction/ai-agent-manager@5.0.0
  - @memberjunction/ai-agents@5.0.0
  - @memberjunction/ai-engine-base@5.0.0
  - @memberjunction/ai@5.0.0
  - @memberjunction/ai-core-plus@5.0.0
  - @memberjunction/aiengine@5.0.0
  - @memberjunction/ai-mcp-client@5.0.0
  - @memberjunction/ai-prompts@5.0.0
  - @memberjunction/ai-betty-bot@5.0.0
  - @memberjunction/ai-vector-sync@5.0.0
  - @memberjunction/actions-base@5.0.0
  - @memberjunction/code-execution@5.0.0
  - @memberjunction/actions@5.0.0
  - @memberjunction/communication-engine@5.0.0
  - @memberjunction/content-autotagging@5.0.0
  - @memberjunction/external-change-detection@5.0.0
  - @memberjunction/core-entities-server@5.0.0
  - @memberjunction/export-engine@5.0.0
  - @memberjunction/global@5.0.0
  - @memberjunction/storage@5.0.0

## 4.4.0

### Patch Changes

- Updated dependencies [61079e9]
- Updated dependencies [bef7f69]
  - @memberjunction/core@4.4.0
  - @memberjunction/ai-agent-manager@4.4.0
  - @memberjunction/ai-agents@4.4.0
  - @memberjunction/ai-engine-base@4.4.0
  - @memberjunction/ai-core-plus@4.4.0
  - @memberjunction/aiengine@4.4.0
  - @memberjunction/ai-mcp-client@4.4.0
  - @memberjunction/ai-prompts@4.4.0
  - @memberjunction/ai-vector-sync@4.4.0
  - @memberjunction/actions-base@4.4.0
  - @memberjunction/code-execution@4.4.0
  - @memberjunction/actions@4.4.0
  - @memberjunction/communication-types@4.4.0
  - @memberjunction/communication-engine@4.4.0
  - @memberjunction/content-autotagging@4.4.0
  - @memberjunction/external-change-detection@4.4.0
  - @memberjunction/core-entities@4.4.0
  - @memberjunction/core-entities-server@4.4.0
  - @memberjunction/storage@4.4.0
  - @memberjunction/sqlserver-dataprovider@4.4.0
  - @memberjunction/ai@4.4.0
  - @memberjunction/ai-betty-bot@4.4.0
  - @memberjunction/export-engine@4.4.0
  - @memberjunction/global@4.4.0

## 4.3.1

### Patch Changes

- @memberjunction/ai-agent-manager@4.3.1
- @memberjunction/ai-agents@4.3.1
- @memberjunction/ai-engine-base@4.3.1
- @memberjunction/ai@4.3.1
- @memberjunction/ai-core-plus@4.3.1
- @memberjunction/aiengine@4.3.1
- @memberjunction/ai-mcp-client@4.3.1
- @memberjunction/ai-prompts@4.3.1
- @memberjunction/ai-betty-bot@4.3.1
- @memberjunction/ai-vector-sync@4.3.1
- @memberjunction/actions-base@4.3.1
- @memberjunction/code-execution@4.3.1
- @memberjunction/actions@4.3.1
- @memberjunction/communication-types@4.3.1
- @memberjunction/communication-engine@4.3.1
- @memberjunction/content-autotagging@4.3.1
- @memberjunction/external-change-detection@4.3.1
- @memberjunction/core@4.3.1
- @memberjunction/core-entities@4.3.1
- @memberjunction/core-entities-server@4.3.1
- @memberjunction/export-engine@4.3.1
- @memberjunction/global@4.3.1
- @memberjunction/storage@4.3.1
- @memberjunction/sqlserver-dataprovider@4.3.1

## 4.3.0

### Patch Changes

- Updated dependencies [6f4d33f]
- Updated dependencies [564e1af]
  - @memberjunction/ai-agents@4.3.0
  - @memberjunction/core@4.3.0
  - @memberjunction/core-entities@4.3.0
  - @memberjunction/ai-agent-manager@4.3.0
  - @memberjunction/ai-engine-base@4.3.0
  - @memberjunction/ai-core-plus@4.3.0
  - @memberjunction/aiengine@4.3.0
  - @memberjunction/ai-mcp-client@4.3.0
  - @memberjunction/ai-prompts@4.3.0
  - @memberjunction/ai-vector-sync@4.3.0
  - @memberjunction/actions-base@4.3.0
  - @memberjunction/code-execution@4.3.0
  - @memberjunction/actions@4.3.0
  - @memberjunction/communication-types@4.3.0
  - @memberjunction/communication-engine@4.3.0
  - @memberjunction/content-autotagging@4.3.0
  - @memberjunction/external-change-detection@4.3.0
  - @memberjunction/core-entities-server@4.3.0
  - @memberjunction/storage@4.3.0
  - @memberjunction/sqlserver-dataprovider@4.3.0
  - @memberjunction/ai@4.3.0
  - @memberjunction/ai-betty-bot@4.3.0
  - @memberjunction/export-engine@4.3.0
  - @memberjunction/global@4.3.0

## 4.2.0

### Patch Changes

- @memberjunction/ai-agent-manager@4.2.0
- @memberjunction/ai-agents@4.2.0
- @memberjunction/ai-engine-base@4.2.0
- @memberjunction/ai@4.2.0
- @memberjunction/ai-core-plus@4.2.0
- @memberjunction/aiengine@4.2.0
- @memberjunction/ai-mcp-client@4.2.0
- @memberjunction/ai-prompts@4.2.0
- @memberjunction/ai-betty-bot@4.2.0
- @memberjunction/ai-vector-sync@4.2.0
- @memberjunction/actions-base@4.2.0
- @memberjunction/code-execution@4.2.0
- @memberjunction/actions@4.2.0
- @memberjunction/communication-types@4.2.0
- @memberjunction/communication-engine@4.2.0
- @memberjunction/content-autotagging@4.2.0
- @memberjunction/external-change-detection@4.2.0
- @memberjunction/core@4.2.0
- @memberjunction/core-entities@4.2.0
- @memberjunction/core-entities-server@4.2.0
- @memberjunction/export-engine@4.2.0
- @memberjunction/global@4.2.0
- @memberjunction/storage@4.2.0
- @memberjunction/sqlserver-dataprovider@4.2.0

## 4.1.0

### Patch Changes

- 9fab8ca: ESM Compatibility
- Updated dependencies [f54a9e4]
- Updated dependencies [77839a9]
- Updated dependencies [9fab8ca]
- Updated dependencies [2ea241f]
- Updated dependencies [5af036f]
  - @memberjunction/sqlserver-dataprovider@4.1.0
  - @memberjunction/core@4.1.0
  - @memberjunction/code-execution@4.1.0
  - @memberjunction/core-entities-server@4.1.0
  - @memberjunction/content-autotagging@4.1.0
  - @memberjunction/ai-vector-sync@4.1.0
  - @memberjunction/export-engine@4.1.0
  - @memberjunction/storage@4.1.0
  - @memberjunction/core-entities@4.1.0
  - @memberjunction/external-change-detection@4.1.0
  - @memberjunction/ai-agent-manager@4.1.0
  - @memberjunction/ai-agents@4.1.0
  - @memberjunction/ai-engine-base@4.1.0
  - @memberjunction/ai-core-plus@4.1.0
  - @memberjunction/aiengine@4.1.0
  - @memberjunction/ai-mcp-client@4.1.0
  - @memberjunction/ai-prompts@4.1.0
  - @memberjunction/actions-base@4.1.0
  - @memberjunction/actions@4.1.0
  - @memberjunction/communication-types@4.1.0
  - @memberjunction/communication-engine@4.1.0
  - @memberjunction/ai@4.1.0
  - @memberjunction/ai-betty-bot@4.1.0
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
  - @memberjunction/ai-agent-manager@4.0.0
  - @memberjunction/ai-agents@4.0.0
  - @memberjunction/ai-engine-base@4.0.0
  - @memberjunction/ai@4.0.0
  - @memberjunction/ai-core-plus@4.0.0
  - @memberjunction/ai-mcp-client@4.0.0
  - @memberjunction/ai-prompts@4.0.0
  - @memberjunction/ai-betty-bot@4.0.0
  - @memberjunction/ai-vector-sync@4.0.0
  - @memberjunction/actions-base@4.0.0
  - @memberjunction/code-execution@4.0.0
  - @memberjunction/actions@4.0.0
  - @memberjunction/communication-types@4.0.0
  - @memberjunction/communication-engine@4.0.0
  - @memberjunction/content-autotagging@4.0.0
  - @memberjunction/external-change-detection@4.0.0
  - @memberjunction/core@4.0.0
  - @memberjunction/core-entities@4.0.0
  - @memberjunction/export-engine@4.0.0
  - @memberjunction/global@4.0.0
  - @memberjunction/storage@4.0.0

## 3.4.0

### Patch Changes

- cf1df5b: no migration
- Updated dependencies [d596467]
- Updated dependencies [cf1df5b]
- Updated dependencies [fca3ce4]
- Updated dependencies [ef7acd8]
- Updated dependencies [3a71e4e]
- Updated dependencies [18b4e65]
- Updated dependencies [a3961d5]
  - @memberjunction/ai-prompts@3.4.0
  - @memberjunction/ai-mcp-client@3.4.0
  - @memberjunction/storage@3.4.0
  - @memberjunction/sqlserver-dataprovider@3.4.0
  - @memberjunction/core-entities@3.4.0
  - @memberjunction/core@3.4.0
  - @memberjunction/content-autotagging@3.4.0
  - @memberjunction/core-entities-server@3.4.0
  - @memberjunction/ai-agents@3.4.0
  - @memberjunction/actions@3.4.0
  - @memberjunction/aiengine@3.4.0
  - @memberjunction/external-change-detection@3.4.0
  - @memberjunction/ai-agent-manager@3.4.0
  - @memberjunction/ai-engine-base@3.4.0
  - @memberjunction/ai-core-plus@3.4.0
  - @memberjunction/ai-vector-sync@3.4.0
  - @memberjunction/actions-base@3.4.0
  - @memberjunction/communication-types@3.4.0
  - @memberjunction/communication-engine@3.4.0
  - @memberjunction/code-execution@3.4.0
  - @memberjunction/ai@3.4.0
  - @memberjunction/ai-betty-bot@3.4.0
  - @memberjunction/export-engine@3.4.0
  - @memberjunction/global@3.4.0

## 3.3.0

### Patch Changes

- d844955: Reduce deprecation warnings by upgrading packages
- Updated dependencies [4bbb600]
- Updated dependencies [ca551dd]
- Updated dependencies [d844955]
  - @memberjunction/ai-agents@3.3.0
  - @memberjunction/core-entities@3.3.0
  - @memberjunction/content-autotagging@3.3.0
  - @memberjunction/ai-agent-manager@3.3.0
  - @memberjunction/ai-engine-base@3.3.0
  - @memberjunction/ai-core-plus@3.3.0
  - @memberjunction/aiengine@3.3.0
  - @memberjunction/ai-prompts@3.3.0
  - @memberjunction/ai-vector-sync@3.3.0
  - @memberjunction/actions-base@3.3.0
  - @memberjunction/actions@3.3.0
  - @memberjunction/communication-types@3.3.0
  - @memberjunction/communication-engine@3.3.0
  - @memberjunction/external-change-detection@3.3.0
  - @memberjunction/core-entities-server@3.3.0
  - @memberjunction/storage@3.3.0
  - @memberjunction/sqlserver-dataprovider@3.3.0
  - @memberjunction/ai@3.3.0
  - @memberjunction/ai-betty-bot@3.3.0
  - @memberjunction/code-execution@3.3.0
  - @memberjunction/core@3.3.0
  - @memberjunction/export-engine@3.3.0
  - @memberjunction/global@3.3.0

## 3.2.0

### Minor Changes

- 6806a6c: Add enterprise file storage accounts with credential-based authentication

### Patch Changes

- Updated dependencies [039983c]
- Updated dependencies [011c820]
- Updated dependencies [6806a6c]
- Updated dependencies [582ca0c]
  - @memberjunction/core-entities@3.2.0
  - @memberjunction/ai-agents@3.2.0
  - @memberjunction/storage@3.2.0
  - @memberjunction/ai-agent-manager@3.2.0
  - @memberjunction/ai-engine-base@3.2.0
  - @memberjunction/ai-core-plus@3.2.0
  - @memberjunction/aiengine@3.2.0
  - @memberjunction/ai-prompts@3.2.0
  - @memberjunction/ai-vector-sync@3.2.0
  - @memberjunction/actions-base@3.2.0
  - @memberjunction/actions@3.2.0
  - @memberjunction/communication-types@3.2.0
  - @memberjunction/communication-engine@3.2.0
  - @memberjunction/content-autotagging@3.2.0
  - @memberjunction/external-change-detection@3.2.0
  - @memberjunction/core-entities-server@3.2.0
  - @memberjunction/sqlserver-dataprovider@3.2.0
  - @memberjunction/ai@3.2.0
  - @memberjunction/ai-betty-bot@3.2.0
  - @memberjunction/code-execution@3.2.0
  - @memberjunction/core@3.2.0
  - @memberjunction/export-engine@3.2.0
  - @memberjunction/global@3.2.0

## 3.1.1

### Patch Changes

- @memberjunction/ai-agent-manager@3.1.1
- @memberjunction/ai-agents@3.1.1
- @memberjunction/ai-engine-base@3.1.1
- @memberjunction/ai@3.1.1
- @memberjunction/ai-core-plus@3.1.1
- @memberjunction/aiengine@3.1.1
- @memberjunction/ai-prompts@3.1.1
- @memberjunction/ai-betty-bot@3.1.1
- @memberjunction/ai-vector-sync@3.1.1
- @memberjunction/actions-base@3.1.1
- @memberjunction/code-execution@3.1.1
- @memberjunction/actions@3.1.1
- @memberjunction/communication-types@3.1.1
- @memberjunction/communication-engine@3.1.1
- @memberjunction/content-autotagging@3.1.1
- @memberjunction/external-change-detection@3.1.1
- @memberjunction/core@3.1.1
- @memberjunction/core-entities@3.1.1
- @memberjunction/core-entities-server@3.1.1
- @memberjunction/export-engine@3.1.1
- @memberjunction/global@3.1.1
- @memberjunction/storage@3.1.1
- @memberjunction/sqlserver-dataprovider@3.1.1

## 3.0.0

### Patch Changes

- @memberjunction/ai-agent-manager@3.0.0
- @memberjunction/ai-agents@3.0.0
- @memberjunction/ai-engine-base@3.0.0
- @memberjunction/ai@3.0.0
- @memberjunction/ai-core-plus@3.0.0
- @memberjunction/aiengine@3.0.0
- @memberjunction/ai-prompts@3.0.0
- @memberjunction/ai-betty-bot@3.0.0
- @memberjunction/ai-vector-sync@3.0.0
- @memberjunction/actions-base@3.0.0
- @memberjunction/code-execution@3.0.0
- @memberjunction/actions@3.0.0
- @memberjunction/communication-types@3.0.0
- @memberjunction/communication-engine@3.0.0
- @memberjunction/content-autotagging@3.0.0
- @memberjunction/external-change-detection@3.0.0
- @memberjunction/core@3.0.0
- @memberjunction/core-entities@3.0.0
- @memberjunction/core-entities-server@3.0.0
- @memberjunction/export-engine@3.0.0
- @memberjunction/global@3.0.0
- @memberjunction/storage@3.0.0
- @memberjunction/sqlserver-dataprovider@3.0.0

## 2.133.0

### Patch Changes

- Updated dependencies [c00bd13]
  - @memberjunction/core@2.133.0
  - @memberjunction/ai-agent-manager@2.133.0
  - @memberjunction/ai-agents@2.133.0
  - @memberjunction/ai-engine-base@2.133.0
  - @memberjunction/ai-core-plus@2.133.0
  - @memberjunction/aiengine@2.133.0
  - @memberjunction/ai-prompts@2.133.0
  - @memberjunction/ai-vector-sync@2.133.0
  - @memberjunction/actions-base@2.133.0
  - @memberjunction/code-execution@2.133.0
  - @memberjunction/actions@2.133.0
  - @memberjunction/communication-types@2.133.0
  - @memberjunction/communication-engine@2.133.0
  - @memberjunction/content-autotagging@2.133.0
  - @memberjunction/external-change-detection@2.133.0
  - @memberjunction/core-entities@2.133.0
  - @memberjunction/core-entities-server@2.133.0
  - @memberjunction/storage@2.133.0
  - @memberjunction/sqlserver-dataprovider@2.133.0
  - @memberjunction/ai@2.133.0
  - @memberjunction/ai-betty-bot@2.133.0
  - @memberjunction/export-engine@2.133.0
  - @memberjunction/global@2.133.0

## 2.132.0

### Patch Changes

- Updated dependencies [55a2b08]
  - @memberjunction/core@2.132.0
  - @memberjunction/ai-agent-manager@2.132.0
  - @memberjunction/ai-agents@2.132.0
  - @memberjunction/ai-engine-base@2.132.0
  - @memberjunction/ai-core-plus@2.132.0
  - @memberjunction/aiengine@2.132.0
  - @memberjunction/ai-prompts@2.132.0
  - @memberjunction/ai-vector-sync@2.132.0
  - @memberjunction/actions-base@2.132.0
  - @memberjunction/code-execution@2.132.0
  - @memberjunction/actions@2.132.0
  - @memberjunction/communication-types@2.132.0
  - @memberjunction/communication-engine@2.132.0
  - @memberjunction/content-autotagging@2.132.0
  - @memberjunction/external-change-detection@2.132.0
  - @memberjunction/core-entities@2.132.0
  - @memberjunction/core-entities-server@2.132.0
  - @memberjunction/storage@2.132.0
  - @memberjunction/sqlserver-dataprovider@2.132.0
  - @memberjunction/ai@2.132.0
  - @memberjunction/ai-betty-bot@2.132.0
  - @memberjunction/global@2.132.0

## 2.131.0

### Patch Changes

- Updated dependencies [280a4c7]
- Updated dependencies [3604aa1]
- Updated dependencies [81598e3]
- Updated dependencies [d3d2926]
  - @memberjunction/core@2.131.0
  - @memberjunction/ai-agents@2.131.0
  - @memberjunction/ai-agent-manager@2.131.0
  - @memberjunction/ai-engine-base@2.131.0
  - @memberjunction/ai-core-plus@2.131.0
  - @memberjunction/aiengine@2.131.0
  - @memberjunction/ai-prompts@2.131.0
  - @memberjunction/ai-vector-sync@2.131.0
  - @memberjunction/actions-base@2.131.0
  - @memberjunction/code-execution@2.131.0
  - @memberjunction/actions@2.131.0
  - @memberjunction/communication-types@2.131.0
  - @memberjunction/communication-engine@2.131.0
  - @memberjunction/content-autotagging@2.131.0
  - @memberjunction/external-change-detection@2.131.0
  - @memberjunction/core-entities@2.131.0
  - @memberjunction/core-entities-server@2.131.0
  - @memberjunction/storage@2.131.0
  - @memberjunction/sqlserver-dataprovider@2.131.0
  - @memberjunction/ai@2.131.0
  - @memberjunction/ai-betty-bot@2.131.0
  - @memberjunction/global@2.131.0

## 2.130.1

### Patch Changes

- @memberjunction/ai-agent-manager@2.130.1
- @memberjunction/ai-agents@2.130.1
- @memberjunction/ai-engine-base@2.130.1
- @memberjunction/ai@2.130.1
- @memberjunction/ai-core-plus@2.130.1
- @memberjunction/aiengine@2.130.1
- @memberjunction/ai-prompts@2.130.1
- @memberjunction/ai-betty-bot@2.130.1
- @memberjunction/ai-vector-sync@2.130.1
- @memberjunction/actions-base@2.130.1
- @memberjunction/code-execution@2.130.1
- @memberjunction/actions@2.130.1
- @memberjunction/communication-types@2.130.1
- @memberjunction/communication-engine@2.130.1
- @memberjunction/content-autotagging@2.130.1
- @memberjunction/external-change-detection@2.130.1
- @memberjunction/core@2.130.1
- @memberjunction/core-entities@2.130.1
- @memberjunction/core-entities-server@2.130.1
- @memberjunction/global@2.130.1
- @memberjunction/storage@2.130.1
- @memberjunction/sqlserver-dataprovider@2.130.1

## 2.130.0

### Patch Changes

- Updated dependencies [83ae347]
- Updated dependencies [9f2ece4]
- Updated dependencies [02e84a2]
- Updated dependencies [f4e1f05]
  - @memberjunction/ai-agents@2.130.0
  - @memberjunction/ai-engine-base@2.130.0
  - @memberjunction/ai@2.130.0
  - @memberjunction/ai-core-plus@2.130.0
  - @memberjunction/aiengine@2.130.0
  - @memberjunction/ai-prompts@2.130.0
  - @memberjunction/ai-betty-bot@2.130.0
  - @memberjunction/sqlserver-dataprovider@2.130.0
  - @memberjunction/core@2.130.0
  - @memberjunction/ai-agent-manager@2.130.0
  - @memberjunction/core-entities-server@2.130.0
  - @memberjunction/ai-vector-sync@2.130.0
  - @memberjunction/actions@2.130.0
  - @memberjunction/content-autotagging@2.130.0
  - @memberjunction/core-entities@2.130.0
  - @memberjunction/external-change-detection@2.130.0
  - @memberjunction/actions-base@2.130.0
  - @memberjunction/code-execution@2.130.0
  - @memberjunction/communication-types@2.130.0
  - @memberjunction/communication-engine@2.130.0
  - @memberjunction/storage@2.130.0
  - @memberjunction/global@2.130.0

## 2.129.0

### Minor Changes

- c7e38aa: migration

### Patch Changes

- Updated dependencies [c391d7d]
- Updated dependencies [8c412cf]
- Updated dependencies [fbae243]
- Updated dependencies [573179f]
- Updated dependencies [6ce6e67]
- Updated dependencies [0fb62af]
- Updated dependencies [7d42aa5]
- Updated dependencies [c7e38aa]
- Updated dependencies [7a39231]
  - @memberjunction/core@2.129.0
  - @memberjunction/global@2.129.0
  - @memberjunction/sqlserver-dataprovider@2.129.0
  - @memberjunction/ai-agents@2.129.0
  - @memberjunction/ai-core-plus@2.129.0
  - @memberjunction/ai-prompts@2.129.0
  - @memberjunction/ai-engine-base@2.129.0
  - @memberjunction/aiengine@2.129.0
  - @memberjunction/ai-betty-bot@2.129.0
  - @memberjunction/core-entities@2.129.0
  - @memberjunction/core-entities-server@2.129.0
  - @memberjunction/ai-agent-manager@2.129.0
  - @memberjunction/ai-vector-sync@2.129.0
  - @memberjunction/actions-base@2.129.0
  - @memberjunction/code-execution@2.129.0
  - @memberjunction/actions@2.129.0
  - @memberjunction/communication-types@2.129.0
  - @memberjunction/communication-engine@2.129.0
  - @memberjunction/content-autotagging@2.129.0
  - @memberjunction/external-change-detection@2.129.0
  - @memberjunction/storage@2.129.0
  - @memberjunction/ai@2.129.0

## 2.128.0

### Patch Changes

- Updated dependencies [f407abe]
  - @memberjunction/core@2.128.0
  - @memberjunction/ai-prompts@2.128.0
  - @memberjunction/core-entities@2.128.0
  - @memberjunction/ai-agent-manager@2.128.0
  - @memberjunction/ai-agents@2.128.0
  - @memberjunction/ai-engine-base@2.128.0
  - @memberjunction/ai-core-plus@2.128.0
  - @memberjunction/aiengine@2.128.0
  - @memberjunction/ai-vector-sync@2.128.0
  - @memberjunction/actions-base@2.128.0
  - @memberjunction/code-execution@2.128.0
  - @memberjunction/actions@2.128.0
  - @memberjunction/communication-types@2.128.0
  - @memberjunction/communication-engine@2.128.0
  - @memberjunction/content-autotagging@2.128.0
  - @memberjunction/external-change-detection@2.128.0
  - @memberjunction/core-entities-server@2.128.0
  - @memberjunction/storage@2.128.0
  - @memberjunction/sqlserver-dataprovider@2.128.0
  - @memberjunction/ai@2.128.0
  - @memberjunction/ai-betty-bot@2.128.0
  - @memberjunction/global@2.128.0

## 2.127.0

### Patch Changes

- Updated dependencies [0e56e97]
- Updated dependencies [c7c3378]
- Updated dependencies [b748848]
  - @memberjunction/ai-agents@2.127.0
  - @memberjunction/ai-core-plus@2.127.0
  - @memberjunction/core@2.127.0
  - @memberjunction/global@2.127.0
  - @memberjunction/core-entities@2.127.0
  - @memberjunction/core-entities-server@2.127.0
  - @memberjunction/ai-agent-manager@2.127.0
  - @memberjunction/aiengine@2.127.0
  - @memberjunction/ai-prompts@2.127.0
  - @memberjunction/actions@2.127.0
  - @memberjunction/ai-engine-base@2.127.0
  - @memberjunction/ai-vector-sync@2.127.0
  - @memberjunction/actions-base@2.127.0
  - @memberjunction/code-execution@2.127.0
  - @memberjunction/communication-types@2.127.0
  - @memberjunction/communication-engine@2.127.0
  - @memberjunction/content-autotagging@2.127.0
  - @memberjunction/external-change-detection@2.127.0
  - @memberjunction/storage@2.127.0
  - @memberjunction/sqlserver-dataprovider@2.127.0
  - @memberjunction/ai@2.127.0
  - @memberjunction/ai-betty-bot@2.127.0

## 2.126.1

### Patch Changes

- @memberjunction/ai-agent-manager@2.126.1
- @memberjunction/ai-agents@2.126.1
- @memberjunction/ai-engine-base@2.126.1
- @memberjunction/ai@2.126.1
- @memberjunction/ai-core-plus@2.126.1
- @memberjunction/aiengine@2.126.1
- @memberjunction/ai-prompts@2.126.1
- @memberjunction/ai-betty-bot@2.126.1
- @memberjunction/ai-vector-sync@2.126.1
- @memberjunction/actions-base@2.126.1
- @memberjunction/code-execution@2.126.1
- @memberjunction/actions@2.126.1
- @memberjunction/communication-types@2.126.1
- @memberjunction/communication-engine@2.126.1
- @memberjunction/content-autotagging@2.126.1
- @memberjunction/external-change-detection@2.126.1
- @memberjunction/core@2.126.1
- @memberjunction/core-entities@2.126.1
- @memberjunction/core-entities-server@2.126.1
- @memberjunction/global@2.126.1
- @memberjunction/storage@2.126.1
- @memberjunction/sqlserver-dataprovider@2.126.1

## 2.126.0

### Patch Changes

- Updated dependencies [d424fce]
- Updated dependencies [4d1d468]
- Updated dependencies [703221e]
  - @memberjunction/ai-agents@2.126.0
  - @memberjunction/communication-types@2.126.0
  - @memberjunction/core@2.126.0
  - @memberjunction/ai-agent-manager@2.126.0
  - @memberjunction/core-entities-server@2.126.0
  - @memberjunction/communication-engine@2.126.0
  - @memberjunction/ai-engine-base@2.126.0
  - @memberjunction/ai-core-plus@2.126.0
  - @memberjunction/aiengine@2.126.0
  - @memberjunction/ai-prompts@2.126.0
  - @memberjunction/ai-vector-sync@2.126.0
  - @memberjunction/actions-base@2.126.0
  - @memberjunction/code-execution@2.126.0
  - @memberjunction/actions@2.126.0
  - @memberjunction/content-autotagging@2.126.0
  - @memberjunction/external-change-detection@2.126.0
  - @memberjunction/core-entities@2.126.0
  - @memberjunction/storage@2.126.0
  - @memberjunction/sqlserver-dataprovider@2.126.0
  - @memberjunction/ai@2.126.0
  - @memberjunction/ai-betty-bot@2.126.0
  - @memberjunction/global@2.126.0

## 2.125.0

### Patch Changes

- Updated dependencies [e1569fc]
- Updated dependencies [bd4aa3d]
- Updated dependencies [a692034]
  - @memberjunction/communication-types@2.125.0
  - @memberjunction/communication-engine@2.125.0
  - @memberjunction/core@2.125.0
  - @memberjunction/core-entities@2.125.0
  - @memberjunction/ai-agent-manager@2.125.0
  - @memberjunction/ai-agents@2.125.0
  - @memberjunction/ai-engine-base@2.125.0
  - @memberjunction/ai-core-plus@2.125.0
  - @memberjunction/aiengine@2.125.0
  - @memberjunction/ai-prompts@2.125.0
  - @memberjunction/ai-vector-sync@2.125.0
  - @memberjunction/actions-base@2.125.0
  - @memberjunction/code-execution@2.125.0
  - @memberjunction/actions@2.125.0
  - @memberjunction/content-autotagging@2.125.0
  - @memberjunction/external-change-detection@2.125.0
  - @memberjunction/core-entities-server@2.125.0
  - @memberjunction/storage@2.125.0
  - @memberjunction/sqlserver-dataprovider@2.125.0
  - @memberjunction/ai@2.125.0
  - @memberjunction/ai-betty-bot@2.125.0
  - @memberjunction/global@2.125.0

## 2.124.0

### Patch Changes

- Updated dependencies [75058a9]
- Updated dependencies [4b2181d]
- Updated dependencies [cabe329]
- Updated dependencies [629cf5a]
  - @memberjunction/core@2.124.0
  - @memberjunction/core-entities@2.124.0
  - @memberjunction/ai-agents@2.124.0
  - @memberjunction/ai-core-plus@2.124.0
  - @memberjunction/ai-prompts@2.124.0
  - @memberjunction/ai-agent-manager@2.124.0
  - @memberjunction/ai-engine-base@2.124.0
  - @memberjunction/aiengine@2.124.0
  - @memberjunction/ai-vector-sync@2.124.0
  - @memberjunction/actions-base@2.124.0
  - @memberjunction/code-execution@2.124.0
  - @memberjunction/actions@2.124.0
  - @memberjunction/communication-types@2.124.0
  - @memberjunction/communication-engine@2.124.0
  - @memberjunction/content-autotagging@2.124.0
  - @memberjunction/external-change-detection@2.124.0
  - @memberjunction/core-entities-server@2.124.0
  - @memberjunction/storage@2.124.0
  - @memberjunction/sqlserver-dataprovider@2.124.0
  - @memberjunction/ai@2.124.0
  - @memberjunction/ai-betty-bot@2.124.0
  - @memberjunction/global@2.124.0

## 2.123.1

### Patch Changes

- @memberjunction/ai-agent-manager@2.123.1
- @memberjunction/ai-agents@2.123.1
- @memberjunction/ai-engine-base@2.123.1
- @memberjunction/ai@2.123.1
- @memberjunction/ai-core-plus@2.123.1
- @memberjunction/aiengine@2.123.1
- @memberjunction/ai-prompts@2.123.1
- @memberjunction/ai-betty-bot@2.123.1
- @memberjunction/ai-vector-sync@2.123.1
- @memberjunction/actions-base@2.123.1
- @memberjunction/code-execution@2.123.1
- @memberjunction/actions@2.123.1
- @memberjunction/communication-types@2.123.1
- @memberjunction/communication-engine@2.123.1
- @memberjunction/content-autotagging@2.123.1
- @memberjunction/external-change-detection@2.123.1
- @memberjunction/core@2.123.1
- @memberjunction/core-entities@2.123.1
- @memberjunction/core-entities-server@2.123.1
- @memberjunction/global@2.123.1
- @memberjunction/storage@2.123.1
- @memberjunction/sqlserver-dataprovider@2.123.1

## 2.123.0

### Patch Changes

- Updated dependencies [0944f59]
  - @memberjunction/ai-agents@2.123.0
  - @memberjunction/ai-core-plus@2.123.0
  - @memberjunction/ai-agent-manager@2.123.0
  - @memberjunction/aiengine@2.123.0
  - @memberjunction/ai-prompts@2.123.0
  - @memberjunction/actions@2.123.0
  - @memberjunction/core-entities-server@2.123.0
  - @memberjunction/ai-vector-sync@2.123.0
  - @memberjunction/content-autotagging@2.123.0
  - @memberjunction/sqlserver-dataprovider@2.123.0
  - @memberjunction/external-change-detection@2.123.0
  - @memberjunction/communication-engine@2.123.0
  - @memberjunction/ai-engine-base@2.123.0
  - @memberjunction/ai@2.123.0
  - @memberjunction/ai-betty-bot@2.123.0
  - @memberjunction/actions-base@2.123.0
  - @memberjunction/code-execution@2.123.0
  - @memberjunction/communication-types@2.123.0
  - @memberjunction/core@2.123.0
  - @memberjunction/core-entities@2.123.0
  - @memberjunction/global@2.123.0
  - @memberjunction/storage@2.123.0

## 2.122.2

### Patch Changes

- 81f0c44: Add comprehensive dependency management system with automated detection and fixes, optimize migration validation workflow to only trigger on migration file changes
- Updated dependencies [81f0c44]
  - @memberjunction/ai-agent-manager@2.122.2
  - @memberjunction/ai-agents@2.122.2
  - @memberjunction/ai-prompts@2.122.2
  - @memberjunction/ai-vector-sync@2.122.2
  - @memberjunction/content-autotagging@2.122.2
  - @memberjunction/core-entities@2.122.2
  - @memberjunction/core-entities-server@2.122.2
  - @memberjunction/sqlserver-dataprovider@2.122.2
  - @memberjunction/actions@2.122.2
  - @memberjunction/ai-engine-base@2.122.2
  - @memberjunction/ai-core-plus@2.122.2
  - @memberjunction/aiengine@2.122.2
  - @memberjunction/actions-base@2.122.2
  - @memberjunction/communication-types@2.122.2
  - @memberjunction/communication-engine@2.122.2
  - @memberjunction/external-change-detection@2.122.2
  - @memberjunction/storage@2.122.2
  - @memberjunction/ai@2.122.2
  - @memberjunction/ai-betty-bot@2.122.2
  - @memberjunction/code-execution@2.122.2
  - @memberjunction/core@2.122.2
  - @memberjunction/global@2.122.2

## 2.122.1

### Patch Changes

- @memberjunction/ai-agents@2.122.1
- @memberjunction/ai-engine-base@2.122.1
- @memberjunction/ai-core-plus@2.122.1
- @memberjunction/aiengine@2.122.1
- @memberjunction/ai-vector-sync@2.122.1
- @memberjunction/code-execution@2.122.1
- @memberjunction/actions@2.122.1
- @memberjunction/communication-engine@2.122.1
- @memberjunction/content-autotagging@2.122.1
- @memberjunction/external-change-detection@2.122.1
- @memberjunction/core@2.122.1
- @memberjunction/core-entities@2.122.1
- @memberjunction/core-entities-server@2.122.1
- @memberjunction/global@2.122.1
- @memberjunction/storage@2.122.1
- @memberjunction/sqlserver-dataprovider@2.122.1

## 2.122.0

### Patch Changes

- Updated dependencies [6de83ec]
- Updated dependencies [c989c45]
  - @memberjunction/core@2.122.0
  - @memberjunction/core-entities-server@2.122.0
  - @memberjunction/sqlserver-dataprovider@2.122.0
  - @memberjunction/core-entities@2.122.0
  - @memberjunction/ai-agents@2.122.0
  - @memberjunction/ai-engine-base@2.122.0
  - @memberjunction/ai-core-plus@2.122.0
  - @memberjunction/aiengine@2.122.0
  - @memberjunction/ai-vector-sync@2.122.0
  - @memberjunction/code-execution@2.122.0
  - @memberjunction/actions@2.122.0
  - @memberjunction/communication-engine@2.122.0
  - @memberjunction/content-autotagging@2.122.0
  - @memberjunction/external-change-detection@2.122.0
  - @memberjunction/storage@2.122.0
  - @memberjunction/global@2.122.0

## 2.121.0

### Patch Changes

- Updated dependencies [a2bef0a]
- Updated dependencies [7d5a046]
  - @memberjunction/core@2.121.0
  - @memberjunction/ai-agents@2.121.0
  - @memberjunction/ai-engine-base@2.121.0
  - @memberjunction/ai-core-plus@2.121.0
  - @memberjunction/aiengine@2.121.0
  - @memberjunction/ai-vector-sync@2.121.0
  - @memberjunction/code-execution@2.121.0
  - @memberjunction/actions@2.121.0
  - @memberjunction/communication-engine@2.121.0
  - @memberjunction/content-autotagging@2.121.0
  - @memberjunction/external-change-detection@2.121.0
  - @memberjunction/core-entities@2.121.0
  - @memberjunction/core-entities-server@2.121.0
  - @memberjunction/storage@2.121.0
  - @memberjunction/sqlserver-dataprovider@2.121.0
  - @memberjunction/global@2.121.0

## 2.120.0

### Patch Changes

- Updated dependencies [3074b66]
- Updated dependencies [60a1831]
- Updated dependencies [5dc805c]
  - @memberjunction/core@2.120.0
  - @memberjunction/ai-agents@2.120.0
  - @memberjunction/ai-engine-base@2.120.0
  - @memberjunction/ai-core-plus@2.120.0
  - @memberjunction/aiengine@2.120.0
  - @memberjunction/ai-vector-sync@2.120.0
  - @memberjunction/code-execution@2.120.0
  - @memberjunction/actions@2.120.0
  - @memberjunction/communication-engine@2.120.0
  - @memberjunction/content-autotagging@2.120.0
  - @memberjunction/external-change-detection@2.120.0
  - @memberjunction/core-entities@2.120.0
  - @memberjunction/core-entities-server@2.120.0
  - @memberjunction/storage@2.120.0
  - @memberjunction/sqlserver-dataprovider@2.120.0
  - @memberjunction/global@2.120.0

## 2.119.0

### Patch Changes

- Updated dependencies [7dd7cca]
- Updated dependencies [62790f4]
- Updated dependencies [0a133df]
  - @memberjunction/core@2.119.0
  - @memberjunction/ai-agents@2.119.0
  - @memberjunction/ai-core-plus@2.119.0
  - @memberjunction/ai-engine-base@2.119.0
  - @memberjunction/aiengine@2.119.0
  - @memberjunction/ai-vector-sync@2.119.0
  - @memberjunction/code-execution@2.119.0
  - @memberjunction/actions@2.119.0
  - @memberjunction/communication-engine@2.119.0
  - @memberjunction/content-autotagging@2.119.0
  - @memberjunction/external-change-detection@2.119.0
  - @memberjunction/core-entities@2.119.0
  - @memberjunction/core-entities-server@2.119.0
  - @memberjunction/storage@2.119.0
  - @memberjunction/sqlserver-dataprovider@2.119.0
  - @memberjunction/global@2.119.0

## 2.118.0

### Patch Changes

- Updated dependencies [a2901ff]
- Updated dependencies [264c57a]
- Updated dependencies [a49a7a8]
- Updated dependencies [096ece6]
- Updated dependencies [7dcfd9c]
- Updated dependencies [78721d8]
  - @memberjunction/ai-agents@2.118.0
  - @memberjunction/core-entities@2.118.0
  - @memberjunction/ai-core-plus@2.118.0
  - @memberjunction/core-entities-server@2.118.0
  - @memberjunction/core@2.118.0
  - @memberjunction/ai-engine-base@2.118.0
  - @memberjunction/aiengine@2.118.0
  - @memberjunction/actions@2.118.0
  - @memberjunction/communication-engine@2.118.0
  - @memberjunction/content-autotagging@2.118.0
  - @memberjunction/external-change-detection@2.118.0
  - @memberjunction/storage@2.118.0
  - @memberjunction/sqlserver-dataprovider@2.118.0
  - @memberjunction/ai-vector-sync@2.118.0
  - @memberjunction/code-execution@2.118.0
  - @memberjunction/global@2.118.0

## 2.117.0

### Patch Changes

- Updated dependencies [36db9d9]
- Updated dependencies [8c092ec]
  - @memberjunction/ai-agents@2.117.0
  - @memberjunction/core@2.117.0
  - @memberjunction/ai-engine-base@2.117.0
  - @memberjunction/ai-core-plus@2.117.0
  - @memberjunction/aiengine@2.117.0
  - @memberjunction/ai-vector-sync@2.117.0
  - @memberjunction/code-execution@2.117.0
  - @memberjunction/actions@2.117.0
  - @memberjunction/communication-engine@2.117.0
  - @memberjunction/content-autotagging@2.117.0
  - @memberjunction/external-change-detection@2.117.0
  - @memberjunction/core-entities@2.117.0
  - @memberjunction/core-entities-server@2.117.0
  - @memberjunction/storage@2.117.0
  - @memberjunction/sqlserver-dataprovider@2.117.0
  - @memberjunction/global@2.117.0

## 2.116.0

### Patch Changes

- Updated dependencies [81bb7a4]
- Updated dependencies [a8d5592]
  - @memberjunction/core@2.116.0
  - @memberjunction/global@2.116.0
  - @memberjunction/ai-agents@2.116.0
  - @memberjunction/ai-engine-base@2.116.0
  - @memberjunction/ai-core-plus@2.116.0
  - @memberjunction/aiengine@2.116.0
  - @memberjunction/ai-vector-sync@2.116.0
  - @memberjunction/code-execution@2.116.0
  - @memberjunction/actions@2.116.0
  - @memberjunction/communication-engine@2.116.0
  - @memberjunction/content-autotagging@2.116.0
  - @memberjunction/external-change-detection@2.116.0
  - @memberjunction/core-entities@2.116.0
  - @memberjunction/core-entities-server@2.116.0
  - @memberjunction/storage@2.116.0
  - @memberjunction/sqlserver-dataprovider@2.116.0

## 2.115.0

### Minor Changes

- c29e21b: migration
- 2e0fe8b: Migration

### Patch Changes

- Updated dependencies [6378103]
- Updated dependencies [c29e21b]
- Updated dependencies [2e0fe8b]
  - @memberjunction/ai-agents@2.115.0
  - @memberjunction/code-execution@2.115.0
  - @memberjunction/aiengine@2.115.0
  - @memberjunction/ai-vector-sync@2.115.0
  - @memberjunction/actions@2.115.0
  - @memberjunction/content-autotagging@2.115.0
  - @memberjunction/core-entities-server@2.115.0
  - @memberjunction/sqlserver-dataprovider@2.115.0
  - @memberjunction/external-change-detection@2.115.0
  - @memberjunction/communication-engine@2.115.0
  - @memberjunction/ai-engine-base@2.115.0
  - @memberjunction/ai-core-plus@2.115.0
  - @memberjunction/core@2.115.0
  - @memberjunction/core-entities@2.115.0
  - @memberjunction/global@2.115.0
  - @memberjunction/storage@2.115.0

## 2.114.0

### Minor Changes

- 3e2fe1d: Migration

### Patch Changes

- Updated dependencies [683eaeb]
- Updated dependencies [7f46575]
- Updated dependencies [9af02f0]
  - @memberjunction/ai-agents@2.114.0
  - @memberjunction/ai-engine-base@2.114.0
  - @memberjunction/ai-core-plus@2.114.0
  - @memberjunction/aiengine@2.114.0
  - @memberjunction/ai-vector-sync@2.114.0
  - @memberjunction/code-execution@2.114.0
  - @memberjunction/actions@2.114.0
  - @memberjunction/communication-engine@2.114.0
  - @memberjunction/content-autotagging@2.114.0
  - @memberjunction/external-change-detection@2.114.0
  - @memberjunction/core@2.114.0
  - @memberjunction/core-entities@2.114.0
  - @memberjunction/core-entities-server@2.114.0
  - @memberjunction/global@2.114.0
  - @memberjunction/storage@2.114.0
  - @memberjunction/sqlserver-dataprovider@2.114.0

## 2.113.2

### Patch Changes

- Updated dependencies [61d1df4]
  - @memberjunction/core@2.113.2
  - @memberjunction/ai-agents@2.113.2
  - @memberjunction/ai-engine-base@2.113.2
  - @memberjunction/ai-core-plus@2.113.2
  - @memberjunction/aiengine@2.113.2
  - @memberjunction/ai-vector-sync@2.113.2
  - @memberjunction/code-execution@2.113.2
  - @memberjunction/actions@2.113.2
  - @memberjunction/communication-engine@2.113.2
  - @memberjunction/content-autotagging@2.113.2
  - @memberjunction/external-change-detection@2.113.2
  - @memberjunction/core-entities@2.113.2
  - @memberjunction/core-entities-server@2.113.2
  - @memberjunction/storage@2.113.2
  - @memberjunction/sqlserver-dataprovider@2.113.2
  - @memberjunction/global@2.113.2

## 2.112.0

### Minor Changes

- 2ac2120: migration

### Patch Changes

- 621960a: Patch
- Updated dependencies [2ac2120]
- Updated dependencies [e237ca9]
- Updated dependencies [c126b59]
- Updated dependencies [2ac2120]
- Updated dependencies [ed74bb8]
- Updated dependencies [2ac2120]
  - @memberjunction/ai-agents@2.112.0
  - @memberjunction/sqlserver-dataprovider@2.112.0
  - @memberjunction/aiengine@2.112.0
  - @memberjunction/global@2.112.0
  - @memberjunction/storage@2.112.0
  - @memberjunction/ai-core-plus@2.112.0
  - @memberjunction/external-change-detection@2.112.0
  - @memberjunction/core-entities-server@2.112.0
  - @memberjunction/ai-vector-sync@2.112.0
  - @memberjunction/actions@2.112.0
  - @memberjunction/content-autotagging@2.112.0
  - @memberjunction/ai-engine-base@2.112.0
  - @memberjunction/code-execution@2.112.0
  - @memberjunction/communication-engine@2.112.0
  - @memberjunction/core@2.112.0
  - @memberjunction/core-entities@2.112.0

## 2.110.1

### Patch Changes

- 47733e0: Remove broken Vega packages from dependencies and remove implementation of Create SVG Chart action.
  - @memberjunction/ai-agents@2.110.1
  - @memberjunction/ai-engine-base@2.110.1
  - @memberjunction/ai-core-plus@2.110.1
  - @memberjunction/aiengine@2.110.1
  - @memberjunction/ai-vector-sync@2.110.1
  - @memberjunction/code-execution@2.110.1
  - @memberjunction/actions@2.110.1
  - @memberjunction/communication-engine@2.110.1
  - @memberjunction/content-autotagging@2.110.1
  - @memberjunction/external-change-detection@2.110.1
  - @memberjunction/core@2.110.1
  - @memberjunction/core-entities@2.110.1
  - @memberjunction/core-entities-server@2.110.1
  - @memberjunction/global@2.110.1
  - @memberjunction/storage@2.110.1
  - @memberjunction/sqlserver-dataprovider@2.110.1

## 2.110.0

### Minor Changes

- c8b9aca: Migration

### Patch Changes

- 02d72ff: - Sort Zod schema entity field values by sequence in CodeGen for consistent ordering
  - Add unique constraints to QueryCategory and Query tables to prevent duplicates
  - Improve concurrent query creation handling in CreateQueryResolver
  - Fix metadata provider usage in entity server classes
  - Remove automatic error logging from SQLServerDataProvider
- Updated dependencies [02d72ff]
- Updated dependencies [d2d7ab9]
- Updated dependencies [c8b9aca]
- Updated dependencies [93c00ac]
- Updated dependencies [8f1384a]
  - @memberjunction/core-entities@2.110.0
  - @memberjunction/sqlserver-dataprovider@2.110.0
  - @memberjunction/core-entities-server@2.110.0
  - @memberjunction/ai-core-plus@2.110.0
  - @memberjunction/ai-agents@2.110.0
  - @memberjunction/communication-engine@2.110.0
  - @memberjunction/ai-engine-base@2.110.0
  - @memberjunction/aiengine@2.110.0
  - @memberjunction/actions@2.110.0
  - @memberjunction/content-autotagging@2.110.0
  - @memberjunction/external-change-detection@2.110.0
  - @memberjunction/storage@2.110.0
  - @memberjunction/ai-vector-sync@2.110.0
  - @memberjunction/code-execution@2.110.0
  - @memberjunction/core@2.110.0
  - @memberjunction/global@2.110.0

## 2.109.0

### Minor Changes

- a38989b: Migration

### Patch Changes

- Updated dependencies [6e45c17]
- Updated dependencies [e2a6338]
- Updated dependencies [a38989b]
  - @memberjunction/core-entities@2.109.0
  - @memberjunction/ai-agents@2.109.0
  - @memberjunction/ai-core-plus@2.109.0
  - @memberjunction/aiengine@2.109.0
  - @memberjunction/ai-engine-base@2.109.0
  - @memberjunction/actions@2.109.0
  - @memberjunction/communication-engine@2.109.0
  - @memberjunction/content-autotagging@2.109.0
  - @memberjunction/external-change-detection@2.109.0
  - @memberjunction/core-entities-server@2.109.0
  - @memberjunction/storage@2.109.0
  - @memberjunction/sqlserver-dataprovider@2.109.0
  - @memberjunction/ai-vector-sync@2.109.0
  - @memberjunction/code-execution@2.109.0
  - @memberjunction/core@2.109.0
  - @memberjunction/global@2.109.0

## 2.108.0

### Minor Changes

- 5d51137: Major enhancement to the Sage conversation manager agent adding semantic agent search using local embeddings, scheduling job actions, improved prompts, agent permission checking, and user plan confirmation workflow.
- 30ec87a: migration needed
- 4a7e34c: Migration
- c8983c6: migration
- 656d86c: Migration

### Patch Changes

- 687e2ae: UI Fixes for Conversation Artifacts and Refactoring of the Agent Embedding System
- Updated dependencies [5d51137]
- Updated dependencies [687e2ae]
- Updated dependencies [d205a6c]
- Updated dependencies [656d86c]
  - @memberjunction/ai-agents@2.108.0
  - @memberjunction/aiengine@2.108.0
  - @memberjunction/ai-core-plus@2.108.0
  - @memberjunction/actions@2.108.0
  - @memberjunction/core-entities@2.108.0
  - @memberjunction/ai-vector-sync@2.108.0
  - @memberjunction/content-autotagging@2.108.0
  - @memberjunction/core-entities-server@2.108.0
  - @memberjunction/sqlserver-dataprovider@2.108.0
  - @memberjunction/ai-engine-base@2.108.0
  - @memberjunction/communication-engine@2.108.0
  - @memberjunction/external-change-detection@2.108.0
  - @memberjunction/storage@2.108.0
  - @memberjunction/code-execution@2.108.0
  - @memberjunction/core@2.108.0
  - @memberjunction/global@2.108.0

## 2.107.0

### Minor Changes

- 0dd1d04: migration
- af67760: migration

### Patch Changes

- Updated dependencies [0dd1d04]
  - @memberjunction/storage@2.107.0
  - @memberjunction/ai-core-plus@2.107.0
  - @memberjunction/ai-vector-sync@2.107.0
  - @memberjunction/actions@2.107.0
  - @memberjunction/communication-engine@2.107.0
  - @memberjunction/content-autotagging@2.107.0
  - @memberjunction/external-change-detection@2.107.0
  - @memberjunction/core@2.107.0
  - @memberjunction/core-entities@2.107.0
  - @memberjunction/core-entities-server@2.107.0
  - @memberjunction/global@2.107.0
  - @memberjunction/sqlserver-dataprovider@2.107.0

## 2.106.0

### Patch Changes

- Updated dependencies [6f2cd0c]
  - @memberjunction/communication-engine@2.106.0
  - @memberjunction/ai-core-plus@2.106.0
  - @memberjunction/ai-vector-sync@2.106.0
  - @memberjunction/actions@2.106.0
  - @memberjunction/content-autotagging@2.106.0
  - @memberjunction/external-change-detection@2.106.0
  - @memberjunction/core@2.106.0
  - @memberjunction/core-entities@2.106.0
  - @memberjunction/core-entities-server@2.106.0
  - @memberjunction/global@2.106.0
  - @memberjunction/storage@2.106.0

## 2.105.0

### Patch Changes

- Updated dependencies [4807f35]
- Updated dependencies [9b67e0c]
  - @memberjunction/ai-core-plus@2.105.0
  - @memberjunction/core-entities@2.105.0
  - @memberjunction/ai-vector-sync@2.105.0
  - @memberjunction/content-autotagging@2.105.0
  - @memberjunction/core-entities-server@2.105.0
  - @memberjunction/actions@2.105.0
  - @memberjunction/communication-engine@2.105.0
  - @memberjunction/external-change-detection@2.105.0
  - @memberjunction/storage@2.105.0
  - @memberjunction/core@2.105.0
  - @memberjunction/global@2.105.0

## 2.104.0

### Patch Changes

- 8f2a4fa: Enhance Web Page Content action with comprehensive format support (resolves #1414)

  **New Format Support**:
  - JSON APIs, PDF, DOCX, XML, CSV, HTML, and images
  - Intelligent content type detection from headers and file extensions
  - New 'auto' mode for automatic format selection (default)

  **Improvements**:
  - Enhanced HTML to Markdown conversion (Turndown library)
  - Robust HTML parsing with JSDOM
  - Increased default MaxContentLength to 100,000 characters
  - Fix '[object Object]' display in Prompt Runner UI

- 3f71ef4: Add new storage actions and external API integrations
  - Add 13 individual file storage actions
  - Add Gamma API integration for AI-powered presentation generation
  - Add Perplexity Search action for AI-powered web search with
    citations
  - Add centralized configuration system for MJStorage drivers and
    Core Actions
  - Complete Box SDK v10 migration for BoxFileStorage driver
  - Fix Box storage driver API endpoint errors (405 Method Not
    Allowed)
  - Fix CLI action parameter passing bug

- Updated dependencies [2ff5428]
- Updated dependencies [4567af3]
- Updated dependencies [9ad6353]
- Updated dependencies [3f71ef4]
  - @memberjunction/global@2.104.0
  - @memberjunction/core-entities-server@2.104.0
  - @memberjunction/ai-core-plus@2.104.0
  - @memberjunction/core-entities@2.104.0
  - @memberjunction/storage@2.104.0
  - @memberjunction/actions@2.104.0
  - @memberjunction/ai-vector-sync@2.104.0
  - @memberjunction/communication-engine@2.104.0
  - @memberjunction/content-autotagging@2.104.0
  - @memberjunction/external-change-detection@2.104.0
  - @memberjunction/core@2.104.0

## 2.103.0

### Patch Changes

- addf572: Bump all packages to 2.101.0
- Updated dependencies [bd75336]
- Updated dependencies [addf572]
- Updated dependencies [3ba01de]
- Updated dependencies [a38eec3]
  - @memberjunction/core@2.103.0
  - @memberjunction/external-change-detection@2.103.0
  - @memberjunction/communication-engine@2.103.0
  - @memberjunction/core-entities-server@2.103.0
  - @memberjunction/content-autotagging@2.103.0
  - @memberjunction/ai-vector-sync@2.103.0
  - @memberjunction/actions@2.103.0
  - @memberjunction/core-entities@2.103.0
  - @memberjunction/ai-core-plus@2.103.0
  - @memberjunction/global@2.103.0

## 2.100.3

### Patch Changes

- @memberjunction/core-entities@2.100.3
- @memberjunction/ai-core-plus@2.100.3
- @memberjunction/actions@2.100.3
- @memberjunction/communication-engine@2.100.3
- @memberjunction/content-autotagging@2.100.3
- @memberjunction/external-change-detection@2.100.3
- @memberjunction/core-entities-server@2.100.3
- @memberjunction/ai-vector-sync@2.100.3
- @memberjunction/core@2.100.3
- @memberjunction/global@2.100.3

## 2.100.2

### Patch Changes

- @memberjunction/ai-core-plus@2.100.2
- @memberjunction/ai-vector-sync@2.100.2
- @memberjunction/actions@2.100.2
- @memberjunction/communication-engine@2.100.2
- @memberjunction/content-autotagging@2.100.2
- @memberjunction/external-change-detection@2.100.2
- @memberjunction/core@2.100.2
- @memberjunction/core-entities@2.100.2
- @memberjunction/core-entities-server@2.100.2
- @memberjunction/global@2.100.2

## 2.100.1

### Patch Changes

- @memberjunction/ai-core-plus@2.100.1
- @memberjunction/ai-vector-sync@2.100.1
- @memberjunction/actions@2.100.1
- @memberjunction/communication-engine@2.100.1
- @memberjunction/content-autotagging@2.100.1
- @memberjunction/external-change-detection@2.100.1
- @memberjunction/core@2.100.1
- @memberjunction/core-entities@2.100.1
- @memberjunction/core-entities-server@2.100.1
- @memberjunction/global@2.100.1

## 2.100.0

### Patch Changes

- Updated dependencies [5f76e3a]
- Updated dependencies [ffc2c1a]
  - @memberjunction/core@2.100.0
  - @memberjunction/core-entities@2.100.0
  - @memberjunction/ai-core-plus@2.100.0
  - @memberjunction/ai-vector-sync@2.100.0
  - @memberjunction/actions@2.100.0
  - @memberjunction/communication-engine@2.100.0
  - @memberjunction/content-autotagging@2.100.0
  - @memberjunction/external-change-detection@2.100.0
  - @memberjunction/core-entities-server@2.100.0
  - @memberjunction/global@2.100.0

## 2.99.0

### Patch Changes

- Updated dependencies [eb7677d]
- Updated dependencies [8bbb0a9]
  - @memberjunction/core-entities@2.99.0
  - @memberjunction/core@2.99.0
  - @memberjunction/ai-core-plus@2.99.0
  - @memberjunction/actions@2.99.0
  - @memberjunction/communication-engine@2.99.0
  - @memberjunction/content-autotagging@2.99.0
  - @memberjunction/external-change-detection@2.99.0
  - @memberjunction/core-entities-server@2.99.0
  - @memberjunction/ai-vector-sync@2.99.0
  - @memberjunction/global@2.99.0

## 2.98.0

### Patch Changes

- @memberjunction/ai-core-plus@2.98.0
- @memberjunction/ai-vector-sync@2.98.0
- @memberjunction/actions@2.98.0
- @memberjunction/communication-engine@2.98.0
- @memberjunction/content-autotagging@2.98.0
- @memberjunction/external-change-detection@2.98.0
- @memberjunction/core@2.98.0
- @memberjunction/core-entities@2.98.0
- @memberjunction/core-entities-server@2.98.0
- @memberjunction/global@2.98.0

## 2.97.0

### Patch Changes

- @memberjunction/core-entities@2.97.0
- @memberjunction/communication-engine@2.97.0
- @memberjunction/ai-core-plus@2.97.0
- @memberjunction/actions@2.97.0
- @memberjunction/content-autotagging@2.97.0
- @memberjunction/external-change-detection@2.97.0
- @memberjunction/core-entities-server@2.97.0
- @memberjunction/ai-vector-sync@2.97.0
- @memberjunction/core@2.97.0
- @memberjunction/global@2.97.0

## 2.96.0

### Patch Changes

- Updated dependencies [01dcfde]
  - @memberjunction/core@2.96.0
  - @memberjunction/ai-core-plus@2.96.0
  - @memberjunction/ai-vector-sync@2.96.0
  - @memberjunction/actions@2.96.0
  - @memberjunction/communication-engine@2.96.0
  - @memberjunction/content-autotagging@2.96.0
  - @memberjunction/external-change-detection@2.96.0
  - @memberjunction/core-entities@2.96.0
  - @memberjunction/core-entities-server@2.96.0
  - @memberjunction/global@2.96.0

## 2.95.0

### Patch Changes

- Updated dependencies [a54c014]
  - @memberjunction/core@2.95.0
  - @memberjunction/ai-core-plus@2.95.0
  - @memberjunction/ai-vector-sync@2.95.0
  - @memberjunction/actions@2.95.0
  - @memberjunction/communication-engine@2.95.0
  - @memberjunction/content-autotagging@2.95.0
  - @memberjunction/external-change-detection@2.95.0
  - @memberjunction/core-entities@2.95.0
  - @memberjunction/core-entities-server@2.95.0
  - @memberjunction/global@2.95.0

## 2.94.0

### Patch Changes

- @memberjunction/core-entities@2.94.0
- @memberjunction/ai-core-plus@2.94.0
- @memberjunction/actions@2.94.0
- @memberjunction/communication-engine@2.94.0
- @memberjunction/content-autotagging@2.94.0
- @memberjunction/external-change-detection@2.94.0
- @memberjunction/core-entities-server@2.94.0
- @memberjunction/ai-vector-sync@2.94.0
- @memberjunction/core@2.94.0
- @memberjunction/global@2.94.0

## 2.93.0

### Patch Changes

- Updated dependencies [f8757aa]
- Updated dependencies [103e4a9]
- Updated dependencies [7f465b5]
  - @memberjunction/core@2.93.0
  - @memberjunction/core-entities@2.93.0
  - @memberjunction/ai-core-plus@2.93.0
  - @memberjunction/ai-vector-sync@2.93.0
  - @memberjunction/actions@2.93.0
  - @memberjunction/communication-engine@2.93.0
  - @memberjunction/content-autotagging@2.93.0
  - @memberjunction/external-change-detection@2.93.0
  - @memberjunction/core-entities-server@2.93.0
  - @memberjunction/global@2.93.0

## 2.92.0

### Patch Changes

- Updated dependencies [8fb03df]
- Updated dependencies [5817bac]
  - @memberjunction/core@2.92.0
  - @memberjunction/core-entities@2.92.0
  - @memberjunction/core-entities-server@2.92.0
  - @memberjunction/ai-core-plus@2.92.0
  - @memberjunction/ai-vector-sync@2.92.0
  - @memberjunction/actions@2.92.0
  - @memberjunction/communication-engine@2.92.0
  - @memberjunction/content-autotagging@2.92.0
  - @memberjunction/external-change-detection@2.92.0
  - @memberjunction/global@2.92.0

## 2.91.0

### Patch Changes

- Updated dependencies [f703033]
- Updated dependencies [6476d74]
  - @memberjunction/core@2.91.0
  - @memberjunction/core-entities@2.91.0
  - @memberjunction/core-entities-server@2.91.0
  - @memberjunction/ai-core-plus@2.91.0
  - @memberjunction/ai-vector-sync@2.91.0
  - @memberjunction/actions@2.91.0
  - @memberjunction/communication-engine@2.91.0
  - @memberjunction/content-autotagging@2.91.0
  - @memberjunction/external-change-detection@2.91.0
  - @memberjunction/global@2.91.0

## 2.90.0

### Patch Changes

- Updated dependencies [146ebcc]
- Updated dependencies [d5d26d7]
- Updated dependencies [1e7eb76]
  - @memberjunction/core@2.90.0
  - @memberjunction/core-entities@2.90.0
  - @memberjunction/core-entities-server@2.90.0
  - @memberjunction/ai-vector-sync@2.90.0
  - @memberjunction/actions@2.90.0
  - @memberjunction/content-autotagging@2.90.0
  - @memberjunction/ai-core-plus@2.90.0
  - @memberjunction/communication-engine@2.90.0
  - @memberjunction/external-change-detection@2.90.0
  - @memberjunction/global@2.90.0

## 2.89.0

### Patch Changes

- Updated dependencies [d1911ed]
  - @memberjunction/ai-core-plus@2.89.0
  - @memberjunction/core-entities@2.89.0
  - @memberjunction/actions@2.89.0
  - @memberjunction/core-entities-server@2.89.0
  - @memberjunction/communication-engine@2.89.0
  - @memberjunction/content-autotagging@2.89.0
  - @memberjunction/external-change-detection@2.89.0
  - @memberjunction/ai-vector-sync@2.89.0
  - @memberjunction/core@2.89.0
  - @memberjunction/global@2.89.0

## 2.88.0

### Patch Changes

- Updated dependencies [df4031f]
  - @memberjunction/core-entities@2.88.0
  - @memberjunction/external-change-detection@2.88.0
  - @memberjunction/core-entities-server@2.88.0
  - @memberjunction/ai-core-plus@2.88.0
  - @memberjunction/actions@2.88.0
  - @memberjunction/communication-engine@2.88.0
  - @memberjunction/content-autotagging@2.88.0
  - @memberjunction/ai-vector-sync@2.88.0
  - @memberjunction/core@2.88.0
  - @memberjunction/global@2.88.0

## 2.87.0

### Patch Changes

- Updated dependencies [58a00df]
  - @memberjunction/core@2.87.0
  - @memberjunction/ai-core-plus@2.87.0
  - @memberjunction/ai-vector-sync@2.87.0
  - @memberjunction/actions@2.87.0
  - @memberjunction/communication-engine@2.87.0
  - @memberjunction/content-autotagging@2.87.0
  - @memberjunction/external-change-detection@2.87.0
  - @memberjunction/core-entities@2.87.0
  - @memberjunction/core-entities-server@2.87.0
  - @memberjunction/global@2.87.0

## 2.86.0

### Patch Changes

- Updated dependencies [7dd2409]
  - @memberjunction/core-entities@2.86.0
  - @memberjunction/core-entities-server@2.86.0
  - @memberjunction/ai-core-plus@2.86.0
  - @memberjunction/actions@2.86.0
  - @memberjunction/communication-engine@2.86.0
  - @memberjunction/content-autotagging@2.86.0
  - @memberjunction/external-change-detection@2.86.0
  - @memberjunction/ai-vector-sync@2.86.0
  - @memberjunction/core@2.86.0
  - @memberjunction/global@2.86.0

## 2.85.0

### Patch Changes

- Updated dependencies [747455a]
  - @memberjunction/core-entities@2.85.0
  - @memberjunction/ai-core-plus@2.85.0
  - @memberjunction/ai-vector-sync@2.85.0
  - @memberjunction/actions@2.85.0
  - @memberjunction/content-autotagging@2.85.0
  - @memberjunction/communication-engine@2.85.0
  - @memberjunction/external-change-detection@2.85.0
  - @memberjunction/core-entities-server@2.85.0
  - @memberjunction/core@2.85.0
  - @memberjunction/global@2.85.0

## 2.84.0

### Patch Changes

- Updated dependencies [0b9d691]
  - @memberjunction/core@2.84.0
  - @memberjunction/ai-vector-sync@2.84.0
  - @memberjunction/ai-core-plus@2.84.0
  - @memberjunction/actions@2.84.0
  - @memberjunction/communication-engine@2.84.0
  - @memberjunction/content-autotagging@2.84.0
  - @memberjunction/external-change-detection@2.84.0
  - @memberjunction/core-entities@2.84.0
  - @memberjunction/core-entities-server@2.84.0
  - @memberjunction/global@2.84.0

## 2.83.0

### Patch Changes

- Updated dependencies [e2e0415]
  - @memberjunction/core@2.83.0
  - @memberjunction/ai-core-plus@2.83.0
  - @memberjunction/ai-vector-sync@2.83.0
  - @memberjunction/actions@2.83.0
  - @memberjunction/communication-engine@2.83.0
  - @memberjunction/content-autotagging@2.83.0
  - @memberjunction/external-change-detection@2.83.0
  - @memberjunction/core-entities@2.83.0
  - @memberjunction/core-entities-server@2.83.0
  - @memberjunction/global@2.83.0

## 2.82.0

### Patch Changes

- Updated dependencies [2186d7b]
- Updated dependencies [975e8d1]
  - @memberjunction/core-entities@2.82.0
  - @memberjunction/ai-core-plus@2.82.0
  - @memberjunction/core-entities-server@2.82.0
  - @memberjunction/actions@2.82.0
  - @memberjunction/communication-engine@2.82.0
  - @memberjunction/content-autotagging@2.82.0
  - @memberjunction/external-change-detection@2.82.0
  - @memberjunction/ai-vector-sync@2.82.0
  - @memberjunction/core@2.82.0
  - @memberjunction/global@2.82.0

## 2.81.0

### Patch Changes

- 42a6954: Add User Onboarding Flow Agent with role assignment improvements
  - Add support for Flow Agent Type to execute flow-specific prompts
    instead of system prompts
  - Fix Flow Agent payload persistence across workflow steps
  - Create assign-user-roles action to support multiple role assignments
  - Update validate-email-unique action with better error handling
  - Enable proper role mapping from user input to database role names

  This enables deterministic workflow execution for user onboarding with
  dynamic role assignment.

- Updated dependencies [6d2d478]
- Updated dependencies [e623f99]
- Updated dependencies [971c5d4]
  - @memberjunction/core@2.81.0
  - @memberjunction/core-entities@2.81.0
  - @memberjunction/core-entities-server@2.81.0
  - @memberjunction/ai-core-plus@2.81.0
  - @memberjunction/ai-vector-sync@2.81.0
  - @memberjunction/actions@2.81.0
  - @memberjunction/communication-engine@2.81.0
  - @memberjunction/content-autotagging@2.81.0
  - @memberjunction/external-change-detection@2.81.0
  - @memberjunction/global@2.81.0

## 2.80.1

### Patch Changes

- @memberjunction/ai-core-plus@2.80.1
- @memberjunction/ai-vector-sync@2.80.1
- @memberjunction/actions@2.80.1
- @memberjunction/communication-engine@2.80.1
- @memberjunction/content-autotagging@2.80.1
- @memberjunction/external-change-detection@2.80.1
- @memberjunction/core@2.80.1
- @memberjunction/core-entities@2.80.1
- @memberjunction/core-entities-server@2.80.1
- @memberjunction/global@2.80.1

## 2.80.0

### Patch Changes

- Updated dependencies [3073dc3]
- Updated dependencies [7c5f844]
- Updated dependencies [d03dfae]
  - @memberjunction/core-entities-server@2.80.0
  - @memberjunction/core@2.80.0
  - @memberjunction/core-entities@2.80.0
  - @memberjunction/ai-core-plus@2.80.0
  - @memberjunction/ai-vector-sync@2.80.0
  - @memberjunction/actions@2.80.0
  - @memberjunction/communication-engine@2.80.0
  - @memberjunction/content-autotagging@2.80.0
  - @memberjunction/external-change-detection@2.80.0
  - @memberjunction/global@2.80.0

## 2.79.0

### Patch Changes

- Updated dependencies [4bf2634]
- Updated dependencies [907e73f]
- Updated dependencies [bad1a60]
  - @memberjunction/core-entities@2.79.0
  - @memberjunction/core-entities-server@2.79.0
  - @memberjunction/global@2.79.0
  - @memberjunction/ai-core-plus@2.79.0
  - @memberjunction/actions@2.79.0
  - @memberjunction/communication-engine@2.79.0
  - @memberjunction/content-autotagging@2.79.0
  - @memberjunction/external-change-detection@2.79.0
  - @memberjunction/ai-vector-sync@2.79.0
  - @memberjunction/core@2.79.0

## 2.78.0

### Patch Changes

- Updated dependencies [06088e5]
  - @memberjunction/core-entities@2.78.0
  - @memberjunction/ai-core-plus@2.78.0
  - @memberjunction/ai-vector-sync@2.78.0
  - @memberjunction/actions@2.78.0
  - @memberjunction/content-autotagging@2.78.0
  - @memberjunction/core-entities-server@2.78.0
  - @memberjunction/communication-engine@2.78.0
  - @memberjunction/external-change-detection@2.78.0
  - @memberjunction/core@2.78.0
  - @memberjunction/global@2.78.0

## 2.77.0

### Patch Changes

- Updated dependencies [d8f14a2]
- Updated dependencies [8ee0d86]
- Updated dependencies [c91269e]
  - @memberjunction/core@2.77.0
  - @memberjunction/core-entities@2.77.0
  - @memberjunction/external-change-detection@2.77.0
  - @memberjunction/core-entities-server@2.77.0
  - @memberjunction/ai-core-plus@2.77.0
  - @memberjunction/ai-vector-sync@2.77.0
  - @memberjunction/actions@2.77.0
  - @memberjunction/communication-engine@2.77.0
  - @memberjunction/content-autotagging@2.77.0
  - @memberjunction/global@2.77.0

## 2.76.0

### Patch Changes

- Updated dependencies [4b27b3c]
- Updated dependencies [7dabb22]
- Updated dependencies [ffda243]
  - @memberjunction/core-entities@2.76.0
  - @memberjunction/core-entities-server@2.76.0
  - @memberjunction/core@2.76.0
  - @memberjunction/ai-core-plus@2.76.0
  - @memberjunction/actions@2.76.0
  - @memberjunction/communication-engine@2.76.0
  - @memberjunction/content-autotagging@2.76.0
  - @memberjunction/external-change-detection@2.76.0
  - @memberjunction/ai-vector-sync@2.76.0
  - @memberjunction/global@2.76.0

## 2.75.0

### Patch Changes

- @memberjunction/actions@2.75.0
- @memberjunction/core-entities-server@2.75.0
- @memberjunction/external-change-detection@2.75.0
- @memberjunction/ai-core-plus@2.75.0
- @memberjunction/ai-vector-sync@2.75.0
- @memberjunction/communication-engine@2.75.0
- @memberjunction/content-autotagging@2.75.0
- @memberjunction/core@2.75.0
- @memberjunction/core-entities@2.75.0
- @memberjunction/global@2.75.0

## 2.74.0

### Patch Changes

- Updated dependencies [b70301e]
- Updated dependencies [d316670]
  - @memberjunction/core-entities@2.74.0
  - @memberjunction/core-entities-server@2.74.0
  - @memberjunction/core@2.74.0
  - @memberjunction/ai-core-plus@2.74.0
  - @memberjunction/actions@2.74.0
  - @memberjunction/communication-engine@2.74.0
  - @memberjunction/content-autotagging@2.74.0
  - @memberjunction/external-change-detection@2.74.0
  - @memberjunction/ai-vector-sync@2.74.0
  - @memberjunction/global@2.74.0

## 2.73.0

### Patch Changes

- Updated dependencies [e99336f]
  - @memberjunction/core-entities@2.73.0
  - @memberjunction/ai-vector-sync@2.73.0
  - @memberjunction/actions@2.73.0
  - @memberjunction/content-autotagging@2.73.0
  - @memberjunction/core-entities-server@2.73.0
  - @memberjunction/ai-core-plus@2.73.0
  - @memberjunction/communication-engine@2.73.0
  - @memberjunction/external-change-detection@2.73.0
  - @memberjunction/core@2.73.0
  - @memberjunction/global@2.73.0

## 2.72.0

### Patch Changes

- Updated dependencies [636b6ee]
  - @memberjunction/core-entities@2.72.0
  - @memberjunction/ai-core-plus@2.72.0
  - @memberjunction/actions@2.72.0
  - @memberjunction/communication-engine@2.72.0
  - @memberjunction/content-autotagging@2.72.0
  - @memberjunction/external-change-detection@2.72.0
  - @memberjunction/core-entities-server@2.72.0
  - @memberjunction/ai-vector-sync@2.72.0
  - @memberjunction/core@2.72.0
  - @memberjunction/global@2.72.0

## 2.71.0

### Patch Changes

- 5a127bb: Remove status badge dots
- Updated dependencies [c5a409c]
- Updated dependencies [5a127bb]
  - @memberjunction/global@2.71.0
  - @memberjunction/ai-core-plus@2.71.0
  - @memberjunction/ai-vector-sync@2.71.0
  - @memberjunction/actions@2.71.0
  - @memberjunction/communication-engine@2.71.0
  - @memberjunction/content-autotagging@2.71.0
  - @memberjunction/external-change-detection@2.71.0
  - @memberjunction/core@2.71.0
  - @memberjunction/core-entities@2.71.0
  - @memberjunction/core-entities-server@2.71.0

## 2.70.0

### Patch Changes

- Updated dependencies [6f74409]
- Updated dependencies [c9d86cd]
  - @memberjunction/global@2.70.0
  - @memberjunction/ai-core-plus@2.70.0
  - @memberjunction/ai-vector-sync@2.70.0
  - @memberjunction/actions@2.70.0
  - @memberjunction/communication-engine@2.70.0
  - @memberjunction/content-autotagging@2.70.0
  - @memberjunction/external-change-detection@2.70.0
  - @memberjunction/core@2.70.0
  - @memberjunction/core-entities@2.70.0
  - @memberjunction/core-entities-server@2.70.0

## 2.69.1

### Patch Changes

- Updated dependencies [2aebdf5]
  - @memberjunction/core@2.69.1
  - @memberjunction/ai-core-plus@2.69.1
  - @memberjunction/ai-vector-sync@2.69.1
  - @memberjunction/actions@2.69.1
  - @memberjunction/communication-engine@2.69.1
  - @memberjunction/content-autotagging@2.69.1
  - @memberjunction/external-change-detection@2.69.1
  - @memberjunction/core-entities@2.69.1
  - @memberjunction/core-entities-server@2.69.1
  - @memberjunction/global@2.69.1

## 2.69.0

### Patch Changes

- Updated dependencies [79e8509]
  - @memberjunction/core@2.69.0
  - @memberjunction/global@2.69.0
  - @memberjunction/actions@2.69.0
  - @memberjunction/core-entities-server@2.69.0
  - @memberjunction/ai-core-plus@2.69.0
  - @memberjunction/ai-vector-sync@2.69.0
  - @memberjunction/communication-engine@2.69.0
  - @memberjunction/content-autotagging@2.69.0
  - @memberjunction/external-change-detection@2.69.0
  - @memberjunction/core-entities@2.69.0

## 2.68.0

### Patch Changes

- Updated dependencies [b10b7e6]
- Updated dependencies [0f38a61]
  - @memberjunction/core@2.68.0
  - @memberjunction/core-entities-server@2.68.0
  - @memberjunction/external-change-detection@2.68.0
  - @memberjunction/actions@2.68.0
  - @memberjunction/ai-core-plus@2.68.0
  - @memberjunction/ai-vector-sync@2.68.0
  - @memberjunction/communication-engine@2.68.0
  - @memberjunction/content-autotagging@2.68.0
  - @memberjunction/core-entities@2.68.0
  - @memberjunction/global@2.68.0

## 2.67.0

### Patch Changes

- @memberjunction/external-change-detection@2.67.0
- @memberjunction/core-entities-server@2.67.0
- @memberjunction/ai-core-plus@2.67.0
- @memberjunction/ai-vector-sync@2.67.0
- @memberjunction/actions@2.67.0
- @memberjunction/communication-engine@2.67.0
- @memberjunction/content-autotagging@2.67.0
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
  - @memberjunction/ai-core-plus@2.66.0
  - @memberjunction/ai-vector-sync@2.66.0
  - @memberjunction/content-autotagging@2.66.0
  - @memberjunction/external-change-detection@2.66.0
  - @memberjunction/communication-engine@2.66.0
  - @memberjunction/core@2.66.0
  - @memberjunction/core-entities@2.66.0
  - @memberjunction/global@2.66.0

## 2.65.0

### Patch Changes

- Updated dependencies [1d034b7]
- Updated dependencies [619488f]
- Updated dependencies [b029c5d]
  - @memberjunction/ai-core-plus@2.65.0
  - @memberjunction/global@2.65.0
  - @memberjunction/core-entities@2.65.0
  - @memberjunction/ai-vector-sync@2.65.0
  - @memberjunction/actions@2.65.0
  - @memberjunction/content-autotagging@2.65.0
  - @memberjunction/communication-engine@2.65.0
  - @memberjunction/external-change-detection@2.65.0
  - @memberjunction/core@2.65.0

## 2.64.0

### Patch Changes

- Updated dependencies [e775f2b]
  - @memberjunction/core-entities@2.64.0
  - @memberjunction/ai-core-plus@2.64.0
  - @memberjunction/actions@2.64.0
  - @memberjunction/communication-engine@2.64.0
  - @memberjunction/content-autotagging@2.64.0
  - @memberjunction/external-change-detection@2.64.0
  - @memberjunction/ai-vector-sync@2.64.0
  - @memberjunction/core@2.64.0
  - @memberjunction/global@2.64.0

## 2.63.1

### Patch Changes

- Updated dependencies [59e2c4b]
  - @memberjunction/global@2.63.1
  - @memberjunction/ai-core-plus@2.63.1
  - @memberjunction/ai-vector-sync@2.63.1
  - @memberjunction/actions@2.63.1
  - @memberjunction/communication-engine@2.63.1
  - @memberjunction/content-autotagging@2.63.1
  - @memberjunction/external-change-detection@2.63.1
  - @memberjunction/core@2.63.1
  - @memberjunction/core-entities@2.63.1

## 2.63.0

### Patch Changes

- Updated dependencies [28e8a85]
  - @memberjunction/ai-core-plus@2.63.0
  - @memberjunction/core-entities@2.63.0
  - @memberjunction/actions@2.63.0
  - @memberjunction/communication-engine@2.63.0
  - @memberjunction/content-autotagging@2.63.0
  - @memberjunction/external-change-detection@2.63.0
  - @memberjunction/ai-vector-sync@2.63.0
  - @memberjunction/core@2.63.0
  - @memberjunction/global@2.63.0

## 2.62.0

### Patch Changes

- Updated dependencies [c995603]
  - @memberjunction/ai-core-plus@2.62.0
  - @memberjunction/core-entities@2.62.0
  - @memberjunction/actions@2.62.0
  - @memberjunction/ai-vector-sync@2.62.0
  - @memberjunction/content-autotagging@2.62.0
  - @memberjunction/communication-engine@2.62.0
  - @memberjunction/external-change-detection@2.62.0
  - @memberjunction/core@2.62.0
  - @memberjunction/global@2.62.0

## 2.61.0

### Patch Changes

- Updated dependencies [51b2b47]
  - @memberjunction/ai-core-plus@2.61.0
  - @memberjunction/actions@2.61.0
  - @memberjunction/ai-vector-sync@2.61.0
  - @memberjunction/content-autotagging@2.61.0
  - @memberjunction/external-change-detection@2.61.0
  - @memberjunction/communication-engine@2.61.0
  - @memberjunction/core@2.61.0
  - @memberjunction/core-entities@2.61.0
  - @memberjunction/global@2.61.0

## 2.60.0

### Patch Changes

- Updated dependencies [bb46c63]
- Updated dependencies [b5fa80a]
- Updated dependencies [e30ee12]
- Updated dependencies [e512e4e]
  - @memberjunction/ai-core-plus@2.60.0
  - @memberjunction/core@2.60.0
  - @memberjunction/core-entities@2.60.0
  - @memberjunction/actions@2.60.0
  - @memberjunction/ai-vector-sync@2.60.0
  - @memberjunction/communication-engine@2.60.0
  - @memberjunction/content-autotagging@2.60.0
  - @memberjunction/external-change-detection@2.60.0
  - @memberjunction/global@2.60.0

## 2.59.0

### Patch Changes

- @memberjunction/ai-core-plus@2.59.0
- @memberjunction/ai-vector-sync@2.59.0
- @memberjunction/actions@2.59.0
- @memberjunction/communication-engine@2.59.0
- @memberjunction/content-autotagging@2.59.0
- @memberjunction/external-change-detection@2.59.0
- @memberjunction/core@2.59.0
- @memberjunction/core-entities@2.59.0
- @memberjunction/global@2.59.0

## 2.58.0

### Patch Changes

- Updated dependencies [def26fe]
- Updated dependencies [db88416]
  - @memberjunction/core@2.58.0
  - @memberjunction/ai-core-plus@2.58.0
  - @memberjunction/ai-vector-sync@2.58.0
  - @memberjunction/actions@2.58.0
  - @memberjunction/communication-engine@2.58.0
  - @memberjunction/content-autotagging@2.58.0
  - @memberjunction/external-change-detection@2.58.0
  - @memberjunction/core-entities@2.58.0
  - @memberjunction/global@2.58.0

## 2.57.0

### Patch Changes

- Updated dependencies [0ba485f]
  - @memberjunction/core@2.57.0
  - @memberjunction/core-entities@2.57.0
  - @memberjunction/global@2.57.0
  - @memberjunction/ai-vector-sync@2.57.0
  - @memberjunction/actions@2.57.0
  - @memberjunction/communication-engine@2.57.0
  - @memberjunction/content-autotagging@2.57.0
  - @memberjunction/external-change-detection@2.57.0

## 2.56.0

### Minor Changes

- bf24cae: Various

### Patch Changes

- Updated dependencies [bf24cae]
  - @memberjunction/actions@2.56.0
  - @memberjunction/core-entities@2.56.0
  - @memberjunction/communication-engine@2.56.0
  - @memberjunction/content-autotagging@2.56.0
  - @memberjunction/external-change-detection@2.56.0
  - @memberjunction/ai-vector-sync@2.56.0
  - @memberjunction/core@2.56.0
  - @memberjunction/global@2.56.0

## 2.55.0

### Patch Changes

- f672320: web search rate limiter
- Updated dependencies [659f892]
  - @memberjunction/core-entities@2.55.0
  - @memberjunction/ai-vector-sync@2.55.0
  - @memberjunction/actions@2.55.0
  - @memberjunction/content-autotagging@2.55.0
  - @memberjunction/external-change-detection@2.55.0
  - @memberjunction/communication-engine@2.55.0
  - @memberjunction/core@2.55.0
  - @memberjunction/global@2.55.0

## 2.54.0

### Patch Changes

- Updated dependencies [20f424d]
  - @memberjunction/core@2.54.0
  - @memberjunction/ai-vector-sync@2.54.0
  - @memberjunction/actions@2.54.0
  - @memberjunction/communication-engine@2.54.0
  - @memberjunction/content-autotagging@2.54.0
  - @memberjunction/external-change-detection@2.54.0
  - @memberjunction/core-entities@2.54.0
  - @memberjunction/global@2.54.0

## 2.53.0

### Minor Changes

- bddc4ea: LoadFromData() changed to async, various other changes
- 390f587: various

### Patch Changes

- Updated dependencies [bddc4ea]
- Updated dependencies [390f587]
- Updated dependencies [b5560c0]
  - @memberjunction/core@2.53.0
  - @memberjunction/core-entities@2.53.0
  - @memberjunction/actions@2.53.0
  - @memberjunction/ai-vector-sync@2.53.0
  - @memberjunction/communication-engine@2.53.0
  - @memberjunction/content-autotagging@2.53.0
  - @memberjunction/external-change-detection@2.53.0
  - @memberjunction/global@2.53.0

## 2.52.0

### Patch Changes

- Updated dependencies [e926106]
- Updated dependencies [760e844]
  - @memberjunction/ai-vector-sync@2.52.0
  - @memberjunction/core@2.52.0
  - @memberjunction/core-entities@2.52.0
  - @memberjunction/actions@2.52.0
  - @memberjunction/content-autotagging@2.52.0
  - @memberjunction/communication-engine@2.52.0
  - @memberjunction/external-change-detection@2.52.0
  - @memberjunction/global@2.52.0

## 2.51.0

### Minor Changes

- 7a9b88e: AI Improvements
- 53f8167: AI Agent Infra - bump to 2.51.0
- 0ddb438: various

### Patch Changes

- Updated dependencies [7a9b88e]
- Updated dependencies [53f8167]
- Updated dependencies [0ddb438]
  - @memberjunction/core@2.51.0
  - @memberjunction/core-entities@2.51.0
  - @memberjunction/actions@2.51.0
  - @memberjunction/ai-vector-sync@2.51.0
  - @memberjunction/content-autotagging@2.51.0
  - @memberjunction/communication-engine@2.51.0
  - @memberjunction/external-change-detection@2.51.0
  - @memberjunction/global@2.51.0

## 2.50.0

### Patch Changes

- @memberjunction/ai-vector-sync@2.50.0
- @memberjunction/actions@2.50.0
- @memberjunction/communication-engine@2.50.0
- @memberjunction/content-autotagging@2.50.0
- @memberjunction/external-change-detection@2.50.0
- @memberjunction/core@2.50.0
- @memberjunction/core-entities@2.50.0
- @memberjunction/global@2.50.0

## 2.49.0

### Minor Changes

- b5d9fbd: Actions system improvements/metadata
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
  - @memberjunction/actions@2.49.0
  - @memberjunction/ai-vector-sync@2.49.0
  - @memberjunction/communication-engine@2.49.0
  - @memberjunction/content-autotagging@2.49.0
  - @memberjunction/external-change-detection@2.49.0

## 2.48.0

### Patch Changes

- Updated dependencies [bb01fcf]
- Updated dependencies [031e724]
  - @memberjunction/core@2.48.0
  - @memberjunction/core-entities@2.48.0
  - @memberjunction/ai-vector-sync@2.48.0
  - @memberjunction/actions@2.48.0
  - @memberjunction/communication-engine@2.48.0
  - @memberjunction/content-autotagging@2.48.0
  - @memberjunction/external-change-detection@2.48.0
  - @memberjunction/global@2.48.0

## 2.47.0

### Patch Changes

- @memberjunction/external-change-detection@2.47.0
- @memberjunction/ai-vector-sync@2.47.0
- @memberjunction/actions@2.47.0
- @memberjunction/content-autotagging@2.47.0
- @memberjunction/communication-engine@2.47.0
- @memberjunction/core@2.47.0
- @memberjunction/core-entities@2.47.0
- @memberjunction/global@2.47.0

## 2.46.0

### Patch Changes

- @memberjunction/ai-vector-sync@2.46.0
- @memberjunction/actions@2.46.0
- @memberjunction/communication-engine@2.46.0
- @memberjunction/content-autotagging@2.46.0
- @memberjunction/external-change-detection@2.46.0
- @memberjunction/core@2.46.0
- @memberjunction/core-entities@2.46.0
- @memberjunction/global@2.46.0

## 2.45.0

### Patch Changes

- Updated dependencies [556ee8d]
  - @memberjunction/core-entities@2.45.0
  - @memberjunction/ai-vector-sync@2.45.0
  - @memberjunction/actions@2.45.0
  - @memberjunction/content-autotagging@2.45.0
  - @memberjunction/communication-engine@2.45.0
  - @memberjunction/external-change-detection@2.45.0
  - @memberjunction/core@2.45.0
  - @memberjunction/global@2.45.0

## 2.44.0

### Patch Changes

- fbc30dc: Documentation
- Updated dependencies [fbc30dc]
- Updated dependencies [99b27c5]
- Updated dependencies [091c5f6]
  - @memberjunction/core@2.44.0
  - @memberjunction/core-entities@2.44.0
  - @memberjunction/ai-vector-sync@2.44.0
  - @memberjunction/actions@2.44.0
  - @memberjunction/content-autotagging@2.44.0
  - @memberjunction/communication-engine@2.44.0
  - @memberjunction/external-change-detection@2.44.0
  - @memberjunction/global@2.44.0

## 2.43.0

### Patch Changes

- Updated dependencies [1629c04]
  - @memberjunction/core@2.43.0
  - @memberjunction/ai-vector-sync@2.43.0
  - @memberjunction/actions@2.43.0
  - @memberjunction/communication-engine@2.43.0
  - @memberjunction/content-autotagging@2.43.0
  - @memberjunction/external-change-detection@2.43.0
  - @memberjunction/core-entities@2.43.0
  - @memberjunction/global@2.43.0

## 2.42.1

### Patch Changes

- @memberjunction/ai-vector-sync@2.42.1
- @memberjunction/actions@2.42.1
- @memberjunction/communication-engine@2.42.1
- @memberjunction/content-autotagging@2.42.1
- @memberjunction/external-change-detection@2.42.1
- @memberjunction/core@2.42.1
- @memberjunction/core-entities@2.42.1
- @memberjunction/global@2.42.1

## 2.42.0

### Patch Changes

- @memberjunction/external-change-detection@2.42.0
- @memberjunction/ai-vector-sync@2.42.0
- @memberjunction/actions@2.42.0
- @memberjunction/content-autotagging@2.42.0
- @memberjunction/communication-engine@2.42.0
- @memberjunction/core@2.42.0
- @memberjunction/core-entities@2.42.0
- @memberjunction/global@2.42.0

## 2.41.0

### Patch Changes

- Updated dependencies [3be3f71]
- Updated dependencies [7e0523d]
  - @memberjunction/core@2.41.0
  - @memberjunction/core-entities@2.41.0
  - @memberjunction/ai-vector-sync@2.41.0
  - @memberjunction/actions@2.41.0
  - @memberjunction/communication-engine@2.41.0
  - @memberjunction/content-autotagging@2.41.0
  - @memberjunction/external-change-detection@2.41.0
  - @memberjunction/global@2.41.0

## 2.40.0

### Patch Changes

- @memberjunction/ai-vector-sync@2.40.0
- @memberjunction/actions@2.40.0
- @memberjunction/content-autotagging@2.40.0
- @memberjunction/communication-engine@2.40.0
- @memberjunction/external-change-detection@2.40.0
- @memberjunction/core@2.40.0
- @memberjunction/core-entities@2.40.0
- @memberjunction/global@2.40.0

## 2.39.0

### Patch Changes

- Updated dependencies [c9ccc36]
  - @memberjunction/core-entities@2.39.0
  - @memberjunction/ai-vector-sync@2.39.0
  - @memberjunction/actions@2.39.0
  - @memberjunction/content-autotagging@2.39.0
  - @memberjunction/communication-engine@2.39.0
  - @memberjunction/external-change-detection@2.39.0
  - @memberjunction/core@2.39.0
  - @memberjunction/global@2.39.0

## 2.38.0

### Patch Changes

- Updated dependencies [c835ded]
  - @memberjunction/core-entities@2.38.0
  - @memberjunction/actions@2.38.0
  - @memberjunction/communication-engine@2.38.0
  - @memberjunction/content-autotagging@2.38.0
  - @memberjunction/external-change-detection@2.38.0
  - @memberjunction/ai-vector-sync@2.38.0
  - @memberjunction/core@2.38.0
  - @memberjunction/global@2.38.0

## 2.37.1

### Patch Changes

- @memberjunction/ai-vector-sync@2.37.1
- @memberjunction/actions@2.37.1
- @memberjunction/communication-engine@2.37.1
- @memberjunction/content-autotagging@2.37.1
- @memberjunction/external-change-detection@2.37.1
- @memberjunction/core@2.37.1
- @memberjunction/core-entities@2.37.1
- @memberjunction/global@2.37.1

## 2.37.0

### Patch Changes

- Updated dependencies [1418b71]
  - @memberjunction/core-entities@2.37.0
  - @memberjunction/actions@2.37.0
  - @memberjunction/communication-engine@2.37.0
  - @memberjunction/content-autotagging@2.37.0
  - @memberjunction/external-change-detection@2.37.0
  - @memberjunction/ai-vector-sync@2.37.0
  - @memberjunction/core@2.37.0
  - @memberjunction/global@2.37.0

## 2.36.1

### Patch Changes

- Updated dependencies [9d709e2]
- Updated dependencies [b45b336]
  - @memberjunction/core@2.36.1
  - @memberjunction/ai-vector-sync@2.36.1
  - @memberjunction/actions@2.36.1
  - @memberjunction/content-autotagging@2.36.1
  - @memberjunction/communication-engine@2.36.1
  - @memberjunction/external-change-detection@2.36.1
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
  - @memberjunction/external-change-detection@2.36.0
  - @memberjunction/communication-engine@2.36.0
  - @memberjunction/content-autotagging@2.36.0
  - @memberjunction/ai-vector-sync@2.36.0
  - @memberjunction/actions@2.36.0
  - @memberjunction/core-entities@2.36.0
  - @memberjunction/global@2.36.0
  - @memberjunction/core@2.36.0

## 2.35.1

### Patch Changes

- Updated dependencies [3e7ec64]
  - @memberjunction/core@2.35.1
  - @memberjunction/ai-vector-sync@2.35.1
  - @memberjunction/actions@2.35.1
  - @memberjunction/communication-engine@2.35.1
  - @memberjunction/content-autotagging@2.35.1
  - @memberjunction/external-change-detection@2.35.1
  - @memberjunction/core-entities@2.35.1
  - @memberjunction/global@2.35.1

## 2.35.0

### Patch Changes

- @memberjunction/ai-vector-sync@2.35.0
- @memberjunction/external-change-detection@2.35.0
- @memberjunction/actions@2.35.0
- @memberjunction/communication-engine@2.35.0
- @memberjunction/content-autotagging@2.35.0
- @memberjunction/core@2.35.0
- @memberjunction/core-entities@2.35.0
- @memberjunction/global@2.35.0

## 2.34.2

### Patch Changes

- @memberjunction/ai-vector-sync@2.34.2
- @memberjunction/actions@2.34.2
- @memberjunction/communication-engine@2.34.2
- @memberjunction/content-autotagging@2.34.2
- @memberjunction/external-change-detection@2.34.2
- @memberjunction/core@2.34.2
- @memberjunction/core-entities@2.34.2
- @memberjunction/global@2.34.2

## 2.34.1

### Patch Changes

- @memberjunction/ai-vector-sync@2.34.1
- @memberjunction/actions@2.34.1
- @memberjunction/communication-engine@2.34.1
- @memberjunction/content-autotagging@2.34.1
- @memberjunction/external-change-detection@2.34.1
- @memberjunction/core@2.34.1
- @memberjunction/core-entities@2.34.1
- @memberjunction/global@2.34.1

## 2.34.0

### Patch Changes

- Updated dependencies [e60f326]
- Updated dependencies [785f06a]
  - @memberjunction/core-entities@2.34.0
  - @memberjunction/core@2.34.0
  - @memberjunction/actions@2.34.0
  - @memberjunction/communication-engine@2.34.0
  - @memberjunction/content-autotagging@2.34.0
  - @memberjunction/external-change-detection@2.34.0
  - @memberjunction/ai-vector-sync@2.34.0
  - @memberjunction/global@2.34.0

## 2.33.0

### Patch Changes

- Updated dependencies [efafd0e]
  - @memberjunction/ai-vector-sync@2.33.0
  - @memberjunction/external-change-detection@2.33.0
  - @memberjunction/communication-engine@2.33.0
  - @memberjunction/actions@2.33.0
  - @memberjunction/content-autotagging@2.33.0
  - @memberjunction/core@2.33.0
  - @memberjunction/core-entities@2.33.0
  - @memberjunction/global@2.33.0

## 2.32.2

### Patch Changes

- @memberjunction/ai-vector-sync@2.32.2
- @memberjunction/actions@2.32.2
- @memberjunction/communication-engine@2.32.2
- @memberjunction/content-autotagging@2.32.2
- @memberjunction/external-change-detection@2.32.2
- @memberjunction/core@2.32.2
- @memberjunction/core-entities@2.32.2
- @memberjunction/global@2.32.2

## 2.32.1

### Patch Changes

- @memberjunction/ai-vector-sync@2.32.1
- @memberjunction/actions@2.32.1
- @memberjunction/communication-engine@2.32.1
- @memberjunction/content-autotagging@2.32.1
- @memberjunction/external-change-detection@2.32.1
- @memberjunction/core@2.32.1
- @memberjunction/core-entities@2.32.1
- @memberjunction/global@2.32.1

## 2.32.0

### Patch Changes

- @memberjunction/ai-vector-sync@2.32.0
- @memberjunction/actions@2.32.0
- @memberjunction/communication-engine@2.32.0
- @memberjunction/content-autotagging@2.32.0
- @memberjunction/external-change-detection@2.32.0
- @memberjunction/core@2.32.0
- @memberjunction/core-entities@2.32.0
- @memberjunction/global@2.32.0

## 2.31.0

### Patch Changes

- @memberjunction/ai-vector-sync@2.31.0
- @memberjunction/actions@2.31.0
- @memberjunction/content-autotagging@2.31.0
- @memberjunction/communication-engine@2.31.0
- @memberjunction/external-change-detection@2.31.0
- @memberjunction/core@2.31.0
- @memberjunction/core-entities@2.31.0
- @memberjunction/global@2.31.0

## 2.30.0

### Patch Changes

- 63dc5a9: Action Engine Server Changes
- Updated dependencies [8f71da0]
- Updated dependencies [a3ab749]
- Updated dependencies [63dc5a9]
  - @memberjunction/actions@2.30.0
  - @memberjunction/core-entities@2.30.0
  - @memberjunction/global@2.30.0
  - @memberjunction/ai-vector-sync@2.30.0
  - @memberjunction/communication-engine@2.30.0
  - @memberjunction/content-autotagging@2.30.0
  - @memberjunction/external-change-detection@2.30.0
  - @memberjunction/core@2.30.0

## 2.29.2

### Patch Changes

- Updated dependencies [07bde92]
- Updated dependencies [64aa7f0]
- Updated dependencies [69c3505]
  - @memberjunction/core@2.29.2
  - @memberjunction/core-entities@2.29.2
  - @memberjunction/ai-vector-sync@2.29.2
  - @memberjunction/actions@2.29.2
  - @memberjunction/communication-engine@2.29.2
  - @memberjunction/content-autotagging@2.29.2
  - @memberjunction/external-change-detection@2.29.2
  - @memberjunction/global@2.29.2

## 2.28.0

### Patch Changes

- Updated dependencies [8259093]
  - @memberjunction/core@2.28.0
  - @memberjunction/ai-vector-sync@2.28.0
  - @memberjunction/actions@2.28.0
  - @memberjunction/communication-engine@2.28.0
  - @memberjunction/content-autotagging@2.28.0
  - @memberjunction/external-change-detection@2.28.0
  - @memberjunction/core-entities@2.28.0
  - @memberjunction/global@2.28.0

## 2.27.1

### Patch Changes

- @memberjunction/ai-vector-sync@2.27.1
- @memberjunction/actions@2.27.1
- @memberjunction/communication-engine@2.27.1
- @memberjunction/content-autotagging@2.27.1
- @memberjunction/external-change-detection@2.27.1
- @memberjunction/core@2.27.1
- @memberjunction/core-entities@2.27.1
- @memberjunction/global@2.27.1

## 2.27.0

### Patch Changes

- Updated dependencies [54ab868]
- Updated dependencies [5a81451]
  - @memberjunction/core@2.27.0
  - @memberjunction/core-entities@2.27.0
  - @memberjunction/ai-vector-sync@2.27.0
  - @memberjunction/actions@2.27.0
  - @memberjunction/communication-engine@2.27.0
  - @memberjunction/content-autotagging@2.27.0
  - @memberjunction/external-change-detection@2.27.0
  - @memberjunction/global@2.27.0

## 2.26.1

### Patch Changes

- @memberjunction/ai-vector-sync@2.26.1
- @memberjunction/actions@2.26.1
- @memberjunction/communication-engine@2.26.1
- @memberjunction/content-autotagging@2.26.1
- @memberjunction/external-change-detection@2.26.1
- @memberjunction/core@2.26.1
- @memberjunction/core-entities@2.26.1
- @memberjunction/global@2.26.1

## 2.26.0

### Patch Changes

- Updated dependencies [23801c5]
  - @memberjunction/core@2.26.0
  - @memberjunction/ai-vector-sync@2.26.0
  - @memberjunction/actions@2.26.0
  - @memberjunction/communication-engine@2.26.0
  - @memberjunction/content-autotagging@2.26.0
  - @memberjunction/external-change-detection@2.26.0
  - @memberjunction/core-entities@2.26.0
  - @memberjunction/global@2.26.0

## 2.25.0

### Patch Changes

- Updated dependencies [fd07dcd]
- Updated dependencies [26c990d]
- Updated dependencies [86e6d3b]
  - @memberjunction/core@2.25.0
  - @memberjunction/external-change-detection@2.25.0
  - @memberjunction/ai-vector-sync@2.25.0
  - @memberjunction/actions@2.25.0
  - @memberjunction/communication-engine@2.25.0
  - @memberjunction/content-autotagging@2.25.0
  - @memberjunction/core-entities@2.25.0
  - @memberjunction/global@2.25.0

## 2.24.1

### Patch Changes

- @memberjunction/ai-vector-sync@2.24.1
- @memberjunction/actions@2.24.1
- @memberjunction/communication-engine@2.24.1
- @memberjunction/content-autotagging@2.24.1
- @memberjunction/external-change-detection@2.24.1
- @memberjunction/core@2.24.1
- @memberjunction/core-entities@2.24.1
- @memberjunction/global@2.24.1

## 2.24.0

### Patch Changes

- Updated dependencies [9cb85cc]
- Updated dependencies [7c6ff41]
  - @memberjunction/global@2.24.0
  - @memberjunction/core-entities@2.24.0
  - @memberjunction/ai-vector-sync@2.24.0
  - @memberjunction/actions@2.24.0
  - @memberjunction/communication-engine@2.24.0
  - @memberjunction/content-autotagging@2.24.0
  - @memberjunction/external-change-detection@2.24.0
  - @memberjunction/core@2.24.0

## 2.23.2

### Patch Changes

- @memberjunction/ai-vector-sync@2.23.2
- @memberjunction/actions@2.23.2
- @memberjunction/communication-engine@2.23.2
- @memberjunction/content-autotagging@2.23.2
- @memberjunction/external-change-detection@2.23.2
- @memberjunction/core@2.23.2
- @memberjunction/core-entities@2.23.2
- @memberjunction/global@2.23.2

## 2.23.1

### Patch Changes

- @memberjunction/ai-vector-sync@2.23.1
- @memberjunction/actions@2.23.1
- @memberjunction/communication-engine@2.23.1
- @memberjunction/content-autotagging@2.23.1
- @memberjunction/external-change-detection@2.23.1
- @memberjunction/core@2.23.1
- @memberjunction/core-entities@2.23.1
- @memberjunction/global@2.23.1

## 2.23.0

### Patch Changes

- Updated dependencies [38b7507]
  - @memberjunction/global@2.23.0
  - @memberjunction/external-change-detection@2.23.0
  - @memberjunction/ai-vector-sync@2.23.0
  - @memberjunction/actions@2.23.0
  - @memberjunction/communication-engine@2.23.0
  - @memberjunction/content-autotagging@2.23.0
  - @memberjunction/core@2.23.0
  - @memberjunction/core-entities@2.23.0

## 2.22.2

### Patch Changes

- Updated dependencies [94ebf81]
  - @memberjunction/core@2.22.2
  - @memberjunction/ai-vector-sync@2.22.2
  - @memberjunction/actions@2.22.2
  - @memberjunction/communication-engine@2.22.2
  - @memberjunction/content-autotagging@2.22.2
  - @memberjunction/external-change-detection@2.22.2
  - @memberjunction/core-entities@2.22.2
  - @memberjunction/global@2.22.2

## 2.22.1

### Patch Changes

- @memberjunction/ai-vector-sync@2.22.1
- @memberjunction/actions@2.22.1
- @memberjunction/communication-engine@2.22.1
- @memberjunction/content-autotagging@2.22.1
- @memberjunction/external-change-detection@2.22.1
- @memberjunction/core@2.22.1
- @memberjunction/core-entities@2.22.1
- @memberjunction/global@2.22.1

## 2.22.0

### Patch Changes

- Updated dependencies [a598f1a]
- Updated dependencies [9660275]
  - @memberjunction/core@2.22.0
  - @memberjunction/global@2.22.0
  - @memberjunction/ai-vector-sync@2.22.0
  - @memberjunction/actions@2.22.0
  - @memberjunction/communication-engine@2.22.0
  - @memberjunction/content-autotagging@2.22.0
  - @memberjunction/external-change-detection@2.22.0
  - @memberjunction/core-entities@2.22.0

This log was last generated on Thu, 06 Feb 2025 05:11:44 GMT and should not be manually modified.

<!-- Start content -->

## 2.21.0

Thu, 06 Feb 2025 05:11:44 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/global to v2.21.0
- Bump @memberjunction/core to v2.21.0
- Bump @memberjunction/core-entities to v2.21.0
- Bump @memberjunction/actions to v2.21.0
- Bump @memberjunction/communication-engine to v2.21.0
- Bump @memberjunction/external-change-detection to v2.21.0
- Bump @memberjunction/ai-vector-sync to v2.21.0
- Bump @memberjunction/content-autotagging to v2.21.0

## 2.20.3

Thu, 06 Feb 2025 04:34:27 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)

### Patches

- Bump @memberjunction/global to v2.20.3
- Bump @memberjunction/core to v2.20.3
- Bump @memberjunction/core-entities to v2.20.3
- Bump @memberjunction/actions to v2.20.3
- Bump @memberjunction/communication-engine to v2.20.3
- Bump @memberjunction/external-change-detection to v2.20.3
- Bump @memberjunction/ai-vector-sync to v2.20.3
- Bump @memberjunction/content-autotagging to v2.20.3

## 2.20.2

Mon, 03 Feb 2025 01:16:07 GMT

### Patches

- Bump @memberjunction/global to v2.20.2
- Bump @memberjunction/core to v2.20.2
- Bump @memberjunction/core-entities to v2.20.2
- Bump @memberjunction/actions to v2.20.2
- Bump @memberjunction/communication-engine to v2.20.2
- Bump @memberjunction/external-change-detection to v2.20.2
- Bump @memberjunction/ai-vector-sync to v2.20.2
- Bump @memberjunction/content-autotagging to v2.20.2

## 2.20.1

Mon, 27 Jan 2025 02:32:09 GMT

### Patches

- Bump @memberjunction/global to v2.20.1
- Bump @memberjunction/core to v2.20.1
- Bump @memberjunction/core-entities to v2.20.1
- Bump @memberjunction/actions to v2.20.1
- Bump @memberjunction/communication-engine to v2.20.1
- Bump @memberjunction/external-change-detection to v2.20.1
- Bump @memberjunction/ai-vector-sync to v2.20.1
- Bump @memberjunction/content-autotagging to v2.20.1

## 2.20.0

Sun, 26 Jan 2025 20:07:04 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/global to v2.20.0
- Bump @memberjunction/core to v2.20.0
- Bump @memberjunction/core-entities to v2.20.0
- Bump @memberjunction/actions to v2.20.0
- Bump @memberjunction/communication-engine to v2.20.0
- Bump @memberjunction/external-change-detection to v2.20.0
- Bump @memberjunction/ai-vector-sync to v2.20.0
- Bump @memberjunction/content-autotagging to v2.20.0

## 2.19.5

Thu, 23 Jan 2025 21:51:08 GMT

### Patches

- Bump @memberjunction/global to v2.19.5
- Bump @memberjunction/core to v2.19.5
- Bump @memberjunction/core-entities to v2.19.5
- Bump @memberjunction/actions to v2.19.5
- Bump @memberjunction/communication-engine to v2.19.5
- Bump @memberjunction/external-change-detection to v2.19.5
- Bump @memberjunction/ai-vector-sync to v2.19.5
- Bump @memberjunction/content-autotagging to v2.19.5

## 2.19.4

Thu, 23 Jan 2025 17:28:51 GMT

### Patches

- Bump @memberjunction/global to v2.19.4
- Bump @memberjunction/core to v2.19.4
- Bump @memberjunction/core-entities to v2.19.4
- Bump @memberjunction/actions to v2.19.4
- Bump @memberjunction/communication-engine to v2.19.4
- Bump @memberjunction/external-change-detection to v2.19.4
- Bump @memberjunction/ai-vector-sync to v2.19.4
- Bump @memberjunction/content-autotagging to v2.19.4

## 2.19.3

Wed, 22 Jan 2025 21:05:42 GMT

### Patches

- Bump @memberjunction/global to v2.19.3
- Bump @memberjunction/core to v2.19.3
- Bump @memberjunction/core-entities to v2.19.3
- Bump @memberjunction/actions to v2.19.3
- Bump @memberjunction/communication-engine to v2.19.3
- Bump @memberjunction/external-change-detection to v2.19.3
- Bump @memberjunction/ai-vector-sync to v2.19.3
- Bump @memberjunction/content-autotagging to v2.19.3

## 2.19.2

Wed, 22 Jan 2025 16:39:41 GMT

### Patches

- Bump @memberjunction/global to v2.19.2
- Bump @memberjunction/core to v2.19.2
- Bump @memberjunction/core-entities to v2.19.2
- Bump @memberjunction/actions to v2.19.2
- Bump @memberjunction/communication-engine to v2.19.2
- Bump @memberjunction/external-change-detection to v2.19.2
- Bump @memberjunction/ai-vector-sync to v2.19.2
- Bump @memberjunction/content-autotagging to v2.19.2

## 2.19.1

Tue, 21 Jan 2025 14:07:27 GMT

### Patches

- Bump @memberjunction/global to v2.19.1
- Bump @memberjunction/core to v2.19.1
- Bump @memberjunction/core-entities to v2.19.1
- Bump @memberjunction/actions to v2.19.1
- Bump @memberjunction/communication-engine to v2.19.1
- Bump @memberjunction/external-change-detection to v2.19.1
- Bump @memberjunction/ai-vector-sync to v2.19.1
- Bump @memberjunction/content-autotagging to v2.19.1

## 2.19.0

Tue, 21 Jan 2025 00:15:48 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/global to v2.19.0
- Bump @memberjunction/core to v2.19.0
- Bump @memberjunction/core-entities to v2.19.0
- Bump @memberjunction/actions to v2.19.0
- Bump @memberjunction/communication-engine to v2.19.0
- Bump @memberjunction/external-change-detection to v2.19.0
- Bump @memberjunction/ai-vector-sync to v2.19.0
- Bump @memberjunction/content-autotagging to v2.19.0

## 2.18.3

Fri, 17 Jan 2025 01:58:34 GMT

### Patches

- Bump @memberjunction/global to v2.18.3
- Bump @memberjunction/core to v2.18.3
- Bump @memberjunction/core-entities to v2.18.3
- Bump @memberjunction/actions to v2.18.3
- Bump @memberjunction/communication-engine to v2.18.3
- Bump @memberjunction/external-change-detection to v2.18.3
- Bump @memberjunction/ai-vector-sync to v2.18.3
- Bump @memberjunction/content-autotagging to v2.18.3

## 2.18.2

Thu, 16 Jan 2025 22:06:37 GMT

### Patches

- Bump @memberjunction/global to v2.18.2
- Bump @memberjunction/core to v2.18.2
- Bump @memberjunction/core-entities to v2.18.2
- Bump @memberjunction/actions to v2.18.2
- Bump @memberjunction/communication-engine to v2.18.2
- Bump @memberjunction/external-change-detection to v2.18.2
- Bump @memberjunction/ai-vector-sync to v2.18.2
- Bump @memberjunction/content-autotagging to v2.18.2

## 2.18.1

Thu, 16 Jan 2025 16:25:06 GMT

### Patches

- Bump @memberjunction/global to v2.18.1
- Bump @memberjunction/core to v2.18.1
- Bump @memberjunction/core-entities to v2.18.1
- Bump @memberjunction/actions to v2.18.1
- Bump @memberjunction/communication-engine to v2.18.1
- Bump @memberjunction/external-change-detection to v2.18.1
- Bump @memberjunction/ai-vector-sync to v2.18.1
- Bump @memberjunction/content-autotagging to v2.18.1

## 2.18.0

Thu, 16 Jan 2025 06:06:20 GMT

### Minor changes

- Bump @memberjunction/global to v2.18.0
- Bump @memberjunction/core to v2.18.0
- Bump @memberjunction/core-entities to v2.18.0
- Bump @memberjunction/actions to v2.18.0
- Bump @memberjunction/communication-engine to v2.18.0
- Bump @memberjunction/external-change-detection to v2.18.0
- Bump @memberjunction/ai-vector-sync to v2.18.0
- Bump @memberjunction/content-autotagging to v2.18.0

## 2.17.0

Wed, 15 Jan 2025 03:17:08 GMT

### Minor changes

- Bump @memberjunction/global to v2.17.0
- Bump @memberjunction/core to v2.17.0
- Bump @memberjunction/core-entities to v2.17.0
- Bump @memberjunction/actions to v2.17.0
- Bump @memberjunction/communication-engine to v2.17.0
- Bump @memberjunction/external-change-detection to v2.17.0
- Bump @memberjunction/ai-vector-sync to v2.17.0
- Bump @memberjunction/content-autotagging to v2.17.0

## 2.16.1

Tue, 14 Jan 2025 14:12:27 GMT

### Patches

- Fix for SQL scripts (craig@memberjunction.com)
- Bump @memberjunction/global to v2.16.1
- Bump @memberjunction/core to v2.16.1
- Bump @memberjunction/core-entities to v2.16.1
- Bump @memberjunction/actions to v2.16.1
- Bump @memberjunction/communication-engine to v2.16.1
- Bump @memberjunction/external-change-detection to v2.16.1
- Bump @memberjunction/ai-vector-sync to v2.16.1
- Bump @memberjunction/content-autotagging to v2.16.1

## 2.16.0

Tue, 14 Jan 2025 03:59:31 GMT

### Minor changes

- Bump @memberjunction/global to v2.16.0
- Bump @memberjunction/core to v2.16.0
- Bump @memberjunction/core-entities to v2.16.0
- Bump @memberjunction/actions to v2.16.0
- Bump @memberjunction/communication-engine to v2.16.0
- Bump @memberjunction/external-change-detection to v2.16.0
- Bump @memberjunction/ai-vector-sync to v2.16.0
- Bump @memberjunction/content-autotagging to v2.16.0

## 2.15.2

Mon, 13 Jan 2025 18:14:28 GMT

### Patches

- Bump patch version (craig@memberjunction.com)
- Bump patch version (craig@memberjunction.com)
- Bump @memberjunction/global to v2.15.2
- Bump @memberjunction/core to v2.15.2
- Bump @memberjunction/core-entities to v2.15.2
- Bump @memberjunction/actions to v2.15.2
- Bump @memberjunction/communication-engine to v2.15.2
- Bump @memberjunction/external-change-detection to v2.15.2
- Bump @memberjunction/ai-vector-sync to v2.15.2
- Bump @memberjunction/content-autotagging to v2.15.2

## 2.14.0

Wed, 08 Jan 2025 04:33:32 GMT

### Minor changes

- Bump @memberjunction/global to v2.14.0
- Bump @memberjunction/core to v2.14.0
- Bump @memberjunction/core-entities to v2.14.0
- Bump @memberjunction/actions to v2.14.0
- Bump @memberjunction/communication-engine to v2.14.0
- Bump @memberjunction/external-change-detection to v2.14.0
- Bump @memberjunction/ai-vector-sync to v2.14.0
- Bump @memberjunction/content-autotagging to v2.14.0

## 2.13.4

Sun, 22 Dec 2024 04:19:34 GMT

### Patches

- Bump @memberjunction/global to v2.13.4
- Bump @memberjunction/core to v2.13.4
- Bump @memberjunction/core-entities to v2.13.4
- Bump @memberjunction/actions to v2.13.4
- Bump @memberjunction/communication-engine to v2.13.4
- Bump @memberjunction/external-change-detection to v2.13.4
- Bump @memberjunction/ai-vector-sync to v2.13.4
- Bump @memberjunction/content-autotagging to v2.13.4

## 2.13.3

Sat, 21 Dec 2024 21:46:44 GMT

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/global to v2.13.3
- Bump @memberjunction/core to v2.13.3
- Bump @memberjunction/core-entities to v2.13.3
- Bump @memberjunction/actions to v2.13.3
- Bump @memberjunction/communication-engine to v2.13.3
- Bump @memberjunction/external-change-detection to v2.13.3
- Bump @memberjunction/ai-vector-sync to v2.13.3
- Bump @memberjunction/content-autotagging to v2.13.3

## 2.13.2

Tue, 03 Dec 2024 23:30:43 GMT

### Patches

- Bump @memberjunction/global to v2.13.2
- Bump @memberjunction/core to v2.13.2
- Bump @memberjunction/core-entities to v2.13.2
- Bump @memberjunction/actions to v2.13.2
- Bump @memberjunction/communication-engine to v2.13.2
- Bump @memberjunction/external-change-detection to v2.13.2
- Bump @memberjunction/ai-vector-sync to v2.13.2
- Bump @memberjunction/content-autotagging to v2.13.2

## 2.13.1

Wed, 27 Nov 2024 20:42:53 GMT

### Patches

- Bump @memberjunction/global to v2.13.1
- Bump @memberjunction/core to v2.13.1
- Bump @memberjunction/core-entities to v2.13.1
- Bump @memberjunction/actions to v2.13.1
- Bump @memberjunction/communication-engine to v2.13.1
- Bump @memberjunction/external-change-detection to v2.13.1
- Bump @memberjunction/ai-vector-sync to v2.13.1
- Bump @memberjunction/content-autotagging to v2.13.1

## 2.13.0

Wed, 20 Nov 2024 19:21:35 GMT

### Minor changes

- Bump @memberjunction/global to v2.13.0
- Bump @memberjunction/core to v2.13.0
- Bump @memberjunction/core-entities to v2.13.0
- Bump @memberjunction/actions to v2.13.0
- Bump @memberjunction/communication-engine to v2.13.0
- Bump @memberjunction/external-change-detection to v2.13.0
- Bump @memberjunction/ai-vector-sync to v2.13.0
- Bump @memberjunction/content-autotagging to v2.13.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.12.0

Mon, 04 Nov 2024 23:07:22 GMT

### Minor changes

- Bump @memberjunction/global to v2.12.0
- Bump @memberjunction/core to v2.12.0
- Bump @memberjunction/core-entities to v2.12.0
- Bump @memberjunction/actions to v2.12.0
- Bump @memberjunction/communication-engine to v2.12.0
- Bump @memberjunction/external-change-detection to v2.12.0
- Bump @memberjunction/ai-vector-sync to v2.12.0
- Bump @memberjunction/content-autotagging to v2.12.0

## 2.11.0

Thu, 24 Oct 2024 15:33:07 GMT

### Minor changes

- Bump @memberjunction/global to v2.11.0
- Bump @memberjunction/core to v2.11.0
- Bump @memberjunction/core-entities to v2.11.0
- Bump @memberjunction/actions to v2.11.0
- Bump @memberjunction/communication-engine to v2.11.0
- Bump @memberjunction/external-change-detection to v2.11.0
- Bump @memberjunction/ai-vector-sync to v2.11.0
- Bump @memberjunction/content-autotagging to v2.11.0

## 2.10.0

Wed, 23 Oct 2024 22:49:59 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/global to v2.10.0
- Bump @memberjunction/core to v2.10.0
- Bump @memberjunction/core-entities to v2.10.0
- Bump @memberjunction/actions to v2.10.0
- Bump @memberjunction/communication-engine to v2.10.0
- Bump @memberjunction/external-change-detection to v2.10.0
- Bump @memberjunction/ai-vector-sync to v2.10.0
- Bump @memberjunction/content-autotagging to v2.10.0

## 2.9.0

Tue, 22 Oct 2024 14:57:08 GMT

### Minor changes

- Bump @memberjunction/global to v2.9.0
- Bump @memberjunction/core to v2.9.0
- Bump @memberjunction/core-entities to v2.9.0
- Bump @memberjunction/actions to v2.9.0
- Bump @memberjunction/communication-engine to v2.9.0
- Bump @memberjunction/external-change-detection to v2.9.0
- Bump @memberjunction/ai-vector-sync to v2.9.0
- Bump @memberjunction/content-autotagging to v2.9.0

## 2.8.0

Tue, 15 Oct 2024 17:01:03 GMT

### Minor changes

- Bump @memberjunction/global to v2.8.0
- Bump @memberjunction/core to v2.8.0
- Bump @memberjunction/core-entities to v2.8.0
- Bump @memberjunction/actions to v2.8.0
- Bump @memberjunction/communication-engine to v2.8.0
- Bump @memberjunction/external-change-detection to v2.8.0
- Bump @memberjunction/ai-vector-sync to v2.8.0
- Bump @memberjunction/content-autotagging to v2.8.0

## 2.7.1

Tue, 08 Oct 2024 22:16:58 GMT

### Patches

- Bump @memberjunction/global to v2.7.1
- Bump @memberjunction/core to v2.7.1
- Bump @memberjunction/core-entities to v2.7.1
- Bump @memberjunction/actions to v2.7.1
- Bump @memberjunction/communication-engine to v2.7.1
- Bump @memberjunction/external-change-detection to v2.7.1
- Bump @memberjunction/ai-vector-sync to v2.7.1
- Bump @memberjunction/content-autotagging to v2.7.1

## 2.7.0

Thu, 03 Oct 2024 23:03:31 GMT

### Minor changes

- Bump minor version (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/global to v2.7.0
- Bump @memberjunction/core to v2.7.0
- Bump @memberjunction/core-entities to v2.7.0
- Bump @memberjunction/actions to v2.7.0
- Bump @memberjunction/communication-engine to v2.7.0
- Bump @memberjunction/external-change-detection to v2.7.0
- Bump @memberjunction/ai-vector-sync to v2.7.0
- Bump @memberjunction/content-autotagging to v2.7.0

## 2.6.1

Mon, 30 Sep 2024 15:55:48 GMT

### Patches

- Bump @memberjunction/global to v2.6.1
- Bump @memberjunction/core to v2.6.1
- Bump @memberjunction/core-entities to v2.6.1
- Bump @memberjunction/actions to v2.6.1
- Bump @memberjunction/communication-engine to v2.6.1
- Bump @memberjunction/external-change-detection to v2.6.1
- Bump @memberjunction/ai-vector-sync to v2.6.1
- Bump @memberjunction/content-autotagging to v2.6.1

## 2.6.0

Sat, 28 Sep 2024 00:19:40 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/global to v2.6.0
- Bump @memberjunction/core to v2.6.0
- Bump @memberjunction/core-entities to v2.6.0
- Bump @memberjunction/actions to v2.6.0
- Bump @memberjunction/communication-engine to v2.6.0
- Bump @memberjunction/external-change-detection to v2.6.0
- Bump @memberjunction/ai-vector-sync to v2.6.0
- Bump @memberjunction/content-autotagging to v2.6.0

## 2.5.2

Sat, 28 Sep 2024 00:06:03 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/global to v2.5.2
- Bump @memberjunction/core to v2.5.2
- Bump @memberjunction/core-entities to v2.5.2
- Bump @memberjunction/actions to v2.5.2
- Bump @memberjunction/communication-engine to v2.5.2
- Bump @memberjunction/external-change-detection to v2.5.2
- Bump @memberjunction/ai-vector-sync to v2.5.2
- Bump @memberjunction/content-autotagging to v2.5.2

## 2.5.1

Fri, 20 Sep 2024 17:51:58 GMT

### Patches

- Bump @memberjunction/global to v2.5.1
- Bump @memberjunction/core to v2.5.1
- Bump @memberjunction/core-entities to v2.5.1
- Bump @memberjunction/actions to v2.5.1
- Bump @memberjunction/communication-engine to v2.5.1
- Bump @memberjunction/external-change-detection to v2.5.1
- Bump @memberjunction/ai-vector-sync to v2.5.1
- Bump @memberjunction/content-autotagging to v2.5.1

## 2.5.0

Fri, 20 Sep 2024 16:17:06 GMT

### Minor changes

- Applying package updates [skip ci] (nico.ortiz@bluecypress.io)
- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/global to v2.5.0
- Bump @memberjunction/core to v2.5.0
- Bump @memberjunction/core-entities to v2.5.0
- Bump @memberjunction/actions to v2.5.0
- Bump @memberjunction/communication-engine to v2.5.0
- Bump @memberjunction/external-change-detection to v2.5.0
- Bump @memberjunction/ai-vector-sync to v2.5.0
- Bump @memberjunction/content-autotagging to v2.5.0

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)

## 2.4.1

Sun, 08 Sep 2024 19:33:23 GMT

### Patches

- Bump @memberjunction/global to v2.4.1
- Bump @memberjunction/core to v2.4.1
- Bump @memberjunction/core-entities to v2.4.1
- Bump @memberjunction/actions to v2.4.1
- Bump @memberjunction/communication-engine to v2.4.1
- Bump @memberjunction/external-change-detection to v2.4.1
- Bump @memberjunction/ai-vector-sync to v2.4.1

## 2.4.0

Sat, 07 Sep 2024 18:07:40 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/global to v2.4.0
- Bump @memberjunction/core to v2.4.0
- Bump @memberjunction/core-entities to v2.4.0
- Bump @memberjunction/actions to v2.4.0
- Bump @memberjunction/communication-engine to v2.4.0
- Bump @memberjunction/external-change-detection to v2.4.0
- Bump @memberjunction/ai-vector-sync to v2.4.0

## 2.3.3

Sat, 07 Sep 2024 17:28:16 GMT

### Patches

- Bump @memberjunction/global to v2.3.3
- Bump @memberjunction/core to v2.3.3
- Bump @memberjunction/core-entities to v2.3.3
- Bump @memberjunction/actions to v2.3.3
- Bump @memberjunction/communication-engine to v2.3.3
- Bump @memberjunction/external-change-detection to v2.3.3
- Bump @memberjunction/ai-vector-sync to v2.3.3

## 2.3.2

Fri, 30 Aug 2024 18:25:54 GMT

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/global to v2.3.2
- Bump @memberjunction/core to v2.3.2
- Bump @memberjunction/core-entities to v2.3.2
- Bump @memberjunction/actions to v2.3.2
- Bump @memberjunction/communication-engine to v2.3.2
- Bump @memberjunction/external-change-detection to v2.3.2
- Bump @memberjunction/ai-vector-sync to v2.3.2

## 2.3.1

Fri, 16 Aug 2024 03:57:15 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Bump @memberjunction/global to v2.3.1
- Bump @memberjunction/core to v2.3.1
- Bump @memberjunction/core-entities to v2.3.1
- Bump @memberjunction/actions to v2.3.1
- Bump @memberjunction/communication-engine to v2.3.1
- Bump @memberjunction/external-change-detection to v2.3.1
- Bump @memberjunction/ai-vector-sync to v2.3.1

## 2.3.0

Fri, 16 Aug 2024 03:10:41 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/global to v2.3.0
- Bump @memberjunction/core to v2.2.2
- Bump @memberjunction/core-entities to v2.3.0
- Bump @memberjunction/actions to v2.3.0
- Bump @memberjunction/communication-engine to v2.3.0
- Bump @memberjunction/external-change-detection to v2.3.0
- Bump @memberjunction/ai-vector-sync to v2.3.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.2.1

Fri, 09 Aug 2024 01:29:44 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Bump @memberjunction/global to v2.2.1
- Bump @memberjunction/core to v2.2.1
- Bump @memberjunction/core-entities to v2.2.1
- Bump @memberjunction/actions to v2.2.1
- Bump @memberjunction/communication-engine to v2.2.1
- Bump @memberjunction/external-change-detection to v2.2.1
- Bump @memberjunction/ai-vector-sync to v2.2.1

## 2.2.0

Thu, 08 Aug 2024 02:53:16 GMT

### Minor changes

- Bump @memberjunction/global to v2.2.0
- Bump @memberjunction/core to v2.2.0
- Bump @memberjunction/core-entities to v2.1.6
- Bump @memberjunction/actions to v2.2.0
- Bump @memberjunction/communication-engine to v2.2.0
- Bump @memberjunction/external-change-detection to v2.2.0
- Bump @memberjunction/ai-vector-sync to v2.2.0

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)

## 2.1.5

Thu, 01 Aug 2024 17:23:11 GMT

### Patches

- Bump @memberjunction/global to v2.1.5
- Bump @memberjunction/core to v2.1.5
- Bump @memberjunction/core-entities to v2.1.5
- Bump @memberjunction/actions to v2.1.5
- Bump @memberjunction/communication-engine to v2.1.5
- Bump @memberjunction/external-change-detection to v2.1.5
- Bump @memberjunction/ai-vector-sync to v2.1.5

## 2.1.4

Thu, 01 Aug 2024 14:43:41 GMT

### Patches

- Bump @memberjunction/global to v2.1.4
- Bump @memberjunction/core to v2.1.4
- Bump @memberjunction/core-entities to v2.1.4
- Bump @memberjunction/actions to v2.1.4
- Bump @memberjunction/communication-engine to v2.1.4
- Bump @memberjunction/external-change-detection to v2.1.4
- Bump @memberjunction/ai-vector-sync to v2.1.4

## 2.1.3

Wed, 31 Jul 2024 19:36:47 GMT

### Patches

- Bump @memberjunction/global to v2.1.3
- Bump @memberjunction/core to v2.1.3
- Bump @memberjunction/core-entities to v2.1.3
- Bump @memberjunction/actions to v2.1.3
- Bump @memberjunction/communication-engine to v2.1.3
- Bump @memberjunction/external-change-detection to v2.1.3
- Bump @memberjunction/ai-vector-sync to v2.1.3

## 2.1.2

Mon, 29 Jul 2024 22:52:11 GMT

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/global to v2.1.2
- Bump @memberjunction/core to v2.1.2
- Bump @memberjunction/core-entities to v2.1.2
- Bump @memberjunction/actions to v2.1.2
- Bump @memberjunction/communication-engine to v2.1.2
- Bump @memberjunction/external-change-detection to v2.1.2
- Bump @memberjunction/ai-vector-sync to v2.1.2

## 2.1.1

Fri, 26 Jul 2024 17:54:29 GMT

### Patches

- Bump @memberjunction/global to v2.1.1
- Bump @memberjunction/core to v2.1.1
- Bump @memberjunction/core-entities to v2.1.1
- Bump @memberjunction/actions to v2.1.1
- Bump @memberjunction/communication-engine to v2.1.1
- Bump @memberjunction/external-change-detection to v2.1.1
- Bump @memberjunction/ai-vector-sync to v2.1.1

## 1.8.1

Fri, 21 Jun 2024 13:15:27 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/global to v1.8.1
- Bump @memberjunction/core to v1.8.1
- Bump @memberjunction/core-entities to v1.8.1
- Bump @memberjunction/actions to v1.8.1
- Bump @memberjunction/communication-engine to v1.8.1

## 1.8.0

Wed, 19 Jun 2024 16:32:44 GMT

### Minor changes

- Applying package updates [skip ci] (jonathan.stfelix@bluecypress.io)
- Bump @memberjunction/global to v1.8.0
- Bump @memberjunction/core to v1.8.0
- Bump @memberjunction/core-entities to v1.8.0
- Bump @memberjunction/actions to v1.8.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 1.7.1

Wed, 12 Jun 2024 20:13:29 GMT

### Patches

- Bump @memberjunction/global to v1.7.1
- Bump @memberjunction/core to v1.7.1
- Bump @memberjunction/core-entities to v1.7.1
- Bump @memberjunction/actions to v1.7.1

## 1.7.0

Wed, 12 Jun 2024 18:53:38 GMT

### Minor changes

- Bump @memberjunction/global to v1.7.0
- Bump @memberjunction/core to v1.7.0
- Bump @memberjunction/core-entities to v1.7.0
- Bump @memberjunction/actions to v1.7.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 1.6.1

Tue, 11 Jun 2024 06:50:06 GMT

### Patches

- Bump @memberjunction/global to v1.6.1
- Bump @memberjunction/core to v1.6.1
- Bump @memberjunction/core-entities to v1.6.1
- Bump @memberjunction/actions to v1.6.1

## 1.6.0

Tue, 11 Jun 2024 04:59:29 GMT

### Minor changes

- Bump @memberjunction/global to v1.6.0
- Bump @memberjunction/core to v1.6.0
- Bump @memberjunction/core-entities to v1.6.0
- Bump @memberjunction/actions to v1.6.0

## 1.5.3

Tue, 11 Jun 2024 04:01:37 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/global to v1.5.3
- Bump @memberjunction/core to v1.5.3
- Bump @memberjunction/core-entities to v1.5.3
- Bump @memberjunction/actions to v1.5.3

## 1.5.2

Fri, 07 Jun 2024 15:05:21 GMT

### Patches

- Bump @memberjunction/global to v1.5.2
- Bump @memberjunction/core to v1.5.2
- Bump @memberjunction/core-entities to v1.5.2
- Bump @memberjunction/actions to v1.5.2

## 1.5.1

Fri, 07 Jun 2024 14:26:47 GMT

### Patches

- Bump @memberjunction/global to v1.5.1
- Bump @memberjunction/core to v1.5.1
- Bump @memberjunction/core-entities to v1.5.1
- Bump @memberjunction/actions to v1.5.1

## 1.5.0

Fri, 07 Jun 2024 05:45:57 GMT

### Minor changes

- Update minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/global to v1.5.0
- Bump @memberjunction/core to v1.5.0
- Bump @memberjunction/core-entities to v1.5.0
- Bump @memberjunction/actions to v1.5.0

## 1.4.1

Fri, 07 Jun 2024 04:36:53 GMT

### Minor changes

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/global to v1.4.1
- Bump @memberjunction/core to v1.4.1
- Bump @memberjunction/core-entities to v1.4.1
- Bump @memberjunction/actions to v1.4.1
