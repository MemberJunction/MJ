# @memberjunction/standards

## 6.2.9

### Patch Changes

- 401f6a6: Backport core security hardening controls to `lts/6.2` across template rendering, action and scheduled-job authorization, write-time entity security, API key scope evaluation, transport and query limits, multi-tenant write hooks, error redaction, diagnostic redaction, inbound email authentication headers, and pinned Nunjucks dependency resolution:
  - **Template engine & preloading:** Restrict compiler-internal loop identifiers (`loop`, `t_*`, etc.), async loop tags, and file-loader tags (`include`/`import`/`from`/`extends`) in `NunjucksCompileGuard`; enforce an explicit keyword allowlist (`AIModel`, `AllowFormatting`) and compile guard on `{% AIPrompt %}` tags while charging host AI usage budgets; preserve compile guards across `SetupNunjucks()`; enforce principal visibility, render budgets, and closed-scope isolation in template extensions while allowing server-rendered prompts (such as agent/voice prompts) to render for widget guests and non-template-reader users; parse `EntityDocumentTemplateParserBase` expressions in a single plan over original source (custom entity document functions are no longer evaluated); project `AgentDataPreloader` rows as plain objects per acting user; pin `nunjucks` to `3.2.4` across all workspace consumers and installer templates.
  - **Action engine, scheduled jobs & bindings:** Enforce server-owned `ActionExecutionPrincipal`/`ActionExecutionContext` and `ActionExecutionPolicy` inside `ActionEngineServer.RunAction` across GraphQL, MCP, routines, scheduled jobs, record processors, autotag pipelines, and nested workflow actions (supporting `RunNestedAction` for fixed server-declared helper actions, approved stored Runtime actions' explicit `allowedActions`, schema-declared child-to-parent wrappers, and runtime `actionChanges` with `mode: 'add'`); enforce write-time authorization on agent action, agent step, skill action, agent skill, entity action, invocation, and filter bindings; **upgrade note — scheduled jobs:** scheduled jobs now execute as their `OwnerUserID` rather than the scheduler's own user (a job whose owner is inactive will now fail, and one whose owner has fewer permissions may fail); NULL-owner shipped scheduled jobs are backfilled to the system user on startup (even when `scheduledJobs.systemUserEmail` names a custom user), activating an ownerless job as an Owner auto-assigns the caller, clearing `OwnerUserID` to `null` on an already-owned Active job is refused, changing a job's schedule (`CronExpression`/`Timezone`) recalculates `NextRunAt`, and scheduler ticks / task-graph passes run as fresh action roots (`RunAsActionRoot` / `RunAsServerWork`); support alias-aware API key scope evaluation (`ID` and `Name`) and expose the `ResourcePattern` field in the Explorer API key creation dialog for non-Owner keys.
  - **Transport, multi-tenancy & administrative resolvers:** Enforce subscription-only execution (`RefuseWebSocketExecute`) and depth/alias/batch limits over HTTP and `graphql-ws`; remove global provider fallback in `TransactionGroupResolver`; add fail-closed multi-tenancy `PreDelete` and stored-row truth loading for tenant-scoped updates (admins require a valid tenant header for tenant-scoped entities when multi-tenancy is enabled, while unscoped shared core entities remain readable and writable without a tenant context); guard `IntegrationDiscoveryResolver` mutations (using `Provider.VerifyRecordRLS` for Update/Delete RLS) and `RSUResolver`, `RunTestResolver`, and `VectorizeEntityResolver` via `RequireAdministrativeAccess` (**upgrade note:** user API keys—including Owner user API keys—are rejected on `RSUResolver`, `RunTestResolver`, and `VectorizeEntityResolver`, which require either the System API Key `x-mj-api-key` or an interactive Owner JWT); prevent non-Owner API key forging, scope escalation, or reactivation while allowing Owners to revoke deactivated users' keys; **upgrade note — Owner-only core configuration entities:** only an Owner may now create, change, or delete artifact types, MCP servers (with system-user bookkeeping for `LastSyncAt`), action filters, entity action parameters, and authentication providers; enforce entity-permission-backed non-`UI` template-write guards on `MJ: Template Contents` and `MJ: AI Prompts`.
  - **Diagnostics, error redaction, authentication & runtime policies:** Keep encryption key lookup metadata out of client responses and `.mjdiag` bundles while emitting deduplicated server-side warnings via `WithoutDiagnosticCapture`; redact raw database driver errors and unmarked application resolver errors (`"The operation failed."`) across GraphQL, REST, MCP, and A2A while preserving server-side diagnostic logs, client-safe validation/conflict/`REMOTE_BROWSER_REFUSED`/GraphQL protocol (`Unknown argument`, etc.) messages, and internal server diagnostics for ad-hoc SQL classification (`Run Ad-hoc Query`); keep `userHandling.requireVerifiedEmail` default `false` (opt-in `true`), treat local-dev tokens as verified internal identities, keep `verifiedEmailOptionalProviders` working for Entra ID tokens carrying only `preferred_username`, and skip `MJ: Authentication Providers` database rows whose `Name` matches a server-configured or environment-discovered provider (such as `'auth0'`) so database rows cannot override server configuration (**upgrade note:** installs that set provider env variables alongside a same-named `MJ: Authentication Providers` row to enable per-provider `requireVerifiedEmail` should move the provider into `mj.config.cjs` `authProviders`, enable global `userHandling.requireVerifiedEmail: true`, or remove the env variables); **upgrade note — inbound wake triggers:** `RouteInboundUtilityMailboxWake` now requires `senderAuthVerified: true` (any BizApp or custom caller invoking it must pass this flag or messages will be refused); add `usage` and client-scoped read-limit (`limits.resourceGuards`) settings with token/model-price-based daily AI usage reservations defaulting to `$10` per user per day (`usage.DailyCostUsd`) across `ExecuteSimplePrompt`, `EmbedText`, `RunAIPrompt`, and inline `{% AIPrompt %}` template tags (exempting system-key callers consistently), multi-channel recipient policy and daily caps defaulting to `100` recipients per user per day (`usage.DailyRecipients`) on `send-single-message` (with a standalone default policy for CLI hosts and server-side warning logs naming the user ID, recipient count, and refusal reason without recipient addresses), and client-request-scoped read/batch ceilings (`MaxViewRows: 10,000`, `MaxBatchItems: 100`) with `ServerOperationScopeManager.RunWithUnboundedRead` for trusted server scans (`BaseEngine`, Predictive Studio) and full-refresh fallback for differential cache overflow (documented under "Usage and read limits" in the MJServer README); gate the CodeGen database pool behind Runtime Schema Update enablement; stop `CodeGenLib` from auto-granting `UI` read permission on newly created entities.

## 6.2.8

## 6.2.7

## 6.2.6

## 6.2.5

## 6.2.4

## 6.2.3

## 6.2.2

## 6.2.1

## 6.2.0

### Patch Changes

- 2517b11: Add two migration standards. `migration-existence-guards` flags `IF OBJECT_ID` / `IF COL_LENGTH` / `IF NOT EXISTS` (catalog) guards and `DROP … IF EXISTS` in the hand-written part of a migration. `readable-status-values` flags run-together and snake_case values in CHECK lists. Both read only migrations at or after a repo's `FromVersion` cutoff and skip CodeGen's appended output. Both are opt-in, like every standard.
- 0080f80: Add the `naming-conventions` standard — an AST-based check for MJ's inverted naming convention
  (PascalCase public class members and exported symbols, camelCase `private` members).

  The rule reaches the whole exported API surface: `export function` / `class` / `interface` / `type` /
  `enum` / `const` / `let`, names published through `export { Foo }`, **the members of an exported
  interface, type literal or enum**, and public constructor parameter properties. Members of a
  non-exported interface are an implementation detail and are not checked. An interface that `extends`
  another — or a class that `implements` one — inherits its names, so the finding lands on the
  declaring interface rather than on every implementor.

  **Severity is derived from whether a compatible fix exists**, not from which package a finding is
  in. Anything a `@deprecated` delegating stub can fix — class members, exported functions, consts —
  is an `error`. Members of an exported _data shape_ are a `warn`: an interface is erased at compile
  time, so there is no runtime carrier for a stub and no rename that keeps consumers compiling. Two
  kinds of data-shape member are still errors, because they do have a fix: one whose type is not
  published from its package's entry point, and one on an interface a class implements.
  `enforceTypeMembers` exists for repos willing to take a breaking change to their published types;
  it is off here, because renaming a published interface member breaks every consumer that names it
  and no stub can carry the old name.

  Anything carrying a `@deprecated` JSDoc tag is exempt, so the back-compat stub that fixes a finding
  is not itself a violation; the check reports how many findings it suppressed that way. Framework
  contracts are exempt automatically — Angular `ng*` lifecycle hooks, oclif command members, `Error`
  subclass members, `SCREAMING_SNAKE` constants, `__mj_*` system columns, `@HostListener`/
  `@HostBinding`, `$`-sigil names, and any member name declared by a class something in the repo
  `extends` or `implements`. Per-line escape hatch:
  `// case-violation-ok-legacy-back-compat: <reason>`.

  Also adds an optional `Severity` field to `Violation` so one check can mix severities in a single
  run — additive, so `ui-layers` behaviour is unchanged — and caps how many findings `FormatSummary`
  prints per severity, since a standard adopted against a large codebase is a worklist rather than a
  transcript. `mj-standards check --json <file>` writes the complete list for CI to keep.

  `typescript` is now an optional peer dependency, used only by this check.

- d296edd: - **Record Links Slide-In Drawer, Embeddable `<mj-record-links>` Widget & Core `GetRecordDependencies` Upgrades**:
  - Added `GetRecordDependenciesOptions` (`LinkType?: 'both' | 'hard' | 'soft'`, `IncludeSystemEntities?: boolean`, `EntityNames?: string[]`) and `FieldDisplayName` hydration across `@memberjunction/core`, `@memberjunction/sqlserver-dataprovider`, `@memberjunction/postgresql-dataprovider`, `@memberjunction/graphql-dataprovider`, and `@memberjunction/server`.
  - Updated `BuildSoftLinkDependencySQL` to match both canonical `ID|<guid>` and bare `<guid>` single-PK references and scan physical `[Schema].[BaseTable]` objects instead of views when all referenced columns are non-virtual.
  - Added `<mj-record-links>` and `<mj-record-links-drawer>` plus the built-in **Links** toolbar action (`'links'`) on `<mj-form-toolbar>` and `<mj-record-form-container>`.
  - **Generic `<mj-form-field>` Original-Value Popover, Clean-Field Live Auto-Merge & Dirty-Field Conflict Resolution**:
    - Added a subtle `fa-clock-rotate-left` original-value popover with one-click **Restore** on modified fields in `<mj-form-field>`.
    - Upgraded `record-form-container` and `FormRecordRefreshCoordinator` so remote record updates arriving during Edit Mode auto-merge clean fields in place and surface inline **Keep mine** / **Use new value** conflict resolution cards on dirty fields whose server value changed.
  - **Zero-Restart Cache Auto-Reconciliation (`GetDatasetByName` & `RunViewsWithCacheCheck`)**:
    - Added `lastVerifiedAt` tracking on `LocalCacheManager` RunView slots, bounded server-slot freshness verification (`ServerCacheVerificationTTLMs`), client-monotonicity guard in `RunViewsWithCacheCheck`, `GetDatasetByName` SQL status reconciliation, and per-item row-count verification in `adoptServerMetadata()`.
  - **`polymorphic-fk` Standard Check (`@memberjunction/standards`)**:
    - Added `PolymorphicFKCheck` (`polymorphic-fk`) to enforce that polymorphic Entity+Record FK pairs declare `EntityField.EntityIDFieldName` in metadata.
  - **Calm Voice-First Realtime UI Declutter (`@memberjunction/ng-conversations`)**:
    - Suppressed the top audio-only avatar notice alert by default (`ShowAvatarNotice = false`) and hid the bottom `"Agent can see"` perception chip until the user actively captures their camera or screen (`CameraOn || Sharing`, or `ShowPerceptionChip = true`), while giving `RemoteBrowserChannel` its proper descriptor `SourceID` and `Label` (`Remote Browser`).
    - Deduplicated live speaking/listening status pills between `<mj-realtime-agent-banner>` and the center hero orb (`[HideState]="ShowHero && !PresenterOnStage"`), and tucked inactive Camera/Screen Share controls into the `•••` More menu in orb/compact mode so the primary bottom dock stays a clean 4-button bar (`Mic`, `Captions`, `More •••`, `End call`).

## 6.2.0-edge.8

## 6.2.0-edge.7

## 6.2.0-edge.6

### Patch Changes

- 2517b11: Add two migration standards. `migration-existence-guards` flags `IF OBJECT_ID` / `IF COL_LENGTH` / `IF NOT EXISTS` (catalog) guards and `DROP … IF EXISTS` in the hand-written part of a migration. `readable-status-values` flags run-together and snake_case values in CHECK lists. Both read only migrations at or after a repo's `FromVersion` cutoff and skip CodeGen's appended output. Both are opt-in, like every standard.
- d296edd: - **Record Links Slide-In Drawer, Embeddable `<mj-record-links>` Widget & Core `GetRecordDependencies` Upgrades**:
  - Added `GetRecordDependenciesOptions` (`LinkType?: 'both' | 'hard' | 'soft'`, `IncludeSystemEntities?: boolean`, `EntityNames?: string[]`) and `FieldDisplayName` hydration across `@memberjunction/core`, `@memberjunction/sqlserver-dataprovider`, `@memberjunction/postgresql-dataprovider`, `@memberjunction/graphql-dataprovider`, and `@memberjunction/server`.
  - Updated `BuildSoftLinkDependencySQL` to match both canonical `ID|<guid>` and bare `<guid>` single-PK references and scan physical `[Schema].[BaseTable]` objects instead of views when all referenced columns are non-virtual.
  - Added `<mj-record-links>` and `<mj-record-links-drawer>` plus the built-in **Links** toolbar action (`'links'`) on `<mj-form-toolbar>` and `<mj-record-form-container>`.
  - **Generic `<mj-form-field>` Original-Value Popover, Clean-Field Live Auto-Merge & Dirty-Field Conflict Resolution**:
    - Added a subtle `fa-clock-rotate-left` original-value popover with one-click **Restore** on modified fields in `<mj-form-field>`.
    - Upgraded `record-form-container` and `FormRecordRefreshCoordinator` so remote record updates arriving during Edit Mode auto-merge clean fields in place and surface inline **Keep mine** / **Use new value** conflict resolution cards on dirty fields whose server value changed.
  - **Zero-Restart Cache Auto-Reconciliation (`GetDatasetByName` & `RunViewsWithCacheCheck`)**:
    - Added `lastVerifiedAt` tracking on `LocalCacheManager` RunView slots, bounded server-slot freshness verification (`ServerCacheVerificationTTLMs`), client-monotonicity guard in `RunViewsWithCacheCheck`, `GetDatasetByName` SQL status reconciliation, and per-item row-count verification in `adoptServerMetadata()`.
  - **`polymorphic-fk` Standard Check (`@memberjunction/standards`)**:
    - Added `PolymorphicFKCheck` (`polymorphic-fk`) to enforce that polymorphic Entity+Record FK pairs declare `EntityField.EntityIDFieldName` in metadata.
  - **Calm Voice-First Realtime UI Declutter (`@memberjunction/ng-conversations`)**:
    - Suppressed the top audio-only avatar notice alert by default (`ShowAvatarNotice = false`) and hid the bottom `"Agent can see"` perception chip until the user actively captures their camera or screen (`CameraOn || Sharing`, or `ShowPerceptionChip = true`), while giving `RemoteBrowserChannel` its proper descriptor `SourceID` and `Label` (`Remote Browser`).
    - Deduplicated live speaking/listening status pills between `<mj-realtime-agent-banner>` and the center hero orb (`[HideState]="ShowHero && !PresenterOnStage"`), and tucked inactive Camera/Screen Share controls into the `•••` More menu in orb/compact mode so the primary bottom dock stays a clean 4-button bar (`Mic`, `Captions`, `More •••`, `End call`).

## 6.2.0-edge.5

## 6.2.0-edge.4

## 6.2.0-edge.3

## 6.2.0-edge.2

## 6.2.0-edge.1

### Patch Changes

- 0080f80: Add the `naming-conventions` standard — an AST-based check for MJ's inverted naming convention
  (PascalCase public class members and exported symbols, camelCase `private` members).

  The rule reaches the whole exported API surface: `export function` / `class` / `interface` / `type` /
  `enum` / `const` / `let`, names published through `export { Foo }`, **the members of an exported
  interface, type literal or enum**, and public constructor parameter properties. Members of a
  non-exported interface are an implementation detail and are not checked. An interface that `extends`
  another — or a class that `implements` one — inherits its names, so the finding lands on the
  declaring interface rather than on every implementor.

  **Severity is derived from whether a compatible fix exists**, not from which package a finding is
  in. Anything a `@deprecated` delegating stub can fix — class members, exported functions, consts —
  is an `error`. Members of an exported _data shape_ are a `warn`: an interface is erased at compile
  time, so there is no runtime carrier for a stub and no rename that keeps consumers compiling. Two
  kinds of data-shape member are still errors, because they do have a fix: one whose type is not
  published from its package's entry point, and one on an interface a class implements.
  `enforceTypeMembers` exists for repos willing to take a breaking change to their published types;
  it is off here, because renaming a published interface member breaks every consumer that names it
  and no stub can carry the old name.

  Anything carrying a `@deprecated` JSDoc tag is exempt, so the back-compat stub that fixes a finding
  is not itself a violation; the check reports how many findings it suppressed that way. Framework
  contracts are exempt automatically — Angular `ng*` lifecycle hooks, oclif command members, `Error`
  subclass members, `SCREAMING_SNAKE` constants, `__mj_*` system columns, `@HostListener`/
  `@HostBinding`, `$`-sigil names, and any member name declared by a class something in the repo
  `extends` or `implements`. Per-line escape hatch:
  `// case-violation-ok-legacy-back-compat: <reason>`.

  Also adds an optional `Severity` field to `Violation` so one check can mix severities in a single
  run — additive, so `ui-layers` behaviour is unchanged — and caps how many findings `FormatSummary`
  prints per severity, since a standard adopted against a large codebase is a worklist rather than a
  transcript. `mj-standards check --json <file>` writes the complete list for CI to keep.

  `typescript` is now an optional peer dependency, used only by this check.

## 6.2.0-edge.0

## 6.1.0

### Minor Changes

- 394d276: Phase 0 of the unified workflow DAG engine program (plan: PR #3456) — retires three dead or superseded subsystems so the **Workflow** name is freed for the program's user-facing vocabulary, and so the task-graph engine isn't built alongside a parallel, non-functioning orchestration model.

  **Eleven tables dropped** — the Skip v1-era workflow schema (`Workflow`, `WorkflowRun`, `WorkflowEngine`), the Skip v1-era report artifact (`Report`, `ReportCategory`, `ReportSnapshot`, `ReportUserState`, `ReportVersion`), the legacy `ScheduledAction` / `ScheduledActionParam` pair, and the report-era `OutputTriggerType`. All were verified dead or superseded: nothing outside generated code read the workflow tables, the `Reports` resource type named a `DriverClass` (`ReportResource`) that exists nowhere in the repo, and the legacy scheduled-action cron due-check is mathematically always-false so authored schedules could never fire.

  **Breaking — the report execution surface is gone.** `RunReport` was already marked `@deprecated` ("Reports are no longer supported... Interactive Components and Artifacts are replacements") and read `vwReports`, which this migration drops. Removed: `IRunReportProvider`, the `RunReport` class, `RunReportParams` / `RunReportResult`, `BaseEntity.RunReportProviderToUse`, `BaseAngularComponent.RunReportToUse`, `GraphQLDataProvider.GetReportData`, the `GetReportData` GraphQL query and `CreateReportFromConversationDetailID` mutation, and the `GET /reports/:reportId` REST endpoint. Accepted deliberately in the open v6 breaking-change window. Consumers should use Interactive Components and Artifacts.

  **Scheduled Actions are superseded by Scheduled Jobs, and the UI moved with them.** Contrary to the original plan's read, the entities were live authoring surface: four Knowledge Hub / AI dashboards created and read them. Those surfaces now author a `MJ: Scheduled Jobs` row of type **Action** — the same work, executed by `ActionScheduledJobDriver`, with the action and its parameters carried in the job's `Configuration` JSON rather than in child parameter rows. `ContentSource.ScheduledActionID` becomes `ContentSource.ScheduledJobID`. A shared `action-scheduled-job` helper in `ng-dashboards` owns the mapping so it isn't triplicated across surfaces.

  **Also removed:** the `@memberjunction/scheduled-actions` and `@memberjunction/scheduled-actions-server` packages (nothing depended on either), the `MJScheduledActionEntityExtended` subclass, the "coming soon" Scheduled Actions placeholder dashboard, and the Explorer report wiring (route, `TabService.OpenReport`, `NavigationService.OpenReport`, resource-type map entry, home-pin matcher, and the dashboard add-item Reports branch).

### Patch Changes

- Key the `Ensure migrations are valid` workflow's concurrency group by ref.

  It used the constant group `"changes"` with `cancel-in-progress: true`. A constant group is repo-wide, not per-PR: any push to any open PR cancelled the in-flight migration check on every _other_ PR, so the gate could only report on whichever PR pushed most recently, and re-running one simply moved the cancellation elsewhere. In practice the check was structurally unable to be green on more than one PR at a time — and a genuinely failing migration could go unreported because its run was cancelled rather than executed.

  Every other PR-scoped workflow in the repo (`test.yml`, `integration.yml`, `docs-site-ci.yml`) already keys its group by `github.ref`. This brings the migration gate in line. No change to what the gate checks.

- 190db45: ui-layers: stop flagging a manifest dependency declaration when it backs a
  marker-excused import. Knip's dependency-check gate requires every real import
  to be declared, so an `mj-ui-layers-allow`-excused import forces a declaration —
  flagging that declaration put the two gates in deadlock (seen with
  `@memberjunction/ng-shared` in `ng-file-storage`, tracked in MJ#3404). An
  unexcused import of the same module still flags on its own line, and a
  declaration with no excused import behind it still flags.

## 6.1.0-edge.7

## 6.1.0-edge.6

## 6.1.0-edge.5

## 6.1.0-edge.4

## 6.1.0-edge.3

## 6.1.0-edge.2

## 6.1.0-edge.1

### Minor Changes

- 394d276: Phase 0 of the unified workflow DAG engine program (plan: PR #3456) — retires three dead or superseded subsystems so the **Workflow** name is freed for the program's user-facing vocabulary, and so the task-graph engine isn't built alongside a parallel, non-functioning orchestration model.

  **Eleven tables dropped** — the Skip v1-era workflow schema (`Workflow`, `WorkflowRun`, `WorkflowEngine`), the Skip v1-era report artifact (`Report`, `ReportCategory`, `ReportSnapshot`, `ReportUserState`, `ReportVersion`), the legacy `ScheduledAction` / `ScheduledActionParam` pair, and the report-era `OutputTriggerType`. All were verified dead or superseded: nothing outside generated code read the workflow tables, the `Reports` resource type named a `DriverClass` (`ReportResource`) that exists nowhere in the repo, and the legacy scheduled-action cron due-check is mathematically always-false so authored schedules could never fire.

  **Breaking — the report execution surface is gone.** `RunReport` was already marked `@deprecated` ("Reports are no longer supported... Interactive Components and Artifacts are replacements") and read `vwReports`, which this migration drops. Removed: `IRunReportProvider`, the `RunReport` class, `RunReportParams` / `RunReportResult`, `BaseEntity.RunReportProviderToUse`, `BaseAngularComponent.RunReportToUse`, `GraphQLDataProvider.GetReportData`, the `GetReportData` GraphQL query and `CreateReportFromConversationDetailID` mutation, and the `GET /reports/:reportId` REST endpoint. Accepted deliberately in the open v6 breaking-change window. Consumers should use Interactive Components and Artifacts.

  **Scheduled Actions are superseded by Scheduled Jobs, and the UI moved with them.** Contrary to the original plan's read, the entities were live authoring surface: four Knowledge Hub / AI dashboards created and read them. Those surfaces now author a `MJ: Scheduled Jobs` row of type **Action** — the same work, executed by `ActionScheduledJobDriver`, with the action and its parameters carried in the job's `Configuration` JSON rather than in child parameter rows. `ContentSource.ScheduledActionID` becomes `ContentSource.ScheduledJobID`. A shared `action-scheduled-job` helper in `ng-dashboards` owns the mapping so it isn't triplicated across surfaces.

  **Also removed:** the `@memberjunction/scheduled-actions` and `@memberjunction/scheduled-actions-server` packages (nothing depended on either), the `MJScheduledActionEntityExtended` subclass, the "coming soon" Scheduled Actions placeholder dashboard, and the Explorer report wiring (route, `TabService.OpenReport`, `NavigationService.OpenReport`, resource-type map entry, home-pin matcher, and the dashboard add-item Reports branch).

## 6.1.0-edge.0

### Patch Changes

- Key the `Ensure migrations are valid` workflow's concurrency group by ref.

  It used the constant group `"changes"` with `cancel-in-progress: true`. A constant group is repo-wide, not per-PR: any push to any open PR cancelled the in-flight migration check on every _other_ PR, so the gate could only report on whichever PR pushed most recently, and re-running one simply moved the cancellation elsewhere. In practice the check was structurally unable to be green on more than one PR at a time — and a genuinely failing migration could go unreported because its run was cancelled rather than executed.

  Every other PR-scoped workflow in the repo (`test.yml`, `integration.yml`, `docs-site-ci.yml`) already keys its group by `github.ref`. This brings the migration gate in line. No change to what the gate checks.

- 190db45: ui-layers: stop flagging a manifest dependency declaration when it backs a
  marker-excused import. Knip's dependency-check gate requires every real import
  to be declared, so an `mj-ui-layers-allow`-excused import forces a declaration —
  flagging that declaration put the two gates in deadlock (seen with
  `@memberjunction/ng-shared` in `ng-file-storage`, tracked in MJ#3404). An
  unexcused import of the same module still flags on its own line, and a
  declaration with no excused import behind it still flags.
